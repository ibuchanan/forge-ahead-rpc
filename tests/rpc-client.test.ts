import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import {
  createRpcClient,
  fetchTransport,
  webtriggerTransport,
} from "../src/client-entry";
import { createRpcPeerFake } from "../src/testing";
import type { WebtriggerRequest } from "../src/webtrigger";
import { createWebtrigger } from "../src/webtrigger";

type Context = { installation: string };

const catalog = {
  openrpc: "1.3.2",
  info: { title: "RPC client", version: "1" },
  methods: [
    {
      name: "greeting.hello",
      paramStructure: "by-name",
      params: [],
      result: { name: "greeting", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
  ],
};

const handle = createWebtrigger({
  catalog,
  reviewedPolicy: {
    "greeting.hello": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
  },
  handlers: {
    "greeting.hello": async (input: { name: string }, context: Context) =>
      input.name === "nobody"
        ? err("nobody-home")
        : ok(`Hello ${input.name} from ${context.installation}`),
  },
  errorCatalog: { "nobody-home": { title: "Nobody home", code: -32010 } },
  inputValidators: {
    "greeting.hello": (input) =>
      typeof (input as { name?: unknown }).name === "string",
  },
  outputValidators: {
    "greeting.hello": (output) => typeof output === "string",
  },
  selection: () => ({ "greeting.hello": "asApp" }),
  authorize: () => true,
  installation: (context: Context) => context.installation,
  authenticate: async (authorization) =>
    authorization === "Bearer synthetic-client"
      ? { kind: "authenticated", principal: { accountId: "client" } }
      : { kind: "unauthorized" },
  context: (installation) => ({ installation }),
});

const local = webtriggerTransport(
  handle,
  { installation: "test-site" },
  { Authorization: "Bearer synthetic-client" },
);

test("calls a Command through a local webtrigger and returns its result", async () => {
  const rpc = createRpcClient(local);
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toEqual(
    ok("Hello Ada from test-site"),
  );
});

const reply =
  (status: number, body: string) =>
  async (): Promise<{ status: number; body: string }> => ({ status, body });

test("returns a Command error with its code and message but not in the error text", async () => {
  const result = await createRpcClient(local).call("greeting.hello", {
    name: "nobody",
  });
  if (!result.isErr()) throw new Error("Expected a call failure");
  const failure = result.error;
  expect(failure).toMatchObject({
    kind: "rpc",
    code: -32010,
    error: { code: -32010, message: "Nobody home" },
  });
  expect(failure.message).toBe("JSON-RPC call failed (code -32010)");
});

test("carries JSON-RPC error data from the response", async () => {
  const body =
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32010,"message":"Nobody home","data":{"retryAfter":5}}}';
  expect(
    await createRpcClient(reply(200, body)).call("greeting.hello"),
  ).toMatchObject({
    error: {
      kind: "rpc",
      error: { code: -32010, message: "Nobody home", data: { retryAfter: 5 } },
    },
  });
});

test("reports HTTP rejection without decoding it as an RPC response", async () => {
  const anonymous = webtriggerTransport(handle, { installation: "test-site" });
  expect(
    await createRpcClient(anonymous).call("greeting.hello", { name: "Ada" }),
  ).toMatchObject({
    error: {
      kind: "http",
      status: 401,
      message: "RPC endpoint rejected the request (HTTP 401)",
    },
  });
});

test.each([
  ["malformed JSON", "private-body-text"],
  ["a non-object", '["private"]'],
  ["a wrong version", '{"jsonrpc":"1.0","id":1,"result":"private"}'],
  ["an unmatched ID", '{"jsonrpc":"2.0","id":"unrelated","result":"private"}'],
  ["a missing outcome", '{"jsonrpc":"2.0","id":1}'],
  [
    "an ambiguous outcome",
    '{"jsonrpc":"2.0","id":1,"result":null,"error":{"code":1,"message":"private"}}',
  ],
  [
    "an invalid error code",
    '{"jsonrpc":"2.0","id":1,"error":{"code":"private","message":"private"}}',
  ],
  ["a missing error message", '{"jsonrpc":"2.0","id":1,"error":{"code":1}}'],
])("rejects %s as an invalid response without quoting it", async (_, body) => {
  const result = await createRpcClient(reply(200, body)).call("greeting.hello");
  if (!result.isErr()) throw new Error("Expected a call failure");
  const failure = result.error;
  expect(failure).toMatchObject({
    kind: "invalid-response",
    message: "Invalid or uncorrelated JSON-RPC response",
  });
  expect(JSON.stringify(failure)).not.toContain("private");
});

test("uses distinct request IDs unless the caller supplies one", async () => {
  const ids: unknown[] = [];
  const echo = async (body: string) => {
    const { id } = JSON.parse(body);
    ids.push(id);
    return {
      status: 200,
      body: JSON.stringify({ jsonrpc: "2.0", id, result: null }),
    };
  };
  const rpc = createRpcClient(echo);
  await rpc.call("a");
  await rpc.call("b");
  await rpc.call("c", {}, { id: "chosen" });
  expect(ids).toEqual([1, 2, "chosen"]);
});

