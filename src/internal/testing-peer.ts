import type { ErrorMember } from "./errors";
import { isRequestId } from "./shapes";

import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

type PeerScript = (
  observed: ObservedRequest,
  request: Request,
) => Response | Promise<Response>;
export type ObservedRequest = Pick<Request, "url" | "method" | "headers"> & {
  body: string;
};

/** A scriptable HTTP peer and its record of observed requests. */
export type RpcPeerFake = {
  fetch: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
  readonly requests: readonly ObservedRequest[];
  result(endpoint: string | URL, result: unknown): void;
  error(endpoint: string | URL, error: ErrorMember): void;
  /** Route this peer to a local handler with independently supplied context. */
  webtrigger<Context>(
    endpoint: string | URL,
    handle: (
      request: WebtriggerRequest,
      context: Context,
    ) => Promise<WebtriggerResponse>,
    context: Context,
  ): void;
  /** Script exact HTTP fields without interpreting the request envelope. */
  raw(
    endpoint: string | URL,
    init: ResponseInit & { body?: string | null },
  ): void;
  pendingUntilAbort(endpoint: string | URL): void;
  disconnect(endpoint: string | URL): void;
};

/** Script an HTTP peer without replacing global fetch or opening a connection. */
export function createRpcPeerFake(): RpcPeerFake {
  const scripts = new Map<string, PeerScript>();
  const requests: ObservedRequest[] = [];
  const script = (endpoint: string | URL, reply: PeerScript) => {
    scripts.set(new URL(endpoint).href, reply);
  };
  const reply =
    (member: { result: unknown } | { error: ErrorMember }): PeerScript =>
    ({ body }) =>
      Response.json({ jsonrpc: "2.0", id: requestId(body), ...member });
  const fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    // Fetch accepts any RequestInfo or URL; Bun's typings split the overloads.
    const request = new Request(input as string, init);
    const scripted = scripts.get(request.url);
    if (!scripted)
      throw new TypeError("No RPC peer scripted for this endpoint");
    request.signal.throwIfAborted();
    const body = await request.text();
    const { url, method, headers } = request;
    const observed = { url, method, headers, body };
    requests.push(observed);
    return scripted(observed, request);
  };
  return {
    fetch,
    get requests(): readonly ObservedRequest[] {
      return requests.slice();
    },
    result(endpoint: string | URL, result: unknown) {
      script(endpoint, reply({ result }));
    },
    error(endpoint: string | URL, error: ErrorMember) {
      script(endpoint, reply({ error }));
    },
    /** Route this peer to a local handler with independently supplied context. */
    webtrigger<Context>(
      endpoint: string | URL,
      handle: (
        request: WebtriggerRequest,
        context: Context,
      ) => Promise<WebtriggerResponse>,
      context: Context,
    ) {
      script(endpoint, async (observed, request) =>
        fetchResponse(
          await handle(forgeRequest(observed, request.body !== null), context),
        ),
      );
    },
    /** Script exact HTTP fields without interpreting the request envelope. */
    raw(
      endpoint: string | URL,
      { body = null, ...init }: ResponseInit & { body?: string | null },
    ) {
      script(endpoint, () => new Response(body, init));
    },
    pendingUntilAbort(endpoint: string | URL) {
      script(endpoint, (_, request) => untilAbort(request.signal));
    },
    disconnect(endpoint: string | URL) {
      script(endpoint, () => {
        throw new TypeError("RPC peer disconnected");
      });
    },
  };
}

/** Read a single request's string or finite-number ID for a scripted reply. */
function requestId(body: string): string | number {
  let id: unknown;
  try {
    id = JSON.parse(body)?.id;
  } catch {
    throw new TypeError("Scripted RPC reply requires a JSON request body");
  }
  if (isRequestId(id)) return id;
  throw new TypeError(
    "Scripted RPC reply requires a single request with an ID",
  );
}

function forgeRequest(
  { url, method, headers, body }: ObservedRequest,
  hasBody: boolean,
): WebtriggerRequest {
  const query = new URL(url).searchParams;
  return {
    method,
    headers: Object.fromEntries(
      [...headers].map(([name, value]) => [name, [value]]),
    ),
    ...(hasBody && { body }),
    queryParameters: Object.fromEntries(
      [...new Set(query.keys())].map((name) => [name, query.getAll(name)]),
    ),
  };
}

function fetchResponse({
  statusCode: status,
  headers,
  body,
}: WebtriggerResponse): Response {
  return new Response(body, {
    status,
    headers: Object.entries(headers).flatMap(([name, values]) =>
      values.map((value): [string, string] => [name, value]),
    ),
  });
}

function untilAbort(signal: AbortSignal): Promise<never> {
  signal.throwIfAborted();
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}
