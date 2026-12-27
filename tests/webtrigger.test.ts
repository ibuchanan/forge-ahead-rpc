import { expect, test } from "bun:test";
import { createProblemCatalog, err, ok } from "@forge-ahead/errors";
import { createJiraAdminAuthenticator } from "../examples/tracer/jira-admin-authenticator";
import { createDispatcher, createWebDispatcher } from "../src/index";
// fallow-ignore-next-line boundary-violation -- Wire unpublished Basic admission into the webtrigger seam until ticket 08 exports it.
import { jiraBasicAuthenticator } from "../src/internal/jira-basic-authenticator";
// fallow-ignore-next-line boundary-violation -- Wire the unpublished resolver into the public webtrigger seam until ticket 08 exports it.
import { jiraSiteInstallation } from "../src/internal/jira-site-installation";
import { createWebtrigger } from "../src/webtrigger";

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
      paramStructure: "by-name",
      "x-forge-ahead": { web: true, execution: "asApp", audit: "standard" },
      params: [],
      result: { name: "result", schema: { type: "string" } },
    },
  ],
};
// Fresh recorder and options per test: no shared mutable state between tests.
const fixture = () => {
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
  return { calls, options };
};
type Options = ReturnType<typeof fixture>["options"];
const forgeContext = { installation: { id: "trusted" } };
const jiraCloudId = "b1234567-1234-4234-8234-123456789abc";
const jiraSiteAri = `ari:cloud:jira::site/${jiraCloudId}`;

const basicCredential = "caller@example.test:synthetic-ticket-06";
const basicHeader = `Basic ${Buffer.from(basicCredential).toString("base64")}`;
const basicRequest = (authorization = basicHeader, method = "write.one") =>
  request({
    headers: { ...request().headers, Authorization: [authorization] },
    body: body(method),
  });
const basicContext = { installContext: jiraSiteAri };
const myselfUrl = `https://api.atlassian.com/ex/jira/${jiraCloudId}/rest/api/3/myself`;
const activeAccount = {
  accountId: "jira-user",
  accountType: "atlassian",
  active: true,
};

function basicFixture(
  config: Parameters<typeof jiraBasicAuthenticator>[0],
  authority = "test:member",
) {
  const { calls, options } = fixture();
  const policy = { ...options.webPolicy["write.one"], authority: [authority] };
  const contextArgs: unknown[] = [];
  const events: { type: string; data: { reason: string } }[] = [];
  const failures: string[] = [];
  return {
    calls,
    contextArgs,
    events,
    failures,
    options: {
      ...options,
      catalog: {
        ...catalog,
        methods: catalog.methods.map((command) => ({
          ...command,
          "x-forge-ahead": { ...policy, web: true },
        })),
      },
      webPolicy: { "write.one": policy },
      authorities: { "test:member": () => true },
      installation: jiraSiteInstallation,
      authenticate: jiraBasicAuthenticator(config),
      environment: { read: () => "DEVELOPMENT" },
      context: (...args: [{ apiBase: string }, { accountId: string }]) => {
        contextArgs.push(args);
        return { principal: args[1] };
      },
      audit: {
        source: "urn:test:basic-admission",
        identity: () => ({
          installationId: jiraCloudId,
          environment: "DEVELOPMENT",
        }),
        async publish(event: (typeof events)[number]) {
          events.push(event);
        },
        onFailure(phase: string) {
          failures.push(phase);
        },
        timeoutMs: 1000,
      },
    },
  };
}

type BasicOptions = NonNullable<Parameters<typeof jiraBasicAuthenticator>[0]>;
const fakeFetch = (fetch: NonNullable<BasicOptions["fetch"]>) => fetch;

