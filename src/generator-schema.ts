import { isJsonValue } from "./error-metadata";
import { keywordRule, mapSchema, type OpenRpcSchema } from "./openrpc";
import { isPlainObject } from "./shapes";

type Obj = Record<string, unknown>;

/** The schema kinds each keyword type admits, and the message when it is misplaced. */
const keywordTypes: Record<
  "string" | "number" | "array" | "object",
  { kinds: readonly string[]; message: string }
> = {
  string: { kinds: ["string"], message: "string limits require string type" },
  number: {
    kinds: ["integer", "number"],
    message: "numeric bounds require integer or number type",
  },
  array: { kinds: ["array"], message: "array keywords require array type" },
  object: { kinds: ["object"], message: "object keywords require object type" },
};

/** Reject any keyword of the given type on a schema of another kind. */
function requireType(
  schema: Obj,
  kind: string,
  type: keyof typeof keywordTypes,
  where: string,
) {
  const { kinds, message } = keywordTypes[type];
  if (
    !kinds.includes(kind) &&
    Object.keys(schema).some((key) => keywordRule(key)?.type === type)
  )
    fail(where, message);
}

/** The non-null member of a declared type list, or "null" when there is none. */
function kindOf(types: readonly unknown[]): string {
  return (
    (types.find((type) => type !== "null") as string | undefined) ?? "null"
  );
}

export function fail(where: string, reason: string): never {
  throw new Error(`${where}: ${reason}`);
}
export function object(value: unknown, where: string): Obj {
  return isPlainObject(value) ? value : fail(where, "expected object");
}
export function list(value: unknown, where: string): unknown[] {
  return Array.isArray(value)
    ? (value as unknown[])
    : fail(where, "expected array");
}

function schemaKind(schema: Obj, where: string) {
  const declared =
    schema["type"] ??
    ("const" in schema
      ? schema["const"] === null
        ? "null"
        : typeof schema["const"]
      : undefined);
  const types: unknown[] = Array.isArray(declared) ? declared : [declared];
  if (
    !types.length ||
    new Set(types).size !== types.length ||
    types.some(
      (type) =>
        ![
          "object",
          "array",
          "string",
          "integer",
          "number",
          "boolean",
          "null",
        ].includes(type as string),
    )
  )
    fail(where, "unsupported type");
  if (types.length > 2 || (types.length === 2 && !types.includes("null")))
    fail(where, "only nullable unions are supported");
  return { types, kind: kindOf(types) };
}

function validateLiterals(
  schema: Obj,
  kind: string,
  types: unknown[],
  where: string,
) {
  const literal = schema["const"];
  const values = schema["enum"];
  if (types.length === 2 && ("const" in schema || values !== undefined))
    fail(
      where,
      "nullable literals are unsupported; use a nullable primitive type",
    );
  if (
    "const" in schema &&
    (!["string", "boolean", "null"].includes(kind) ||
      (literal === null ? "null" : typeof literal) !== kind)
  )
    fail(where, "const does not match type");
  if (
    values !== undefined &&
    (!Array.isArray(values) ||
      !values.length ||
      values.some(
        (item: unknown) =>
          !["string", "boolean"].includes(kind) || typeof item !== kind,
      ))
  )
    fail(where, "enum must contain matching literals");
  if ("const" in schema && values !== undefined)
    fail(where, "const and enum cannot be combined");
}

/** Ajv compiles patterns with the Unicode flag; maxLength bounds the matched input. */
function validatePattern(schema: Obj, where: string) {
  const pattern = schema["pattern"];
  try {
    if (typeof pattern !== "string") throw new TypeError();
    new RegExp(pattern, "u");
  } catch {
    fail(where, "pattern must be a valid Unicode regular expression");
  }
  if (!("maxLength" in schema)) fail(where, "pattern requires maxLength");
}

/** Optional nonnegative integer limits where the lower must not exceed the upper. */
function validateCounts(schema: Obj, min: string, max: string, where: string) {
  for (const key of [min, max])
    if (
      key in schema &&
      (typeof schema[key] !== "number" ||
        !Number.isSafeInteger(schema[key]) ||
        (schema[key] as number) < 0)
    )
      fail(where, `${key} must be nonnegative integer`);
  validateOrder(schema, min, max, where);
}

/** Reject a numeric lower limit above its upper limit. */
function validateOrder(schema: Obj, min: string, max: string, where: string) {
  const [lower, upper] = [schema[min], schema[max]];
  if (typeof lower === "number" && typeof upper === "number" && lower > upper)
    fail(where, `${min} exceeds ${max}`);
}

function validateLimits(schema: Obj, kind: string, where: string) {
  requireType(schema, kind, "string", where);
  validateCounts(schema, "minLength", "maxLength", where);
  if ("pattern" in schema) validatePattern(schema, where);
}

function validateBounds(schema: Obj, kind: string, where: string) {
  requireType(schema, kind, "number", where);
  for (const key of ["minimum", "maximum"])
    if (key in schema && !Number.isFinite(schema[key]))
      fail(where, `${key} must be a finite number`);
  validateOrder(schema, "minimum", "maximum", where);
}

/** maxItems is required so every array, like the request body, has a declared bound. */
function validateItems(schema: Obj, kind: string, where: string) {
  requireType(schema, kind, "array", where);
  if (kind !== "array") return;
  const items = schema["items"];
  if (!isPlainObject(items)) fail(where, "array requires one items schema");
  if (!("maxItems" in schema)) fail(where, "array requires maxItems");
  validateCounts(schema, "minItems", "maxItems", where);
}

