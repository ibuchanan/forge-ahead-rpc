import type { Result } from "@forge-ahead/errors";
import { requiredError } from "./errors";
import { type ErrorMember, isPlainObject } from "./shapes";

export type Request = {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
  id: string | number;
};
export type Response =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | {
      jsonrpc: "2.0";
      id: string | number | null;
      error: ErrorMember;
    };

/** Parse and validate the single-call JSON-RPC envelope without executing it. */
export function validateEnvelope(
  request: unknown,
  errors: ReadonlyMap<string, ErrorMember>,
): { request: Request } | { response: Response } {
  let parsed: unknown = request;
  if (typeof request === "string") {
    try {
      parsed = JSON.parse(request);
    } catch {
      return {
        response: {
          jsonrpc: "2.0",
          id: null,
          error: requiredError(errors, "parse-error"),
        },
      };
    }
  }
  const value = isPlainObject(parsed) ? parsed : null;
  const id =
    typeof value?.["id"] === "string" ||
    (typeof value?.["id"] === "number" && Number.isFinite(value["id"]))
      ? (value["id"] as string | number)
      : null;
  if (
    !value ||
    Object.keys(value).some(
      (key) => !["jsonrpc", "method", "params", "id"].includes(key),
    ) ||
    value["jsonrpc"] !== "2.0" ||
    typeof value["method"] !== "string" ||
    !value["method"] ||
    id === null ||
    !isPlainObject(value["params"])
  ) {
    return {
      response: {
        jsonrpc: "2.0",
        id,
        error: requiredError(errors, "invalid-request"),
      },
    };
  }
  return { request: value as Request };
}

/** Frame a Command outcome as the response to a validated call. */
export function respond(
  id: string | number,
  outcome: Result<unknown, ErrorMember>,
): Response {
  return outcome.isOk()
    ? { jsonrpc: "2.0", id, result: outcome.value ?? null }
    : { jsonrpc: "2.0", id, error: outcome.error };
}
