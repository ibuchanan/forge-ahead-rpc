import { isJSONRPCResponse, JSONRPCClient } from "json-rpc-2.0";

export function createHttpRpcClient(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
  endpoint: string,
  headers: Record<string, string>,
  id?: () => string,
) {
  const client = new JSONRPCClient(async (payload) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Peer HTTP ${response.status}`);
    const reply: unknown = await response.json().catch(() => {
      throw new Error("Peer response was not JSON");
    });
    if (!isJSONRPCResponse(reply)) throw new Error("Invalid RPC reply");
    client.receive(reply);
  }, id);
  return client;
}
