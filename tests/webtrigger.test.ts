import { expect, test } from "bun:test";
import { createProblemCatalog, err } from "@forge-ahead/errors";
import { createDispatcher, createReviewedDispatcher } from "../src/index";
import { createWebtrigger, jiraBasicAuthenticator } from "../src/webtrigger";
import {
  body,
  catalog,
  fixture,
  forgeContext,
  request,
} from "./fixtures/webtrigger";

type Options = ReturnType<typeof fixture>["options"];

test("construction honors a non-Jira authenticator's declared environment requirement", () => {
  const { options } = fixture();
  const authenticate = {
    name: "Test authentication",
    authenticate: options.authenticate,
    requires: ["environment-gate"] as const,
  };

  expect(() => createWebtrigger({ ...options, authenticate })).toThrow(
    expect.objectContaining({
      kind: "config-invalid",
      message: "Test authentication requires an environment gate",
    }),
  );
  expect(() =>
    createWebtrigger({
      ...options,
      authenticate,
      environment: { read: () => "DEVELOPMENT" },
    }),
  ).not.toThrow();
});

test("construction honors a non-Jira authenticator's declared Authority requirement", () => {
  const { options } = fixture();
  const authenticate = {
    name: "Test authentication",
    authenticate: options.authenticate,
    requires: ["command-authority"] as const,
  };

  expect(() => createWebtrigger({ ...options, authenticate })).toThrow(
    expect.objectContaining({
      kind: "config-invalid",
      message: "Test authentication requires an authority on every web Command",
    }),
  );
});

test.each([
  ["no name", { requires: [] }],
  [
    "non-function authenticate",
    { name: "Test", authenticate: 1, requires: [] },
  ],
  ["non-array requires", { name: "Test", requires: "environment-gate" }],
  ["unknown requirement", { name: "Test", requires: ["environment_gate"] }],
  ["inherited requirement", { name: "Test", requires: ["toString"] }],
] as const)(
  "construction rejects a malformed authenticator: %s",
  (_label, malformed) => {
    const { options } = fixture();
    expect(() =>
      createWebtrigger({
        ...options,
        authenticate: {
          authenticate: options.authenticate,
          ...malformed,
        } as never,
      }),
    ).toThrow(
      expect.objectContaining({
        kind: "config-invalid",
        message: "invalid authenticator",
      }),
    );
  },
);

test("wrapping the Jira authenticator as a function fails closed", async () => {
  const { options, calls } = fixture();
  const basic = jiraBasicAuthenticator({
    fetch: async () => {
      throw new Error("unreachable");
    },
  });
  // The descriptor is not callable, so a naive wrapper is a type error and unavailable at runtime.
  const wrapped = (async (authorization: string, installation: never) =>
    (basic as unknown as typeof basic.authenticate)(
      authorization,
      installation,
    )) as unknown as Options["authenticate"];
  const handle = createWebtrigger({ ...options, authenticate: wrapped });

  const response = await handle(request(), forgeContext);
  expect(response.statusCode).toBe(503);
  expect(calls).toEqual([]);
});

test.each([
  [-32042, -32042, "Account missing", "account-missing"],
  [-32043, -32000, "Command failed", "command-failed"],
  [-32700, -32000, "Command failed", "command-failed"],
] as const)(
  "catalog problem %i stays private across dispatch, invoke, and HTTP",
  async (code, publicCode, message, kind) => {
    const { options } = fixture();
    const errorCatalog = {
      "account-missing": { code: -32042, title: "Account missing" },
    };
    const definition = createProblemCatalog("urn:accounts", {
      problem: { code, title: "Private title" },
    }).get("problem");
    if (!definition) throw new Error("Missing test problem definition");
    const problem = definition.create("Private failure", {
      instance: "/private",
    });
    const setup = {
      ...options,
      handlers: {
        "write.one": async () => err({ ...problem, data: { private: true } }),
      },
      errorCatalog,
    };
    const frame = JSON.parse(body());
    const error = { code: publicCode, message };
    const expected = { jsonrpc: "2.0" as const, id: 7, error };
    const context = { principal: { accountId: "verified" } };
    expect(await createDispatcher(setup)(frame, context)).toEqual(expected);
    expect(
      await createReviewedDispatcher(setup).invoke("write.one", {}, context),
    ).toEqual(err({ kind, ...error }));
    const response = await createWebtrigger(setup)(request(), forgeContext);
    expect(JSON.parse(response.body)).toEqual(expected);
  },
);

