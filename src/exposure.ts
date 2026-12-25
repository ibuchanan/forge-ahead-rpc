import { mapSchema, type OpenRpcDocument, type OpenRpcSchema } from "./openrpc";
import { isPlainObject } from "./shapes";

/** Project selected methods and transitively referenced schemas; strip private metadata. */
export function webDocument(
  document: OpenRpcDocument,
  names: { has(name: string): boolean },
): OpenRpcDocument {
  const schemas = document.components?.schemas ?? {};
  /** Referenced components in first-reference order, each copied once. */
  const components = new Map<string, OpenRpcSchema>();
  const copySchema = (value: unknown): OpenRpcSchema => {
    const schema = isPlainObject(value) ? value : {};
    if (schema["$ref"] === undefined) {
      // Schema examples stay in the catalog; method examples carry published worked values.
      const { examples: _examples, ...copy } = mapSchema(schema, copySchema);
      return copy;
    }
    const ref = String(schema["$ref"]);
    const key = ref.slice("#/components/schemas/".length);
    if (!components.has(key)) {
      const component = schemas[key];
      if (!component) throw new Error(`unresolved schema ${key}`);
      // Reserve the slot first so a self-referencing component terminates.
      components.set(key, {});
      components.set(key, copySchema(component));
    }
    return { $ref: ref };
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
        ...(typeof param.description === "string"
          ? { description: param.description }
          : {}),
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
  if (components.size)
    view.components = { schemas: Object.fromEntries(components) };
  return view;
}