function validateObject(schema: Obj, types: unknown[], where: string) {
  if (
    types.length !== 1 ||
    "const" in schema ||
    schema["enum"] !== undefined ||
    schema["additionalProperties"] !== false
  )
    fail(
      where,
      "object requires additionalProperties: false and no unions or literals",
    );
  const properties = object(schema["properties"] ?? {}, `${where}.properties`);
  const required = list(schema["required"] ?? [], `${where}.required`);
  if (
    new Set(required).size !== required.length ||
    required.some(
      (key) => typeof key !== "string" || !Object.hasOwn(properties, key),
    )
  )
    fail(where, "required must list unique declared properties");
}

/** oneOf stands alone, apart from annotations, so its type is exactly the union of its members. */
function validateUnion(schema: Obj, where: string) {
  if (
    Object.keys(schema).some((key) => {
      const rule = keywordRule(key);
      return key !== "oneOf" && !rule?.annotation && !rule?.examples;
    })
  )
    fail(where, "oneOf cannot have siblings");
  const members = list(schema["oneOf"], where);
  if (members.length < 2) fail(where, "oneOf requires at least two members");
}

/** Examples are a bounded list of static JSON values, checked like public error `data`. */
function validateExamples(
  value: unknown,
  limits: { count: number; serialized: number },
  where: string,
) {
  if (!Array.isArray(value)) fail(where, "examples must be an array");
  if (value.length > limits.count)
    fail(where, `examples exceeds ${limits.count} values`);
  Array.from(value).forEach((item, index) => {
    if (!isJsonValue(item))
      fail(where, `examples[${index}] must be static JSON`);
    if (Array.from(JSON.stringify(item)).length > limits.serialized)
      fail(
        where,
        `examples[${index}] exceeds ${limits.serialized} characters as JSON`,
      );
  });
}

/** Annotations are strings bounded in code points, as `maxLength` counts them. */
function validateAnnotations(schema: Obj, where: string) {
  for (const [key, value] of Object.entries(schema)) {
    const examples = keywordRule(key)?.examples;
    if (examples) validateExamples(value, examples, where);
    const limit = keywordRule(key)?.annotation;
    if (limit === undefined) continue;
    if (typeof value !== "string") fail(where, `${key} must be a string`);
    if (Array.from(value).length > limit)
      fail(where, `${key} exceeds ${limit} characters`);
  }
}

/** Normalized schemas feed Ajv, which embeds them, so annotations are dropped there. */
function withoutAnnotations(schema: OpenRpcSchema): OpenRpcSchema {
  const {
    title: _title,
    description: _description,
    examples: _examples,
    ...rest
  } = schema;
  return rest;
}

/** Validate and normalize a schema, without annotations, and without emitting TypeScript. */
export function validateSchema(
  value: unknown,
  where: string,
  refs: Map<string, Obj>,
  stack: string[] = [],
): OpenRpcSchema {
  const schema = object(value, where);
  for (const key of Object.keys(schema))
    if (!keywordRule(key)) fail(where, `unsupported keyword ${key}`);
  validateAnnotations(schema, where);
  if ("$ref" in schema) {
    const ref = schema["$ref"];
    if (Object.keys(schema).length !== 1)
      fail(where, "$ref cannot have siblings");
    if (typeof ref !== "string" || !refs.has(ref))
      fail(where, `unresolved or external reference ${String(ref)}`);
    if (stack.includes(ref)) fail(where, `circular reference ${ref}`);
    return validateSchema(refs.get(ref), ref, refs, [...stack, ref]);
  }
  const visit = (child: unknown, path: string) =>
    validateSchema(child, `${where}${path}`, refs, stack);
  if ("oneOf" in schema) {
    validateUnion(schema, where);
    return withoutAnnotations(mapSchema(schema, visit));
  }
  const { kind, types } = schemaKind(schema, where);
  validateLiterals(schema, kind, types, where);
  validateLimits(schema, kind, where);
  validateBounds(schema, kind, where);
  validateItems(schema, kind, where);
  requireType(schema, kind, "object", where);
  if (kind === "object") validateObject(schema, types, where);
  const normalized = withoutAnnotations(mapSchema(schema, visit));
  if (kind === "object" && !("properties" in schema))
    normalized.properties = {};
  if (schema["type"] === undefined) normalized.type = kind;
  return normalized;
}

/** Emit TypeScript from a previously validated, normalized schema. */
export function emitSchemaType(schema: OpenRpcSchema): string {
  if (schema.oneOf) return schema.oneOf.map(emitSchemaType).join(" | ");
  if (schema.type === "object") {
    const properties = schema.properties ?? {};
    return Object.keys(properties).length === 0
      ? "Record<string, never>"
      : `{ ${Object.entries(properties)
          .map(
            ([key, item]) =>
              `${JSON.stringify(key)}${schema.required?.includes(key) ? "" : "?"}: ${emitSchemaType(item)}`,
          )
          .join("; ")} }`;
  }
  const kind = Array.isArray(schema.type) ? kindOf(schema.type) : schema.type;
  let ts =
    kind === "array" && schema.items
      ? `Array<${emitSchemaType(schema.items)}>`
      : "const" in schema
        ? JSON.stringify(schema.const)
        : Array.isArray(schema.enum)
          ? schema.enum.map((item) => JSON.stringify(item)).join(" | ")
          : kind === "integer"
            ? "number"
            : (kind as string);
  if (Array.isArray(schema.type) && schema.type.length === 2) ts += " | null";
  return ts;
}
