import type { Request as RpcRequest } from "./envelope";

type PeerScript = (body: string) => Response;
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
    const body = await request.text();
    const { url, method, headers } = request;
    requests.push({ url, method, headers, body });
    return script(body);
  };
  return {
    fetch,
    get requests(): readonly ObservedRequest[] {
      return requests.slice();
    },
    result(endpoint: string | URL, result: unknown) {
      scripts.set(new URL(endpoint).href, (body) =>
        Response.json({ jsonrpc: "2.0", id: requestId(body), result }),
      );
    },
    error(endpoint: string | URL, error: { code: number; message: string }) {
      scripts.set(new URL(endpoint).href, (body) =>
        Response.json({ jsonrpc: "2.0", id: requestId(body), error }),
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
