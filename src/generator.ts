import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { parseCatalog } from "./catalog";
import {
  emitSchemaType,
  fail,
  list,
  object,
  validateSchema,
} from "./generator-schema";
import {
  contractTemplate,
  declarationsTemplate,
  policyTemplate,
  validatorsTemplate,
} from "./generator-templates";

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
  return {
    contract: contractTemplate(source, entries),
    validators: validatorsTemplate(
      source,
      code,
      methods.map(({ name }) => name),
    ),
    declarations: declarationsTemplate(source),
    policy: policyTemplate(source, Object.fromEntries(reviewed)),
  };
}
