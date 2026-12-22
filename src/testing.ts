import type { Request } from "./envelope";
import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

/** Bind a webtrigger to test context without replacing its ingress or dispatch. */
export function createRpcTestHarness<ForgeContext>(
  handle: (
    request: WebtriggerRequest,
    context: ForgeContext | undefined,
  ) => Promise<WebtriggerResponse>,
  context: ForgeContext,
  defaults: Pick<WebtriggerRequest, "headers"> = {},
) {
  const headers = { ...defaults.headers };
  if (
    !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")
  )
    headers["Content-Type"] = ["application/json"];
  const request = (
    input: Omit<Partial<WebtriggerRequest>, "headers"> & {
      headers?: WebtriggerRequest["headers"];
    },
    invocation: { context: ForgeContext | undefined } = { context },
  ) => {
    const { headers: supplied, ...fields } = input;
    const requestHeaders = Object.hasOwn(input, "headers") ? supplied : headers;
    return handle(
      {
        method: "POST",
        ...fields,
        ...(requestHeaders !== undefined && { headers: requestHeaders }),
      },
      invocation.context,
    );
  };
  return {
    request,
    async call(
      method: string,
      params: Request["params"] = {},
      { id = 1 }: { id?: Request["id"] } = {},
    ) {
      const response = await request({
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id }),
      });
      if (response.statusCode !== 200)
        throw Object.assign(
          new Error(
            `Webtrigger rejected the test request (HTTP ${response.statusCode})`,
          ),
          { kind: "http", status: response.statusCode },
        );
      return decodeResponse(response.body, id);
    },
  };
}

function decodeResponse(body: string, id: Request["id"]): unknown {
  const envelope = readEnvelope(body, id);
  const hasResult = Object.hasOwn(envelope, "result");
  const hasError = Object.hasOwn(envelope, "error");
  if (hasResult === hasError) throw invalidResponse();
  if (hasResult) return envelope["result"];
  throw rpcFailure(envelope["error"]);
}

function rpcFailure(error: unknown): Error {
  if (
    !isObject(error) ||
    !Number.isInteger(error["code"]) ||
    typeof error["message"] !== "string"
  )
    return invalidResponse();
  const code = error["code"];
  return Object.assign(new Error(`JSON-RPC test call failed (code ${code})`), {
    kind: "rpc",
    code,
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidResponse() {
  return Object.assign(
    new Error("Invalid or uncorrelated JSON-RPC test response"),
    {
      kind: "invalid-response",
    },
  );
}

function readEnvelope(body: string, id: Request["id"]) {
  const parsed = readJson(body);
  if (!isObject(parsed) || parsed["jsonrpc"] !== "2.0" || parsed["id"] !== id)
    throw invalidResponse();
  return parsed;
}

function readJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // Parser errors may quote untrusted response text.
    throw invalidResponse();
  }
}

export { createRpcPeerFake } from "./testing-peer";
