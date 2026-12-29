import { parseAuthorityNames } from "./authority";
import { boundedString, fail, list, object } from "./catalog-validation";
import type { OpenRpcDocument, OpenRpcMethod, OpenRpcSchema } from "./openrpc";
import { annotationLimits } from "./schema-keywords";
import { catalogSchemas } from "./schema-profile";
import { componentPointer } from "./schema-walk";
import { isIdentifier, isJsonValue, isPlainObject } from "./shapes";

const isMethodName = (name: unknown): name is string =>
  typeof name === "string" && name.split(".").every(isIdentifier);

export type ExecutionMode = "asApp" | "asUser";
export type AuditLevel = "standard" | "critical";
const callPaths = ["web", "resolver", "action"] as const;

/** The kind of Forge invocation through which a caller reaches a Command. */
export type CallPath = (typeof callPaths)[number];

/** Whether a reviewed policy admits calls through one call path. */
export const reaches = (policy: ReviewedPolicy, path: CallPath) =>
  policy.callPath.includes(path);

/** Build one value per call path. */
export const byCallPath = <T>(
  build: (path: CallPath) => T,
): Readonly<Record<CallPath, T>> => ({
  web: build("web"),
  resolver: build("resolver"),
  action: build("action"),
});

/** Reviewed call paths and policy for one Command. */
export type ReviewedPolicy = {
  callPath: readonly CallPath[];
  execution: ExecutionMode;
  audit: AuditLevel;
  authority?: readonly string[];
  /** Whether callers may retain the response; unrelated to audit or app storage. */
  response?: { readonly store: false };
};
/** Generated reviewed policy indexed by method name. */
export type ReviewedPolicyTable = Record<string, ReviewedPolicy>;

function parseReviewMetadata(
  method: Record<string, unknown>,
): ReviewedPolicy | undefined {
  const value = method["x-forge-ahead"];
  if (value === undefined) return;
  const where = `${String(method["name"])}.x-forge-ahead`;
  if (!isPlainObject(value)) fail(where, "invalid reviewed metadata");
  const keys = ["callPath", "execution", "audit", "authority", "response"];
  if (Object.keys(value).some((key) => !keys.includes(key)))
    fail(where, "invalid reviewed metadata");

  const { execution, audit, authority, response } = value;
  if (
    (execution !== undefined &&
      execution !== "asApp" &&
      execution !== "asUser") ||
    (audit !== undefined && audit !== "standard" && audit !== "critical")
  )
    fail(where, "invalid reviewed metadata");
  const declaresAuthority = Object.hasOwn(value, "authority");
  const declaresResponse = Object.hasOwn(value, "response");
  const callPath = parseCallPaths(value, `${where}.callPath`);
  if (declaresAuthority && !callPath.length)
    fail(`${where}.authority`, "only reviewed methods may declare authorities");
  if (declaresResponse)
    validateResponsePolicy(response, callPath, `${where}.response`);
  if (!callPath.length) return;
  if (execution === undefined || audit === undefined)
    fail(where, "invalid reviewed metadata");
  return {
    callPath,
    execution,
    audit,
    ...(declaresAuthority && {
      authority: parseAuthorityNames(authority, `${where}.authority`),
    }),
    ...(declaresResponse && { response: { store: false } }),
  };
}

function parseCallPaths(
  value: Record<string, unknown>,
  where: string,
): readonly CallPath[] {
  if (!Object.hasOwn(value, "callPath")) return [];
  const declared = value["callPath"];
  if (!Array.isArray(declared) || !declared.length)
    fail(where, "expected a nonempty array of call paths");
  const canonicalPaths = callPaths.filter((path) => declared.includes(path));
  if (canonicalPaths.length !== declared.length)
    fail(where, "expected unique supported call paths");
  return canonicalPaths;
}

function validateResponsePolicy(
  response: unknown,
  callPath: readonly CallPath[],
  where: string,
): void {
  if (!callPath.length)
    fail(where, "only reviewed methods may declare response policy");
  if (
    !isPlainObject(response) ||
    !Object.hasOwn(response, "store") ||
    response["store"] !== false ||
    Object.keys(response).length !== 1
  )
    fail(where, "expected { store: false }");
  if (callPath.includes("action"))
    fail(where, "non-storable responses cannot use the action call path");
}