test("webtrigger remedies rejected inputs only after transport and authentication", async () => {
  const { calls, options } = fixture();
  const failures: unknown[] = [];
  const handle = createWebtrigger({
    ...options,
    catalog: {
      ...catalog,
      methods: catalog.methods.map((method) => ({
        ...method,
        "x-error-remediation": {
          description: "Next steps after an error",
          actions: { correct_input: "Fix your input" },
        },
      })),
    },
    authenticate: async (authorization) =>
      authorization === "Basic allowed"
        ? { kind: "authenticated", principal: { accountId: "verified" } }
        : { kind: "unauthorized" },
    inputValidators: { "write.one": () => false },
    remediation: (failure) => {
      failures.push(failure);
      return { action: "correct_input" };
    },
  });
  expect(
    (await handle(request({ method: "GET" }), forgeContext)).statusCode,
  ).toBe(405);
  expect((await handle(request(), forgeContext)).statusCode).toBe(401);
  expect(failures).toEqual([]);
  const response = await handle(
    request({
      headers: {
        "Content-Type": ["application/json"],
        Authorization: ["Basic allowed"],
      },
    }),
    forgeContext,
  );
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: {
      code: -32602,
      message: "Invalid params",
      data: {
        remediation: { action: "correct_input", message: "Fix your input" },
      },
    },
  });
  expect(failures).toEqual([
    {
      method: "write.one",
      kind: "invalid-params",
      entry: "dispatch",
      callPath: "web",
    },
  ]);
  expect(calls).toEqual([]);
});

test("webtrigger keeps only handler hints allowed by the catalog", async () => {
  const { options } = fixture();
  const handle = createWebtrigger({
    ...options,
    catalog: {
      ...catalog,
      methods: catalog.methods.map((method) => ({
        ...method,
        "x-error-remediation": {
          description: "Next steps after an error",
          actions: { reconnect: "Reconnect" },
        },
      })),
    },
    handlers: {
      "write.one": async ({ action }: { action: string }) =>
        err({
          name: "command-failed",
          data: {
            detail: "Offline",
            remediation: { action, message: "Try again" },
          },
        }),
    },
  });
  for (const [action, data] of [
    [
      "reconnect",
      {
        detail: "Offline",
        remediation: { action: "reconnect", message: "Try again" },
      },
    ],
    ["undeclared", { detail: "Offline" }],
  ] as const) {
    const response = await handle(
      request({ body: body("write.one", { action }) }),
      forgeContext,
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32000, message: "Command failed", data },
    });
  }
});

test("credential-bearing query or params are rejected before authentication and dispatch", async () => {
  const { calls, options } = fixture();
  let verified = 0;
  const handle = createWebtrigger({
    ...options,
    authenticate: async () => {
      verified++;
      return {
        kind: "authenticated" as const,
        principal: { accountId: "verified" },
      };
    },
  });
  for (const input of [
    request({ queryParameters: { token: ["secret"] } }),
    request({ queryParameters: { site: ["https://attacker.test"] } }),
    request({ body: body("write.one", { apiToken: "secret" }) }),
    request({
      body: body("rpc.discover", { credentials: { password: "secret" } }),
    }),
  ]) {
    const response = await handle(input, forgeContext);
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("secret");
  }
  expect(verified).toBe(0);
  expect(calls).toEqual([]);
});

test("an authenticated call runs the handler with the verified principal, not a forged one", async () => {
  const { calls, options } = fixture();
  const response = await createWebtrigger(options)(
    request({ body: body("write.one", { accountId: "forged" }) }),
    forgeContext,
  );
  expect(response.statusCode).toBe(200);
  expect(response.headers["Content-Type"]).toEqual([
    "application/json; charset=utf-8",
  ]);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  expect(calls).toEqual(["verified"]);
});

test("an authenticated discovery call lists the selected methods", async () => {
  const { options } = fixture();
  const response = await createWebtrigger(options)(
    request({ body: body("rpc.discover") }),
    forgeContext,
  );
  expect(
    JSON.parse(response.body).result.methods.map(
      (method: { name: string }) => method.name,
    ),
  ).toEqual(["write.one"]);
});

