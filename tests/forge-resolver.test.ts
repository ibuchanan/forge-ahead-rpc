import { expect, mock, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { defineResolvers } from "../src/forge";
import { createReviewedDispatcher, type PreHandlerFailure } from "../src/index";
import {
  type AuditEvent,
  type CommandObservation,
  jiraSiteInstallation,
  type UserReader,
} from "../src/webtrigger";

function telemetry() {
  const observations: CommandObservation[] = [];
  const events: AuditEvent[] = [];
  const identity = mock(() => ({
    installationId: cloudId,
    environment: "development",
  }));
  return {
    observations,
    events,
    options: {
      observe: {
        observers: [
          (event: CommandObservation) => {
            observations.push(event);
          },
        ],
      },
      audit: {
        source: "urn:notes",
        identity,
        timeoutMs: 100,
        onFailure: mock(),
        publish: async (event: AuditEvent) => {
          events.push(event);
        },
      },
    },
  };
}

test("correlates one audit session with each observed resolver call", async () => {
  const f = fixture();
  const t = telemetry();
  defineResolvers(f.resolver, { ...f.options, ...t.options });
  expect(await f.call()).toEqual({ result: "written" });
  expect(t.options.audit.identity).toHaveBeenCalledTimes(1);
  expect(t.events.map((event) => event.data.reason)).toEqual([
    "allowed",
    "succeeded",
  ]);
  expect(t.observations).toHaveLength(2);
  const correlationId = t.observations[0]?.correlationId;
  expect(
    t.events.every((event) => event.data.correlationId === correlationId),
  ).toBe(true);
  expect(t.observations[1]).toMatchObject({
    phase: "finished",
    callPath: "resolver",
    outcome: "succeeded",
    correlationId,
  });
  expect(t.observations[1]).not.toHaveProperty("httpStatus");
});

test("sanitizes a context factory failure before opening audit", async () => {
  const f = fixture();
  const t = telemetry();
  defineResolvers(f.resolver, {
    ...f.options,
    ...t.options,
    context: () => {
      throw new Error("private context");
    },
  });
  expect(await f.call()).toEqual({
    error: { code: -32603, message: "Internal error" },
  });
  expect(t.options.audit.identity).not.toHaveBeenCalled();
  expect(t.observations[1]).toMatchObject({ outcome: "failed" });
});

test("uses only Forge context and the registered method for admission", async () => {
  const f = fixture();
  const method = "note.write";
  const authorize = mock(() => true);
  defineResolvers(f.resolver, { ...f.options, authorize });
  expect(
    await f.call({
      method: "note.read",
      installContext: "payload-site",
      accountId: "payload-account",
    }),
  ).toEqual({ result: "written" });
  expect(authorize).toHaveBeenCalledWith(method, "asApp", {});
  expect(f.options.context).toHaveBeenCalledWith(
    expect.objectContaining({ cloudId }),
    { accountId: "caller" },
    "resolver",
  );
  expect(await f.call([])).toEqual({
    error: { code: -32602, message: "Invalid params" },
  });
  expect(f.handler).toHaveBeenCalledTimes(1);
  expect(f.handler.mock.calls[0]?.[1]).not.toHaveProperty("user");
});

test("runs reviewed Jira and app Authorities with the wrapped reader", async () => {
  const f = fixture();
  const method = "note.write";
  const review = {
    execution: "asUser",
    audit: "standard",
    callPath: ["resolver"],
    authority: ["jira:administer", "enabled"],
  } as const;
  const handler = mock(
    async (_params: never, context: { user: { request: UserReader } }) =>
      ok((await context.user.request("/rest/api/3/issue/NOTE-1")).body),
  );
  const enabled = mock(() => false);
  const permissions = "/rest/api/3/mypermissions?permissions=ADMINISTER";
  const seen: string[] = [];
  let administer = false;
  f.requestJira.mockImplementation(async (path) =>
    Response.json(
      path === permissions
        ? { permissions: { ADMINISTER: { havePermission: administer } } }
        : path.endsWith("/myself")
          ? account
          : "written",
    ),
  );
  defineResolvers(f.resolver, {
    ...f.options,
    reviewedPolicy: { ...reviewedPolicy, [method]: review },
    catalog: {
      ...f.options.catalog,
      methods: f.options.catalog.methods.map((entry) =>
        entry.name === method ? { ...entry, "x-forge-ahead": review } : entry,
      ),
    },
    handlers: { ...f.options.handlers, [method]: handler },
    selection: () => ({ [method]: "asUser" }),
    authorities: { enabled },
    wrap: (reader) => (path, signal) => {
      seen.push(path);
      return reader(path, signal);
    },
  });
  expect(await f.call()).toEqual(denied);
  administer = true;
  expect(await f.call()).toEqual(denied);
  expect(enabled).toHaveBeenCalledTimes(1);
  expect(handler).not.toHaveBeenCalled();
  enabled.mockReturnValue(true);
  expect(await f.call()).toEqual({ result: "written" });
  expect(seen).toEqual([
    "/rest/api/3/myself",
    permissions,
    "/rest/api/3/myself",
    permissions,
    "/rest/api/3/myself",
    permissions,
    "/rest/api/3/issue/NOTE-1",
  ]);
});

const denied = { error: { code: -32001, message: "Not permitted" } };
const unavailable = {
  error: {
    code: -32002,
    message: "Identity verification unavailable",
    data: { remediation: { action: "retry_later", message: "Retry later." } },
  },
};

test("rejects invalid capabilities, stale policy, and a reserved identity error code before registration", () => {
  const f = fixture();
  for (const [resolver, options, kind] of [
    [{}, f.options, "config-invalid"],
    [f.resolver, { ...f.options, asUser: undefined }, "config-invalid"],
    [f.resolver, { ...f.options, installation: false }, "config-invalid"],
    [f.resolver, { ...f.options, context: null }, "config-invalid"],
    [f.resolver, { ...f.options, wrap: false }, "config-invalid"],
    [f.resolver, { ...f.options, reviewedPolicy: {} }, "contract-drift"],
    [
      f.resolver,
      { ...f.options, errorCatalog: { busy: { code: -32002, title: "Busy" } } },
      "config-invalid",
    ],
  ] as const) {
    expect(() =>
      defineResolvers(
        resolver as typeof f.resolver,
        options as typeof f.options,
      ),
    ).toThrow(expect.objectContaining({ kind }));
    expect(f.callbacks.size).toBe(0);
  }
});

test("returns the same reviewed Remediation error as HTTP dispatch", async () => {
  const f = fixture();
  const method = "note.write";
  const review = { ...app, callPath: ["web", "resolver"] } as const;
  const remediation = mock((_failure: PreHandlerFailure) => ({
    action: "correct_input",
  }));
  const options = {
    ...f.options,
    reviewedPolicy: { ...reviewedPolicy, [method]: review },
    catalog: {
      ...f.options.catalog,
      methods: f.options.catalog.methods.map((entry) =>
        entry.name === method
          ? {
              ...entry,
              "x-forge-ahead": review,
              "x-error-remediation": {
                description: "Next steps",
                actions: { correct_input: "Correct the input" },
              },
            }
          : entry,
      ),
    },
    remediationActions: { [method]: ["correct_input"] },
    remediationDescriptions: {
      [method]: { correct_input: "Correct the input" },
    },
    inputValidators: { ...f.options.inputValidators, [method]: () => false },
    remediation,
  };
  defineResolvers(f.resolver, options);
  const web = createReviewedDispatcher(options);
  const reply = await web.dispatch(
    { jsonrpc: "2.0", id: 1, method, params: {} },
    {},
  );
  expect(await f.call()).toEqual({
    error: "error" in reply ? reply.error : undefined,
  });
  expect(remediation).toHaveBeenLastCalledWith(
    expect.objectContaining({ callPath: "resolver", entry: "dispatch" }),
  );
  expect(await f.call()).toMatchObject({
    error: { code: -32602, data: { remediation: { action: "correct_input" } } },
  });
});

const identityCases = [
  [
    "other account",
    () => Response.json({ ...account, accountId: "another" }),
    denied,
  ],
  [
    "inactive account",
    () => Response.json({ ...account, active: false }),
    denied,
  ],
  [
    "non-Atlassian account",
    () => Response.json({ ...account, accountType: "customer" }),
    denied,
  ],
  ["malformed body", () => Response.json([]), denied],
  ["malformed JSON", () => new Response("not JSON"), denied],
  ["401", () => new Response(null, { status: 401 }), denied],
  ["403", () => new Response(null, { status: 403 }), denied],
  ["503", () => new Response(null, { status: 503 }), unavailable],
  [
    "throw",
    () => {
      throw new Error("private Jira details");
    },
    unavailable,
  ],
] as const;

test.each(identityCases)(
  "reports identity outcome for %s without dispatching",
  async (_label, respond, expected) => {
    const f = fixture();
    const events: CommandObservation[] = [];
    f.requestJira.mockImplementation(async () => respond());
    defineResolvers(f.resolver, {
      ...f.options,
      observe: {
        observers: [
          (event) => {
            events.push(event);
          },
        ],
      },
    });
    expect(await f.call()).toEqual(expected);
    expect(f.handler).not.toHaveBeenCalled();
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      phase: "finished",
      callPath: "resolver",
      gate: "identity",
      outcome: expected === denied ? "refused" : "failed",
      code: expected.error.code,
    });
    expect(events[1]).not.toHaveProperty("httpStatus");
  },
);

