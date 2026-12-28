import { expect, test } from "bun:test";
import { createRpcPeerFake } from "../src/testing";
import type { WebtriggerRequest, WebtriggerResponse } from "../src/webtrigger";

const endpoint = "https://peer.example.test/rpc";

const post = (peer: ReturnType<typeof createRpcPeerFake>, body?: string) =>
  peer.fetch(endpoint, { method: "POST", body });

test.each([
  ["a string ID", '{"jsonrpc":"2.0","id":"a","method":"m"}', "a"],
  ["a zero ID", '{"jsonrpc":"2.0","id":0,"method":"m"}', 0],
  ["a fractional ID", '{"jsonrpc":"2.0","id":1.5,"method":"m"}', 1.5],
])("result and error replies echo %s", async (_, body, id) => {
  const peer = createRpcPeerFake();
  peer.result(endpoint, "ok");
  expect(await (await post(peer, body)).json()).toEqual({
    jsonrpc: "2.0",
    id,
    result: "ok",
  });
  peer.error(endpoint, { code: -32010, message: "No" });
  expect(await (await post(peer, body)).json()).toEqual({
    jsonrpc: "2.0",
    id,
    error: { code: -32010, message: "No" },
  });
});

test.each([
  ["a non-JSON body", "{", "Scripted RPC reply requires a JSON request body"],
  ["no body", undefined, "Scripted RPC reply requires a JSON request body"],
  [
    "a null ID",
    '{"jsonrpc":"2.0","id":null,"method":"m"}',
    "Scripted RPC reply requires a single request with an ID",
  ],
  [
    "a notification",
    '{"jsonrpc":"2.0","method":"m"}',
    "Scripted RPC reply requires a single request with an ID",
  ],
  [
    "a batch",
    '[{"jsonrpc":"2.0","id":1,"method":"m"}]',
    "Scripted RPC reply requires a single request with an ID",
  ],
  [
    "a JSON null body",
    "null",
    "Scripted RPC reply requires a single request with an ID",
  ],
])("scripted replies reject %s with a TypeError", async (_, body, message) => {
  for (const script of ["result", "error"] as const) {
    const peer = createRpcPeerFake();
    if (script === "result") peer.result(endpoint, "ok");
    else peer.error(endpoint, { code: -32010, message: "No" });
    const failure = await post(peer, body).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe(message);
  }
});

test("webtrigger routing groups repeated query parameters and copies repeated response headers", async () => {
  const seen: WebtriggerRequest[] = [];
  const handle = async (
    request: WebtriggerRequest,
    context: string,
  ): Promise<WebtriggerResponse> => {
    seen.push(request);
    return {
      statusCode: 202,
      headers: { "Content-Type": ["text/plain", context] },
      body: "accepted",
    };
  };
  const url = `${endpoint}?tag=a&tag=b&one=1`;
  const peer = createRpcPeerFake();
  peer.webtrigger(url, handle, "site");
  const response = await peer.fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "text/plain", "X-Request": "r" },
    body: "payload",
  });
  expect(response.status).toBe(202);
  expect(response.headers.get("content-type")).toBe("text/plain, site");
  expect(await response.text()).toBe("accepted");
  expect(seen).toEqual([
    {
      method: "PUT",
      headers: {
        "content-type": ["text/plain"],
        "x-request": ["r"],
      },
      body: "payload",
      queryParameters: { tag: ["a", "b"], one: ["1"] },
    },
  ]);
});

test("replacing a pending script affects only subsequent fetches", async () => {
  const peer = createRpcPeerFake();
  const controller = new AbortController();
  const reason = new Error("stop waiting for the original peer");
  peer.pendingUntilAbort(endpoint);
  const original = peer.fetch(endpoint, { signal: controller.signal });
  const rejected = expect(original).rejects.toBe(reason);

  try {
    peer.raw(endpoint, { body: "replacement" });
    const response = await peer.fetch(endpoint);
    expect(await response.text()).toBe("replacement");
  } finally {
    controller.abort(reason);
    await rejected;
  }
});

test("aborting after a delegated handler starts still returns its response", async () => {
  const peer = createRpcPeerFake();
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<WebtriggerResponse>();
  peer.webtrigger(
    endpoint,
    () => {
      started.resolve();
      return reply.promise;
    },
    undefined,
  );

  const response = peer.fetch(endpoint, { signal: controller.signal });
  await started.promise;
  controller.abort();
  reply.resolve({
    statusCode: 202,
    headers: { "Content-Type": ["text/plain"] },
    body: "accepted",
  });

  const received = await response;
  expect(received.status).toBe(202);
  expect(await received.text()).toBe("accepted");
});

test("a notification reply is scripted as a raw HTTP 204, and there is no empty shortcut", async () => {
  const peer = createRpcPeerFake();
  expect(peer).not.toHaveProperty("empty");
  peer.raw(endpoint, { status: 204 });
  const response = await post(peer, '{"jsonrpc":"2.0","method":"m"}');
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
});