test("Basic admission requires an authority on every reviewed web Command", () => {
  const { options } = basicFixture({});
  const unguarded = { execution: "asApp", audit: "standard" } as const;
  const mixed = {
    ...options,
    catalog: {
      ...options.catalog,
      methods: [
        ...options.catalog.methods,
        ...catalog.methods.map((command) => ({
          ...command,
          name: "write.two",
          "x-forge-ahead": { ...unguarded, web: true },
        })),
      ],
    },
    webPolicy: { ...options.webPolicy, "write.two": unguarded },
  };
  expect(() => createWebtrigger(mixed)).toThrow(
    expect.objectContaining({ kind: "config-invalid" }),
  );
  expect(() => createWebtrigger(options)).not.toThrow();
  expect(() =>
    createWebtrigger({
      ...mixed,
      installation: (_context: { installContext: string }) => ({
        apiBase: "https://confluence.example.test",
      }),
      authenticate: fixture().options.authenticate,
    }),
  ).not.toThrow();
});

const permissionsUrl = myselfUrl.replace(
  "/myself",
  "/mypermissions?permissions=ADMINISTER",
);

test("dispatches a Basic caller with Jira ADMINISTER through the wrapped reader", async () => {
  const wrapped: unknown[] = [];
  const { options, calls, events, contextArgs, failures } = basicFixture(
    {
      fetch: async (url) =>
        Response.json(
          url === myselfUrl
            ? activeAccount
            : { permissions: { ADMINISTER: { havePermission: true } } },
        ),
      wrap: (fetch) => async (url, init) => {
        wrapped.push([url, init]);
        return fetch(url, init);
      },
    },
    "jira:administer",
  );
  const response = await createWebtrigger(options)(
    basicRequest(),
    basicContext,
  );
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  expect(wrapped).toEqual(
    [myselfUrl, permissionsUrl].map((url) => [
      url,
      {
        method: "GET",
        headers: { Authorization: basicHeader, Accept: "application/json" },
        redirect: "error",
      },
    ]),
  );
  expect(calls).toEqual(["jira-user"]);
  expect(contextArgs).toEqual([
    [jiraSiteInstallation(basicContext), { accountId: "jira-user" }],
  ]);
  expect(events.map(({ data }) => data.reason)).toContain("allowed");
  const observed = JSON.stringify({ response, events, contextArgs, failures });
  expect(observed).not.toContain(basicHeader);
  expect(observed).not.toContain(basicCredential);
});

test.each([
  [
    "denied",
    () =>
      Response.json({ permissions: { ADMINISTER: { havePermission: false } } }),
  ],
  ["unavailable", () => new Response(null, { status: 503 })],
  [
    "unavailable",
    () => {
      throw new Error(basicHeader);
    },
  ],
] as const)(
  "refuses a Basic Jira Command when permission is %s",
  async (reason, permission) => {
    const { options, calls, events } = basicFixture(
      {
        fetch: async (url) =>
          url === myselfUrl ? Response.json(activeAccount) : permission(),
      },
      "jira:administer",
    );
    const response = await createWebtrigger(options)(
      basicRequest(),
      basicContext,
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      jsonrpc: "2.0",
      id: 7,
      error: { code: -32001, message: "Not permitted" },
    });
    expect(
      events
        .filter(({ type }) => type === "com.forge-ahead.rpc.authorization")
        .map(({ data }) => data.reason),
    ).toEqual([reason]);
    expect(calls).toEqual([]);
    expect(JSON.stringify({ response, events })).not.toContain(basicHeader);
  },
);

test("refuses non-relative paths from a Basic Command authority without fetching", async () => {
  const requests: string[] = [];
  const { options, calls } = basicFixture({
    fetch: async (url) => {
      requests.push(url);
      return Response.json(activeAccount);
    },
  });
  const handle = createWebtrigger({
    ...options,
    authorities: {
      "test:member": async ({ reader, context }) => {
        expect(context).toEqual({ principal: { accountId: "jira-user" } });
        if (!reader) return false;
        await expect(reader("rest/api/3/myself")).rejects.toThrow();
        await expect(reader("//example.test")).rejects.toThrow();
        await expect(reader("https://example.test")).rejects.toThrow();
        return true;
      },
    },
  });
  const response = await handle(basicRequest(), basicContext);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  expect(requests).toEqual([myselfUrl]);
  expect(calls).toEqual(["jira-user"]);
});