test("correlates overlapping calls that complete out of order", async () => {
  const firstReply = Promise.withResolvers<void>();
  const rpc = createRpcClient(async (body) => {
    const { id, params } = JSON.parse(body);
    if (params.name === "Ada") await firstReply.promise;
    return {
      status: 200,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: `Hello ${params.name}`,
      }),
    };
  });

  const first = rpc.call("greeting.hello", { name: "Ada" });
  const second = rpc.call("greeting.hello", { name: "Grace" });
  const secondResult = await second;
  firstReply.resolve();
  const firstResult = await first;

  expect(secondResult).toEqual(ok("Hello Grace"));
  expect(firstResult).toEqual(ok("Hello Ada"));
});

const endpoint = "https://peer.example.test/rpc";

test("calls a Command over fetch with the endpoint's headers", async () => {
  const peer = createRpcPeerFake();
  peer.webtrigger(endpoint, handle, { installation: "deployed-site" });
  const rpc = createRpcClient(
    fetchTransport({
      endpoint,
      headers: { Authorization: "Bearer synthetic-client" },
      fetch: peer.fetch,
    }),
  );
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toEqual(
    ok("Hello Ada from deployed-site"),
  );
  const [request] = peer.requests;
  expect(request?.method).toBe("POST");
  expect(request?.headers.get("content-type")).toBe("application/json");
});

test("refuses redirects instead of following them", async () => {
  const seen: RequestInit[] = [];
  const peer = createRpcPeerFake();
  peer.result(endpoint, "ok");
  const transport = fetchTransport({
    endpoint,
    fetch: (url, init) => {
      seen.push(init ?? {});
      return peer.fetch(url, init);
    },
  });
  expect(await createRpcClient(transport).call("greeting.hello")).toEqual(
    ok("ok"),
  );
  expect(seen[0]?.redirect).toBe("error");
});

test.each(["http://peer.example.test/rpc", "not a URL"])(
  "rejects the non-HTTPS endpoint %s before sending anything",
  (insecure) => {
    expect(() => fetchTransport({ endpoint: insecure })).toThrow(
      "RPC endpoint must be an HTTPS URL",
    );
  },
);

test("reports a non-200 HTTP reply without quoting its body", async () => {
  const peer = createRpcPeerFake();
  peer.raw(endpoint, { status: 502, body: "private upstream page" });
  const result = await createRpcClient(
    fetchTransport({ endpoint, fetch: peer.fetch }),
  ).call("greeting.hello");
  if (!result.isErr()) throw new Error("Expected a call failure");
  const failure = result.error;
  expect(failure).toMatchObject({ kind: "http", status: 502 });
  expect(JSON.stringify(failure)).not.toContain("private");
});

test.each(["throw", "reject"])(
  "returns a transport failure when a custom transport uses %s",
  async (mode) => {
    const cause = new Error("private transport detail");
    const rpc = createRpcClient(() => {
      if (mode === "throw") throw cause;
      return Promise.reject(cause);
    });
    const result = await rpc.call("greeting.hello");
    if (!result.isErr() || result.error.kind !== "transport")
      throw new Error("Expected a transport failure");
    expect(result.error.cause).toBe(cause);
    expect(result.error.message).toBe("RPC transport failed before a response");
  },
);

test("times out a pending call as a transport failure", async () => {
  const peer = createRpcPeerFake();
  peer.pendingUntilAbort(endpoint);
  const result = await createRpcClient(
    fetchTransport({ endpoint, timeoutMs: 5, fetch: peer.fetch }),
  ).call("greeting.hello");
  expect(result).toMatchObject({
    error: {
      kind: "transport",
      message: "RPC transport failed before a response",
      cause: { name: "TimeoutError" },
    },
  });
});

test("reports a disconnected peer as a transport failure", async () => {
  const peer = createRpcPeerFake();
  peer.disconnect(endpoint);
  const result = await createRpcClient(
    fetchTransport({ endpoint, fetch: peer.fetch }),
  ).call("greeting.hello");
  expect(result).toMatchObject({ error: { kind: "transport" } });
});

test.each([
  ["no Content-Type", {}, { "Content-Type": ["application/json"] }],
  [
    "a lowercase Content-Type",
    { "content-type": "application/json; charset=utf-8" },
    { "content-type": ["application/json; charset=utf-8"] },
  ],
  [
    "an uppercase Content-Type",
    { "CONTENT-TYPE": "application/json" },
    { "CONTENT-TYPE": ["application/json"] },
  ],
  [
    "a mixed-case Content-Type",
    { "cOnTeNt-TyPe": "application/json" },
    { "cOnTeNt-TyPe": ["application/json"] },
  ],
])("the webtrigger transport sends %s once", async (_, headers, expected) => {
  const sent: WebtriggerRequest[] = [];
  const transport = webtriggerTransport(
    async (request: WebtriggerRequest) => {
      sent.push(request);
      return { statusCode: 200, headers: { "Content-Type": [] }, body: "" };
    },
    {},
    headers,
  );
  await transport("{}");
  expect(sent).toEqual([{ method: "POST", headers: expected, body: "{}" }]);
});
