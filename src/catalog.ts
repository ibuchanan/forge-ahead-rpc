import { validateErrorMetadata } from "./error-metadata";
import {
  annotationLimits,
  mapSchema,
  type OpenRpcDocument,
  type OpenRpcError,
  type OpenRpcMethod,
  type OpenRpcSchema,
} from "./openrpc";
import { validateSchema } from "./generator-schema";
import { boundedString, fail, isPlainObject, list, object } from "./shapes";

export type Mode = "asApp" | "asUser";
export type AuditLevel = "standard" | "critical";
/** Reviewed web exposure for one method. */
export type ReviewedPolicy = { execution: Mode; audit: AuditLevel };
/** Generated web policy indexed by method name. */
export type Policy = Record<string, ReviewedPolicy>;
function reviewedPolicy(
  method: Record<string, unknown>,
): ReviewedPolicy | undefined {
  const value = method["x-forge-ahead"];
  if (value === undefined) return undefined;
  const where = `${String(method["name"])}.x-forge-ahead`;
  if (!isPlainObject(value)) fail(where, "invalid reviewed metadata");
  if (
    Object.keys(value).some(
      (key) => key !== "web" && key !== "execution" && key !== "audit",
    )
  )
    fail(where, "invalid reviewed metadata");

  const { web, execution, audit } = value;
  if (web !== undefined && typeof web !== "boolean")
    fail(where, "invalid reviewed metadata");
  if (
    execution !== undefined &&
    execution !== "asApp" &&
    execution !== "asUser"
  )
    fail(where, "invalid reviewed metadata");
  if (audit !== undefined && audit !== "standard" && audit !== "critical")
    fail(where, "invalid reviewed metadata");
  if (web !== true) return undefined;
  if (
    (execution !== "asApp" && execution !== "asUser") ||
    (audit !== "standard" && audit !== "critical")
  )
    fail(where, "invalid reviewed metadata");
  return { execution, audit };
}

/** An OpenRPC document checked once, plus each web method's normalized schemas. */
export type Catalog = {
  document: OpenRpcDocument;
  methods: readonly {
    name: string;
    method: OpenRpcMethod;
    input: OpenRpcSchema;
    output: OpenRpcSchema;
  }[];
  reviewed: ReadonlyMap<string, ReviewedPolicy>;
};

const methodName = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const methodAnnotationLimits = {
  summary: annotationLimits.title,
  description: annotationLimits.description,
};

const identifier = /^[A-Za-z_$][\w$]*$/;

type SourceParam = {
  name: string;
  required?: true;
  description?: string;
  schema: unknown;
};

/** Validate and read one named method parameter. */
function parseParam(
  value: unknown,
  method: Record<string, unknown>,
  where: string,
  properties: Record<string, unknown>,
  required: string[],
): SourceParam {
  const param = object(value, `${where}.params`);
  const key = param["name"];
  if (
    typeof key !== "string" ||
    !identifier.test(key) ||
    ["__proto__", "constructor", "prototype"].includes(key) ||
    Object.hasOwn(properties, key)
  )
    fail(where, `invalid or duplicate parameter name ${String(key)}`);
  if (param["required"] !== undefined && typeof param["required"] !== "boolean")
    fail(where, `invalid required flag for ${key}`);
  const description = param["description"];
  const parsedDescription = Object.hasOwn(param, "description")
    ? boundedString(
        `${String(method["name"])}.params.${key}`,
        "description",
        description,
        annotationLimits.description,
      )
    : undefined;
  properties[key] = param["schema"];
  if (param["required"] === true) required.push(key);
  return {
    name: key,
    ...(param["required"] === true ? { required: true } : {}),
    ...(parsedDescription === undefined
      ? {}
      : { description: parsedDescription }),
    schema: param["schema"],
  };
}

/** Normalize an input or output schema using the bounded draft-07 profile. */
function methodSchemas(
  method: Record<string, unknown>,
  where: string,
  refs: Map<string, Record<string, unknown>>,
): {
  input: OpenRpcSchema;
  output: OpenRpcSchema;
  params: OpenRpcMethod["params"];
  result: OpenRpcMethod["result"];
} {
  if (method["paramStructure"] !== "by-name")
    fail(where, "by-name params required");
  const params = list(method["params"], `${where}.params`);
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const sourceParams = params.map((value) =>
    parseParam(value, method, where, properties, required),
  );
  const input = validateSchema(
    { type: "object", properties, required, additionalProperties: false },
    `${where}.params`,
    refs,
  );
  const parsedParams: OpenRpcMethod["params"] = sourceParams.map((param) => ({
    ...param,
    schema: typedSchema(param.schema, `${where}.params.${param.name}`, refs),
  }));
  const result = object(method["result"], `${where}.result`);
  if (typeof result["name"] !== "string")
    fail(`${where}.result.name`, "expected string");
  const output = validateSchema(
    result["schema"],
    `${where}.result.schema`,
    refs,
  );
  return {
    input,
    output,
    params: parsedParams,
    result: {
      name: result["name"],
      schema: typedSchema(result["schema"], `${where}.result.schema`, refs),
    },
  };
}

