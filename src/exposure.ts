import { mapSchema, type OpenRpcDocument, type OpenRpcSchema } from "./openrpc";

/** Project selected methods and transitively referenced schemas; strip private metadata. */
export function webDocument(
  document: OpenRpcDocument,
  names: { has(name: string): boolean },
): OpenRpcDocument {
  const schemas = document.components?.schemas ?? {};
  /** Referenced components in first-reference order, each copied once. */
  const components = new Map<string, OpenRpcSchema>();
  const copySchema = (schema: OpenRpcSchema): OpenRpcSchema => {
    if (schema["$ref"] === undefined) {
      // Schema examples stay in the catalog; method examples carry published worked values.
      const { examples: _examples, ...copy } = mapSchema(schema, (child) =>
        copySchema(child as OpenRpcSchema),
      );
      return copy;
    }
    const ref = schema["$ref"];
    const key = ref.slice("#/components/schemas/".length);
    if (!components.has(key)) {
      // Reserve the slot first so a self-referencing component terminates.
      components.set(key, {});
      const component = schemas[key] as OpenRpcSchema;
      components.set(key, copySchema(component));
    }
    return { $ref: ref };
  };
  const methods = document.methods
    .filter((method) => names.has(method.name))
    .map((method) => ({
      name: method.name,
      ...(method.summary !== undefined ? { summary: method.summary } : {}),
      ...(method.description !== undefined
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
