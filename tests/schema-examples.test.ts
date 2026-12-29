import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import {
  createReviewedDispatcher,
  type OpenRpcDocument,
  publishedDocument,
} from "../src/index";
import type { OpenRpcSchema } from "./contract-types";

const catalog = (
  params: OpenRpcSchema,
  result: OpenRpcSchema,
  schemas?: Record<string, OpenRpcSchema>,
) => ({
  openrpc: "1.3.2",
  info: { title: "Examples", version: "1" },
  ...(schemas ? { components: { schemas } } : {}),
  methods: [
    {
      name: "sample.run",
      paramStructure: "by-name",
      params: [{ name: "value", required: true, schema: params }],
      result: { name: "result", schema: result },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
  ],
});

/** Examples on a component, a param, nested properties, items and a oneOf and its members. */
const schemas = {
  Secret: {
    title: "Bootstrap secret",
    type: "string",
    maxLength: 64,
    examples: ["s3cr3t", "another-worked-example"],
  },
} satisfies Record<string, OpenRpcSchema>;
const params = {
  description: "An invitation",
  type: "object",
  properties: {
    secret: { $ref: "#/components/schemas/Secret" },
    // A property may be named like an annotation; it is still a property.
    examples: { type: "string", maxLength: 40, examples: ["named examples"] },
    tags: {
      type: "array",
      items: { type: "string", maxLength: 8, examples: ["red"] },
      maxItems: 3,
      examples: [["red", "blue"], []],
    },
  },
  required: ["secret"],
  additionalProperties: false,
  examples: [{ secret: "s3cr3t", tags: ["red"], nested: { deep: [1, null] } }],
} satisfies OpenRpcSchema;
const result = {
  title: "Outcome",
  oneOf: [
    { const: "accepted", examples: ["accepted"] },
    { type: "null", examples: [null] },
  ],
  examples: ["accepted", null, true, 1.5],
} satisfies OpenRpcSchema;
const exemplified = catalog(params, result, schemas);

test("generation accepts examples on every schema node", () => {
  expect(() => generateContract(exemplified, "fixture.json")).not.toThrow();
});

test("examples next to a $ref still fail as a $ref sibling", () => {
  expect(() =>
    generateContract(
      catalog(
        { $ref: "#/components/schemas/Secret", examples: ["shadowed"] },
        { type: "boolean" },
        schemas,
      ),
      "fixture.json",
    ),
  ).toThrow("$ref cannot have siblings");
});

const failure = (examples: unknown) => () =>
  generateContract(
    catalog(
      { type: "boolean" },
      { type: "boolean" },
      { Label: { type: "string", examples } as OpenRpcSchema },
    ),
    "fixture.json",
  );

test("examples that are not an array fail, naming the location", () => {
  expect(failure("red")).toThrow(
    "#/components/schemas/Label: examples must be an array",
  );
});

test("examples items must be static JSON, as public error data is", () => {
  const cycle: Record<string, unknown> = {};
  cycle["self"] = cycle;
  for (const item of [
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    () => "x",
    new Date(0),
    [1, undefined],
    { nested: new Map() },
    cycle,
  ])
    expect(failure([item])).toThrow(
      "#/components/schemas/Label: examples[0] must be static JSON",
    );
});

test("examples hold at most 10 values", () => {
  expect(failure(Array.from({ length: 10 }, () => "v"))).not.toThrow();
  expect(failure(Array.from({ length: 11 }, () => "v"))).toThrow(
    "#/components/schemas/Label: examples exceeds 10 values",
  );
});

test("each example serializes to at most 2000 code points", () => {
  // JSON.stringify adds two quotes; each emoji is one code point but two UTF-16 units.
  expect(failure(["🔑".repeat(1998)])).not.toThrow();
  expect(failure(["ok", "a".repeat(1999)])).toThrow(
    "#/components/schemas/Label: examples[1] exceeds 2000 characters as JSON",
  );
});

test("invalid examples on a nested schema name their own path", () => {
  expect(() =>
    generateContract(
      catalog(
        {
          type: "array",
          items: {
            type: "string",
            examples: "red",
          } as unknown as OpenRpcSchema,
          maxItems: 3,
        },
        { type: "boolean" },
      ),
      "fixture.json",
    ),
  ).toThrow(
    "methods[0].params.properties.value.items: examples must be an array",
  );
});

/** Remove every schema `examples`, and nothing else, from a catalog. */
function stripped(document: ReturnType<typeof catalog>) {
  const strip = (schema: OpenRpcSchema): OpenRpcSchema => {
    const { examples: _examples, ...rest } = schema;
    return {
      ...rest,
      ...(rest.properties && {
        properties: Object.fromEntries(
          Object.entries(rest.properties).map(([k, v]) => [k, strip(v)]),
        ),
      }),
      ...(rest.items && { items: strip(rest.items) }),
      ...(rest.oneOf && { oneOf: rest.oneOf.map(strip) }),
    };
  };
  const copy = structuredClone(document);
  for (const method of copy.methods) {
    for (const param of method.params) param.schema = strip(param.schema);
    method.result.schema = strip(method.result.schema);
  }
  if (copy.components)
    copy.components.schemas = Object.fromEntries(
      Object.entries(copy.components.schemas).map(([k, v]) => [k, strip(v)]),
    );
  return copy;
}

test("examples do not change the generated contract, validators or reviewed policy", () => {
  const twin = stripped(exemplified);
  expect(JSON.stringify(twin)).not.toContain("worked-example");
  // The property named "examples" is a property, not an annotation, so it survives.
  expect(twin.methods[0]?.params[0]?.schema.properties).toHaveProperty(
    "examples",
  );
  expect(generateContract(exemplified, "fixture.json")).toEqual(
    generateContract(twin, "fixture.json"),
  );
});

test("publicDocument and selected rpc.discover omit examples but keep title and description", async () => {
  const document = exemplified as OpenRpcDocument;
  const published = publishedDocument(document);
  // A known-good literal of the published view: no schema-level examples anywhere.
  expect(published.components?.schemas).toEqual({
    Secret: { title: "Bootstrap secret", type: "string", maxLength: 64 },
  });
  expect(published.methods[0]?.params[0]?.schema).toEqual({
    description: "An invitation",
    type: "object",
    properties: {
      secret: { $ref: "#/components/schemas/Secret" },
      examples: { type: "string", maxLength: 40 },
      tags: {
        type: "array",
        items: { type: "string", maxLength: 8 },
        maxItems: 3,
      },
    },
    required: ["secret"],
    additionalProperties: false,
  });
  expect(published.methods[0]?.result.schema).toEqual({
    title: "Outcome",
    oneOf: [{ const: "accepted" }, { type: "null" }],
  });
  const web = createReviewedDispatcher({
    catalog: document,
    reviewedPolicy: {
      "sample.run": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    handlers: { "sample.run": async () => ok(null) },
    inputValidators: { "sample.run": () => true },
    outputValidators: { "sample.run": () => true },
    selection: () => ({ "sample.run": "asApp" }),
  });
  expect(web.publicDocument).toEqual(published);
  expect(
    await web.dispatch(
      { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} },
      {},
    ),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: published });
});