test("admits an active Jira account with one fresh myself call per Command", async () => {
  const requests: unknown[] = [];
  const { options, calls, events, contextArgs, failures } = basicFixture({
    fetch: fakeFetch(async (...args) => {
      requests.push(args);
      return Response.json(activeAccount);
    }),
  });
  const handle = createWebtrigger(options);
  for (let i = 0; i < 2; i++) {
    const response = await handle(basicRequest(), basicContext);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: "saved",
    });
    const observed = JSON.stringify({
      response,
      events,
      contextArgs,
      failures,
    });
    expect(observed).not.toContain(basicHeader);
    expect(observed).not.toContain(basicCredential);
  }
  const outbound = [
    myselfUrl,
    {
      method: "GET",
      headers: { Authorization: basicHeader, Accept: "application/json" },
      redirect: "error",
    },
  ];
  expect(requests).toEqual([outbound, outbound]);
  expect(calls).toEqual(["jira-user", "jira-user"]);
  expect(contextArgs).toEqual(
    Array(2).fill([
      {
        cloudId: jiraCloudId,
        apiBase: `https://api.atlassian.com/ex/jira/${jiraCloudId}`,
      },
      { accountId: "jira-user" },
    ]),
  );
  expect(
    events
      .filter(({ type }) => type === "com.forge-ahead.rpc.authentication")
      .map(({ data }) => data.reason),
  ).toEqual(["authenticated", "authenticated"]);
  expect(failures).toEqual([]);
});

test.each([
  ["wrong scheme", basicHeader.replace("Basic", "Bearer")],
  ["extra whitespace", basicHeader.replace(" ", "  ")],
  ["invalid alphabet", "Basic ###"],
  ["missing padding", "Basic YUBiLmM6eA"],
  ["noncanonical pad bits", "Basic YUBiLmM6eB=="],
  [
    "invalid UTF-8",
    `Basic ${Buffer.concat([Buffer.from("a@b.c:"), Buffer.from([255])]).toString("base64")}`,
  ],
  ["missing email", `Basic ${Buffer.from(":token").toString("base64")}`],
  ["invalid email", `Basic ${Buffer.from("user:token").toString("base64")}`],
  ["empty token", `Basic ${Buffer.from("a@b.c:").toString("base64")}`],
  [
    "multiline token",
    `Basic ${Buffer.from("a@b.c:token\n").toString("base64")}`,
  ],
])(
  "rejects malformed Basic authorization (%s) before calling Jira",
  async (_label, authorization) => {
    const { options, calls, events } = basicFixture({
      fetch: fakeFetch(async () => {
        calls.push("fetch");
        return Response.json(activeAccount);
      }),
    });
    const response = await createWebtrigger(options)(
      basicRequest(authorization),
      basicContext,
    );
    expect(response.statusCode).toBe(401);
    expect(response.body).toBe('{"error":"Request rejected"}');
    expect(events.map(({ data }) => data.reason)).toEqual([
      "invalid-credentials",
    ]);
    expect(calls).toEqual([]);
  },
);

