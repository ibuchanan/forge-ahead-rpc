import { fail, object } from "./catalog-validation";
import type { OpenRpcSchema } from "./openrpc";

export type Walk = (value: unknown, where: string) => OpenRpcSchema;

/** Guard the active path, not sibling visits to a shared schema. */
export function walkSchemas(
  project: (
    schema: Record<string, unknown>,
    where: string,
    walk: Walk,
  ) => OpenRpcSchema,
): Walk {
  const ancestors = new Set<object>();
  function walk(value: unknown, where: string): OpenRpcSchema {
    const schema = object(value, where);
    if (ancestors.has(schema)) fail(where, "circular schema or $ref");
    ancestors.add(schema);
    try {
      return project(schema, where, walk);
    } finally {
      ancestors.delete(schema);
    }
  }
  return walk;
}

const componentPrefix = "#/components/schemas/";
export const componentPointer = (name: string) => `${componentPrefix}${name}`;

export function componentName(
  ref: unknown,
  schemas: Record<string, unknown>,
  where: string,
) {
  const name =
    typeof ref === "string" && ref.startsWith(componentPrefix)
      ? ref.slice(componentPrefix.length)
      : "";
  if (!Object.hasOwn(schemas, name))
    fail(where, `unresolved or external reference ${String(ref)}`);
  return name;
}

export function inlineReferences(
  target: (ref: string, where: string) => { value: unknown; where: string },
) {
  return (ref: string, where: string, walk: Walk) => {
    const resolved = target(ref, where);
    return walk(resolved.value, resolved.where);
  };
}
