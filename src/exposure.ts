import type { Mode, ReviewedPolicy } from "./catalog";
import { copyDefined } from "./shapes";
import { mapSchema, type OpenRpcDocument, type OpenRpcSchema } from "./openrpc";

export type ExposureStates = {
  reviewed: ReadonlyMap<string, ReviewedPolicy>;
  served: ReadonlyMap<string, ReviewedPolicy>;
  selected: ReadonlyMap<string, ReviewedPolicy>;
};

/** Resolve reviewed methods through routability and the installation's reviewed mode. */
export function exposureStates(
  reviewed: ReadonlyMap<string, ReviewedPolicy>,
  routable: (name: string) => boolean,
  selection: Record<string, Mode>,
): ExposureStates {
  const served = new Map<string, ReviewedPolicy>();
  const selected = new Map<string, ReviewedPolicy>();
  for (const [name, policy] of reviewed) {
    if (!routable(name)) continue;
    served.set(name, policy);
    if (!Object.hasOwn(selection, name)) continue;
    if (selection[name] !== policy.execution)
      throw new Error(`selection mode mismatch for ${name}`);
    selected.set(name, policy);
  }
  return { reviewed, served, selected };
}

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
      ...copyDefined(method, ["summary", "description"]),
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
      ...copyDefined(method, ["x-retryable-errors", "x-error-remediation"], {
        "x-retryable-errors": (errors) => [...(errors ?? [])],
        "x-error-remediation": (remediation) => structuredClone(remediation),
      }),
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
