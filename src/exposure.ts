import {
  type OpenRpcDocument,
  type OpenRpcSchema,
  schemaKeywords,
} from "./openrpc";
import { isPlainObject } from "./shapes";

export type Mode = "asApp" | "asUser";
/** Reviewed web exposure per method, as generated and as read from the catalog. */
export type Policy = Record<
  string,
  { execution: Mode; audit: "standard" | "critical" }
>;
type Metadata = {
  web?: boolean;
  execution?: Mode;
  audit?: "standard" | "critical";
};
const metadataFields: Record<keyof Metadata, (value: unknown) => boolean> = {
  web: (value) => value === undefined || typeof value === "boolean",
  execution: (value) =>
    value === undefined || value === "asApp" || value === "asUser",
  audit: (value) =>
    value === undefined || value === "standard" || value === "critical",
};
/** Reject malformed reviewed method policy rather than weakening it silently. */
function methodMetadata(method: {
  name?: unknown;
  "x-forge-ahead"?: unknown;
}): Metadata {
  const value = method["x-forge-ahead"];
  if (value === undefined) return {};
  function invalid(): never {
    throw new Error(
      `${String(method.name)}.x-forge-ahead: invalid reviewed metadata`,
    );
  }
  if (!isPlainObject(value)) invalid();
  if (Object.keys(value).some((key) => !Object.hasOwn(metadataFields, key)))
    invalid();
  const metadata = value as Record<keyof Metadata, unknown>;
  for (const [key, accepts] of Object.entries(metadataFields))
    if (key in value && !accepts(metadata[key as keyof Metadata])) invalid();
  if (metadata.web === true && (!metadata.execution || !metadata.audit))
    invalid();
  return value as Metadata;
}

/** The reviewed web policy for a method, or undefined when it is not web-exposed. */
export function reviewedPolicy(method: {
  name?: unknown;
  "x-forge-ahead"?: unknown;
}): Policy[string] | undefined {
  const { web, execution, audit } = methodMetadata(method);
  return web === true && execution && audit ? { execution, audit } : undefined;
}

/** Keywords whose values contain schemas, copied recursively to follow $refs. */
const nestedKeywords = new Set<string>([
  "$ref",
  "properties",
  "items",
  "oneOf",
]);

/** Project selected methods and transitively referenced schemas; strip private metadata. */
export function webDocument(
  document: OpenRpcDocument,
  names: { has(name: string): boolean },
): OpenRpcDocument {
  const schemas = document.components?.schemas ?? {};
  const referencedSchema = (key: string): OpenRpcSchema => {
    const schema = schemas[key];
    if (!schema) throw new Error(`unresolved schema ${key}`);
    return schema;
  };
  const included = new Set<string>();
  const copySchema = (schema: OpenRpcSchema): OpenRpcSchema => {
    if (schema.$ref !== undefined) {
      const ref = schema.$ref;
      const key = ref.slice("#/components/schemas/".length);
      if (!included.has(key)) {
        included.add(key);
        copySchema(referencedSchema(key));
      }
      return { $ref: ref };
    }
    const result: OpenRpcSchema = {};
    for (const key of schemaKeywords) {
      if (nestedKeywords.has(key)) continue;
      if (key in schema) Object.assign(result, { [key]: schema[key] });
    }
    if (schema.properties)
      result.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([key, value]) => [
          key,
          copySchema(value),
        ]),
      );
    if (schema.items) result.items = copySchema(schema.items);
    if (schema.oneOf) result.oneOf = schema.oneOf.map(copySchema);
    return result;
  };
  const methods = document.methods
    .filter((method) => names.has(method.name))
    .map((method) => ({
      name: method.name,
      ...(typeof method.summary === "string"
        ? { summary: method.summary }
        : {}),
      ...(typeof method.description === "string"
        ? { description: method.description }
        : {}),
      ...(method.errors !== undefined
        ? {
            errors: method.errors.map((error) => ({
              code: error.code,
              message: error.message,
              ...(error.data !== undefined
                ? { data: structuredClone(error.data) }
                : {}),
            })),
          }
        : {}),
      ...(method["x-retryable-errors"] !== undefined
        ? { "x-retryable-errors": [...method["x-retryable-errors"]] }
        : {}),
      paramStructure: "by-name" as const,
      params: method.params.map((param) => ({
        name: param.name,
        ...(param.required === true ? { required: true } : {}),
        schema: copySchema(param.schema),
      })),
      result: {
        name: method.result.name,
        schema: copySchema(method.result.schema),
      },
    }));
  const view: OpenRpcDocument = {
    openrpc: document.openrpc,
    info: { title: document.info.title, version: document.info.version },
    methods,
  };
  if (included.size)
    view.components = {
      schemas: Object.fromEntries(
        [...included].map((key) => [key, copySchema(referencedSchema(key))]),
      ),
    };
  return view;
}
