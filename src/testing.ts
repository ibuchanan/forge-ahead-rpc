import { createRpcClient, webtriggerTransport } from "./client";
import type { Request } from "./envelope";
import { jsonContentType } from "./webtrigger-request";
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
  const headers = jsonContentType({ ...defaults.headers });
  const client = createRpcClient(webtriggerTransport(handle, context, headers));
  return {
    request(
      input: Omit<Partial<WebtriggerRequest>, "headers"> & {
        headers?: WebtriggerRequest["headers"];
      },
      invocation: { context: ForgeContext | undefined } = { context },
    ) {
      const { headers: supplied, ...fields } = input;
      const requestHeaders = Object.hasOwn(input, "headers")
        ? supplied
        : headers;
      return handle(
        {
          method: "POST",
          ...fields,
          ...(requestHeaders !== undefined && { headers: requestHeaders }),
        },
        invocation.context,
      );
    },
    call(
      method: string,
      params: Request["params"] = {},
      { id = 1 }: { id?: Request["id"] } = {},
    ) {
      return client.call(method, params, { id });
    },
  };
}

export { createRpcPeerFake } from "./testing-peer";