/** Validate and preserve the source schema shape for discovery projection. */
function typedSchema(
  value: unknown,
  where: string,
  refs: Map<string, Record<string, unknown>>,
): OpenRpcSchema {
  const schema = object(value, where);
  return mapSchema(schema, (child, path) =>
    typedSchema(child, `${where}${path}`, refs),
  );
}

function schemaReferences(doc: Record<string, unknown>) {
  const components =
    doc["components"] === undefined
      ? {}
      : object(doc["components"], "components");
  const schemas =
    components["schemas"] === undefined
      ? {}
      : object(components["schemas"], "components.schemas");
  const refs = new Map<string, Record<string, unknown>>();
  const typed: Record<string, OpenRpcSchema> = {};
  for (const [key, value] of Object.entries(schemas)) {
    if (!identifier.test(key))
      fail(`components.schemas.${key}`, "invalid schema name");
    refs.set(
      `#/components/schemas/${key}`,
      object(value, `components.schemas.${key}`),
    );
  }
  for (const [key, schema] of Object.entries(schemas)) {
    const ref = `#/components/schemas/${key}`;
    validateSchema(schema, ref, refs);
    Object.defineProperty(typed, key, {
      value: typedSchema(schema, ref, refs),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return { refs, schemas: typed };
}

/** Check one method's name and annotations before parsing its profile. */
function parseMethod(
  value: unknown,
  index: number,
  refs: Map<string, Record<string, unknown>>,
  names: Set<string>,
  reviewed: Map<string, ReviewedPolicy>,
): Catalog["methods"][number] {
  const where = `methods[${index}]`;
  const method = object(value, where);
  validateErrorMetadata(method);
  const name = method["name"];
  if (typeof name !== "string" || !methodName.test(name) || names.has(name))
    fail(where, `invalid or duplicate method name ${String(name)}`);
  if (name === "rpc.discover") fail(where, "reserved method name rpc.discover");
  names.add(name);
  for (const [field, limit] of Object.entries(methodAnnotationLimits))
    if (Object.hasOwn(method, field))
      boundedString(name, field, method[field], limit);
  const policy = reviewedPolicy(method);
  if (policy) reviewed.set(name, policy);
  const parsed = methodSchemas(method, where, refs);
  return {
    name,
    method: typedMethod(name, method, parsed),
    input: parsed.input,
    output: parsed.output,
  };
}

/** Construct the typed method only after the entire profile has been checked. */
function typedMethod(
  name: string,
  method: Record<string, unknown>,
  parsed: ReturnType<typeof methodSchemas>,
): OpenRpcMethod {
  return {
    name,
    ...(method["summary"] === undefined
      ? {}
      : { summary: method["summary"] as string }),
    ...(method["description"] === undefined
      ? {}
      : { description: method["description"] as string }),
    paramStructure: "by-name",
    params: parsed.params,
    result: parsed.result,
    ...(method["errors"] === undefined
      ? {}
      : { errors: method["errors"] as OpenRpcError[] }),
    ...(method["x-retryable-errors"] === undefined
      ? {}
      : { "x-retryable-errors": method["x-retryable-errors"] as number[] }),
    ...(method["x-forge-ahead"] === undefined
      ? {}
      : { "x-forge-ahead": method["x-forge-ahead"] }),
  };
}

/**
 * Turn untrusted input into a complete, typed OpenRPC model. Generation and
 * runtime discovery share every bounded-profile check and its diagnostics.
 */
export function parseCatalog(document: unknown): Catalog {
  const doc = object(document, "OpenRPC document");
  if (doc["openrpc"] !== "1.3.2") fail("openrpc", "expected 1.3.2");
  const info = object(doc["info"], "info");
  if (typeof info["title"] !== "string") fail("info.title", "expected string");
  if (typeof info["version"] !== "string")
    fail("info.version", "expected string");
  const sourceMethods = list(doc["methods"], "methods");
  if (!sourceMethods.length) fail("methods", "expected nonempty array");
  const { refs, schemas } = schemaReferences(doc);
  const reviewed = new Map<string, ReviewedPolicy>();
  const names = new Set<string>();
  const methods = sourceMethods.map((value, index) =>
    parseMethod(value, index, refs, names, reviewed),
  );
  const parsedDocument: OpenRpcDocument = {
    openrpc: "1.3.2",
    info: { title: info["title"], version: info["version"] },
    methods: methods.map(({ method }) => method),
    ...(Object.keys(schemas).length ? { components: { schemas } } : {}),
  };
  return { document: parsedDocument, methods, reviewed };
}
