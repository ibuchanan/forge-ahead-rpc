import type { OpenRpcSchema } from "./openrpc";
import {
  boundedString,
  fail,
  isJsonValue,
  isPlainObject,
  list,
  object,
} from "./shapes";

type Obj = Record<string, unknown>;
type KeywordRule = {
  type?: "string" | "number" | "array" | "object";
  nesting?: "schema" | "map" | "list";
  annotation?: number;
  examples?: { count: number; serialized: number };
  external?: "metadata" | "constraint";
};

export const annotationLimits = { title: 200, description: 2000 } as const;
const exampleLimits = { count: 10, serialized: 2000 } as const;
const schemaKeywordTable: Record<string, KeywordRule> = {
  $ref: {},
  type: {},
  properties: { type: "object", nesting: "map" },
  required: { type: "object" },
  additionalProperties: { type: "object" },
  const: {},
  enum: {},
  minLength: { type: "string" },
  maxLength: { type: "string" },
  pattern: { type: "string" },
  minimum: { type: "number" },
  maximum: { type: "number" },
  items: { type: "array", nesting: "schema" },
  minItems: { type: "array" },
  maxItems: { type: "array" },
  oneOf: { nesting: "list" },
  title: { annotation: annotationLimits.title },
  description: { annotation: annotationLimits.description },
  examples: { examples: exampleLimits },
  $schema: { external: "metadata" },
  $id: { external: "metadata" },
  $comment: { external: "metadata" },
  definitions: { external: "metadata" },
  default: { external: "metadata" },
  readOnly: { external: "metadata" },
  writeOnly: { external: "metadata" },
  uniqueItems: { external: "constraint" },
  exclusiveMinimum: { external: "constraint" },
  exclusiveMaximum: { external: "constraint" },
  multipleOf: { external: "constraint" },
  minProperties: { external: "constraint" },
  maxProperties: { external: "constraint" },
};

export function keywordRule(key: string): KeywordRule | undefined {
  return Object.hasOwn(schemaKeywordTable, key)
    ? schemaKeywordTable[key]
    : undefined;
}

type Visit = (value: unknown, suffix: string) => OpenRpcSchema;

/** Project nested schemas in source order without copying external-only keywords. */
function mapSchema(schema: Obj, visit: Visit): OpenRpcSchema {
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      const rule = keywordRule(key);
      if (!rule || rule.external) return [];
      switch (rule.nesting) {
        case "schema":
          return [[key, visit(value, `.${key}`)]];
        case "map":
          if (isPlainObject(value))
            return [
              [
                key,
                Object.fromEntries(
                  Object.entries(value).map(([name, child]) => [
                    name,
                    visit(child, `.${key}.${name}`),
                  ]),
                ),
              ],
            ];
          break;
        case "list":
          if (Array.isArray(value))
            return [
              [
                key,
                value.map((child, index) => visit(child, `.${key}[${index}]`)),
              ],
            ];
      }
      return [[key, value]];
    }),
  );
}

const identifier = /^[A-Za-z_$][\w$]*$/;
export const isIdentifier = (name: unknown): name is string =>
  typeof name === "string" && identifier.test(name);
export const isMethodName = (name: unknown): name is string =>
  typeof name === "string" && name.split(".").every(isIdentifier);

// Contract exports, imports, and utility types referenced by emitted aliases.
const reservedNames = new Set([
  "Commands",
  "Notifications",
  "HandlerMap",
  "Caller",
  "RemediationAction",
  "Result",
  "remediationActions",
  "Array",
  "Promise",
  "Record",
]);
const invalidTypeName =
  /^(?:any|await|bigint|boolean|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|never|new|null|number|object|package|private|protected|public|return|string|super|switch|symbol|this|throw|true|try|typeof|undefined|unknown|var|void|while|with|yield)$/;

export function checkTypeName(
  name: string,
  where: string,
  kind: "component" | "external schema",
) {
  if (reservedNames.has(name)) fail(where, `reserved ${kind} name ${name}`);
  if (!isIdentifier(name) || invalidTypeName.test(name))
    fail(
      where,
      `invalid ${kind === "component" ? "component type" : kind} name ${name}`,
    );
}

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
export function kindOf(types: readonly unknown[]): string {
  return (
    (types.find((type) => type !== "null") as string | undefined) ?? "null"
  );
}

function schemaKind(schema: Obj, where: string) {
  const declared = schema["type"] ?? scalarKind(schema["const"]);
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
  if (types.length > 2 || (types.length === 2 && !isNullable(types)))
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
      scalarKind(literal) !== kind)
  )
    fail(where, "const does not match type");
  if (
    values !== undefined &&
    (!Array.isArray(values) ||
      !values.length ||
      values.some(
        (item: unknown) =>
          !["string", "boolean"].includes(kind) || scalarKind(item) !== kind,
      ))
  )
    fail(where, "enum must contain matching literals");
  if ("const" in schema && values !== undefined)
    fail(where, "const and enum cannot be combined");
}

