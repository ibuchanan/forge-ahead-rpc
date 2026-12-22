import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createWebtrigger } from "../src/webtrigger";
import { createJiraAdminAuthenticator } from "../examples/tracer/jira-admin-authenticator";

const body = (method = "write.one", params: unknown = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 7, method, params });
const request = (overrides: Record<string, unknown> = {}) => ({
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Basic secret"],
  },
  body: body(),
  ...overrides,
});
const catalog = {
  openrpc: "1.3.2",
  info: { title: "Example", version: "1.0" },
  methods: [
    {
      name: "write.one",
      "x-forge-ahead": { web: true, execution: "asApp", audit: "standard" },
      params: [],
      result: { name: "result", schema: { type: "string" } },
    },
  ],
};
const calls: string[] = [];
const options = {
  catalog,
  webPolicy: {
    "write.one": { execution: "asApp" as const, audit: "standard" as const },
  },
  handlers: {
    "write.one": async (
      _: never,
      context: { principal: { accountId: string } },
    ) => {
      calls.push(context.principal.accountId);
      return ok("saved");
    },
  },
  inputValidators: { "write.one": () => true },
  outputValidators: { "write.one": () => true },
  selection: () => ({ "write.one": "asApp" as const }),
  authorize: () => true,
  installation: (context: { installation?: { id: string } }) =>
    context.installation,
  authenticate: async () => ({
    kind: "authenticated" as const,
    principal: { accountId: "verified" },
  }),
  context: (
    installation: { id: string },
    principal: { accountId: string },
  ) => ({ installation, principal }),
};
const forgeContext = { installation: { id: "trusted" } };

test("Jira admin authentication uses trusted site and current Jira account on every call", async () => {
  calls.length = 0;
  const requests: string[] = [];
  const authenticate = createJiraAdminAuthenticator(
    async (url, authorization) => {
      requests.push(url);
      expect(authorization).toBe(
        `Basic ${Buffer.from("claim@example.test:api-token").toString("base64")}`,
      );
      if (url.endsWith("/myself"))
        return { status: 200, body: { accountId: "jira-verified" } };
      return {
        status: 200,
        body: { permissions: { ADMINISTER: { havePermission: true } } },
      };
    },
  );
  const handle = createWebtrigger({
    ...options,
    installation: (context: { installation: { jiraSiteUrl: string } }) =>
      context.installation,
    authenticate,
    context: (
      _installation: { jiraSiteUrl: string },
      principal: { accountId: string },
    ) => ({ principal }),
  });
  const forgeContext = {
    installation: { jiraSiteUrl: "https://trusted.atlassian.net" },
  };
  const input = request({
    headers: {
      "Content-Type": ["application/json"],
      Authorization: [
        `Basic ${Buffer.from("claim@example.test:api-token").toString("base64")}`,
      ],
    },
    body: body("write.one", {
      site: "https://attacker.test",
      accountId: "fake",
    }),
  });
  for (const method of ["write.one", "rpc.discover"]) {
    const response = await handle(
      {
        ...input,
        body: body(method, {
          site: "https://attacker.test",
          accountId: "fake",
        }),
      },
      forgeContext,
    );
    expect(response.statusCode).toBe(200);
  }
  expect(requests).toEqual([
    "https://trusted.atlassian.net/rest/api/3/myself",
    "https://trusted.atlassian.net/rest/api/3/mypermissions?permissions=ADMINISTER",
    "https://trusted.atlassian.net/rest/api/3/myself",
    "https://trusted.atlassian.net/rest/api/3/mypermissions?permissions=ADMINISTER",
  ]);
  expect(calls).toEqual(["jira-verified"]);
});

const jiraSite = { jiraSiteUrl: "https://trusted.atlassian.net" };
const basicAuth = (credentials: string) =>
  `Basic ${Buffer.from(credentials).toString("base64")}`;