function validateErrorMetadata(method: Record<string, unknown>): void {
  const where = `${String(method["name"])}.errors`;
  if (Object.hasOwn(method, "errors") && !Array.isArray(method["errors"]))
    fail(where, "invalid inline error metadata");
  const codes = new Set<number>();
  for (const entry of (method["errors"] ?? []) as unknown[]) {
    const error = isPlainObject(entry)
      ? entry
      : fail(where, "invalid inline error metadata");
    if (
      "$ref" in error ||
      !Number.isInteger(error["code"]) ||
      typeof error["message"] !== "string" ||
      codes.has(error["code"] as number) ||
      (Object.hasOwn(error, "data") && !isJsonValue(error["data"]))
    )
      fail(where, "invalid inline error metadata");
    codes.add(error["code"] as number);
  }
  if (Object.hasOwn(method, "x-retryable-errors")) {
    const retry = method["x-retryable-errors"];
    if (
      !Array.isArray(retry) ||
      new Set(retry).size !== retry.length ||
      Array.from(retry).some(
        (code) => !Number.isInteger(code) || !codes.has(code),
      )
    )
      fail(
        `${String(method["name"])}.x-retryable-errors`,
        "expected unique declared integer error codes",
      );
  }
}

function parseRemediation(method: Record<string, unknown>, name: string) {
  const field = "x-error-remediation";
  if (!Object.hasOwn(method, field)) return;
  const where = `${name}.${field}`;
  const declaration = object(method[field], where);
  const { description, actions } = declaration;
  for (const key of Object.keys(declaration)) {
    if (key !== "description" && key !== "actions")
      fail(`${where}.${key}`, "unexpected member");
  }
  if (typeof description !== "string" || description.length === 0)
    fail(`${where}.description`, "expected nonempty string");
  const entries = Object.entries(object(actions, `${where}.actions`));
  if (entries.length === 0)
    fail(`${where}.actions`, "expected nonempty object");
  return {
    description,
    actions: Object.fromEntries(
      entries.map(([action, message]) => {
        const path = `${where}.actions.${action}`;
        if (!/^[a-z][a-z0-9_]*$/.test(action))
          fail(path, "invalid action name");
        if (typeof message !== "string" || message.length === 0)
          fail(path, "expected nonempty string");
        return [action, message] as const;
      }),
    ),
  };
}

type ParsedMethod = Omit<OpenRpcMethod, "x-forge-ahead">;

/** An OpenRPC document checked once, plus each Command's normalized schemas and Remediation. */
export type Catalog = {
  document: Omit<OpenRpcDocument, "methods"> & { methods: ParsedMethod[] };
  methods: readonly {
    name: string;
    method: ParsedMethod;
    input: OpenRpcSchema;
    output: OpenRpcSchema;
    policy: ReviewedPolicy | undefined;
    remediation: Readonly<Record<string, string>> | undefined;
  }[];
  reviewed: ReadonlyMap<string, ReviewedPolicy>;
  remediationDescriptions: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  componentSchemas: ReadonlyMap<string, OpenRpcSchema>;
  notifications: readonly { name: string; payload: OpenRpcSchema }[];
};

const methodAnnotationLimits = {
  summary: annotationLimits.title,
  description: annotationLimits.description,
};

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
    !isIdentifier(key) ||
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
  validateSchema: ReturnType<typeof catalogSchemas>,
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
  );
  const parsedParams: OpenRpcMethod["params"] = sourceParams.map((param) => ({
    ...param,
    schema: structuredClone(param.schema) as OpenRpcSchema,
  }));
  const result = object(method["result"], `${where}.result`);
  if (typeof result["name"] !== "string")
    fail(`${where}.result.name`, "expected string");
  const output = validateSchema(result["schema"], `${where}.result.schema`);
  return {
    input,
    output,
    params: parsedParams,
    result: {
      name: result["name"],
      schema: structuredClone(result["schema"]) as OpenRpcSchema,
    },
  };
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
  for (const [key, value] of Object.entries(schemas)) {
    const where = `components.schemas.${key}`;
    if (!isIdentifier(key)) fail(where, "invalid schema name");
    object(value, where);
  }
  const validateSchema = catalogSchemas(schemas);
  const normalized = new Map(
    Object.entries(schemas).map(([key, schema]) => [
      key,
      validateSchema(schema, componentPointer(key)),
    ]),
  );
  return {
    validateSchema,
    schemas: structuredClone(schemas) as Record<string, OpenRpcSchema>,
    normalized,
  };
}