test("refuses an unavailable installation or missing Forge account without reading Jira", async () => {
  const f = fixture();
  const events: CommandObservation[] = [];
  defineResolvers(f.resolver, {
    ...f.options,
    installation: (context) => {
      if (context === null) throw new Error("installation lookup failed");
      return jiraSiteInstallation(context);
    },
    observe: {
      observers: [
        (event) => {
          events.push(event);
        },
      ],
    },
  });
  for (const context of [
    {},
    null,
    { installContext: forgeContext.installContext },
  ])
    expect(await f.call(forgeContext, context)).toEqual(denied);
  expect(f.requestJira).not.toHaveBeenCalled();
  expect(f.handler).not.toHaveBeenCalled();
  expect(
    events.flatMap((event) => (event.phase === "finished" ? [event.gate] : [])),
  ).toEqual(["installation", "installation", "identity"]);
});

const app = { execution: "asApp", audit: "standard" } as const;
const reviewedPolicy = {
  "note.read": { ...app, callPath: ["web"] },
  "note.write": { ...app, callPath: ["resolver"] },
  "note.preview": { ...app, callPath: ["action"] },
} as const;
const cloudId = "12345678-1234-1234-1234-123456789abc";
const forgeContext = {
  accountId: "caller",
  installContext: `ari:cloud:jira::site/${cloudId}`,
};
const account = { accountId: "caller", accountType: "atlassian", active: true };

