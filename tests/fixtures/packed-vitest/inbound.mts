import { ok } from "@forge-ahead/errors";
import { createRpcTestHarness } from "forge-ahead-rpc/testing";
import { createWebtrigger } from "forge-ahead-rpc/webtrigger";
import { expect, test } from "vitest";

const catalog = {
  openrpc: "1.3.2",
  info: { title: "Test Commands", version: "1.0" },
  methods: [
    {
      name: "greeting.hello",
      "x-forge-ahead": { web: true, execution: "asApp", audit: "standard" },
      params: [{ name: "name", required: true, schema: { type: "string" } }],
      result: { name: "greeting", schema: { type: "string" } },
    },
    {
      name: "greeting.clear",
      "x-forge-ahead": { web: true, execution: "asApp", audit: "standard" },
      params: [],
      result: { name: "cleared", schema: { type: "null" } },
    },
  ],
};
const handle = createWebtrigger({
  catalog,
  webPolicy: {
    "greeting.hello": { execution: "asApp", audit: "standard" },
    "greeting.clear": { execution: "asApp", audit: "standard" },
  },
  handlers: {
    "greeting.hello": async (
      { name }: { name: string },
      { installation }: { installation: string },
    ) => ok(`Hello ${name} from ${installation}`),
    "greeting.clear": async () => ok(null),
  },
  inputValidators: {
    "greeting.hello": (value) =>
      typeof value === "object" &&
      value !== null &&
      "name" in value &&
      typeof value.name === "string",
    "greeting.clear": (value) =>
      typeof value === "object" &&
      value !== null &&
      Object.keys(value).length === 0,
  },
  outputValidators: {
    "greeting.hello": (value) => typeof value === "string",
    "greeting.clear": (value) => value === null,
  },
  selection: () => ({ "greeting.hello": "asApp", "greeting.clear": "asApp" }),
  authorize: () => true,
  installation: (context: { installation: string }) => context.installation,
  authenticate: async (authorization) =>
    authorization === "Bearer synthetic-fixture"
      ? { kind: "authenticated", principal: { accountId: "fixture-account" } }
      : { kind: "unauthorized" },
  context: (installation) => ({ installation }),
});
const rpc = createRpcTestHarness(
  handle,
  { installation: "test-site" },
  {
    headers: {
      Authorization: ["Bearer synthetic-fixture"],
      "content-type": ["application/json; charset=utf-8"],
    },
  },
);

test("runs a Command through the packed webtrigger and returns its result", async () => {
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toBe(
    "Hello Ada from test-site",
  );
});

test("omits params in the test call and returns a valid null result", async () => {
  expect(await rpc.call("greeting.clear")).toBeNull();
});

test("reports HTTP rejection without decoding it as an RPC response", async () => {
  const unauthenticated = createRpcTestHarness(handle, {
    installation: "test-site",
  });
  await expect(unauthenticated.call("greeting.clear")).rejects.toMatchObject({
    kind: "http",
    status: 401,
    message: "Webtrigger rejected the test request (HTTP 401)",
  });
});

test("reports an RPC error separately from HTTP rejection", async () => {
  await expect(rpc.call("greeting.hello", { name: 7 })).rejects.toMatchObject({
    kind: "rpc",
    code: -32602,
    message: "JSON-RPC test call failed (code -32602)",
  });
});

test("correlates a caller-supplied ID through the webtrigger", async () => {
  const id = "greeting-test";
  const observed = createRpcTestHarness(
    async (request, context: { installation: string }) => {
      const response = await handle(request, context);
      expect(JSON.parse(response.body)).toMatchObject({ id });
      return response;
    },
    { installation: "test-site" },
    { headers: { Authorization: ["Bearer synthetic-fixture"] } },
  );
  expect(await observed.call("greeting.clear", {}, { id })).toBeNull();
});

test.each([
  ["malformed JSON", "private-body-text"],
  ["unmatched ID", '{"jsonrpc":"2.0","id":"unrelated","result":"private"}'],
  ["missing outcome", '{"jsonrpc":"2.0","id":1}'],
  [
    "ambiguous outcome",
    '{"jsonrpc":"2.0","id":1,"result":null,"error":{"code":1,"message":"private"}}',
  ],
  ["invalid error", '{"jsonrpc":"2.0","id":1,"error":{"code":"private"}}'],
])("rejects %s without exposing body text", async (_, body) => {
  const invalid = createRpcTestHarness(
    async () => ({
      statusCode: 200,
      headers: { "Content-Type": ["application/json"] },
      body,
    }),
    {},
  );
  await expect(invalid.call("greeting.clear")).rejects.toMatchObject({
    kind: "invalid-response",
    message: "Invalid or uncorrelated JSON-RPC test response",
  });
});