test.each([
  ["401", () => new Response(null, { status: 401 }), 401],
  ["403", () => new Response(null, { status: 403 }), 401],
  ["inactive", () => Response.json({ ...activeAccount, active: false }), 401],
  [
    "missing active flag",
    () => Response.json({ ...activeAccount, active: undefined }),
    401,
  ],
  [
    "non-Atlassian account",
    () => Response.json({ ...activeAccount, accountType: "app" }),
    401,
  ],
  [
    "missing account type",
    () => Response.json({ ...activeAccount, accountType: undefined }),
    401,
  ],
  ["redirect status", () => Response.redirect("https://example.test/"), 503],
  [
    "redirected success",
    () =>
      Object.defineProperty(Response.json(activeAccount), "redirected", {
        value: true,
      }),
    503,
  ],
  ["outage", () => new Response(null, { status: 503 }), 503],
  [
    "unexpected success status",
    () => Response.json(activeAccount, { status: 201 }),
    503,
  ],
  ["rate limit", () => Response.json(activeAccount, { status: 429 }), 503],
  [
    "network error",
    () => {
      throw new Error(basicHeader);
    },
    503,
  ],
  [
    "abort",
    () => {
      throw new DOMException(basicCredential, "AbortError");
    },
    503,
  ],
  ["non-JSON body", () => new Response(basicHeader), 503],
  ["non-object body", () => Response.json(null), 503],
  [
    "missing account ID",
    () => Response.json({ ...activeAccount, accountId: undefined }),
    503,
  ],
  [
    "empty account ID",
    () => Response.json({ ...activeAccount, accountId: "" }),
    503,
  ],
  [
    "non-string account ID",
    () => Response.json({ ...activeAccount, accountId: 7 }),
    503,
  ],
] as const)(
  "classifies Jira myself %s without dispatching the Command",
  async (_label, respond, status) => {
    const { options, calls, events, failures, contextArgs } = basicFixture({
      fetch: fakeFetch(async () => {
        calls.push("fetch");
        return respond();
      }),
    });
    const response = await createWebtrigger(options)(
      basicRequest(),
      basicContext,
    );
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe('{"error":"Request rejected"}');
    expect(events.map(({ data }) => data.reason)).toEqual([
      status === 401 ? "invalid-credentials" : "unavailable",
    ]);
    expect(calls).toEqual(["fetch"]);
    expect(contextArgs).toEqual([]);
    expect(failures).toEqual([]);
    const observed = JSON.stringify({
      response,
      events,
      failures,
      contextArgs,
    });
    expect(observed).not.toContain(basicHeader);
    expect(observed).not.toContain(basicCredential);
  },
);

test("Basic admission requires an environment gate; app authentication does not", () => {
  const { options } = basicFixture(undefined);
  const { environment, ...ungated } = options;
  expect(() => createWebtrigger(ungated)).toThrow(
    expect.objectContaining({ kind: "config-invalid" }),
  );
  expect(() => createWebtrigger({ ...ungated, environment })).not.toThrow();
  expect(() => createWebtrigger(fixture().options)).not.toThrow();
});

test.each(["success", "wrap throws", "wrapped fetch throws"] as const)(
  "uses the fetch wrapper for Basic admission: %s",
  async (scenario) => {
    const network: string[] = [];
    const fetch = fakeFetch(async () => {
      network.push("fetch");
      return Response.json(activeAccount);
    });
    const { options, events, calls, failures } = basicFixture({
      fetch,
      wrap: (injected) => {
        expect(injected).toBe(fetch);
        network.push("wrap");
        if (scenario === "wrap throws") throw new Error(basicHeader);
        return async (url, init) => {
          network.push("wrapped fetch");
          if (scenario === "wrapped fetch throws")
            throw new Error(basicCredential);
          return injected(url, init);
        };
      },
    });
    const response = await createWebtrigger(options)(
      basicRequest(),
      basicContext,
    );
    if (scenario === "success") {
      expect(network).toEqual(["wrap", "wrapped fetch", "fetch"]);
      expect(response.statusCode).toBe(200);
      expect(calls).toEqual(["jira-user"]);
    } else {
      expect(network).toEqual(
        scenario === "wrap throws" ? ["wrap"] : ["wrap", "wrapped fetch"],
      );
      expect(response.statusCode).toBe(503);
      expect(response.body).toBe('{"error":"Request rejected"}');
      expect(events.map(({ data }) => data.reason)).toEqual(["unavailable"]);
      expect(calls).toEqual([]);
      expect(failures).toEqual([]);
      const observed = JSON.stringify({ response, events, failures });
      expect(observed).not.toContain(basicHeader);
      expect(observed).not.toContain(basicCredential);
    }
  },
);

