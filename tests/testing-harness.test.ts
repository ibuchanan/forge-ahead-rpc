import { expect, test } from "bun:test";
import { createRpcTestHarness } from "../src/testing";
import type { WebtriggerRequest, WebtriggerResponse } from "../src/webtrigger";

type Context = { installation: string };

/** A handler that records what the harness sends and replies with a fixed body. */
function recorder(
  statusCode: number,
  body: (request: WebtriggerRequest) => string,
) {
  const seen: { request: WebtriggerRequest; context: Context | undefined }[] =
    [];
  const handle = async (
    request: WebtriggerRequest,
    context: Context | undefined,
  ): Promise<WebtriggerResponse> => {
    seen.push({ request, context });
    return {
      statusCode,
      headers: { "Content-Type": ["application/json; charset=utf-8"] },
      body: body(request),
    };
  };
  return { handle, seen };
}

const echoResult = (request: WebtriggerRequest) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: JSON.parse(request.body ?? "{}").id,
    result: null,
  });

test.each([
  [
    "an HTTP rejection",
    401,
    '{"error":"Request rejected"}',
    { kind: "http", status: 401 },
    "RPC endpoint rejected the request (HTTP 401)",
  ],
  [
    "a JSON-RPC error",
    200,
    '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Invalid params"}}',
    {
      kind: "rpc",
      code: -32602,
      error: { code: -32602, message: "Invalid params" },
    },
    "JSON-RPC call failed (code -32602)",
  ],
  [
    "an invalid response",
    200,
    "private-body-text",
    { kind: "invalid-response" },
    "Invalid or uncorrelated JSON-RPC response",
  ],
] as const)(
  "call returns %s with the client's failure",
  async (_, status, body, fields, message) => {
    const { handle } = recorder(status, () => body);
    const result = await createRpcTestHarness(handle, {
      installation: "a",
    }).call("greeting.clear");
    if (!result.isErr()) throw new Error("Expected a call failure");
    expect(result.error).toMatchObject(fields);
    expect(result.error.message).toBe(message);
  },
);

test("call posts the shared headers, counted IDs, and bound context, and returns the result", async () => {
  const { handle, seen } = recorder(200, echoResult);
  const rpc = createRpcTestHarness(
    handle,
    { installation: "a" },
    { headers: { Authorization: ["Bearer synthetic"] } },
  );
  expect(await rpc.call("greeting.clear")).toMatchObject({ value: null });
  expect(
    await rpc.call("greeting.hello", { name: "Ada" }, { id: "x" }),
  ).toMatchObject({ value: null });
  expect(await rpc.call("greeting.clear")).toMatchObject({ value: null });
  expect(seen).toEqual([
    {
      request: {
        method: "POST",
        headers: {
          "Content-Type": ["application/json"],
          Authorization: ["Bearer synthetic"],
        },
        body: '{"jsonrpc":"2.0","method":"greeting.clear","params":{},"id":1}',
      },
      context: { installation: "a" },
    },
    expect.objectContaining({
      request: expect.objectContaining({
        body: '{"jsonrpc":"2.0","method":"greeting.hello","params":{"name":"Ada"},"id":"x"}',
      }),
    }),
    expect.objectContaining({
      request: expect.objectContaining({
        body: '{"jsonrpc":"2.0","method":"greeting.clear","params":{},"id":2}',
      }),
    }),
  ]);
});

test("a caller-supplied Content-Type in any case replaces the default", async () => {
  const { handle, seen } = recorder(200, echoResult);
  const headers = { "CONTENT-type": ["application/json; charset=utf-8"] };
  const rpc = createRpcTestHarness(handle, { installation: "a" }, { headers });
  await rpc.call("greeting.clear");
  await rpc.request({ body: "{}" });
  expect(seen.map(({ request }) => request.headers)).toEqual([
    headers,
    headers,
  ]);
});

test("request forwards raw fields with the shared defaults and returns the handler response", async () => {
  const { handle, seen } = recorder(200, () => "raw");
  const rpc = createRpcTestHarness(handle, { installation: "a" });
  expect(
    await rpc.request({ method: "GET", queryParameters: { q: ["1"] } }),
  ).toEqual({
    statusCode: 200,
    headers: { "Content-Type": ["application/json; charset=utf-8"] },
    body: "raw",
  });
  expect(seen).toEqual([
    {
      request: {
        method: "GET",
        queryParameters: { q: ["1"] },
        headers: { "Content-Type": ["application/json"] },
      },
      context: { installation: "a" },
    },
  ]);
});

test("request headers replace the defaults, and an explicit undefined sends none", async () => {
  const { handle, seen } = recorder(200, () => "");
  const rpc = createRpcTestHarness(
    handle,
    { installation: "a" },
    { headers: { Authorization: ["Bearer synthetic"] } },
  );
  await rpc.request({ body: "{}", headers: { "X-Only": ["1"] } });
  await rpc.request({ body: "{}", headers: undefined });
  expect(seen.map(({ request }) => request)).toEqual([
    { method: "POST", body: "{}", headers: { "X-Only": ["1"] } },
    { method: "POST", body: "{}" },
  ]);
});

test("request overrides the bound context per call, including an absent one", async () => {
  const { handle, seen } = recorder(200, () => "");
  const rpc = createRpcTestHarness(handle, { installation: "a" });
  await rpc.request({ body: "{}" }, { context: { installation: "b" } });
  await rpc.request({ body: "{}" }, { context: undefined });
  expect(seen.map(({ context }) => context)).toEqual([
    { installation: "b" },
    undefined,
  ]);
});
