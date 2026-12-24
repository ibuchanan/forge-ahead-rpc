import type { ErrorMember } from "./shapes";

/** Keywords supported by the bounded draft-07 schema profile. */
export const schemaKeywords = [
  "$ref",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "const",
  "enum",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "items",
  "minItems",
  "maxItems",
  "oneOf",
] as const;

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
  params: { name: string; required?: boolean; schema: OpenRpcSchema }[];
  result: { name: string; schema: OpenRpcSchema };
  errors?: OpenRpcError[];
  "x-retryable-errors"?: number[];
  "x-forge-ahead"?: unknown;
};

/** The bounded OpenRPC 1.3.2 profile accepted by the generator and web catalog. */
export type OpenRpcDocument = {
  openrpc: string;
  info: { title: string; version: string };
  methods: OpenRpcMethod[];
  components?: { schemas?: Record<string, OpenRpcSchema> };
};
