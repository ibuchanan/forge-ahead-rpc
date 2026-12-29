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
  info: { title: "Annotations", version: "1" },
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

const note = (title: string) => ({
  title,
  description: `${title}, described for agents`,
});

/** Annotations on a component, a param, nested properties, items and a oneOf and its members. */
const schemas = {
  Secret: {
    ...note("Bootstrap secret"),
    type: "string",
    maxLength: 64,
  },
} satisfies Record<string, OpenRpcSchema>;
const params = {
  ...note("Invitation"),
  type: "object",
  properties: {
    secret: { $ref: "#/components/schemas/Secret" },
    // A property may be named like an annotation; it is still a property.
    description: { type: "string", maxLength: 40 },
    tags: {
      ...note("Tags"),
      type: "array",
      items: { ...note("Tag"), type: "string", maxLength: 8 },
      maxItems: 3,
    },
  },
  required: ["secret"],
  additionalProperties: false,
} satisfies OpenRpcSchema;
const result = {
  ...note("Outcome"),
  oneOf: [
    { ...note("Accepted"), const: "accepted" },
    { ...note("Missing"), type: "null" },
  ],
} satisfies OpenRpcSchema;
const annotated = catalog(params, result, schemas);

test("generation accepts title and description on every schema node", () => {
  expect(() => generateContract(annotated, "fixture.json")).not.toThrow();
});

test("an annotation next to a $ref still fails as a $ref sibling", () => {
  for (const keyword of ["title", "description"])
    expect(() =>
      generateContract(
        catalog(
          { $ref: "#/components/schemas/Secret", [keyword]: "Shadowed" },
          { type: "boolean" },
          schemas,
        ),
        "fixture.json",
      ),
    ).toThrow("$ref cannot have siblings");
});

test("an annotation that is not a string fails, naming the location and keyword", () => {
  for (const keyword of ["title", "description"])
    expect(() =>
      generateContract(
        catalog({ type: "boolean" }, { type: "boolean", [keyword]: 7 }),
        "fixture.json",
      ),
    ).toThrow(`methods[0].result.schema: ${keyword} must be a string`);
});

test("annotation limits count code points: 200 for title, 2000 for description", () => {
  // Each emoji is one code point but two UTF-16 units, so length would double-count it.
  const within = (limit: number) => "🔑".repeat(limit);
  const over = (limit: number) => "a".repeat(limit + 1);
  for (const [keyword, limit] of [
    ["title", 200],
    ["description", 2000],
  ] as const) {
    expect(() =>
      generateContract(
        catalog(
          { type: "boolean" },
          { type: "boolean" },
          {
            Label: { type: "string", [keyword]: within(limit) },
          },
        ),
        "fixture.json",
      ),
    ).not.toThrow();
    expect(() =>
      generateContract(
        catalog(
          { type: "boolean" },
          { type: "boolean" },
          {
            Label: { type: "string", [keyword]: over(limit) },
          },
        ),
        "fixture.json",
      ),
    ).toThrow(
      `#/components/schemas/Label: ${keyword} exceeds ${limit} characters`,
    );
  }
});

test("an invalid annotation on a nested schema names its own path", () => {
  expect(() =>
    generateContract(
      catalog(
        {
          type: "object",
          properties: {
            tag: { type: "string", title: false } as unknown as OpenRpcSchema,
          },
          additionalProperties: false,
        },
        { type: "boolean" },
      ),
      "fixture.json",
    ),
  ).toThrow(
    "methods[0].params.properties.value.properties.tag: title must be a string",
  );
});

/** Remove every schema annotation, and nothing else, from a catalog. */
function stripped(document: ReturnType<typeof catalog>) {
  const strip = (schema: OpenRpcSchema): OpenRpcSchema => {
    const { title: _t, description: _d, ...rest } = schema;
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

test("annotations do not change the generated contract, validators or reviewed policy", () => {
  const twin = stripped(annotated);
  expect(JSON.stringify(twin)).not.toContain("described for agents");
  expect(generateContract(annotated, "fixture.json")).toEqual(
    generateContract(twin, "fixture.json"),
  );
});

test("publicDocument and selected rpc.discover keep annotations, including on referenced components", async () => {
  const document = annotated as OpenRpcDocument;
  const published = publishedDocument(document);
  expect(published.components?.schemas).toEqual(schemas);
  expect(published.methods[0]?.params[0]?.schema).toEqual(params);
  expect(published.methods[0]?.result.schema).toEqual(result);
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
