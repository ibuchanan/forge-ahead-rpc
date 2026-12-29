import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import { createReviewedDispatcher } from "../src/index";
import type { OpenRpcSchema } from "./contract-types";

type Validators = Record<string, (value: unknown) => boolean>;

const catalog = (
  params: OpenRpcSchema,
  result: OpenRpcSchema,
  schemas?: Record<string, OpenRpcSchema>,
) => ({
  openrpc: "1.3.2",
  info: { title: "Unions", version: "1" },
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

const variant = (status: string, extra: Record<string, OpenRpcSchema>) => ({
  type: "object",
  properties: { status: { const: status }, ...extra },
  required: ["status", ...Object.keys(extra)],
  additionalProperties: false,
});
const status = {
  oneOf: [
    variant("done", { key: { type: "string", maxLength: 8 } }),
    variant("failed", { reason: { type: "string", maxLength: 20 } }),
  ],
} satisfies OpenRpcSchema;

test("a const-discriminated union emits a TypeScript union and validators pick one variant", () => {
  const artifacts = generateContract(
    catalog({ type: "boolean" }, status),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain(
    'result: { "status": "done"; "key": string } | { "status": "failed"; "reason": string } };',
  );
  const output = load(artifacts["validators.js"]).outputValidators[
    "sample.run"
  ];
  expect(
    [
      { status: "done", key: "A-1" },
      { status: "failed", reason: "timeout" },
      { status: "done", reason: "timeout" },
      { status: "pending", key: "A-1" },
      { status: "done", key: "A-1", reason: "x" },
      "done",
    ].map((value) => output?.(value)),
  ).toEqual([true, true, false, false, false, false]);
});

test("a value matching more than one member is rejected", () => {
  const artifacts = generateContract(
    catalog(
      {
        type: "array",
        maxItems: 3,
        items: {
          oneOf: [
            { type: "string", maxLength: 5 },
            { type: "string", pattern: "^a", maxLength: 10 },
          ],
        },
      },
      { type: "boolean" },
    ),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain(
    'params: { "value": Array<string | string> };',
  );
  const input = load(artifacts["validators.js"]).inputValidators["sample.run"];
  expect(
    [["bcd"], ["abcdefg"], ["abc"], ["bcdefgh"], ["bcd", "abc"]].map((value) =>
      input?.({ value }),
    ),
  ).toEqual([true, true, false, false, false]);
});

test.each([
  ["an empty oneOf", { oneOf: [] }, "oneOf requires at least two members"],
  [
    "a one-member oneOf",
    { oneOf: [{ type: "string" }] },
    "oneOf requires at least two members",
  ],
  ["a oneOf object", { oneOf: { type: "string" } }, "expected array"],
  [
    "oneOf beside type",
    { type: "string", oneOf: [{ const: "a" }, { const: "b" }] },
    "oneOf cannot have siblings",
  ],
  [
    "oneOf beside items",
    { oneOf: [{ type: "string" }, { type: "boolean" }], maxItems: 1 },
    "oneOf cannot have siblings",
  ],
])("rejects %s", (_label, schema, message) => {
  expect(() =>
    generateContract(
      catalog({ type: "boolean" }, schema as OpenRpcSchema),
      "fixture.json",
    ),
  ).toThrow(`methods[0].result.schema: ${message}`);
});

test("rejects an unsupported member schema at its own path", () => {
  expect(() =>
    generateContract(
      catalog({ type: "boolean" }, {
        oneOf: [{ type: "string" }, { type: "tuple" }],
      } as OpenRpcSchema),
      "fixture.json",
    ),
  ).toThrow("methods[0].result.schema.oneOf[1]: unsupported type");
});

const components = {
  Done: variant("done", { key: { type: "string", maxLength: 8 } }),
  Failed: variant("failed", {
    reason: { $ref: "#/components/schemas/Reason" },
  }),
  Reason: { type: "string", enum: ["timeout", "denied"] },
  Unused: { type: "string" },
} satisfies Record<string, OpenRpcSchema>;
const refUnion = {
  oneOf: [
    { $ref: "#/components/schemas/Done" },
    { $ref: "#/components/schemas/Failed" },
  ],
} satisfies OpenRpcSchema;

test("a union of referenced members validates through the references", () => {
  const artifacts = generateContract(
    catalog({ type: "boolean" }, refUnion, components),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain(
    'result: { "status": "done"; "key": string } | { "status": "failed"; "reason": "timeout" | "denied" } };',
  );
  const output = load(artifacts["validators.js"]).outputValidators[
    "sample.run"
  ];
  expect(
    [
      { status: "done", key: "A-1" },
      { status: "failed", reason: "denied" },
      { status: "failed", reason: "later" },
      { status: "done" },
    ].map((value) => output?.(value)),
  ).toEqual([true, true, false, false]);
});

test("discovery serves oneOf and the components reached through its members", async () => {
  const document = catalog({ type: "boolean" }, refUnion, components);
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
  const { Unused: _unused, ...reached } = components;
  const expected = {
    methods: [{ result: { name: "result", schema: refUnion } }],
    components: { schemas: reached },
  };
  expect(web.publicDocument).toMatchObject(expected);
  expect(
    Object.keys(web.publicDocument.components?.schemas ?? {}).sort(),
  ).toEqual(["Done", "Failed", "Reason"]);
  expect(
    await web.dispatch(
      { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} },
      {},
    ),
  ).toMatchObject({ result: expected });
});
