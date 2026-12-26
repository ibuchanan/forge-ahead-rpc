import Ajv, { type AnySchema } from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { fail } from "./shapes";

/** Compile named schemas and emit the module's public bindings and types. */
export function buildValidatorModule(
  schemas: readonly { name: string; key: string; schema: AnySchema }[],
  bindings: readonly { name: string; type: string; value?: string }[],
) {
  const ajv = new Ajv({
    code: { source: true, esm: true, lines: true },
    strict: true,
    ownProperties: true,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  });
  for (const { key, schema } of schemas) ajv.addSchema(schema, key);
  const directExports = new Set(
    bindings.filter(({ value }) => value === undefined).map(({ name }) => name),
  );
  // Ajv emits a CommonJS helper for UTF-16 code-point length even with esm: true.
  const code = standaloneCode(
    ajv,
    Object.fromEntries(schemas.map(({ name, key }) => [name, key])),
  )
    .replaceAll(
      'require("ajv/dist/runtime/ucs2length").default',
      "(str => Array.from(str).length)",
    )
    .replace(/^export const ([\w$]+) =/gm, (statement, name: string) =>
      directExports.has(name) ? statement : `const ${name} =`,
    )
    // Remove Ajv's formatting newlines to preserve the existing artifact bytes.
    .replaceAll("\n", "");
  if (code.includes("require(")) {
    const helper = /require\(["']([^"']+)["']\)/.exec(code)?.[1];
    fail(
      "validators",
      `unsupported Ajv runtime helper in ESM output: ${helper ?? "require("}`,
    );
  }
  return {
    code: `${code}\n${bindings
      .filter(({ value }) => value !== undefined)
      .map(({ name, value }) => `export const ${name} = ${value};\n`)
      .join("")}`,
    declarations: bindings
      .map(({ name, type }) => `export const ${name}: ${type};\n`)
      .join(""),
  };
}
