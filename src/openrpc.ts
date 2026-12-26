import type { ErrorMember } from "./errors";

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
