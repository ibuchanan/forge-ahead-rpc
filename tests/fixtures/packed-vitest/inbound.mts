import { err, ok } from "@forge-ahead/errors";
import { createDispatcher, type ReviewedOptions } from "forge-ahead-rpc";
import { createRpcTestHarness } from "forge-ahead-rpc/testing";
import { createWebtrigger } from "forge-ahead-rpc/webtrigger";
import { expect, test } from "vitest";

const catalog = {
  openrpc: "1.3.2",
  info: { title: "Test Commands", version: "1.0" },
  methods: [
    {
      name: "greeting.hello",
      paramStructure: "by-name",
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
      params: [{ name: "name", required: true, schema: { type: "string" } }],
      result: { name: "greeting", schema: { type: "string" } },
    },
    {
      name: "greeting.clear",
      paramStructure: "by-name",
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
      params: [],
      result: { name: "cleared", schema: { type: "null" } },
    },
  ],
};
const greetings: string[] = [];
const options = {
  catalog,
  reviewedPolicy: {
    "greeting.hello": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
    "greeting.clear": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
  } as const,
  handlers: {
    "greeting.hello": async (
      { name }: { name: string },
      { installation }: { installation: string },
    ) => {
      greetings.push(name);
      if (name === "unavailable") return err("greeting-unavailable");
      if (name === "exception") throw new Error("private fixture detail");
      return ok(`Hello ${name} from ${installation}`);
    },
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
  errorCatalog: {
    "greeting-unavailable": { title: "Greeting unavailable", code: -32010 },
  },
  selection: ({ installation }) =>
    installation === "limited-site"
      ? { "greeting.clear": "asApp" }
      : { "greeting.hello": "asApp", "greeting.clear": "asApp" },
} satisfies ReviewedOptions<{ installation: string }>;
const handle = createWebtrigger({
  ...options,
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
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toMatchObject({
    value: "Hello Ada from test-site",
  });
});

test("omits params in the test call and returns a valid null result", async () => {
  expect(await rpc.call("greeting.clear")).toMatchObject({ value: null });
});

test("reports HTTP rejection without decoding it as an RPC response", async () => {
  const unauthenticated = createRpcTestHarness(handle, {
    installation: "test-site",
  });
  expect(await unauthenticated.call("greeting.clear")).toMatchObject({
    error: {
      kind: "http",
      status: 401,
      message: "RPC endpoint rejected the request (HTTP 401)",
    },
  });
});

test("reports an RPC error separately from HTTP rejection", async () => {
  expect(await rpc.call("greeting.hello", { name: 7 })).toMatchObject({
    error: {
      kind: "rpc",
      code: -32602,
      message: "JSON-RPC call failed (code -32602)",
      error: { code: -32602, message: "Invalid params" },
    },
  });
});

test("correlates a caller-supplied ID through the webtrigger", async () => {
  const id = "greeting-test";
  const observed = createRpcTestHarness(
    async (request, context) => {
      const response = await handle(request, context);
      expect(JSON.parse(response.body)).toMatchObject({ id });
      return response;
    },
    { installation: "test-site" },
    { headers: { Authorization: ["Bearer synthetic-fixture"] } },
  );
  expect(await observed.call("greeting.clear", {}, { id })).toMatchObject({
    value: null,
  });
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
  expect(await invalid.call("greeting.clear")).toMatchObject({
    error: {
      kind: "invalid-response",
      message: "Invalid or uncorrelated JSON-RPC response",
    },
  });
});

test("returns the original HTTP response to a malformed body after authentication", async () => {
  const response = await rpc.request({ body: "{" });
  expect(response).toEqual({
    statusCode: 200,
    headers: { "Content-Type": ["application/json; charset=utf-8"] },
    body: '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}',
  });
});

test("can omit default authentication and content-type headers", async () => {
  const rejected = await rpc.request({
    body: "{",
    headers: { "Content-Type": ["application/json"] },
  });
  expect(rejected).toEqual({
    statusCode: 401,
    headers: { "Content-Type": ["application/json; charset=utf-8"] },
    body: '{"error":"Request rejected"}',
  });
  expect(await rpc.request({ body: "{", headers: undefined })).toMatchObject({
    statusCode: 415,
  });
});

test("can replace trusted context or invoke the webtrigger with none", async () => {
  const body =
    '{"jsonrpc":"2.0","method":"greeting.hello","params":{"name":"Ada"},"id":9}';
  const response = await rpc.request(
    { body },
    { context: { installation: "other-site" } },
  );
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 9,
    result: "Hello Ada from other-site",
  });
  expect(await rpc.request({ body }, { context: undefined })).toMatchObject({
    statusCode: 503,
    body: '{"error":"Request rejected"}',
  });
});