test("malformed JSON is authenticated before returning a JSON-RPC parse error", async () => {
  const { options } = fixture();
  let authenticationCalls = 0;
  const handle = createWebtrigger({
    ...options,
    authenticate: async () => {
      authenticationCalls++;
      return options.authenticate();
    },
  });
  const denied = await handle(
    request({ body: "{", headers: { "Content-Type": ["application/json"] } }),
    forgeContext,
  );
  expect(denied.statusCode).toBe(401);
  expect(denied.body).toBe('{"error":"Request rejected"}');
  expect(authenticationCalls).toBe(0);

  const authenticated = await handle(request({ body: "{" }), forgeContext);
  expect(authenticationCalls).toBe(1);
  expect(authenticated.statusCode).toBe(200);
  expect(JSON.parse(authenticated.body)).toEqual({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700, message: "Parse error" },
  });
});

test.each([
  ["a non-POST method", request({ method: "GET", headers: {} }), 405],
  [
    "a non-JSON content type",
    request({ headers: { "Content-Type": ["text/plain"] } }),
    415,
  ],
  ["an oversized body", request({ body: "x".repeat(65_537) }), 413],
  [
    "duplicate Content-Type headers differing in case",
    request({
      headers: {
        "content-type": ["application/json"],
        "Content-Type": ["application/json"],
      },
    }),
    400,
  ],
  [
    "multiple Authorization values",
    request({
      headers: {
        "Content-Type": ["application/json"],
        Authorization: ["a", "b"],
      },
    }),
    400,
  ],
  [
    "a non-array header value",
    request({ headers: { "Content-Type": "application/json" } }),
    400,
  ],
  ["null headers", request({ headers: null }), 400],
  [
    "a null Authorization value",
    request({
      headers: {
        Authorization: [null],
        "Content-Type": ["application/json"],
      },
    }),
    400,
  ],
  [
    "a body oversized in bytes but not in characters",
    request({ body: "é".repeat(32_769) }),
    413,
  ],
  [
    "a missing Authorization header",
    request({ headers: { "Content-Type": ["application/json"] } }),
    401,
  ],
])(
  "ingress rejects %s with %d before dispatch and without leaking secrets",
  async (_label, input, status) => {
    const { calls, options } = fixture();
    const response = await createWebtrigger(options)(input, forgeContext);
    expect(response.statusCode).toBe(status);
    expect(response.body).not.toContain("secret");
    expect(calls).toEqual([]);
  },
);

test("missing Forge context is unavailable without consulting installation or authentication", async () => {
  const { calls, options } = fixture();
  let installationCalls = 0;
  let authenticationCalls = 0;
  const handle = createWebtrigger({
    ...options,
    installation: (_context: { installation?: { id: string } }) => {
      installationCalls++;
      return { id: "trusted" };
    },
    authenticate: async () => {
      authenticationCalls++;
      return {
        kind: "authenticated" as const,
        principal: { accountId: "verified" },
      };
    },
  });
  const response = await handle(request());
  expect(response.statusCode).toBe(503);
  expect(installationCalls).toBe(0);
  expect(authenticationCalls).toBe(0);
  expect(calls).toEqual([]);
});

test("omitted selection authenticates but exposes no application methods", async () => {
  const { options } = fixture();
  const { selection: _selection, ...withoutSelection } = options;
  const handle = createWebtrigger(withoutSelection);
  const response = await handle(request(), forgeContext);
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body).error.code).toBe(-32601);
});

test("missing configuration and failed authentication never run handlers", async () => {
  const { calls, options } = fixture();
  for (const config of [
    { ...options, installation: () => undefined },
    { ...options, context: undefined },
    { ...options, authenticate: undefined },
    {
      ...options,
      authenticate: async () => {
        throw new Error("secret");
      },
    },
    {
      ...options,
      authenticate: async () => ({ kind: "unavailable" as const }),
    },
  ]) {
    const response = await createWebtrigger(config as Options)(
      request(),
      forgeContext,
    );
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("secret");
  }
  for (const [kind, status] of [
    ["unauthorized", 401],
    ["forbidden", 403],
  ] as const) {
    const response = await createWebtrigger({
      ...options,
      authenticate: async () => ({ kind }),
    })(request(), forgeContext);
    expect(response.statusCode).toBe(status);
  }
  expect(calls).toEqual([]);
});
