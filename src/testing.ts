import { createRpcClient, type RpcClientFailure } from "./client";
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
  const client = createRpcClient(async (body) => {
    const response = await request({ body });
    return { status: response.statusCode, body: response.body };
  });
  return {
    request,
    call(
      method: string,
      params: Request["params"] = {},
      { id = 1 }: { id?: Request["id"] } = {},
    ) {
      return client.call(method, params, { id }).catch(relabel);
    },
  };
}

/** Keep the harness's test-specific wording on the shared client failures. */
function relabel(failure: RpcClientFailure): never {
  if (failure.kind === "http")
    failure.message = `Webtrigger rejected the test request (HTTP ${failure.status})`;
  else if (failure.kind === "rpc")
    failure.message = `JSON-RPC test call failed (code ${failure.code})`;
  else if (failure.kind === "invalid-response")
    failure.message = "Invalid or uncorrelated JSON-RPC test response";
  throw failure;
}

export { createRpcPeerFake } from "./testing-peer";
