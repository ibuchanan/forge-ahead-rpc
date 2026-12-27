import {
  createRpcClient,
  jsonContentType,
  type RpcClient,
  webtriggerTransport,
} from "./internal/client";
import type {
  WebtriggerRequest,
  WebtriggerResponse,
} from "./internal/webtrigger-types";

export type HarnessRequest = Omit<Partial<WebtriggerRequest>, "headers"> & {
  headers?: WebtriggerRequest["headers"];
};

/** Bind a webtrigger to test context without replacing its ingress or dispatch. */
export function createRpcTestHarness<ForgeContext>(
  handle: (
    request: WebtriggerRequest,
    context: ForgeContext | undefined,
  ) => Promise<WebtriggerResponse>,
  context: ForgeContext,
  defaults: Pick<WebtriggerRequest, "headers"> = {},
): RpcClient & {
  request(
    input: HarnessRequest,
    invocation?: { context: ForgeContext | undefined },
  ): Promise<WebtriggerResponse>;
} {
  const headers = { ...defaults.headers };
  const client = createRpcClient(webtriggerTransport(handle, context, headers));
  return {
    request(input, invocation = { context }) {
      const { headers: supplied, ...fields } = input;
      const requestHeaders = Object.hasOwn(input, "headers")
        ? supplied
        : jsonContentType(headers);
      return handle(
        {
          method: "POST",
          ...fields,
          ...(requestHeaders !== undefined && { headers: requestHeaders }),
        },
        invocation.context,
      );
    },
    call: client.call,
  };
}

export type {
  RpcCallOptions,
  RpcClient,
  RpcClientFailure,
  RpcError,
} from "./internal/client";
export type { ErrorMember } from "./internal/errors";
export type { ObservedRequest, RpcPeerFake } from "./internal/testing-peer";
export { createRpcPeerFake } from "./internal/testing-peer";
export type {
  WebtriggerRequest,
  WebtriggerResponse,
} from "./internal/webtrigger-types";

/** Record outbound notification deliveries in call order. */
export function createRecordingSend<Envelope = unknown>() {
  const envelopes: Envelope[] = [];
  return {
    envelopes: envelopes as readonly Envelope[],
    send(envelope: Envelope): void {
      envelopes.push(envelope);
    },
  };
}