const validBasic = basicAuth("claim@example.test:api-token");
const jiraIdentity = { status: 200, body: { accountId: "verified" } };
const jiraAdmin = {
  status: 200,
  body: { permissions: { ADMINISTER: { havePermission: true } } },
};
const discoverWithJira = (
  authorization: string,
  jira: (url: string) => Promise<{ status: number; body: unknown }>,
) =>
  createWebtrigger({
    ...options,
    installation: (context: { installation: typeof jiraSite }) =>
      context.installation,
    authenticate: createJiraAdminAuthenticator(jira),
    context: (
      _installation: typeof jiraSite,
      principal: { accountId: string },
    ) => ({ principal }),
  })(
    request({
      headers: {
        "Content-Type": ["application/json"],
        Authorization: [authorization],
      },
      body: body("rpc.discover"),
    }),
    { installation: jiraSite },
  );

test.each([
  ["a non-Basic scheme", "Bearer token"],
  ["non-base64 credentials", "Basic ???"],
  ["credentials without a colon", "Basic Zm9v"],
  ["a username that is not an email", basicAuth("not-email:token")],
  ["an empty username", basicAuth(":token")],
  ["an empty token", basicAuth("claim@example.test:")],
  ["a trailing line feed", basicAuth("claim@example.test:token\n")],
  ["a trailing carriage return", basicAuth("claim@example.test:token\r")],
  ["an embedded line feed", basicAuth("claim@example.test:to\nken")],
  ["an embedded carriage return", basicAuth("claim@example.test:to\rken")],
  ["a colon inside the username", basicAuth("claim:extra@example.test:token")],
  ["whitespace in the email host", basicAuth("claim@exam ple.test:token")],
])(
  "Jira admin verifier rejects %s with 401 without calling Jira",
  async (_label, authorization) => {
    calls.length = 0;
    let called = false;
    const result = await discoverWithJira(authorization, async () => {
      called = true;
      return jiraIdentity;
    });
    expect(result.statusCode).toBe(401);
    expect(called).toBe(false);
    expect(calls).toEqual([]);
  },
);

test.each([
  [
    "Jira rejecting the credentials at /myself",
    async (url: string) =>
      url.endsWith("/myself")
        ? { status: 401, body: { emailAddress: "secret" } }
        : jiraAdmin,
    401,
  ],
  [
    "a non-admin account",
    async (url: string) =>
      url.endsWith("/myself")
        ? jiraIdentity
        : {
            status: 200,
            body: { permissions: { ADMINISTER: { havePermission: false } } },
          },
    403,
  ],
  [
    "Jira rejecting the credentials at /mypermissions",
    async (url: string) =>
      url.endsWith("/myself") ? jiraIdentity : { status: 401, body: {} },
    401,
  ],
  [
    "Jira being unreachable",
    async () => {
      throw new Error("secret outage");
    },
    503,
  ],
  [
    "a malformed permissions body",
    async (url: string) =>
      url.endsWith("/myself") ? jiraIdentity : { status: 200, body: {} },
    503,
  ],
])(
  "Jira admin verifier maps %s to %d with a generic body",
  async (_label, jira, status) => {
    calls.length = 0;
    const response = await discoverWithJira(validBasic, jira);
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe('{"error":"Request rejected"}');
    expect(calls).toEqual([]);
  },
);

test("Jira admin verifier maps non-200 responses at either endpoint before reading their bodies", async () => {
  const authorization = `Basic ${Buffer.from("claim@example.test:api-token").toString("base64")}`;
  const installation = { jiraSiteUrl: "https://trusted.atlassian.net" };
  for (const endpoint of ["myself", "mypermissions"]) {
    for (const [status, kind] of [
      [201, "unavailable"],
      [204, "unavailable"],
      [302, "unavailable"],
      [400, "unavailable"],
      [401, "unauthorized"],
      [403, "unauthorized"],
      [429, "unavailable"],
      [500, "unavailable"],
      [503, "unavailable"],
    ] as const) {
      const requests: string[] = [];
      const authenticate = createJiraAdminAuthenticator(async (url) => {
        requests.push(url);
        if (url.includes(`/rest/api/3/${endpoint}`)) {
          return { status, body: null };
        }
        return { status: 200, body: { accountId: "verified" } };
      });
      expect(await authenticate(authorization, installation)).toEqual({ kind });
      expect(requests).toEqual(
        endpoint === "myself"
          ? ["https://trusted.atlassian.net/rest/api/3/myself"]
          : [
              "https://trusted.atlassian.net/rest/api/3/myself",
              "https://trusted.atlassian.net/rest/api/3/mypermissions?permissions=ADMINISTER",
            ],
      );
    }
  }
});

