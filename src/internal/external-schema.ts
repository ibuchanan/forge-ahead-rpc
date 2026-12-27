import { fail, object } from "./catalog-validation";
import { emitSchemaType } from "./generator-schema";
import {
  isNullable,
  keywordRule,
  mapSchema,
  type SchemaRecord,
  scalarKind,
} from "./schema-keywords";
import { inlineReferences, walkSchemas } from "./schema-walk";
import { isPlainObject } from "./shapes";
import { buildValidatorModule } from "./validator-module";

const draft07 = "http://json-schema.org/draft-07/schema";

function checkExternalKeywords(schema: SchemaRecord, where: string) {
  for (const key of Object.keys(schema))
    if (!keywordRule(key)) fail(where, `unsupported keyword ${key}`);
}

function checkExternalSiblings(schema: SchemaRecord, where: string) {
  const keyword = "$ref" in schema ? "$ref" : "oneOf";
  if (!(keyword in schema)) return;
  for (const key of Object.keys(schema)) {
    if (key === keyword) continue;
    const rule = keywordRule(key);
    if (rule?.annotation || rule?.examples || rule?.external === "metadata")
      continue;
    fail(where, `unsupported siblings of ${keyword}`);
  }
}

/** External schemas retain their wider strict-Ajv contract. Only check what can be emitted here. */
function checkExternalShape(schema: SchemaRecord, where: string) {
  if (Array.isArray(schema["items"]))
    fail(where, "unsupported keyword items: tuples cannot be emitted");
  if (isPlainObject(schema["additionalProperties"]))
    fail(
      where,
      "unsupported keyword additionalProperties: schema-valued constraints cannot be emitted",
    );
  const types = schema["type"];
  if (Array.isArray(types) && (types.length !== 2 || !isNullable(types)))
    fail(
      where,
      "unsupported keyword type: only nullable unions can be emitted",
    );
  if (
    types === undefined &&
    ["properties", "required", "additionalProperties", "items"].some(
      (key) => key in schema,
    )
  )
    fail(where, "missing keyword type for object or array schema");
  for (const key of ["const", "enum"] as const) {
    if (!(key in schema)) continue;
    const values = key === "const" ? [schema[key]] : schema[key];
    if (!Array.isArray(values) || values.some((item) => !scalarKind(item)))
      fail(where, `unsupported keyword ${key}: expected scalar literals`);
  }
}

function localTarget(root: SchemaRecord, ref: unknown, where: string) {
  if (typeof ref !== "string") fail(where, "expected string $ref");
  const [document, fragment = ""] = ref.split("#", 2);
  const id = root["$id"];
  if (document && (typeof id !== "string" || document !== id.split("#", 1)[0]))
    fail(where, `external $ref ${ref}`);
  if (!fragment) return root;
  let pointer: string;
  try {
    pointer = decodeURIComponent(fragment);
  } catch {
    fail(where, `invalid JSON Pointer ${ref}`);
  }
  if (!pointer.startsWith("/"))
    fail(where, `unsupported $ref ${ref}: expected a JSON Pointer`);
  let value: unknown = root;
  for (const token of pointer.slice(1).split("/")) {
    if (/~(?![01])/.test(token)) fail(where, `invalid JSON Pointer ${ref}`);
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      value === null ||
      typeof value !== "object" ||
      !Object.hasOwn(value, key)
    )
      fail(where, `unresolved $ref ${ref}`);
    value = (value as SchemaRecord)[key];
  }
  return value;
}

function externalSchemaType(root: SchemaRecord, path: string) {
  const inlineReference = inlineReferences((ref, where) => ({
    value: localTarget(root, ref, where),
    where: `${where}.$ref`,
  }));
  return walkSchemas((schema, where, walk) => {
    checkExternalKeywords(schema, where);
    if (
      schema["$schema"] !== undefined &&
      schema["$schema"] !== draft07 &&
      schema["$schema"] !== `${draft07}#`
    )
      fail(where, "unsupported $schema: expected draft-07");
    checkExternalSiblings(schema, where);
    for (const [name, definition] of Object.entries(
      object(schema["definitions"] ?? {}, where),
    ))
      walk(definition, `${where}.definitions.${name}`);
    if ("$ref" in schema)
      return inlineReference(schema["$ref"] as string, where, walk);
    checkExternalShape(schema, where);
    return mapSchema(schema, (child, suffix) =>
      walk(child, `${where}${suffix}`),
    );
  })(root, path);
}

export function generateExternalSchema(
  value: unknown,
  path: string,
  name: string,
) {
  const schema = object(value, path);
  const type = emitSchemaType(externalSchemaType(schema, path));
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