function fixture() {
  const callbacks = new Map<
    string,
    (request: { payload: unknown; context: unknown }) => Promise<unknown>
  >();
  const requestJira = mock(async (_path: string) => Response.json(account));
  const handler = mock(async (_params: never, _context: object) =>
    ok("written"),
  );
  const entries = Object.keys(reviewedPolicy).map((name) => [name, () => true]);
  const options = {
    reviewedPolicy,
    catalog: {
      openrpc: "1.3.2",
      info: { title: "Notes", version: "1" },
      methods: Object.entries(reviewedPolicy).map(([name, review]) => ({
        name,
        paramStructure: "by-name" as const,
        params: [],
        result: { name: "text", schema: { type: "string" } },
        "x-forge-ahead": review,
      })),
    },
    handlers: {
      "note.read": handler,
      "note.write": handler,
      "note.preview": handler,
    },
    inputValidators: Object.fromEntries(entries),
    outputValidators: Object.fromEntries(entries),
    selection: () => ({ "note.write": "asApp" }) as const,
    authorize: () => true,
    installation: jiraSiteInstallation,
    context: mock(() => ({})),
    asUser: () => ({ requestJira }),
  };
  return {
    callbacks,
    handler,
    options,
    requestJira,
    resolver: { define: callbacks.set.bind(callbacks) },
    call: (payload: unknown = {}, context: unknown = forgeContext) =>
      callbacks.get("note.write")?.({ payload, context }),
  };
}

test("refuses non-relative reader paths without calling Jira", async () => {
  const f = fixture();
  const method = "note.write";
  const review = {
    ...app,
    callPath: ["resolver"],
    authority: ["enabled"],
  } as const;
  const refused: string[] = [];
  const enabled = async ({ reader }: { reader: UserReader | undefined }) => {
    for (const path of [
      "rest/api/3/myself",
      "//example.test",
      "/\\example.test",
      "https://example.test",
    ])
      await reader?.(path).catch((error: unknown) => {
        if (error instanceof TypeError) refused.push(path);
      });
    return true;
  };
  defineResolvers(f.resolver, {
    ...f.options,
    reviewedPolicy: { ...reviewedPolicy, [method]: review },
    catalog: {
      ...f.options.catalog,
      methods: f.options.catalog.methods.map((entry) =>
        entry.name === method ? { ...entry, "x-forge-ahead": review } : entry,
      ),
    },
    authorities: { enabled },
  });
  expect(await f.call()).toEqual({ result: "written" });
  expect(refused).toEqual([
    "rest/api/3/myself",
    "//example.test",
    "/\\example.test",
    "https://example.test",
  ]);
  expect(f.requestJira.mock.calls.map(([path]) => path)).toEqual([
    "/rest/api/3/myself",
  ]);
});

test("registers only resolver Commands using their dotted method names", async () => {
  const f = fixture();
  defineResolvers(f.resolver, f.options);
  expect([...f.callbacks.keys()]).toEqual(["note.write"]);
  expect(await f.call()).toEqual({ result: "written" });
  expect(f.options.context).toHaveBeenCalledWith(
    { cloudId, apiBase: `https://api.atlassian.com/ex/jira/${cloudId}` },
    { accountId: "caller" },
    "resolver",
  );
});
