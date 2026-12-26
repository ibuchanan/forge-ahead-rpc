import { expect, test } from "bun:test";
// fallow-ignore-next-line boundary-violation -- Exercises the schema type emitter interface.
import { emitSchemaType } from "../src/internal/generator-schema";
// fallow-ignore-next-line boundary-violation -- Exercises the schema profile interface.
import { catalogSchemas } from "../src/internal/schema-profile";

const validateSchema = catalogSchemas({});

test("validation resolves references and normalizes nested schemas independently of emission", () => {
  const schema = catalogSchemas({ Label: { const: "ready" } })(
    {
      type: "object",
      properties: { label: { $ref: "#/components/schemas/Label" } },
      required: ["label"],
      additionalProperties: false,
    },
    "result",
  );
  expect(schema).toEqual({
    type: "object",
    properties: { label: { const: "ready", type: "string" } },
    required: ["label"],
    additionalProperties: false,
  });
  expect(emitSchemaType(schema)).toBe('{ "label": "ready" }');
});

test("TypeScript emission accepts a normalized schema independently of validation", () => {
  expect(
    emitSchemaType({
      type: "object",
      properties: {
        note: { type: ["string", "null"] },
        state: { type: "string", enum: ["new", "done"] },
      },
      required: ["state"],
      additionalProperties: false,
    }),
  ).toBe('{ "note"?: string | null; "state": "new" | "done" }');
});

test("validation rejects invalid schemas before TypeScript emission", () => {
  expect(() =>
    validateSchema({ type: "string", minLength: -1 }, "result"),
  ).toThrow("result: minLength must be nonnegative integer");
  expect(() =>
    validateSchema({ type: "string", minLength: 3, maxLength: 2 }, "result"),
  ).toThrow("result: minLength exceeds maxLength");
});

test("a property named __proto__ is kept as an ordinary property", () => {
  // JSON.parse yields an own "__proto__" key, as an OpenRPC document read from disk would.
  const input = JSON.parse(
    '{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"],"additionalProperties":false}',
  );
  const schema = validateSchema(input, "result");
  expect(Object.keys(schema.properties ?? {})).toEqual(["__proto__"]);
  expect(emitSchemaType(schema)).toBe('{ "__proto__": string }');
});

test("each type-scoped keyword on another type is rejected with its group's message", () => {
  const misplaced: [string, unknown, string][] = [
    ["minLength", 1, "string limits require string type"],
    ["maxLength", 1, "string limits require string type"],
    ["pattern", "^a$", "string limits require string type"],
    ["minimum", 1, "numeric bounds require integer or number type"],
    ["maximum", 1, "numeric bounds require integer or number type"],
    ["items", { type: "string" }, "array keywords require array type"],
    ["minItems", 1, "array keywords require array type"],
    ["maxItems", 1, "array keywords require array type"],
    ["properties", {}, "object keywords require object type"],
    ["required", [], "object keywords require object type"],
    ["additionalProperties", false, "object keywords require object type"],
  ];
  for (const [keyword, value, message] of misplaced)
    expect(() =>
      validateSchema({ type: "boolean", [keyword]: value }, "result"),
    ).toThrow(`result: ${message}`);
});