function parseNotifications(
  doc: Record<string, unknown>,
  validateSchema: ReturnType<typeof catalogSchemas>,
  methods: ReadonlySet<string>,
): Catalog["notifications"] {
  const field = "x-notifications";
  if (!Object.hasOwn(doc, field)) return [];
  const names = new Set<string>();
  return list(doc[field], field).map((value, index) => {
    const entry = object(value, `${field}[${index}]`);
    const name = entry["name"];
    if (!isMethodName(name))
      fail(
        `${field}[${index}].name`,
        `invalid notification name ${String(name)}`,
      );
    const where = `${field}.${name}`;
    if (name.startsWith("rpc.")) fail(`${where}.name`, "reserved rpc. prefix");
    if (methods.has(name)) fail(`${where}.name`, "collides with a method");
    if (names.has(name)) fail(`${where}.name`, "duplicate notification name");
    names.add(name);
    for (const [key, member] of Object.entries(entry)) {
      if (key === "summary" || key === "description") {
        if (typeof member !== "string")
          fail(`${where}.${key}`, "expected string");
      } else if (key !== "name" && key !== "payload") {
        fail(`${where}.${key}`, "unknown member");
      }
    }
    const payload = validateSchema(entry["payload"], `${where}.payload`);
    if (!isObjectPayload(payload))
      fail(`${where}.payload`, "expected object schema");
    return { name, payload };
  });
}

function isObjectPayload(schema: OpenRpcSchema): boolean {
  return schema.oneOf
    ? schema.oneOf.every(isObjectPayload)
    : schema.type === "object" ||
        (Array.isArray(schema.type) &&
          schema.type.length === 1 &&
          schema.type[0] === "object");
}

/** Check one method's name and annotations before parsing its profile. */
function parseMethod(
  value: unknown,
  index: number,
  validateSchema: ReturnType<typeof catalogSchemas>,
  names: Set<string>,
): Catalog["methods"][number] {
  const where = `methods[${index}]`;
  const method = object(value, where);
  validateErrorMetadata(method);
  const name = method["name"];
  if (!isMethodName(name) || names.has(name))
    fail(where, `invalid or duplicate method name ${String(name)}`);
  if (name === "rpc.discover") fail(where, "reserved method name rpc.discover");
  names.add(name);
  const remediation = parseRemediation(method, name);
  for (const [field, limit] of Object.entries(methodAnnotationLimits))
    if (Object.hasOwn(method, field))
      boundedString(name, field, method[field], limit);
  const policy = parseReviewMetadata(method);
  const parsed = methodSchemas(method, where, validateSchema);
  if (
    policy?.callPath.includes("action") &&
    parsed.params.some((param) => param.name === "context")
  )
    fail(`${name}.params.context`, "reserved by the action call path");
  return {
    name,
    method: typedMethod(name, method, parsed, remediation),
    input: parsed.input,
    output: parsed.output,
    policy,
    remediation: remediation?.actions,
  };
}

/** Construct the owned method only after the entire profile has been checked. */
function typedMethod(
  name: string,
  method: Record<string, unknown>,
  parsed: ReturnType<typeof methodSchemas>,
  remediation: ParsedMethod["x-error-remediation"],
): ParsedMethod {
  const source = method as Partial<ParsedMethod>;
  const { errors, "x-retryable-errors": retryable } = source;
  // Discovery preserves this member order when replacing schemas.
  return {
    name,
    ...(source.summary !== undefined && { summary: source.summary }),
    ...(source.description !== undefined && {
      description: source.description,
    }),
    ...(errors === undefined
      ? {}
      : {
          errors: errors.map(({ code, message, data }) => ({
            code,
            message,
            ...(data !== undefined ? { data: structuredClone(data) } : {}),
          })),
        }),
    ...(retryable === undefined
      ? {}
      : { "x-retryable-errors": [...retryable] }),
    ...(remediation === undefined
      ? {}
      : { "x-error-remediation": remediation }),
    paramStructure: "by-name",
    params: parsed.params,
    result: parsed.result,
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
  const {
    validateSchema,
    schemas,
    normalized: componentSchemas,
  } = schemaReferences(doc);
  const names = new Set<string>();
  const methods = sourceMethods.map((value, index) =>
    parseMethod(value, index, validateSchema, names),
  );
  const reviewed = new Map(
    methods.flatMap(({ name, policy }) => (policy ? [[name, policy]] : [])),
  );
  const parsedDocument: Catalog["document"] = {
    openrpc: "1.3.2",
    info: { title: info["title"], version: info["version"] },
    methods: methods.map(({ method }) => method),
    ...(Object.keys(schemas).length ? { components: { schemas } } : {}),
  };
  const notifications = parseNotifications(doc, validateSchema, names);
  const descriptions = methods.flatMap(({ name, remediation }) =>
    remediation ? [[name, remediation] as const] : [],
  );
  return {
    document: parsedDocument,
    methods,
    reviewed,
    remediationDescriptions: Object.fromEntries(descriptions),
    componentSchemas,
    notifications,
  };
}