const greet = {
  jsonrpc: "2.0",
  method: "greeting.hello",
  params: { name: "Ada" },
  id: 21,
};
const dispatch = createDispatcher(options);

test.each([
  ["missing params", { jsonrpc: "2.0", method: "greeting.hello", id: 21 }, 21],
  [
    "positional params",
    { ...greet, params: ["Ada"], id: "positional" },
    "positional",
  ],
  [
    "notification",
    { jsonrpc: "2.0", method: "greeting.hello", params: { name: "Ada" } },
    null,
  ],
  ["empty batch", [], null],
  ["mixed batch", [greet, 7], null],
] as const)(
  "rejects %s at both seams without running the Command",
  async (_, envelope, id) => {
    const before = greetings.length;
    const body = JSON.stringify(envelope);
    const expected = {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid request" },
    };
    const response = await rpc.request({ body });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual(expected);
    expect(await dispatch(body, { installation: "test-site" })).toEqual(
      expected,
    );
    expect(greetings).toHaveLength(before);
  },
);

test.each([
  [
    "unknown method",
    { ...greet, method: "greeting.unknown" },
    -32601,
    "Method not found",
  ],
  [
    "invalid params",
    { ...greet, params: { name: 7 } },
    -32602,
    "Invalid params",
  ],
  [
    "internal error",
    { ...greet, params: { name: "exception" } },
    -32603,
    "Internal error",
  ],
  [
    "application error",
    { ...greet, params: { name: "unavailable" } },
    -32010,
    "Greeting unavailable",
  ],
] as const)(
  "returns a sanitized %s in an HTTP 200 response",
  async (_, envelope, code, message) => {
    const response = await rpc.request({ body: JSON.stringify(envelope) });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      jsonrpc: "2.0",
      id: 21,
      error: { code, message },
    });
  },
);

test("keeps discovery and method exposure scoped to trusted context", async () => {
  const invocation = { context: { installation: "limited-site" } };
  const discovery = await rpc.request(
    { body: JSON.stringify({ ...greet, method: "rpc.discover", params: {} }) },
    invocation,
  );
  expect(discovery.statusCode).toBe(200);
  expect(JSON.parse(discovery.body).result.methods).toMatchObject([
    { name: "greeting.clear" },
  ]);
  const hidden = await rpc.request({ body: JSON.stringify(greet) }, invocation);
  expect(hidden.statusCode).toBe(200);
  expect(JSON.parse(hidden.body)).toEqual({
    jsonrpc: "2.0",
    id: 21,
    error: { code: -32601, message: "Method not found" },
  });
});

test("passes non-default HTTP method, query parameters, and missing body to ingress", async () => {
  expect(await rpc.request({ method: "GET", body: "{" })).toMatchObject({
    statusCode: 405,
  });
  expect(
    await rpc.request({ body: "{", queryParameters: { fixture: ["value"] } }),
  ).toMatchObject({ statusCode: 400 });
  expect(await rpc.request({})).toMatchObject({ statusCode: 400 });
});
