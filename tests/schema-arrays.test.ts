import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import { createDispatcher, createReviewedDispatcher } from "../src/index";
import type { OpenRpcSchema } from "./contract-types";

type Validators = Record<string, (value: unknown) => boolean>;

const catalog = (
  params: OpenRpcSchema,
  result: OpenRpcSchema,
  schemas?: Record<string, OpenRpcSchema>,
) => ({
  openrpc: "1.3.2",
  info: { title: "Arrays", version: "1" },
  ...(schemas ? { components: { schemas } } : {}),
  methods: [
    {
      name: "sample.run",
      paramStructure: "by-name",
      params: [{ name: "value", required: true, schema: params }],
      result: { name: "result", schema: result },
    },
  ],
});

function load(validators: string) {
  return new Function(
    "require",
    `${validators.replaceAll("export const", "const")}\nreturn { inputValidators, outputValidators };`,
  )(createRequire(import.meta.url)) as {
    inputValidators: Validators;
    outputValidators: Validators;
  };
}

test("a bounded string array emits an array type and validators enforce its limits", () => {
  const artifacts = generateContract(
    catalog(
      {
        type: "array",
        items: { type: "string", maxLength: 3 },
        minItems: 1,
        maxItems: 2,
      },
      { type: "boolean" },
    ),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain(
    '"sample.run": { params: { "value": Array<string> }; result: boolean };',
  );
  const input = load(artifacts["validators.js"]).inputValidators["sample.run"];
  expect(
    [["a"], ["a", "b"], [], ["a", "b", "c"], ["abcd"], [1], "a"].map((value) =>
      input?.({ value }),
    ),
  ).toEqual([true, true, false, false, false, false, false]);
});

test.each([
  [
    "an array without items",
    { type: "array", maxItems: 2 },
    "array requires one items schema",
  ],
  [
    "tuple items",
    { type: "array", items: [{ type: "string" }], maxItems: 2 },
    "array requires one items schema",
  ],
  [
    "an array without maxItems",
    { type: "array", items: { type: "string" } },
    "array requires maxItems",
  ],
  [
    "a negative maxItems",
    { type: "array", items: { type: "string" }, maxItems: -1 },
    "maxItems must be nonnegative integer",
  ],
  [
    "a fractional minItems",
    { type: "array", items: { type: "string" }, minItems: 0.5, maxItems: 2 },
    "minItems must be nonnegative integer",
  ],
  [
    "minItems above maxItems",
    { type: "array", items: { type: "string" }, minItems: 3, maxItems: 2 },
    "minItems exceeds maxItems",
  ],
  [
    "item limits on a string",
    { type: "string", maxItems: 2 },
    "array keywords require array type",
  ],
  [
    "items on an object",
    {
      type: "object",
      additionalProperties: false,
      items: { type: "string" },
    },
    "array keywords require array type",
  ],
  [
    "an array literal",
    { type: "array", items: { type: "string" }, maxItems: 2, enum: [[]] },
    "enum must contain matching literals",
  ],
])("rejects %s", (_label, schema, message) => {
  expect(() =>
    generateContract(
      catalog(schema as OpenRpcSchema, { type: "boolean" }),
      "fixture.json",
    ),
  ).toThrow(`methods[0].params.properties.value: ${message}`);
});

test("rejects an unsupported item schema at its own path", () => {
  expect(() =>
    generateContract(
      catalog(
        {
          type: "array",
          items: { type: "string", format: "x" },
          maxItems: 1,
        } as OpenRpcSchema,
        { type: "boolean" },
      ),
      "fixture.json",
    ),
  ).toThrow(
    "methods[0].params.properties.value.items: unsupported keyword format",
  );
});

const Item = {
  type: "object",
  properties: {
    key: { type: "string", maxLength: 8 },
    state: { type: "string", enum: ["open", "done"] },
  },
  required: ["key"],
  additionalProperties: false,
} satisfies OpenRpcSchema;
const grid = {
  type: "array",
  maxItems: 2,
  items: {
    type: "array",
    minItems: 1,
    maxItems: 2,
    items: { $ref: "#/components/schemas/Item" },
  },
} satisfies OpenRpcSchema;

test("nested arrays of referenced objects emit nested types and validate each level", () => {
  const artifacts = generateContract(
    catalog(
      grid,
      {
        type: ["array", "null"],
        items: { $ref: "#/components/schemas/Item" },
        maxItems: 1,
      },
      { Item },
    ),
    "fixture.json",
  );
  const element = '{ "key": string; "state"?: "open" | "done" }';
  expect(artifacts["contract.ts"]).toContain(
    `params: { "value": Array<Array<${element}>> }; result: Array<${element}> | null };`,
  );
  const { inputValidators, outputValidators } = load(
    artifacts["validators.js"],
  );
  const input = inputValidators["sample.run"];
  expect(
    [
      [],
      [[{ key: "A-1" }, { key: "A-2", state: "done" }], [{ key: "B-1" }]],
      [[]],
      [[{ key: "A-1" }], [{ key: "B-1" }], [{ key: "C-1" }]],
      [[{ key: "A-1", state: "later" }]],
      [[{ key: "A-1", extra: true }]],
      [[{ state: "open" }]],
    ].map((value) => input?.({ value })),
  ).toEqual([true, true, false, false, false, false, false]);
  const output = outputValidators["sample.run"];
  expect(
    [null, [], [{ key: "A" }], [{ key: "A" }, { key: "B" }]].map((value) =>
      output?.(value),
    ),
  ).toEqual([true, true, true, false]);
});

test("too many items fail as invalid-params in input and internal-error in output", async () => {
  const { inputValidators, outputValidators } = load(
    generateContract(
      catalog(
        { type: "array", items: { type: "integer" }, maxItems: 3 },
        { type: "array", items: { type: "integer" }, maxItems: 2 },
      ),
      "fixture.json",
    )["validators.js"],
  );
  const dispatch = createDispatcher({
    handlers: {
      "sample.run": async ({ value }: { value: number[] }) => ok(value),
    },
    inputValidators,
    outputValidators,
  });
  const call = async (value: unknown) =>
    (await dispatch(
      { jsonrpc: "2.0", method: "sample.run", params: { value }, id: 1 },
      {},
    )) as { result?: unknown; error?: { code: number } };
  expect((await call([1, 2])).result).toEqual([1, 2]);
  expect((await call([1, 2, 3, 4])).error?.code).toBe(-32602);
  expect((await call([1, 2, 3])).error?.code).toBe(-32603);
});

test("discovery serves array schemas and the components reached through items", async () => {
  const document = {
    ...catalog(
      grid,
      { type: "boolean" },
      {
        Item: {
          ...Item,
          properties: {
            ...Item.properties,
            tags: {
              type: "array",
              items: { $ref: "#/components/schemas/Tag" },
              maxItems: 4,
            },
          },
        },
        Tag: { type: "string", maxLength: 12 },
        Unused: { type: "string" },
      },
    ),
  };
  document.methods[0] = {
    ...document.methods[0],
    "x-forge-ahead": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
  } as (typeof document.methods)[0];
  const web = createReviewedDispatcher({
    catalog: document,
    reviewedPolicy: {
      "sample.run": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    handlers: { "sample.run": async () => ok(true) },
    inputValidators: { "sample.run": () => true },
    outputValidators: { "sample.run": () => true },
    selection: () => ({ "sample.run": "asApp" as const }),
  });
  const expected = {
    methods: [{ params: [{ name: "value", schema: grid }] }],
    components: {
      schemas: {
        Item: {
          ...Item,
          properties: {
            ...Item.properties,
            tags: {
              type: "array",
              items: { $ref: "#/components/schemas/Tag" },
              maxItems: 4,
            },
          },
        },
        Tag: { type: "string", maxLength: 12 },
      },
    },
  };
  expect(web.publicDocument).toMatchObject(expected);
  expect(
    Object.keys(web.publicDocument.components?.schemas ?? {}).sort(),
  ).toEqual(["Item", "Tag"]);
  expect(
    await web.dispatch(
      { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} },
      {},
    ),
  ).toMatchObject({ result: expected });
});
