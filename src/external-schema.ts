import { emitSchemaType } from "./generator-schema";
import { keywordRule, mapSchema, type OpenRpcSchema } from "./openrpc";
import { fail, isPlainObject, object } from "./shapes";
import { buildValidatorModule } from "./validator-module";

const draft07 = "http://json-schema.org/draft-07/schema";
const metadata = new Set([
  "$schema",
  "$id",
  "$comment",
  "definitions",
  "default",
  "readOnly",
  "writeOnly",
]);
// Ajv enforces these constraints; they don't change the structural type.
const runtimeConstraints = new Set([
  "uniqueItems",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minProperties",
  "maxProperties",
]);

function localTarget(
  root: Record<string, unknown>,
  ref: unknown,
  where: string,
) {
  if (typeof ref !== "string") fail(where, "expected string $ref");
  const [document, fragment = ""] = ref.split("#", 2);
  const id = root["$id"];
  if (document && (typeof id !== "string" || document !== id.split("#", 1)[0]))
    fail(where, `external $ref ${ref}`);
  if (!fragment) return root;
  const pointer = decodeURIComponent(fragment);
  if (!pointer.startsWith("/"))
    fail(where, `unsupported $ref ${ref}: expected a JSON Pointer`);
  let value: unknown = root;
  for (const token of pointer.slice(1).split("/")) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.hasOwn(value, key)
    )
      fail(where, `unresolved $ref ${ref}`);
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Project an external schema for the shared type emitter without changing the Ajv input. */
function externalType(root: Record<string, unknown>, path: string) {
  const ancestors = new Set<object>();
  function project(value: unknown, where: string): OpenRpcSchema {
    const schema = object(value, where);
    if (ancestors.has(schema))
      fail(where, "circular $ref cannot be emitted as a type");
    ancestors.add(schema);
    checkTypeKeywords(schema, where);
    const visit = (child: unknown, suffix: string) =>
      project(child, `${where}${suffix}`);
    // Check definitions even when not referenced by the root validator.
    for (const [name, child] of Object.entries(
      object(schema["definitions"] ?? {}, where),
    ))
      visit(child, `.definitions.${name}`);
    const projected =
      "$ref" in schema
        ? visit(localTarget(root, schema["$ref"], where), ".$ref")
        : mapSchema(schema, visit);
    ancestors.delete(schema);
    return projected;
  }
  return emitSchemaType(project(root, path));
}

function checkTypeKeywords(schema: Record<string, unknown>, where: string) {
  for (const key of Object.keys(schema)) {
    if (!keywordRule(key) && !metadata.has(key) && !runtimeConstraints.has(key))
      fail(where, `unsupported keyword ${key}`);
  }
  if (
    schema["$schema"] !== undefined &&
    schema["$schema"] !== draft07 &&
    schema["$schema"] !== `${draft07}#`
  )
    fail(where, "unsupported $schema: expected draft-07");
  checkTypeShape(schema, where);
}

function checkTypeShape(schema: Record<string, unknown>, where: string) {
  const structuralKeys = Object.keys(schema).filter(
    (key) =>
      !metadata.has(key) && !keywordRule(key)?.annotation && key !== "examples",
  );
  for (const key of ["$ref", "oneOf"]) {
    if (key in schema && structuralKeys.length > 1)
      fail(where, `unsupported siblings of ${key}`);
  }
  if (Array.isArray(schema["items"]))
    fail(where, "unsupported keyword items: tuples cannot be emitted");
  if (isPlainObject(schema["additionalProperties"]))
    fail(
      where,
      "unsupported keyword additionalProperties: schema-valued constraints cannot be emitted",
    );
  if (
    Array.isArray(schema["type"]) &&
    (schema["type"].length !== 2 || !schema["type"].includes("null"))
  )
    fail(
      where,
      "unsupported keyword type: only nullable unions can be emitted",
    );
  if (
    schema["type"] === undefined &&
    ["properties", "required", "additionalProperties", "items"].some(
      (key) => key in schema,
    )
  )
    fail(where, "missing keyword type for object or array schema");
  for (const key of ["const", "enum"] as const) {
    if (!(key in schema)) continue;
    const values = key === "const" ? [schema[key]] : schema[key];
    if (
      !Array.isArray(values) ||
      values.some((item) => item !== null && typeof item === "object")
    )
      fail(where, `unsupported keyword ${key}: expected scalar literals`);
  }
}

export function generateExternalSchema(
  value: unknown,
  path: string,
  name: string,
) {
  const schema = object(value, path);
  const type = externalType(schema, path);
  const validator = `validate${name}`;
  const { code, declarations } = buildValidatorModule(
    [
      {
        name: validator,
        key: typeof schema["$id"] === "string" ? schema["$id"] : "",
        schema,
      },
    ],
    [{ name: validator, type: `(value: unknown) => value is ${name}` }],
  );
  return {
    code,
    declarations: `export type ${name} = ${type};\n${declarations}`,
  };
}