test("rpc.discover verifies Basic credentials without reading or publishing authorities", async () => {
  const requests: string[] = [];
  const { options, events, calls } = basicFixture(
    {
      wrap: (fetch) => {
        expect(fetch).toBe(globalThis.fetch);
        return async (url) => {
          requests.push(url);
          return requests.length === 1
            ? Response.json(activeAccount)
            : new Response(null, { status: 401 });
        };
      },
    },
    "jira:administer",
  );
  const handle = createWebtrigger(options);
  const discovery = basicRequest(basicHeader, "rpc.discover");
  const admitted = await handle(discovery, basicContext);
  expect(admitted.statusCode).toBe(200);
  expect(JSON.parse(admitted.body)).toMatchObject({
    jsonrpc: "2.0",
    id: 7,
    result: { openrpc: "1.3.2", methods: [{ name: "write.one" }] },
  });
  expect(admitted.body).not.toContain("jira:administer");
  const refused = await handle(discovery, basicContext);
  expect(refused.statusCode).toBe(401);
  expect(refused.body).toBe('{"error":"Request rejected"}');
  expect(events.map(({ data }) => data.reason)).toEqual([
    "authenticated",
    "invalid-credentials",
  ]);
  expect(calls).toEqual([]);
  expect(requests).toEqual([myselfUrl, myselfUrl]);
});

test("passes only the trusted Jira site installation to authentication and context", async () => {
  const { calls, options } = fixture();
  const otherCloudId = "c1234567-1234-4234-8234-123456789abc";
  const otherUrl = "https://untrusted.example";
  const invocation = {
    installContext: jiraSiteAri,
    siteUrl: otherUrl,
    installation: { cloudId: otherCloudId, apiBase: otherUrl },
    principal: { accountId: "unverified" },
  };
  const untrusted = request({
    headers: {
      ...request().headers,
      "X-Cloud-Id": [otherCloudId],
      "X-Site-Url": [otherUrl],
    },
    body: body("write.one", { cloudId: otherCloudId, apiBase: otherUrl }),
  });
  const installations: unknown[] = [];
  const handle = createWebtrigger({
    ...options,
    installation: jiraSiteInstallation,
    authenticate: async (_authorization, installation) => {
      installations.push(installation);
      return options.authenticate();
    },
    context: (installation, principal) => {
      installations.push(installation);
      return { principal };
    },
  });

  const queryResponse = await handle(
    {
      ...untrusted,
      queryParameters: { cloudId: [otherCloudId], apiBase: [otherUrl] },
    },
    invocation,
  );
  expect(queryResponse.statusCode).toBe(400);
  expect(installations).toEqual([]);

  const response = await handle(untrusted, invocation);
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  const installation = {
    cloudId: jiraCloudId,
    apiBase: `https://api.atlassian.com/ex/jira/${jiraCloudId}`,
  };
  expect(installations).toEqual([installation, installation]);
  expect(calls).toEqual(["verified"]);
});

test.each([
  [
    "Confluence site",
    { installContext: `ari:cloud:confluence::site/${jiraCloudId}` },
  ],
  ["workspace", { installContext: `ari:cloud:jira::workspace/${jiraCloudId}` }],
  ["non-UUID ID", { installContext: "ari:cloud:jira::site/not-a-uuid" }],
  ["extra segment", { installContext: `${jiraSiteAri}/extra` }],
  ["leading whitespace", { installContext: ` ${jiraSiteAri}` }],
  ["trailing whitespace", { installContext: `${jiraSiteAri}\n` }],
  [
    "different prefix",
    { installContext: `ARI:cloud:jira::site/${jiraCloudId}` },
  ],
  ["non-string installContext", { installContext: 42 }],
  ["missing installContext", { installation: jiraSiteAri }],
  ["null context", null],
  ["primitive context", jiraSiteAri],
] as const)(
  "rejects a malformed Jira installation: %s",
  async (_label, context) => {
    const { calls, options } = fixture();
    const handle = createWebtrigger({
      ...options,
      installation: jiraSiteInstallation,
      authenticate: async () => {
        calls.push("authenticate");
        return options.authenticate();
      },
      context: (_installation, principal) => ({ principal }),
      audit: {
        source: "urn:test",
        identity: () => ({
          installationId: "test",
          environment: "development",
        }),
        publish: async () => {
          calls.push("publish");
        },
        onFailure: (phase) => {
          calls.push(phase);
        },
        timeoutMs: 100,
      },
    });

    const noCredential = request({
      headers: { "Content-Type": ["application/json"] },
    });
    expect((await handle(noCredential, context)).statusCode).toBe(401);
    expect((await handle(request(), context)).statusCode).toBe(503);
    expect(calls).toEqual(["authentication", "authentication"]);
  },
);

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
      await createWebDispatcher(setup).invoke("write.one", {}, context),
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
    { method: "write.one", kind: "invalid-params", entry: "dispatch" },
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

