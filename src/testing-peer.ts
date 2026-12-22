import type { Request as RpcRequest } from "./envelope";

import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

type PeerScript = (
  observed: ObservedRequest,
  request: Request,
) => Response | Promise<Response>;
type ObservedRequest = Pick<Request, "url" | "method" | "headers"> & {
  body: string;
};

/** Script an HTTP peer without replacing global fetch or opening a connection. */
export function createRpcPeerFake() {
  const scripts = new Map<string, PeerScript>();
  const requests: ObservedRequest[] = [];
  const fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const request = normalizeRequest(input, init);
    const script = scripts.get(request.url);
    if (!script) throw new TypeError("No RPC peer scripted for this endpoint");
    request.signal.throwIfAborted();
    const body = await request.text();
    const { url, method, headers } = request;
    const observed = { url, method, headers, body };
    requests.push(observed);
    return script(observed, request);
  };
  return {
    fetch,
    get requests(): readonly ObservedRequest[] {
      return requests.slice();
    },
    result(endpoint: string | URL, result: unknown) {
      scripts.set(new URL(endpoint).href, ({ body }) =>
        Response.json({ jsonrpc: "2.0", id: requestId(body), result }),
      );
    },
    error(
      endpoint: string | URL,
      error: { code: number; message: string; data?: unknown },
    ) {
      scripts.set(new URL(endpoint).href, ({ body }) =>
        Response.json({ jsonrpc: "2.0", id: requestId(body), error }),
      );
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
      scripts.set(new URL(endpoint).href, async (observed, request) =>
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
      scripts.set(new URL(endpoint).href, () => new Response(body, init));
    },
    empty(endpoint: string | URL) {
      scripts.set(
        new URL(endpoint).href,
        () => new Response(null, { status: 204 }),
      );
    },
    pendingUntilAbort(endpoint: string | URL) {
      scripts.set(new URL(endpoint).href, (_, request) =>
        untilAbort(request.signal),
      );
    },
    disconnect(endpoint: string | URL) {
      scripts.set(new URL(endpoint).href, () => {
        throw new TypeError("RPC peer disconnected");
      });
    },
  };
}

function requestId(body: string): RpcRequest["id"] {
  const request = parseRequest(body);
  const id = request?.id;
  if (typeof id === "string" || isNumericId(id)) return id;
  throw new TypeError(
    "Scripted RPC reply requires a single request with an ID",
  );
}

function parseRequest(body: string): Partial<RpcRequest> | null {
  try {
    return JSON.parse(body);
  } catch {
    throw new TypeError("Scripted RPC reply requires a JSON request body");
  }
}

function isNumericId(id: unknown): id is number {
  return typeof id === "number" && Number.isFinite(id);
}

function normalizeRequest(input: string | URL | Request, init?: RequestInit) {
  if (input instanceof Request) return new Request(input, init);
  return new Request(String(input), init);
}

function forgeRequest(
  { url, method, headers, body }: ObservedRequest,
  hasBody: boolean,
): WebtriggerRequest {
  const query = new Map<string, string[]>();
  for (const [name, value] of new URL(url).searchParams) {
    const values = query.get(name) ?? [];
    values.push(value);
    query.set(name, values);
  }
  return {
    method,
    headers: Object.fromEntries(
      [...headers].map(([name, value]) => [name, [value]]),
    ),
    ...(hasBody && { body }),
    queryParameters: Object.fromEntries(query),
  };
}

function fetchResponse(response: WebtriggerResponse): Response {
  const headers = new Headers();
  for (const [name, values] of Object.entries(response.headers)) {
    for (const value of values) headers.append(name, value);
  }
  return new Response(response.body, { status: response.statusCode, headers });
}

function untilAbort(signal: AbortSignal): Promise<never> {
  signal.throwIfAborted();
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}
