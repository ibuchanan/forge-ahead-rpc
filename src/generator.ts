import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { parseCatalog } from "./catalog";
import { emitSchemaType, validateSchema } from "./generator-schema";
import { fail, list, object } from "./shapes";

type Obj = Record<string, unknown>;
const identifier = /^[A-Za-z_$][\w$]*$/;

function compileValidators(ajv: Ajv, exports: Record<string, string>): string {
  // Ajv emits a CommonJS helper for UTF-16 code-point length even with esm: true.
  const code = standaloneCode(ajv, exports)
    .replaceAll(
      'require("ajv/dist/runtime/ucs2length").default',
      "(str => Array.from(str).length)",
    )
    .replace(/\bexport const ((?:input|output)\d+) =/g, "const $1 =");
  if (code.includes("require("))
    fail("validators", "unsupported Ajv runtime helper in ESM output");
  return code;
}

function schemaReferences(doc: Obj): Map<string, Obj> {
  const components =
    doc["components"] === undefined
      ? {}
      : object(doc["components"], "components");
  const schemas =
    components["schemas"] === undefined
      ? {}
      : object(components["schemas"], "components.schemas");
  const refs = new Map<string, Obj>();
  for (const [key, value] of Object.entries(schemas)) {
    if (!identifier.test(key))
      fail(`components.schemas.${key}`, "invalid schema name");
    refs.set(
      `#/components/schemas/${key}`,
      object(value, `components.schemas.${key}`),
    );
  }
  for (const [ref, schema] of refs) validateSchema(schema, ref, refs);
  return refs;
}

function methodParams(method: Obj, where: string): Obj {
  if (method["paramStructure"] !== "by-name")
    fail(where, "by-name params required");
  const params = list(method["params"], `${where}.params`);
  const properties: Obj = {};
  const required: string[] = [];
  for (const item of params) {
    const param = object(item, `${where}.params`);
    const key = param["name"];
    if (
      typeof key !== "string" ||
      !identifier.test(key) ||
      ["__proto__", "constructor", "prototype"].includes(key) ||
      Object.hasOwn(properties, key)
    )
      fail(where, `invalid or duplicate parameter name ${String(key)}`);
    if (
      param["required"] !== undefined &&
      typeof param["required"] !== "boolean"
    )
      fail(where, `invalid required flag for ${key}`);
    properties[key] = param["schema"];
    if (param["required"]) required.push(key);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

/** Validate a parsed method's params and result schemas against the shared references. */
function methodSchemas(
  method: Obj,
  where: string,
  refs: Map<string, Obj>,
): { input: Obj; output: Obj } {
  const input = validateSchema(
    methodParams(method, where),
    `${where}.params`,
    refs,
  );
  const output = validateSchema(
    object(method["result"], `${where}.result`)["schema"],
    `${where}.result.schema`,
    refs,
  );
  return { input, output };
}

/** Generate reviewable artifacts from the bounded OpenRPC 1.3.2 / JSON Schema draft-07 profile. */
export function generateContract(document: unknown, source: string) {
  const doc = object(document, "OpenRPC document");
  if (doc["openrpc"] !== "1.3.2") fail("openrpc", "expected 1.3.2");
  const { methods, reviewed } = parseCatalog(doc);
  if (!methods.length) fail("methods", "expected nonempty array");
  const refs = schemaReferences(doc);
  const ajv = new Ajv({
    code: { source: true, esm: true },
    strict: true,
    ownProperties: true,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  });
  const entries: string[] = [];
  const exports: Record<string, string> = {};
  methods.forEach(({ name, method }, index) => {
    const { input, output } = methodSchemas(method, `methods[${index}]`, refs);
    ajv.addSchema(input, `rpc-input-${index}`);
    ajv.addSchema(output, `rpc-output-${index}`);
    exports[`input${index}`] = `rpc-input-${index}`;
    exports[`output${index}`] = `rpc-output-${index}`;
    entries.push(
      `${JSON.stringify(name)}: { params: ${emitSchemaType(input)}; result: ${emitSchemaType(output)} };`,
    );
  });
  const code = compileValidators(ajv, exports);
  const names = methods.map(({ name }) => name);
  const validators = (kind: string) =>
    names.map((key, i) => `${JSON.stringify(key)}: ${kind}${i}`).join(", ");
  const heading = `// Generated from ${source}; do not edit.\n`;
  return {
    "contract.ts": `${heading}import type { Result } from "@forge-ahead/errors";\n\nexport interface Commands {\n${entries.map((entry) => `  ${entry}`).join("\n")}\n}\nexport type HandlerMap<Context, Failure> = {\n  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;\n};\nexport type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => Promise<Commands[M]["result"]>;\n`,
    "validators.js": `${heading}${code}\nexport const inputValidators = { ${validators("input")} };\nexport const outputValidators = { ${validators("output")} };\n`,
    "validators.d.ts": `${heading}import type { Commands } from "./contract";\ntype Validate<T> = (value: unknown) => value is T;\nexport const inputValidators: { [M in keyof Commands]: Validate<Commands[M]["params"]> };\nexport const outputValidators: { [M in keyof Commands]: Validate<Commands[M]["result"]> };\n`,
    "web-policy.ts": `${heading}export const webPolicy = ${JSON.stringify(Object.fromEntries(reviewed), null, 2)} as const;\n`,
  };
}

/**
 * Generate the artifacts for the catalog at `spec` into `out`, or, in `check`
 * mode, fail without writing when any artifact is missing or differs.
 */
export function generateContractFiles(options: {
  mode: string | undefined;
  spec: string;
  out: string;
}) {
  const { mode, spec, out } = options;
  if (mode !== "generate" && mode !== "check")
    throw new Error(`Expected mode "generate" or "check", got ${mode}`);
  const files = generateContract(
    JSON.parse(readFileSync(spec, "utf8")),
    basename(spec),
  );
  if (mode === "generate") mkdirSync(out, { recursive: true });
  const drift: string[] = [];
  for (const [file, content] of Object.entries(files)) {
    const path = join(out, file);
    if (mode === "generate") writeFileSync(path, content);
    else if (!existsSync(path)) drift.push(`${path} is missing`);
    else if (readFileSync(path, "utf8") !== content)
      drift.push(`${path} differs`);
  }
  if (drift.length)
    throw new Error(
      `Generated artifact drift: ${drift.join(", ")}; run generate`,
    );
}
