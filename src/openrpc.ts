import { isPlainObject } from "./shapes";
import type { ErrorMember } from "./errors";

type KeywordRule = {
  type?: "string" | "number" | "array" | "object";
  nesting?: "schema" | "map" | "list";
  /** Documentation that never affects validation, with its maximum length in code points. */
  annotation?: number;
  /** Worked values that never affect validation and are omitted from published discovery. */
  examples?: { count: number; serialized: number };
};

/** Shared documentation limits, in Unicode code points as `maxLength` counts them. */
export const annotationLimits = { title: 200, description: 2000 } as const;

/** Schema `examples`: at most `count` values, each at most `serialized` code points as JSON. */
const exampleLimits = { count: 10, serialized: 2000 } as const;

/**
 * Every keyword in the bounded draft-07 schema profile: the type it applies to
 * (`number` covers integer and number; absent means any type), and whether its
 * value holds one schema, a map of schemas, or a list of schemas. Annotation
 * keywords document a schema without constraining it.
 */
const schemaKeywordTable = {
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
} as const satisfies Record<keyof OpenRpcSchema, KeywordRule>;

/** The table entry for a supported keyword, or undefined for any other key. */
export function keywordRule(key: string): KeywordRule | undefined {
  const table: Record<string, KeywordRule> = schemaKeywordTable;
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * Copy a schema's supported keywords in source order, replacing every nested
 * schema with `visit`'s result. `path` locates the child, as in `.items`,
 * `.properties.name`, or `.oneOf[1]`. Unsupported keys are dropped.
 */
export function mapSchema(
  schema: Record<string, unknown>,
  visit: (child: unknown, path: string) => OpenRpcSchema,
): OpenRpcSchema {
  const result: OpenRpcSchema = {};
  for (const key of Object.keys(schema)) {
    const rule = keywordRule(key);
    if (!rule) continue;
    const value = schema[key];
    const nesting = rule.nesting;
    Object.assign(result, {
      [key]:
        nesting === "schema"
          ? visit(value, `.${key}`)
          : nesting === "map" && isPlainObject(value)
            ? // fromEntries defines own properties, so a "__proto__" key survives.
              Object.fromEntries(
                Object.entries(value).map(([name, child]) => [
                  name,
                  visit(child, `.${key}.${name}`),
                ]),
              )
            : nesting === "list" && Array.isArray(value)
              ? value.map((child, index) => visit(child, `.${key}[${index}]`))
              : value,
    });
  }
  return result;
}

export type OpenRpcSchema = {
  $ref?: string;
  type?: string | readonly string[];
  properties?: Record<string, OpenRpcSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  const?: string | boolean | null;
  enum?: readonly (string | boolean)[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  items?: OpenRpcSchema;
  minItems?: number;
  maxItems?: number;
  oneOf?: readonly OpenRpcSchema[];
  title?: string;
  description?: string;
  examples?: readonly JsonValue[];
};

/** Static JSON metadata; not a JSON Schema or executable error definition. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** A catalog error entry: the shared error member, narrowed to JSON-only `data`. */
export type OpenRpcError = ErrorMember & { data?: JsonValue };

export type OpenRpcMethod = {
  name: string;
  summary?: string;
  description?: string;
  paramStructure?: string;
  params: {
    name: string;
    required?: boolean;
    description?: string;
    schema: OpenRpcSchema;
  }[];
  result: { name: string; schema: OpenRpcSchema };
  errors?: OpenRpcError[];
  "x-retryable-errors"?: number[];
  "x-error-remediation"?: {
    description: string;
    actions: Record<string, string>;
  };
  "x-forge-ahead"?: unknown;
};

/** The bounded OpenRPC 1.3.2 profile accepted by the generator and web catalog. */
export type OpenRpcDocument = {
  openrpc: string;
  info: { title: string; version: string };
  methods: OpenRpcMethod[];
  components?: { schemas?: Record<string, OpenRpcSchema> };
  "x-notifications"?: {
    name: string;
    summary?: string;
    description?: string;
    payload: OpenRpcSchema;
  }[];
};
