import { createRpcPeerFake } from "forge-ahead-rpc/testing";
import { isJSONRPCResponse, JSONRPCClient } from "json-rpc-2.0";
import { expect, test, vi } from "vitest";

const endpoint = "https://peer.example.test/rpc";

function consumer(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
) {
  const client = new JSONRPCClient(
    async (payload) => {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok)
        throw new Error(`Peer returned HTTP ${response.status}`);
      const reply: unknown = await response.json();
      if (!isJSONRPCResponse(reply)) throw new Error("Invalid RPC reply");
      client.receive(reply);
    },
    () => "greeting-request",
  );
  return {
    greet: (name: string) =>
      client.request("greeting.hello", { name }, undefined),
  };
}

test("returns a scripted result through the real RPC client", async () => {
  const peer = createRpcPeerFake();
  peer.result(endpoint, "Hello Ada");
  await expect(consumer(peer.fetch).greet("Ada")).resolves.toBe("Hello Ada");
});

test("correlates a scripted RPC error through the real client", async () => {
  const peer = createRpcPeerFake();
  peer.error(endpoint, { code: -32010, message: "Greeting unavailable" });
  await expect(consumer(peer.fetch).greet("Ada")).rejects.toMatchObject({
    code: -32010,
    message: "Greeting unavailable",
  });
});

test("models a disconnect as a rejected fetch rather than a response", async () => {
  const peer = createRpcPeerFake();
  peer.disconnect(endpoint);
  await expect(peer.fetch(endpoint)).rejects.toBeInstanceOf(TypeError);
  await expect(consumer(peer.fetch).greet("Ada")).rejects.toThrow(
    "RPC peer disconnected",
  );
});

test("captures outbound HTTP and RPC fields from a Fetch Request", async () => {
  const peer = createRpcPeerFake();
  const url = new URL(endpoint);
  peer.result(url, null);
  const request = new Request(url.href, {
    method: "POST",
    headers: { Authorization: "Bearer synthetic-fixture" },
    body: '{"jsonrpc":"2.0","id":0,"method":"greeting.clear","params":{}}',
  });
  const reply = await peer.fetch(request);
  expect(await reply.json()).toEqual({ jsonrpc: "2.0", id: 0, result: null });
  const [observed] = peer.requests;
  if (!observed) throw new Error("Expected a captured request");
  expect(observed.url).toBe(endpoint);
  expect(observed.method).toBe("POST");
  expect(observed.headers.get("authorization")).toBe(
    "Bearer synthetic-fixture",
  );
  expect(JSON.parse(observed.body)).toEqual({
    jsonrpc: "2.0",
    id: 0,
    method: "greeting.clear",
    params: {},
  });
});

test("isolates scripts and observations and fails closed on unknown URLs", async () => {
  const realFetch = globalThis.fetch;
  const scripted = createRpcPeerFake();
  const other = createRpcPeerFake();
  expect(globalThis.fetch).toBe(realFetch);
  scripted.result(endpoint, "Hello Ada");

  const network = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected real fetch"));
  try {
    await expect(other.fetch(endpoint)).rejects.toThrow(
      "No RPC peer scripted for this endpoint",
    );
    await expect(scripted.fetch(`${endpoint}/unmatched`)).rejects.toThrow(
      "No RPC peer scripted for this endpoint",
    );
    await expect(consumer(scripted.fetch).greet("Ada")).resolves.toBe(
      "Hello Ada",
    );
    expect(scripted.requests).toHaveLength(1);
    expect(other.requests).toHaveLength(0);
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});
