import Ajv, { type AnySchema } from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { configInvalid } from "./configuration-error";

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
  const expectedExports = new Set(schemas.map(({ name }) => name));
  // Ajv exports every selected validator, including those needed only by our
  // tables. Keep lines: true so the rewrite matches only line-start exports.
  // Ajv also emits a CommonJS code-point helper even with esm: true.
  const code = standaloneCode(
    ajv,
    Object.fromEntries(schemas.map(({ name, key }) => [name, key])),
  )
    .replaceAll(
      'require("ajv/dist/runtime/ucs2length").default',
      "(str => Array.from(str).length)",
    )
    .replace(/^export const ([\w$]+) =/gm, (statement, name: string) => {
      if (!expectedExports.delete(name))
        throw configInvalid(
          `validators: unexpected Ajv standalone export: ${name}`,
        );
      return directExports.has(name) ? statement : `const ${name} =`;
    })
    // Remove Ajv's formatting newlines to preserve the existing artifact bytes.
    .replaceAll("\n", "");
  if (expectedExports.size)
    throw configInvalid(
      `validators: missing Ajv standalone exports: ${[...expectedExports].join(", ")}`,
    );
  // Prefer the first named helper, but also reject non-literal require calls.
  let helper: string | undefined;
  for (const [prefix, name] of code.matchAll(
    /require\((?:["']([^"']+)["']\))?/g,
  )) {
    helper = name ?? prefix;
    if (name !== undefined) break;
  }
  if (helper !== undefined)
    throw configInvalid(
      `validators: unsupported Ajv runtime helper in ESM output: ${helper}`,
    );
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
