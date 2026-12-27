import {
  err,
  fromPromise,
  ok,
  type Result,
  type ResultAsync,
} from "@forge-ahead/errors";
import { RpcConfigurationError } from "./configuration-error";
import type { ErrorMember } from "./errors";
import { failureError } from "./failure";
import { isPlainObject } from "./shapes";
import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

type Request = { params: Record<string, unknown>; id: string | number };

/** Default a JSON Content-Type unless the caller supplied one in any letter case. */
export function jsonContentType(
  headers: Record<string, string[]>,
): Record<string, string[]> {
  return Object.keys(headers).some(
    (name) => name.toLowerCase() === "content-type",
  )
    ? headers
    : { "Content-Type": ["application/json"], ...headers };
}

/** Carries one serialized JSON-RPC request and returns the raw HTTP reply. */
export type RpcTransport = (
  body: string,
) => Promise<{ status: number; body: string }>;

/** Calls Commands by name and returns the decoded reply. */
export interface RpcClient {
  call(
    method: string,
    params?: Request["params"],
    options?: { id?: Request["id"] },
  ): ResultAsync<unknown, RpcClientFailure>;
}

/** Call Commands by name over any transport, decoding the correlated reply. */
export function createRpcClient(transport: RpcTransport): RpcClient {
  let next = 1;
  return {
    call(
      method: string,
      params: Request["params"] = {},
      { id = next++ }: { id?: Request["id"] } = {},
    ): ResultAsync<unknown, RpcClientFailure> {
      const send = async () =>
        transport(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
      return fromPromise(send(), transportFailure).andThen((reply) => {
        if (reply.status !== 200)
          return err(
            failureError(
              `RPC endpoint rejected the request (HTTP ${reply.status})`,
              { kind: "http", status: reply.status },
            ),
          );
        return decodeResponse(reply.body, id);
      });
    },
  };
}

/** The JSON-RPC `error` member of a failed response. */
export type RpcError = ErrorMember;

/** Why a call failed; error text never quotes the response body. */
export type RpcClientFailure = Error &
  (
    | { kind: "http"; status: number }
    | { kind: "rpc"; code: number; error: RpcError }
    | { kind: "invalid-response" }
    | { kind: "transport"; cause: unknown }
  );

function transportFailure(cause: unknown): RpcClientFailure {
  return failureError(
    "RPC transport failed before a response",
    { kind: "transport", cause },
    { cause },
  );
}

function decodeResponse(
  body: string,
  id: Request["id"],
): Result<unknown, RpcClientFailure> {
  const envelope = readJson(body);
  if (
    !isPlainObject(envelope) ||
    envelope["jsonrpc"] !== "2.0" ||
    envelope["id"] !== id
  )
    return err(invalidResponse());
  const hasResult = Object.hasOwn(envelope, "result");
  if (hasResult === Object.hasOwn(envelope, "error"))
    return err(invalidResponse());
  return hasResult
    ? ok(envelope["result"])
    : err(rpcFailure(envelope["error"]));
}

function rpcFailure(error: unknown): RpcClientFailure {
  if (
    !isPlainObject(error) ||
    !Number.isInteger(error["code"]) ||
    typeof error["message"] !== "string"
  )
    return invalidResponse();
  const code = error["code"] as number;
  return failureError(`JSON-RPC call failed (code ${code})`, {
    kind: "rpc",
    code,
    error: {
      code,
      message: error["message"],
      ...(Object.hasOwn(error, "data") && { data: error["data"] }),
    },
  });
}

function invalidResponse(): RpcClientFailure {
  return failureError("Invalid or uncorrelated JSON-RPC response", {
    kind: "invalid-response",
  });
}

function readJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // Parser errors may quote untrusted response text.
    return undefined;
  }
}

/** Send requests to an in-process webtrigger handler with fixed context. */
export function webtriggerTransport<Context>(
  handle: (
    request: WebtriggerRequest,
    context: Context,
  ) => Promise<WebtriggerResponse>,
  context: Context,
  headers: Record<string, string | string[]> = {},
): RpcTransport {
  const forgeHeaders = jsonContentType(
    Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [
        name,
        typeof value === "string" ? [value] : value,
      ]),
    ),
  );
  return async (body) => {
    const response = await handle(
      { method: "POST", headers: forgeHeaders, body },
      context,
    );
    return { status: response.statusCode, body: response.body };
  };
}

/** Send requests to a deployed HTTPS endpoint, refusing redirects. */
export function fetchTransport({
  endpoint,
  headers = {},
  timeoutMs = 10_000,
  fetch = globalThis.fetch,
}: {
  endpoint: string | URL;
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}): RpcTransport {
  const url = httpsUrl(endpoint);
  return async (body) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: await response.text() };
  };
}

function httpsUrl(endpoint: string | URL): string {
  const url = URL.canParse(String(endpoint)) ? new URL(endpoint) : null;
  if (url?.protocol !== "https:")
    throw new RpcConfigurationError(
      "config-invalid",
      "RPC endpoint must be an HTTPS URL",
    );
  return url.href;
}