/** Ajv compiles patterns with the Unicode flag; maxLength bounds the matched input. */
function validatePattern(schema: Obj, where: string) {
  const pattern = schema["pattern"];
  const reason = "pattern must be a valid Unicode regular expression";
  if (typeof pattern !== "string") fail(where, reason);
  try {
    new RegExp(pattern, "u");
  } catch {
    fail(where, reason);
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

const isNullable = (types: readonly unknown[]) => types.includes("null");

function scalarKind(value: unknown) {
  if (value === null) return "null";
  const kind = typeof value;
  return kind === "string" || kind === "boolean" || kind === "number"
    ? kind
    : undefined;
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
    boundedString(where, key, value, limit);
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

type Target = (ref: string, where: string) => { value: unknown; where: string };
type Project = (schema: Obj, where: string, visit: Visit) => OpenRpcSchema;

/** Walk nested schemas and references once, with the caller's projection policy. */
function walker(
  target: Target,
  project: Project,
  check?: (schema: Obj, where: string, visit: Visit) => void,
  published?: Map<string, OpenRpcSchema>,
) {
  const ancestors = new Set<object>();
  function walk(value: unknown, where: string): OpenRpcSchema {
    const schema = object(value, where);
    if (ancestors.has(schema)) fail(where, "circular schema or $ref");
    ancestors.add(schema);
    const visit: Visit = (child, path) => walk(child, `${where}${path}`);
    try {
      check?.(schema, where, visit);
      if (!("$ref" in schema)) return project(schema, where, visit);
      const ref = schema["$ref"] as string;
      const resolved = target(ref, where);
      if (!published) return walk(resolved.value, resolved.where);
      if (!published.has(resolved.where)) {
        // Reserve a slot so published components stay in first-reference order.
        published.set(resolved.where, {});
        published.set(resolved.where, walk(resolved.value, resolved.where));
      }
      return { $ref: ref };
    } finally {
      ancestors.delete(schema);
    }
  }
  return walk;
}

function normalizeCatalogSchema(schema: Obj, where: string, visit: Visit) {
  if ("oneOf" in schema) {
    if (list(schema["oneOf"], where).length < 2)
      fail(where, "oneOf requires at least two members");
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

const componentPrefix = "#/components/schemas/";
export const componentPointer = (name: string) => `${componentPrefix}${name}`;

export function catalogSchemas(schemas: Obj) {
  return walker(
    (ref, where) => ({
      value: schemas[componentName(ref, schemas, where)],
      where: ref,
    }),
    normalizeCatalogSchema,
    (schema, where) => {
      checkKeywords(schema, where, "catalog");
      validateAnnotations(schema, where);
      checkSiblings(schema, where, "catalog");
    },
  );
}

function componentName(ref: unknown, schemas: Obj, where: string) {
  const name =
    typeof ref === "string" && ref.startsWith(componentPrefix)
      ? ref.slice(componentPrefix.length)
      : "";
  if (!Object.hasOwn(schemas, name))
    fail(where, `unresolved or external reference ${String(ref)}`);
  return name;
}

export function publishedSchemas(schemas: Obj) {
  const components = new Map<string, OpenRpcSchema>();
  const walk = walker(
    (ref, where) => {
      const name = componentName(ref, schemas, where);
      return { value: schemas[name], where: name };
    },
    (schema, _where, visit) => {
      const { examples: _examples, ...copy } = mapSchema(schema, visit);
      return copy;
    },
    undefined,
    components,
  );
  return {
    components,
    copySchema: (value: OpenRpcSchema) => walk(value, "schema"),
  };
}

export function externalSchemaType(root: Obj, path: string) {
  return walker(
    (ref, where) => ({
      value: localTarget(root, ref, where),
      where: `${where}.$ref`,
    }),
    (schema, where, visit) => {
      checkExternalShape(schema, where);
      return mapSchema(schema, visit);
    },
    (schema, where, visit) => {
      checkKeywords(schema, where, "external");
      if (
        schema["$schema"] !== undefined &&
        schema["$schema"] !== draft07 &&
        schema["$schema"] !== `${draft07}#`
      )
        fail(where, "unsupported $schema: expected draft-07");
      checkSiblings(schema, where, "external");
      for (const [name, definition] of Object.entries(
        object(schema["definitions"] ?? {}, where),
      ))
        visit(definition, `.definitions.${name}`);
    },
  )(root, path);
}

function localTarget(root: Obj, ref: unknown, where: string) {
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
    value = (value as Obj)[key];
  }
  return value;
}

const draft07 = "http://json-schema.org/draft-07/schema";
function checkKeywords(
  schema: Obj,
  where: string,
  policy: "catalog" | "external",
) {
  for (const key of Object.keys(schema)) {
    const rule = keywordRule(key);
    if (!rule || (rule.external && policy === "catalog"))
      fail(where, `unsupported keyword ${key}`);
  }
}

function checkSiblings(
  schema: Obj,
  where: string,
  policy: "catalog" | "external",
) {
  const keyword = "$ref" in schema ? "$ref" : "oneOf";
  if (!(keyword in schema)) return;
  for (const key of Object.keys(schema)) {
    if (key === keyword) continue;
    const rule = keywordRule(key);
    if (
      (keyword === "oneOf" || policy === "external") &&
      (rule?.annotation || rule?.examples)
    )
      continue;
    if (policy === "external" && rule?.external === "metadata") continue;
    fail(
      where,
      policy === "catalog"
        ? `${keyword} cannot have siblings`
        : `unsupported siblings of ${keyword}`,
    );
  }
}

/** External schemas retain their wider strict-Ajv contract. Only check what can be emitted here. */
function checkExternalShape(schema: Obj, where: string) {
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