const jiraSite = { jiraSiteUrl: "https://trusted.atlassian.net" };
const basicAuth = (credentials: string) =>
  `Basic ${Buffer.from(credentials).toString("base64")}`;
const validBasic = basicAuth("claim@example.test:api-token");
const jiraIdentityAs = (accountId: string) => ({
  status: 200,
  body: { accountId },
});
const jiraIdentity = jiraIdentityAs("verified");
const jiraAdmin = {
  status: 200,
  body: { permissions: { ADMINISTER: { havePermission: true } } },
};
type JiraFetch = (
  url: string,
  authorization: string,
) => Promise<{ status: number; body: unknown }>;
// Webtrigger options that authenticate against a (fake) Jira at the trusted site.
const jiraOptions = (jira: JiraFetch) => ({
  installation: (context: { installation: typeof jiraSite }) =>
    context.installation,
  authenticate: createJiraAdminAuthenticator(jira),
  context: (
    _installation: typeof jiraSite,
    principal: { accountId: string },
  ) => ({ principal }),
});
const withAuthorization = (authorization: string, method = "rpc.discover") =>
  request({
    headers: {
      "Content-Type": ["application/json"],
      Authorization: [authorization],
    },
    body: body(method),
  });
const discoverWithJira = async (authorization: string, jira: JiraFetch) => {
  const { calls, options } = fixture();
  const response = await createWebtrigger({
    ...options,
    ...jiraOptions(jira),
  })(withAuthorization(authorization), { installation: jiraSite });
  return { response, calls };
};

test("Jira admin authentication uses trusted site and current Jira account on every call", async () => {
  const { calls, options } = fixture();
  const requests: string[] = [];
  const handle = createWebtrigger({
    ...options,
    ...jiraOptions(async (url, authorization) => {
      requests.push(url);
      expect(authorization).toBe(validBasic);
      return url.endsWith("/myself")
        ? jiraIdentityAs("jira-verified")
        : jiraAdmin;
    }),
  });
  for (const method of ["write.one", "rpc.discover"]) {
    const response = await handle(
      {
        ...withAuthorization(validBasic),
        body: body(method, {
          site: "https://attacker.test",
          accountId: "fake",
        }),
      },
      { installation: jiraSite },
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
    let called = false;
    const { response, calls } = await discoverWithJira(
      authorization,
      async () => {
        called = true;
        return jiraIdentity;
      },
    );
    expect(response.statusCode).toBe(401);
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
    const { response, calls } = await discoverWithJira(validBasic, jira);
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe('{"error":"Request rejected"}');
    expect(calls).toEqual([]);
  },
);

test("Jira admin verifier maps non-200 responses at either endpoint before reading their bodies", async () => {
  const authorization = validBasic;
  const installation = jiraSite;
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

test("asUser uses Jira-verified identity and never falls back to asApp", async () => {
  const { options } = fixture();
  const executed: string[] = [];
  const checked: string[] = [];
  let forgeCanAct = false;
  const handle = createWebtrigger({
    ...options,
    catalog: {
      ...options.catalog,
      methods: options.catalog.methods.map((method) => ({
        ...method,
        "x-forge-ahead": { web: true, execution: "asUser", audit: "standard" },
      })),
    },
    webPolicy: {
      "write.one": { execution: "asUser" as const, audit: "standard" as const },
    },
    selection: () => ({ "write.one": "asUser" as const }),
    ...jiraOptions(async (url) =>
      url.endsWith("/myself") ? jiraIdentityAs("jira-verified") : jiraAdmin,
    ),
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
  const input = withAuthorization(validBasic, "write.one");
  const trusted = { installation: jiraSite };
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
