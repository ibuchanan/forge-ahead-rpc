import type { OpenRpcSchema } from "./openrpc";
import { kindOf } from "./schema-profile";

/** Emit TypeScript from a previously checked and resolved schema. */
export function emitSchemaType(schema: OpenRpcSchema): string {
  if (schema.oneOf) return schema.oneOf.map(emitSchemaType).join(" | ");
  if ("const" in schema) return JSON.stringify(schema.const);
  if (schema.enum)
    return schema.enum.map((item) => JSON.stringify(item)).join(" | ");
  const { type } = schema;
  const kind =
    typeof type === "string" || type === undefined ? type : kindOf(type);
  let ts =
    kind === "object"
      ? emitObjectType(schema)
      : kind === "array"
        ? `Array<${schema.items ? emitSchemaType(schema.items) : "unknown"}>`
        : kind === "integer"
          ? "number"
          : (kind ?? "unknown");
  if (Array.isArray(schema.type) && schema.type.length === 2) ts += " | null";
  return ts;
}

function emitObjectType(schema: OpenRpcSchema) {
  const properties = schema.properties ?? {};
  const fields = Object.entries(properties).map(
    ([key, item]) =>
      `${JSON.stringify(key)}${schema.required?.includes(key) ? "" : "?"}: ${emitSchemaType(item)}`,
  );
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(properties, key))
      fields.push(`${JSON.stringify(key)}: unknown`);
  }
  if (schema.additionalProperties !== false)
    fields.push("[key: string]: unknown");
  return fields.length ? `{ ${fields.join("; ")} }` : "Record<string, never>";
}
