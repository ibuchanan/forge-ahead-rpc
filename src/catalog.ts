import { validateErrorMetadata } from "./error-metadata";
import { type Policy, reviewedPolicy } from "./exposure";
import { fail, list, object } from "./generator-schema";
import { annotationLimits, type OpenRpcDocument } from "./openrpc";
import { isPlainObject } from "./shapes";

/** One method's reviewed web exposure. */
export type Reviewed = Policy[string];

/** An OpenRPC document checked once, plus each web method's reviewed policy. */
export type Catalog = {
  document: OpenRpcDocument;
  /** Every method in catalog order, with its checked name and untrusted body. */
  methods: readonly { name: string; method: Record<string, unknown> }[];
  /** Reviewed web methods in catalog order; absent names are not web-exposed. */
  reviewed: ReadonlyMap<string, Reviewed>;
};

const methodName = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
const methodAnnotationLimits = {
  summary: annotationLimits.title,
  description: annotationLimits.description,
};

function validateAnnotation(
  where: string,
  field: string,
  value: unknown,
  limit: number,
) {
  if (typeof value !== "string") fail(where, `${field} must be a string`);
  if (Array.from(value).length > limit)
    fail(where, `${field} exceeds ${limit} characters`);
}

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
    validateAnnotation(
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
  const reviewed = new Map<string, Reviewed>();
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
        validateAnnotation(name, field, method[field], limit);
    }
    validateParamDescriptions(name, method["params"]);
    const policy = reviewedPolicy(method);
    if (policy) reviewed.set(name, policy);
    return { name, method };
  });
  return { document: doc as OpenRpcDocument, methods, reviewed };
}