test("credential-bearing query or params are rejected before authentication and dispatch", async () => {
  calls.length = 0;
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

test("asUser uses Jira-verified identity and never falls back to asApp", async () => {
  const executed: string[] = [];
  const checked: string[] = [];
  let forgeCanAct = false;
  const asUserCatalog = {
    ...catalog,
    methods: catalog.methods.slice(0, 1).map((method) => ({
      ...method,
      "x-forge-ahead": {
        web: true,
        execution: "asUser",
        audit: "standard",
      },
    })),
  };
  const handle = createWebtrigger({
    ...options,
    catalog: asUserCatalog,
    webPolicy: {
      "write.one": { execution: "asUser" as const, audit: "standard" as const },
    },
    selection: () => ({ "write.one": "asUser" as const }),
    authenticate: createJiraAdminAuthenticator(async (url) =>
      url.endsWith("/myself")
        ? { status: 200, body: { accountId: "jira-verified" } }
        : {
            status: 200,
            body: { permissions: { ADMINISTER: { havePermission: true } } },
          },
    ),
    installation: (context: { installation: { jiraSiteUrl: string } }) =>
      context.installation,
    context: (
      _installation: { jiraSiteUrl: string },
      principal: { accountId: string },
    ) => ({ principal }),
    canActAsUser: async (context: { principal: { accountId: string } }) => {
      checked.push(context.principal.accountId);
      return forgeCanAct;
    },
    handlers: {
      "write.one": async (
        _: never,
        context: { principal: { accountId: string } },
      ) => {
        executed.push(context.principal.accountId);
        return ok("saved");
      },
    },
  });
  const input = request({
    headers: {
      "Content-Type": ["application/json"],
      Authorization: [
        `Basic ${Buffer.from("claim@example.test:api-token").toString("base64")}`,
      ],
    },
    body: body("write.one", { accountId: "forged" }),
  });
  const trusted = {
    installation: { jiraSiteUrl: "https://trusted.atlassian.net" },
  };
  const denied = await handle(input, trusted);
  expect(denied.statusCode).toBe(200);
  expect(JSON.parse(denied.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(executed).toEqual([]);
  forgeCanAct = true;
  const permitted = await handle(input, trusted);
  expect(JSON.parse(permitted.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  expect(checked).toEqual(["jira-verified", "jira-verified"]);
  expect(executed).toEqual(["jira-verified"]);
});

test("authenticated POST returns a Forge JSON response with trusted context", async () => {
  calls.length = 0;
  const handle = createWebtrigger(options);
  const response = await handle(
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
  const discovery = await handle(
    request({ body: body("rpc.discover") }),
    forgeContext,
  );
  expect(
    JSON.parse(discovery.body).result.methods.map(
      (method: { name: string }) => method.name,
    ),
  ).toEqual(["write.one"]);
  const invalid = await handle(request({ body: "{" }), forgeContext);
  expect(invalid.statusCode).toBe(200);
  expect(JSON.parse(invalid.body)).toEqual({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32700, message: "Parse error" },
  });
});

test("malformed JSON is authenticated before returning a JSON-RPC parse error", async () => {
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
    calls.length = 0;
    const response = await createWebtrigger(options)(input, forgeContext);
    expect(response.statusCode).toBe(status);
    expect(response.body).not.toContain("secret");
    expect(calls).toEqual([]);
  },
);

test("missing Forge context is unavailable without consulting installation or authentication", async () => {
  calls.length = 0;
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
  const { selection: _selection, ...withoutSelection } = options;
  const handle = createWebtrigger(withoutSelection);
  const response = await handle(request(), forgeContext);
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body).error.code).toBe(-32601);
});

test("missing configuration and failed authentication never run handlers", async () => {
  calls.length = 0;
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
    const response = await createWebtrigger(config as typeof options)(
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
