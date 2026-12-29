import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import { createReviewedDispatcher } from "../src/index";

const document = {
  openrpc: "1.3.2",
  info: { title: "Commands", version: "1.0.0" },
  methods: [
    {
      name: "note.write",
      paramStructure: "by-name",
      params: [{ name: "text", required: true, schema: { type: "string" } }],
      result: { name: "saved", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "critical",
      },
    },
    {
      name: "note.read",
      paramStructure: "by-name",
      params: [],
      result: { name: "text", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asUser",
        audit: "standard",
      },
    },
    {
      name: "note.purge",
      paramStructure: "by-name",
      params: [],
      result: { name: "done", schema: { type: "boolean" } },
    },
  ],
};

const isText = (value: unknown) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === 1 &&
  typeof (value as { text?: unknown }).text === "string";

const buildWeb = (overrides: Record<string, unknown> = {}) =>
  createReviewedDispatcher({
    catalog: document,
    reviewedPolicy: {
      "note.write": {
        callPath: ["web"],
        execution: "asApp",
        audit: "critical",
      },
      "note.read": {
        callPath: ["web"],
        execution: "asUser",
        audit: "standard",
      },
    },
    handlers: {
      "note.write": async ({ text }: { text: string }) => ok(`saved ${text}`),
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
    inputValidators: {
      "note.write": isText,
      "note.read": (value: unknown) =>
        !!value && typeof value === "object" && Object.keys(value).length === 0,
      "note.purge": () => true,
    },
    outputValidators: {
      "note.write": (value: unknown) => typeof value === "string",
      "note.read": (value: unknown) => typeof value === "string",
      "note.purge": () => true,
    },
    selection: () => ({ "note.write": "asApp", "note.read": "asUser" }),
    authorize: () => true,
    canActAsUser: () => true,
    ...overrides,
  });

test("uses the reviewed catalog when no generated policy is supplied", async () => {
  const fromCatalog = buildWeb({ reviewedPolicy: undefined });
  const outcome = await fromCatalog.invoke("note.read", {}, {}, undefined, {
    reader: async () => ({ status: 200, body: null }),
  });
  expect(outcome).toEqual(ok("hello"));
  expect(fromCatalog.publicDocument.methods.map(({ name }) => name)).toEqual([
    "note.write",
    "note.read",
  ]);
});

const readerInputs = { reader: async () => ({ status: 200, body: null }) };
const web = (overrides?: Record<string, unknown>) => {
  const dispatcher = buildWeb(overrides);
  return {
    ...dispatcher,
    dispatch: (
      ...[request, context, audit]: Parameters<typeof dispatcher.dispatch>
    ) => dispatcher.dispatch(request, context, audit, readerInputs),
    invoke: (
      ...[method, params, context, audit]: Parameters<typeof dispatcher.invoke>
    ) => dispatcher.invoke(method, params, context, audit, readerInputs),
  };
};

test("invoke hands the bound reader to an asUser handler by default", async () => {
  const dispatcher = buildWeb({
    canActAsUser: undefined,
    handlers: {
      "note.read": async (
        _: never,
        context: {
          user: { request: (path: string) => Promise<{ body: unknown }> };
        },
      ) => ok((await context.user.request("/rest/api/3/myself")).body),
    },
  });
  const outcome = await dispatcher.invoke("note.read", {}, {}, undefined, {
    reader: async (path) => ({ status: 200, body: `read ${path}` }),
  });
  expect(outcome.isOk() && outcome.value).toBe("read /rest/api/3/myself");
});

test("a selected, authorized Command is invoked without JSON-RPC framing", async () => {
  const outcome = await web().invoke("note.read", {}, {});
  expect(outcome.isOk() && outcome.value).toBe("hello");
});

const failure = async (
  invoked: Promise<{ isErr(): boolean; error?: unknown }>,
) => {
  const outcome = await invoked;
  return outcome.isErr() ? outcome.error : "succeeded";
};
const notFound = {
  kind: "method-not-found",
  code: -32601,
  message: "Method not found",
};
const forbidden = { kind: "forbidden", code: -32001, message: "Not permitted" };

test("invoke refuses a missing or malformed reader even when canActAsUser allows", async () => {
  const dispatcher = buildWeb();
  for (const inputs of [undefined, { reader: "not a function" as never }]) {
    expect(
      await failure(dispatcher.invoke("note.read", {}, {}, undefined, inputs)),
    ).toEqual(forbidden);
  }
});

test("invoke never adds the bound reader to an asApp context", async () => {
  const context = { installed: true };
  const dispatcher = buildWeb({
    handlers: {
      "note.write": async (_: never, received: unknown) => {
        expect(received).toBe(context);
        expect(received).not.toHaveProperty("user");
        return ok("saved");
      },
    },
  });
  const outcome = await dispatcher.invoke(
    "note.write",
    { text: "hi" },
    context,
    recorder().audit,
    readerInputs,
  );
  expect(outcome.isOk() && outcome.value).toBe("saved");
});

test("unselected, internal, unknown, and discovery methods cannot be invoked", async () => {
  let purged = false;
  const dispatcher = web({
    handlers: {
      "note.write": async () => ok("saved"),
      "note.read": async () => ok("hello"),
      "note.purge": async () => {
        purged = true;
        return ok(true);
      },
    },
    selection: () => ({ "note.read": "asUser", "note.purge": "asApp" }),
  });
  for (const method of [
    "note.write",
    "note.purge",
    "invented",
    "rpc.discover",
    "__proto__",
  ])
    expect(await failure(dispatcher.invoke(method, {}, {}))).toEqual(notFound);
  expect(purged).toBe(false);
});

test("a method whose handler entry is empty is neither published nor invoked", async () => {
  const dispatcher = web({
    handlers: {
      "note.write": undefined,
      "note.read": async () => ok("hello"),
    },
  });
  expect(dispatcher.publicDocument.methods.map(({ name }) => name)).toEqual([
    "note.read",
  ]);
  expect(
    await failure(dispatcher.invoke("note.write", { text: "x" }, {})),
  ).toEqual(notFound);
});

test("web dispatch always frames a result member, even for an undefined value", async () => {
  const dispatcher = web({
    handlers: { "note.read": async () => ok(undefined) },
    outputValidators: { "note.read": () => true },
  });
  expect(
    await dispatcher.dispatch(
      { jsonrpc: "2.0", id: 1, method: "note.read", params: {} },
      {},
    ),
  ).toStrictEqual({ jsonrpc: "2.0", id: 1, result: null });
});

test("denied Commands fail as forbidden before validation", async () => {
  for (const overrides of [
    { authorize: () => false },
    { authorize: () => "yes" },
    { canActAsUser: () => false },
    { canActAsUser: async () => Promise.reject(new Error("private")) },
  ])
    expect(
      await failure(web(overrides).invoke("note.read", { bad: 1 }, {})),
    ).toEqual(forbidden);
});

test("an app catalog's forbidden title reaches web denials", async () => {
  const dispatcher = web({
    authorize: () => false,
    errorCatalog: { forbidden: { title: "Admins only", code: -32001 } },
  });
  const overridden = { code: -32001, message: "Admins only" };
  expect(await failure(dispatcher.invoke("note.read", {}, {}))).toEqual({
    kind: "forbidden",
    ...overridden,
  });
  expect(
    await dispatcher.dispatch(
      { jsonrpc: "2.0", id: 5, method: "note.read", params: {} },
      {},
    ),
  ).toEqual({ jsonrpc: "2.0", id: 5, error: overridden });
});

test("Command failures carry kind and public details, not private exceptions", async () => {
  const dispatcher = web({
    handlers: {
      "note.write": async () => {
        throw new Error("private exception");
      },
      "note.read": async () => ok(42),
      "note.purge": async () => ok(true),
    },
  });
  expect(
    await failure(
      dispatcher.invoke("note.write", { text: 1 }, {}, recorder().audit),
    ),
  ).toEqual({
    kind: "invalid-params",
    code: -32602,
    message: "Invalid params",
  });
  expect(
    await failure(
      dispatcher.invoke("note.write", { text: "x" }, {}, recorder().audit),
    ),
  ).toEqual({
    kind: "internal-error",
    code: -32603,
    message: "Internal error",
  });
  expect(await failure(dispatcher.invoke("note.read", {}, {}))).toEqual({
    kind: "internal-error",
    code: -32603,
    message: "Internal error",
  });
  expect(
    await failure(
      web({
        selection: () => {
          throw new Error("private");
        },
      }).invoke("note.read", {}, {}),
    ),
  ).toEqual({
    kind: "internal-error",
    code: -32603,
    message: "Internal error",
  });
});

const recorder = (acknowledge = true) => {
  const events: unknown[] = [];
  return {
    events,
    audit: {
      emit: async (...event: unknown[]) => {
        events.push(event);
        return acknowledge;
      },
    },
  };
};

test("invoke audits authorization, the critical attempt, and the outcome", async () => {
  const written: string[] = [];
  const dispatcher = web({
    handlers: {
      "note.write": async ({ text }: { text: string }) => {
        written.push(text);
        return ok(`saved ${text}`);
      },
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
  });
  const allowed = recorder();
  const saved = await dispatcher.invoke(
    "note.write",
    { text: "a" },
    {},
    allowed.audit,
  );
  expect(saved.isOk() && saved.value).toBe("saved a");
  expect(allowed.events).toEqual([
    ["authorization", "allowed", "note.write"],
    ["attempt", "started", "note.write"],
    ["outcome", "succeeded", "note.write"],
  ]);
  const denied = recorder();
  await web({ authorize: () => false }).invoke(
    "note.read",
    {},
    {},
    denied.audit,
  );
  expect(denied.events).toEqual([["authorization", "denied", "note.read"]]);
  const unknown = recorder();
  await web().invoke("note.purge", {}, {}, unknown.audit);
  expect(unknown.events).toEqual([["authorization", "unknown"]]);
  const invalid = recorder();
  await web().invoke("note.read", { extra: 1 }, {}, invalid.audit);
  expect(invalid.events).toEqual([
    ["authorization", "allowed", "note.read"],
    ["outcome", "failed", "note.read"],
  ]);
  expect(written).toEqual(["a"]);
});

test("a refused attempt is audited as failed while standard Commands need no audit", async () => {
  let writes = 0;
  const overrides = {
    handlers: {
      "note.write": async () => {
        writes++;
        return ok("saved");
      },
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
  };
  const internal = { code: -32603, message: "Internal error" };
  const refused = recorder(false);
  expect(
    await failure(
      web(overrides).invoke("note.write", { text: "a" }, {}, refused.audit),
    ),
  ).toEqual({ kind: "internal-error", ...internal });
  expect(refused.events).toEqual([
    ["authorization", "allowed", "note.write"],
    ["attempt", "started", "note.write"],
    ["outcome", "failed", "note.write"],
  ]);
  expect(
    await failure(web(overrides).invoke("note.write", { text: "a" }, {})),
  ).toEqual({ kind: "internal-error", ...internal });
  expect(writes).toBe(0);
  const read = await web(overrides).invoke("note.read", {}, {});
  expect(read.isOk()).toBe(true);
});

test("a reviewed-critical Command always fails closed without an acknowledging audit", async () => {
  let writes = 0;
  const dispatcher = web({
    handlers: {
      "note.write": async () => {
        writes++;
        return ok("saved");
      },
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
  });
  const internal = { code: -32603, message: "Internal error" };
  expect(
    await failure(dispatcher.invoke("note.write", { text: "a" }, {})),
  ).toEqual({ kind: "internal-error", ...internal });
  expect(
    await failure(
      dispatcher.invoke("note.write", { text: "a" }, {}, recorder(false).audit),
    ),
  ).toEqual({ kind: "internal-error", ...internal });
  const request = {
    jsonrpc: "2.0",
    id: 8,
    method: "note.write",
    params: { text: "a" },
  };
  expect(await dispatcher.dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 8,
    error: internal,
  });
  expect(await dispatcher.dispatch(request, {}, recorder(false).audit)).toEqual(
    { jsonrpc: "2.0", id: 8, error: internal },
  );
  expect(writes).toBe(0);
});

test("dispatch frames the same outcomes and audit events as invoke", async () => {
  const cases = [
    ["note.read", {}],
    ["note.read", { extra: 1 }],
    ["note.write", { text: "a" }],
    ["note.purge", {}],
  ] as const;
  for (const overrides of [{}, { authorize: () => false }])
    for (const [method, params] of cases) {
      const invoked = recorder();
      const dispatched = recorder();
      const outcome = await web(overrides).invoke(
        method,
        params,
        {},
        invoked.audit,
      );
      expect(
        await web(overrides).dispatch(
          { jsonrpc: "2.0", id: 7, method, params },
          {},
          dispatched.audit,
        ),
      ).toEqual(
        outcome.isOk()
          ? { jsonrpc: "2.0", id: 7, result: outcome.value }
          : {
              jsonrpc: "2.0",
              id: 7,
              error: {
                code: outcome.error.code,
                message: outcome.error.message,
              },
            },
      );
      expect(dispatched.events).toEqual(invoked.events);
    }
});

test("a throwing audit port fails a critical attempt closed but cannot undo an outcome", async () => {
  let writes = 0;
  const overrides = {
    handlers: {
      "note.write": async () => {
        writes++;
        return ok("saved");
      },
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
  };
  const throwingAt = (phase: string) => ({
    emit: async (event: string) => {
      if (event === phase) throw new Error("private audit failure");
      return true;
    },
  });
  expect(
    await failure(
      web(overrides).invoke(
        "note.write",
        { text: "a" },
        {},
        throwingAt("attempt"),
      ),
    ),
  ).toEqual({
    kind: "internal-error",
    code: -32603,
    message: "Internal error",
  });
  expect(writes).toBe(0);
  const saved = await web(overrides).invoke(
    "note.write",
    { text: "a" },
    {},
    throwingAt("outcome"),
  );
  expect(saved.isOk() && saved.value).toBe("saved");
  expect(writes).toBe(1);
});

const unpublishable = {
  throws: () => {
    throw new Error("private audit failure");
  },
  rejects: async () => Promise.reject(new Error("private audit failure")),
  "is not acknowledged": async () => false,
} as const;
const failingAt = (phase: string, fail: () => Promise<boolean>) => ({
  emit: (event: string) => (event === phase ? fail() : Promise.resolve(true)),
});

for (const [how, fail] of Object.entries(unpublishable))
  test(`an authorization audit that ${how} lets the invoke decision stand`, async () => {
    const audit = failingAt("authorization", fail);
    const read = await web().invoke("note.read", {}, {}, audit);
    expect(read.isOk() && read.value).toBe("hello");
    expect(
      await failure(
        web({ authorize: () => false }).invoke("note.read", {}, {}, audit),
      ),
    ).toEqual(forbidden);
    expect(await failure(web().invoke("note.purge", {}, {}, audit))).toEqual(
      notFound,
    );
  });

test("discovery stays a dispatch concern and fails safely when selection throws", async () => {
  const discover = {
    jsonrpc: "2.0",
    id: 3,
    method: "rpc.discover",
    params: {},
  };
  expect(
    await web({
      selection: () => {
        throw new Error("private selection failure");
      },
    }).dispatch(discover, {}),
  ).toEqual({
    jsonrpc: "2.0",
    id: 3,
    error: { code: -32603, message: "Internal error" },
  });
  expect(await web().dispatch(discover, {})).toMatchObject({
    result: { methods: [{ name: "note.write" }, { name: "note.read" }] },
  });
});

test("invoke and dispatch carry catalog-declared hints without including them in audit", async () => {
  const hint = { action: "reconnect", message: "Reconnect the export target" };
  const data = { remediation: hint };
  const events = recorder();
  const dispatcher = web({
    catalog: {
      ...document,
      methods: document.methods.map((method) =>
        method.name === "note.write"
          ? {
              ...method,
              "x-error-remediation": {
                description: "Next steps after an error",
                actions: { reconnect: "Reconnect" },
              },
            }
          : method,
      ),
    },
    errorCatalog: {
      "export-blocked": { title: "Export blocked", code: -32003 },
    },
    handlers: {
      "note.write": async () => err({ name: "export-blocked", data }),
      "note.read": async () => ok("hello"),
      "note.purge": async () => ok(true),
    },
  });
  const expected = { code: -32003, message: "Export blocked", data };
  expect(
    await failure(
      dispatcher.invoke("note.write", { text: "x" }, {}, events.audit),
    ),
  ).toEqual({ kind: "export-blocked", ...expected });
  expect(
    await dispatcher.dispatch(
      { jsonrpc: "2.0", id: 4, method: "note.write", params: { text: "x" } },
      {},
      events.audit,
    ),
  ).toEqual({ jsonrpc: "2.0", id: 4, error: expected });
  expect(events.events).toHaveLength(6);
  expect(JSON.stringify(events.events)).not.toContain(hint.message);
  expect(JSON.stringify(events.events)).not.toContain(hint.action);
});

test("web entry points default rejected input hints to the declared description", async () => {
  const calls: unknown[] = [];
  const dispatcher = web({
    catalog: {
      ...document,
      methods: document.methods.map((method) =>
        method.name === "note.read"
          ? {
              ...method,
              "x-error-remediation": {
                description: "Next steps",
                actions: { correct_input: "Remove the extra input" },
              },
            }
          : method,
      ),
    },
    remediation: (failure: unknown) => {
      calls.push(failure);
      return { action: "correct_input" };
    },
  });
  const error = {
    code: -32602,
    message: "Invalid params",
    data: {
      remediation: {
        action: "correct_input",
        message: "Remove the extra input",
      },
    },
  };
  const request = {
    jsonrpc: "2.0",
    id: 8,
    method: "note.read",
    params: { extra: true },
  };
  expect(await dispatcher.dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 8,
    error,
  });
  expect(
    await failure(dispatcher.invoke(request.method, request.params, {})),
  ).toEqual({ kind: "invalid-params", ...error });
  expect(calls).toEqual([
    {
      method: "note.read",
      kind: "invalid-params",
      entry: "dispatch",
      callPath: "web",
    },
    {
      method: "note.read",
      kind: "invalid-params",
      entry: "invoke",
      callPath: "web",
    },
  ]);
});

test("authorization failures carry the audited reason without validating input", async () => {
  const unavailable = () => {
    throw new Error("private");
  };
  for (const [authorization, reason] of [
    [{ authorize: () => false }, "denied"],
    [{ canActAsUser: () => false }, "denied"],
    [{ authorize: unavailable }, "unavailable"],
    [{ canActAsUser: unavailable }, "unavailable"],
  ] as const) {
    const calls: unknown[] = [];
    const events: unknown[] = [];
    const dispatcher = web({
      catalog: {
        ...document,
        methods: document.methods.map((method) =>
          method.name === "note.read"
            ? {
                ...method,
                "x-error-remediation": {
                  description: "Next steps",
                  actions: { reconnect: "Reconnect your account" },
                },
              }
            : method,
        ),
      },
      inputValidators: {
        "note.read": () => {
          throw new Error("must not validate");
        },
      },
      remediation: (failure: unknown) => {
        calls.push(failure);
        return { action: "reconnect" };
      },
      ...authorization,
    });
    const outcome = await dispatcher.invoke(
      "note.read",
      { extra: true },
      { private: true },
      {
        emit: async (...event) => {
          events.push(event);
          return true;
        },
      },
    );
    expect(await failure(Promise.resolve(outcome))).toEqual({
      ...forbidden,
      data: {
        remediation: { action: "reconnect", message: "Reconnect your account" },
      },
    });
    expect(calls).toEqual([
      {
        method: "note.read",
        kind: "forbidden",
        reason,
        entry: "invoke",
        callPath: "web",
      },
    ]);
    expect(events).toEqual([["authorization", reason, "note.read"]]);
  }
});

test("web advice is skipped except for selected Commands with a vocabulary", async () => {
  const calls: unknown[] = [];
  const dispatcher = web({
    catalog: {
      ...document,
      methods: document.methods.map((method) =>
        method.name === "note.read"
          ? {
              ...method,
              "x-error-remediation": {
                description: "Next steps",
                actions: { reconnect: "Reconnect your account" },
              },
            }
          : method,
      ),
    },
    selection: (context: { unselected?: boolean; internal?: boolean }) => {
      if (context.internal) throw new Error("private");
      return context.unselected
        ? {}
        : { "note.read": "asUser", "note.write": "asApp" };
    },
    authorizeDiscovery: true,
    authorize: (
      method: string,
      _: unknown,
      context: { denyDiscovery?: boolean },
    ) => method !== "rpc.discover" || !context.denyDiscovery,
    handlers: {
      "note.read": async () => err("forbidden"),
      "note.write": async () => ok("saved"),
    },
    remediation: (failure: unknown) => {
      calls.push(failure);
      return { action: "reconnect" };
    },
  });
  const dispatch = (method: string, params = {}, context = {}) =>
    dispatcher.dispatch({ jsonrpc: "2.0", id: 8, method, params }, context);
  expect(await dispatcher.dispatch("{", {})).toHaveProperty(
    "error.code",
    -32700,
  );
  expect(await dispatcher.dispatch({}, {})).toHaveProperty(
    "error.code",
    -32600,
  );
  expect(await dispatch("unknown")).toHaveProperty("error.code", -32601);
  expect(await dispatch("note.read", {}, { unselected: true })).toHaveProperty(
    "error.code",
    -32601,
  );
  expect(await dispatch("rpc.discover", { extra: true })).toHaveProperty(
    "error.code",
    -32602,
  );
  expect(
    await dispatch("rpc.discover", {}, { denyDiscovery: true }),
  ).toHaveProperty("error.code", -32001);
  expect(await dispatch("note.read", {}, { internal: true })).toHaveProperty(
    "error.code",
    -32603,
  );
  expect(await dispatch("note.read")).toHaveProperty("error", {
    code: -32001,
    message: "Not permitted",
  });
  expect(
    await dispatcher.dispatch(
      { jsonrpc: "2.0", id: 8, method: "note.write", params: {} },
      {},
      recorder().audit,
    ),
  ).toHaveProperty("error", { code: -32602, message: "Invalid params" });
  expect(calls).toEqual([]);
});

test("supplied web Remediation actions must match the catalog in declaration order", () => {
  const catalog = {
    ...document,
    methods: document.methods.map((method) =>
      method.name === "note.read"
        ? {
            ...method,
            "x-error-remediation": {
              description: "Next steps after an error",
              actions: { reconnect: "Reconnect", retry: "Retry" },
            },
          }
        : method,
    ),
  };
  expect(() =>
    web({
      catalog,
      remediationActions: { "note.read": ["reconnect", "retry"] },
    }),
  ).not.toThrow();
  for (const remediationActions of [
    { "note.read": ["retry", "reconnect"] },
    {},
    { "note.read": ["reconnect", "undeclared"] },
    { "note.read": ["reconnect", "retry"], "note.write": ["retry"] },
  ]) {
    expect(() => web({ catalog, remediationActions })).toThrow(
      "reviewed remediation actions drift; regenerate contract",
    );
  }
});

test("supplied web remediation descriptions must match the catalog", () => {
  const catalog = {
    ...document,
    methods: document.methods.map((method) =>
      method.name === "note.read"
        ? {
            ...method,
            "x-error-remediation": {
              description: "Next steps after an error",
              actions: { reconnect: "Reconnect", retry: "Retry" },
            },
          }
        : method,
    ),
  };
  expect(() => web({ catalog })).not.toThrow();
  expect(() =>
    web({
      catalog,
      remediationDescriptions: {
        "note.read": { retry: "Retry", reconnect: "Reconnect" },
      },
    }),
  ).not.toThrow();
  for (const remediationDescriptions of [
    { "note.read": { reconnect: "Reconnect", retry: "Try again" } },
    { "note.read": { reconnect: "Reconnect" } },
    {
      "note.read": { reconnect: "Reconnect", retry: "Retry" },
      "note.write": { retry: "Retry" },
    },
  ]) {
    expect(() => web({ catalog, remediationDescriptions })).toThrow(
      "reviewed remediation descriptions drift; regenerate contract",
    );
  }
});
