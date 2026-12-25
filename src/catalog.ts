import { validateErrorMetadata } from "./error-metadata";
import { annotationLimits, type OpenRpcDocument } from "./openrpc";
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

/** An OpenRPC document checked once, plus each web method's reviewed policy. */
export type Catalog = {
  document: OpenRpcDocument;
  /** Every method in catalog order, with its checked name and untrusted body. */
  methods: readonly { name: string; method: Record<string, unknown> }[];
  /** Reviewed web methods in catalog order; absent names are not web-exposed. */
  reviewed: ReadonlyMap<string, ReviewedPolicy>;
};

const methodName = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const methodAnnotationLimits = {
  summary: annotationLimits.title,
  description: annotationLimits.description,
};

/**
 * Param descriptions are published documentation: strings bounded in code
 * points like schema descriptions. Other param shape errors are the
 * generator's to report.
 */
function validateParamDescriptions(name: string, params: unknown) {
  if (!Array.isArray(params)) return;
  for (const param of params) {
    if (!isPlainObject(param) || !Object.hasOwn(param, "description")) continue;
    const where = `${name}.params.${String(param["name"])}`;
    boundedString(
      where,
      "description",
      param["description"],
      annotationLimits.description,
    );
  }
}

/**
 * Turn an untrusted OpenRPC document into a catalog: reject malformed inline
 * error metadata, invalid, duplicate, or reserved method names, malformed
 * reviewed metadata, and invalid method or param annotations. Schemas are
 * not checked here.
 */
export function parseCatalog(document: unknown): Catalog {
  const doc = object(document, "OpenRPC document");
  const reviewed = new Map<string, ReviewedPolicy>();
  const names = new Set<string>();
  const methods = list(doc["methods"], "methods").map((value, index) => {
    const where = `methods[${index}]`;
    const method = object(value, where);
    validateErrorMetadata(method);
    const name = method["name"];
    if (typeof name !== "string" || !methodName.test(name) || names.has(name))
      fail(where, `invalid or duplicate method name ${String(name)}`);
    if (name === "rpc.discover")
      fail(where, "reserved method name rpc.discover");
    names.add(name);
    for (const [field, limit] of Object.entries(methodAnnotationLimits)) {
      if (Object.hasOwn(method, field))
        boundedString(name, field, method[field], limit);
    }
    validateParamDescriptions(name, method["params"]);
    const policy = reviewedPolicy(method);
    if (policy) reviewed.set(name, policy);
    return { name, method };
  });
  return { document: doc as OpenRpcDocument, methods, reviewed };
}
