import { createRpcClient, fetchTransport } from "forge-ahead-rpc/client";
import { createRpcPeerFake } from "forge-ahead-rpc/testing";
import { expect, test, vi } from "vitest";
import { createHttpRpcClient } from "./client.support.mjs";

const endpoint = "https://peer.example.test/rpc";

test("stays pending until the client aborts on its own deadline", async () => {
  vi.useFakeTimers();
  try {
    const peer = createRpcPeerFake();
    peer.pendingUntilAbort(endpoint);
    const controller = new AbortController();
    const deadline = new Error("Client deadline exceeded");
    setTimeout(() => controller.abort(deadline), 50);
    const settled = vi.fn();
    const reply = peer.fetch(endpoint, { signal: controller.signal });
    void reply.then(settled, settled);
    await vi.advanceTimersByTimeAsync(49);
    expect(settled).not.toHaveBeenCalled();
    const rejection = expect(reply).rejects.toBe(deadline);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    await expect(
      peer.fetch(endpoint, { signal: controller.signal }),
    ).rejects.toBe(deadline);
  } finally {
    vi.useRealTimers();
  }
});

test("distinguishes a peer HTTP failure from decode and transport failures", async () => {
  const peer = createRpcPeerFake();
  const client = createRpcClient(
    fetchTransport({ endpoint, fetch: peer.fetch }),
  );
  peer.raw(endpoint, { status: 503, body: "Maintenance" });
  expect(await client.call("greeting.hello")).toMatchObject({
    error: { kind: "http", status: 503 },
  });
  peer.raw(endpoint, { body: "Not JSON" });
  expect(await client.call("greeting.hello")).toMatchObject({
    error: { kind: "invalid-response" },
  });
  peer.disconnect(endpoint);
  expect(await client.call("greeting.hello")).toMatchObject({
    error: { kind: "transport", cause: { message: "RPC peer disconnected" } },
  });
});

test("returns no RPC response object for a peer notification", async () => {
  const peer = createRpcPeerFake();
  peer.raw(endpoint, { status: 204 });
  const response = await post(peer, {
    jsonrpc: "2.0",
    method: "document.changed",
  });
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
});

function post(peer: ReturnType<typeof createRpcPeerFake>, envelope: unknown) {
  return peer.fetch(endpoint, {
    method: "POST",
    body: JSON.stringify(envelope),
  });
}

test("correlates an application error with optional data", async () => {
  const peer = createRpcPeerFake();
  peer.error(endpoint, {
    code: -32010,
    message: "Document unavailable",
    data: { retryable: false },
  });
  const client = createHttpRpcClient(peer.fetch, endpoint, {});
  await expect(
    client.request("document.get", {}, undefined),
  ).rejects.toMatchObject({
    code: -32010,
    message: "Document unavailable",
    data: { retryable: false },
  });
});

test.each([
  ["positional", { params: ["Ada"] }],
  ["omitted", {}],
])("correlates a null result with %s params", async (_, fields) => {
  const peer = createRpcPeerFake();
  peer.result(endpoint, null);
  const response = await post(peer, {
    jsonrpc: "2.0",
    method: "document.get",
    id: 8,
    ...fields,
  });
  expect(await response.json()).toEqual({
    jsonrpc: "2.0",
    id: 8,
    result: null,
  });
});

const invalidRequest = {
  jsonrpc: "2.0",
  id: null,
  error: { code: -32600, message: "Invalid Request" },
};
const call = { jsonrpc: "2.0", method: "document.get", id: 8 };
const found = { jsonrpc: "2.0", id: 8, result: "retained" };

test.each([
  ["mixed batch", [call, 7], [found, invalidRequest]],
  ["empty batch", [], invalidRequest],
])("accepts an explicit peer reply for a %s", async (_, batch, reply) => {
  const peer = createRpcPeerFake();
  peer.raw(endpoint, {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reply),
  });
  const response = await post(peer, batch);
  expect(await response.json()).toEqual(reply);
});

test("preserves exact raw fields including a deliberately mismatched ID", async () => {
  const peer = createRpcPeerFake();
  const body = '{"jsonrpc":"2.0","id":"unrelated","result":null}';
  peer.raw(endpoint, { status: 202, headers: { "X-Fixture": "raw" }, body });
  const response = await post(peer, call);
  expect(response.status).toBe(202);
  expect(response.headers.get("X-Fixture")).toBe("raw");
  expect(await response.text()).toBe(body);
});
