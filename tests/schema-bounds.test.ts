import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import { createDispatcher, RpcConfigurationError } from "../src/index";
import type { OpenRpcSchema } from "./contract-types";

type Validators = Record<string, (value: unknown) => boolean>;

const catalog = (params: OpenRpcSchema, result: OpenRpcSchema) => ({
  openrpc: "1.3.2",
  info: { title: "Bounds", version: "1" },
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

test("a bounded integer emits a number type and validators enforce its bounds", () => {
  const artifacts = generateContract(
    catalog({ type: "integer", minimum: 1, maximum: 10 }, { type: "boolean" }),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain(
    '"sample.run": { params: { "value": number }; result: boolean };',
  );
  const input = load(artifacts["validators.js"]).inputValidators["sample.run"];
  expect([1, 10, 5].map((value) => input?.({ value }))).toEqual([
    true,
    true,
    true,
  ]);
  expect([0, 11, 1.5, "1"].map((value) => input?.({ value }))).toEqual([
    false,
    false,
    false,
    false,
  ]);
});

test("a nullable number keeps fractional values within its bounds", () => {
  const artifacts = generateContract(
    catalog({ type: "boolean" }, { type: ["number", "null"], maximum: 0.5 }),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain("result: number | null };");
  const output = load(artifacts["validators.js"]).outputValidators[
    "sample.run"
  ];
  expect([0.25, -3, null, 0.75].map((value) => output?.(value))).toEqual([
    true,
    true,
    true,
    false,
  ]);
});

test.each([
  [
    "a non-finite bound",
    { type: "integer", maximum: Number.POSITIVE_INFINITY },
    "maximum must be a finite number",
  ],
  [
    "a non-numeric bound",
    { type: "number", minimum: "1" },
    "minimum must be a finite number",
  ],
  [
    "minimum above maximum",
    { type: "integer", minimum: 2, maximum: 1 },
    "minimum exceeds maximum",
  ],
  [
    "bounds on a string",
    { type: "string", minimum: 1 },
    "numeric bounds require integer or number type",
  ],
  [
    "a numeric literal",
    { type: "integer", const: 1 },
    "const does not match type",
  ],
])("rejects %s", (_label, schema, message) => {
  expect(() =>
    generateContract(
      catalog(schema as OpenRpcSchema, { type: "boolean" }),
      "fixture.json",
    ),
  ).toThrow(`methods[0].params.properties.value: ${message}`);
});

test("generated validators preserve literals that resemble exports", () => {
  const literal = "export const example =";
  const artifacts = generateContract(
    catalog({ type: "string", const: literal }, { type: "boolean" }),
    "fixture.json",
  );
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "--eval",
      `${artifacts["validators.js"]}
const validate = inputValidators["sample.run"];
console.log(JSON.stringify([validate({ value: ${JSON.stringify(literal)} }), validate({ value: "const example =" })]));`,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([true, false]);
});

test("generation reports an unsupported Ajv runtime helper as invalid configuration", () => {
  // Ajv uses its deep-equality helper for enums with 200 or more values.
  const values = Array.from({ length: 200 }, (_, index) => `value-${index}`);
  assert.throws(
    () =>
      generateContract(
        catalog({ type: "string", enum: values }, { type: "boolean" }),
        "fixture.json",
      ),
    (error) => {
      assert.ok(error instanceof RpcConfigurationError);
      assert.equal(error.kind, "config-invalid");
      assert.match(
        error.message,
        /unsupported Ajv runtime helper.*ajv\/dist\/runtime\/equal/,
      );
      return true;
    },
  );
});

test("a bounded string pattern is enforced by the generated validators", () => {
  const artifacts = generateContract(
    catalog(
      { type: "string", pattern: "^[A-Z]+-\\d+$", maxLength: 16 },
      { type: "boolean" },
    ),
    "fixture.json",
  );
  expect(artifacts["contract.ts"]).toContain('params: { "value": string }');
  expect(artifacts["validators.js"]).not.toContain("require(");
  const input = load(artifacts["validators.js"]).inputValidators["sample.run"];
  expect(
    ["WD-12", "wd-12", "WD-", "ABCDEFGHIJKLMN-12"].map((value) =>
      input?.({ value }),
    ),
  ).toEqual([true, false, false, false]);
});

test.each([
  [
    "a pattern without maxLength",
    { type: "string", pattern: "^a+$" },
    "pattern requires maxLength",
  ],
  [
    "a pattern that does not compile",
    { type: "string", pattern: "(", maxLength: 4 },
    "pattern must be a valid Unicode regular expression",
  ],
  [
    "a pattern valid only without the Unicode flag",
    { type: "string", pattern: "\\a", maxLength: 4 },
    "pattern must be a valid Unicode regular expression",
  ],
  [
    "a non-string pattern",
    { type: "string", pattern: 1, maxLength: 4 },
    "pattern must be a valid Unicode regular expression",
  ],
  [
    "a pattern on a boolean",
    { type: "boolean", pattern: "^t", maxLength: 4 },
    "string limits require string type",
  ],
])("rejects %s", (_label, schema, message) => {
  expect(() =>
    generateContract(
      catalog(schema as OpenRpcSchema, { type: "boolean" }),
      "fixture.json",
    ),
  ).toThrow(`methods[0].params.properties.value: ${message}`);
});

test("out-of-bounds input fails as invalid-params and out-of-bounds output as internal-error", async () => {
  const { inputValidators, outputValidators } = load(
    generateContract(
      catalog(
        { type: "string", pattern: "^\\d+$", maxLength: 4 },
        { type: "integer", minimum: 0, maximum: 99 },
      ),
      "fixture.json",
    )["validators.js"],
  );
  const dispatch = createDispatcher({
    handlers: {
      "sample.run": async ({ value }: { value: string }) => ok(Number(value)),
    },
    inputValidators,
    outputValidators,
  });
  const call = async (value: string) =>
    (await dispatch(
      { jsonrpc: "2.0", method: "sample.run", params: { value }, id: 1 },
      {},
    )) as { result?: unknown; error?: { code: number } };
  expect((await call("42")).result).toBe(42);
  expect((await call("4x")).error?.code).toBe(-32602);
  expect((await call("12345")).error?.code).toBe(-32602);
  expect((await call("100")).error?.code).toBe(-32603);
});
