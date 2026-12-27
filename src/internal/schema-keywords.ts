import type { OpenRpcSchema } from "./openrpc";
import { isPlainObject, ownValue } from "./shapes";

export type SchemaRecord = Record<string, unknown>;
type KeywordRule = {
  type?: "string" | "number" | "array" | "object";
  nesting?: "schema" | "map" | "list";
  annotation?: number;
  examples?: { count: number; serialized: number };
  external?: "metadata" | "constraint";
};

export const annotationLimits = { title: 200, description: 2000 } as const;
const exampleLimits = { count: 10, serialized: 2000 } as const;
const schemaKeywordTable: Record<string, KeywordRule> = {
  $ref: {},
  type: {},
  properties: { type: "object", nesting: "map" },
  required: { type: "object" },
  additionalProperties: { type: "object" },
  const: {},
  enum: {},
  minLength: { type: "string" },
  maxLength: { type: "string" },
  pattern: { type: "string" },
  minimum: { type: "number" },
  maximum: { type: "number" },
  items: { type: "array", nesting: "schema" },
  minItems: { type: "array" },
  maxItems: { type: "array" },
  oneOf: { nesting: "list" },
  title: { annotation: annotationLimits.title },
  description: { annotation: annotationLimits.description },
  examples: { examples: exampleLimits },
  $schema: { external: "metadata" },
  $id: { external: "metadata" },
  $comment: { external: "metadata" },
  definitions: { external: "metadata" },
  default: { external: "metadata" },
  readOnly: { external: "metadata" },
  writeOnly: { external: "metadata" },
  uniqueItems: { external: "constraint" },
  exclusiveMinimum: { external: "constraint" },
  exclusiveMaximum: { external: "constraint" },
  multipleOf: { external: "constraint" },
  minProperties: { external: "constraint" },
  maxProperties: { external: "constraint" },
};

export function keywordRule(key: string): KeywordRule | undefined {
  return ownValue(schemaKeywordTable, key);
}

/** Project nested schemas in source order without copying external-only keywords. */
export function mapSchema(
  schema: SchemaRecord,
  visit: (value: unknown, suffix: string) => OpenRpcSchema,
): OpenRpcSchema {
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      const rule = keywordRule(key);
      if (!rule || rule.external) return [];
      switch (rule.nesting) {
        case "schema":
          return [[key, visit(value, `.${key}`)]];
        case "map":
          if (isPlainObject(value))
            return [
              [
                key,
                Object.fromEntries(
                  Object.entries(value).map(([name, child]) => [
                    name,
                    visit(child, `.${key}.${name}`),
                  ]),
                ),
              ],
            ];
          break;
        case "list":
          if (Array.isArray(value))
            return [
              [
                key,
                value.map((child, index) => visit(child, `.${key}[${index}]`)),
              ],
            ];
      }
      return [[key, value]];
    }),
  );
}

/** The non-null member of a declared type list, or "null" when there is none. */
export function kindOf(types: readonly unknown[]): string {
  return (
    (types.find((type) => type !== "null") as string | undefined) ?? "null"
  );
}

export const isNullable = (types: readonly unknown[]) => types.includes("null");

export function scalarKind(value: unknown) {
  if (value === null) return "null";
  const kind = typeof value;
  return kind === "string" || kind === "boolean" || kind === "number"
    ? kind
    : undefined;
}
