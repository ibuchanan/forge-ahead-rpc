import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import {
  createWebtrigger,
  type JiraBasicAuthenticatorOptions,
  jiraBasicAuthenticator,
  jiraSiteInstallation,
  type UserReader,
} from "../src/webtrigger";
import { body, catalog, fixture, request } from "./fixtures/webtrigger";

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
  config: JiraBasicAuthenticatorOptions | undefined,
  authority = "test:member",
) {
  const { calls, options } = fixture();
  const policy = {
    ...options.reviewedPolicy["write.one"],
    authority: [authority],
  };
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
          "x-forge-ahead": policy,
        })),
      },
      reviewedPolicy: { "write.one": policy },
      authorities: { "test:member": () => true },
      installation: jiraSiteInstallation,
      authenticate: jiraBasicAuthenticator(config),
      environment: { read: () => "DEVELOPMENT" },
      context: (
        ...args: [{ apiBase: string }, { accountId: string }, "web"]
      ) => {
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

const fakeFetch = (
  fetch: NonNullable<JiraBasicAuthenticatorOptions["fetch"]>,
) => fetch;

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
          "x-forge-ahead": { ...unguarded, callPath: ["web"] },
        })),
      ],
    },
    reviewedPolicy: {
      ...options.reviewedPolicy,
      "write.two": { callPath: ["web"] as const, ...unguarded },
    },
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
    [jiraSiteInstallation(basicContext), { accountId: "jira-user" }, "web"],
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
        await expect(reader("/\\example.test")).rejects.toThrow();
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
      "web",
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
  ["inherited installContext", Object.create({ installContext: jiraSiteAri })],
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

test("asUser reads Jira as the verified caller without exposing credentials", async () => {
  const issuePath = "/rest/api/3/issue/10042";
  const fetchCalls: unknown[] = [];
  const { options, events } = basicFixture({
    fetch: async (url, init) => {
      fetchCalls.push([url, init]);
      return Response.json(
        url === myselfUrl ? activeAccount : { key: "DOC-42" },
      );
    },
  });
  const paths: string[] = [];
  const policy = {
    ...options.reviewedPolicy["write.one"],
    execution: "asUser" as const,
  };
  const executed: string[] = [];
  const checked: string[] = [];
  let forgeCanAct = false;
  const handle = createWebtrigger({
    ...options,
    catalog: {
      ...options.catalog,
      methods: options.catalog.methods.map((method) => ({
        ...method,
        "x-forge-ahead": policy,
      })),
    },
    reviewedPolicy: { "write.one": policy },
    selection: () => ({ "write.one": "asUser" as const }),
    canActAsUser: async (context: { principal: { accountId: string } }) => {
      checked.push(context.principal.accountId);
      return forgeCanAct;
    },
    context: (_installation, principal, callPath: "web") => {
      paths.push(callPath);
      return { principal };
    },
    handlers: {
      "write.one": async (
        _: never,
        context: {
          principal: { accountId: string };
          user: { request: UserReader };
        },
      ) => {
        expect(context.principal).toEqual({ accountId: "jira-user" });
        executed.push(context.principal.accountId);
        const { body } = await context.user.request(issuePath);
        return ok((body as { key: string }).key);
      },
    },
  });
  const input = basicRequest();
  const denied = await handle(input, basicContext);
  expect(denied.statusCode).toBe(200);
  expect(JSON.parse(denied.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(executed).toEqual([]);
  forgeCanAct = true;
  const permitted = await handle(input, basicContext);
  expect(JSON.parse(permitted.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "DOC-42",
  });
  expect(checked).toEqual(["jira-user", "jira-user"]);
  expect(executed).toEqual(["jira-user"]);
  expect(paths).toEqual(["web", "web"]);
  expect(fetchCalls).toEqual(
    [
      myselfUrl,
      myselfUrl,
      myselfUrl.replace("/rest/api/3/myself", issuePath),
    ].map((url) => [
      url,
      {
        method: "GET",
        headers: { Authorization: basicHeader, Accept: "application/json" },
        redirect: "error",
      },
    ]),
  );
  expect(JSON.stringify({ permitted, events })).not.toContain(basicCredential);
});
