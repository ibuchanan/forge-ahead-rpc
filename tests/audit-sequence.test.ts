import { expect, mock, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import {
  createDispatcher,
  createReviewedDispatcher,
  type OpenRpcDocument,
} from "../src/index";
import { createWebtrigger, type WebtriggerRequest } from "../src/webtrigger";

type AuditEvent = {
  type: string;
  data: { reason: string; method?: string; correlationId: string };
};
type AuditTuple = [phase: string, reason: string, method?: string];

const authority = ["write:allowed"];
const catalog: OpenRpcDocument = {
  openrpc: "1.3.2",
  info: { title: "Audit sequence", version: "1" },
  methods: ["critical", "standard", "asuser"].map((name) => ({
    name: `write.${name}`,
    paramStructure: "by-name",
    "x-forge-ahead": {
      callPath: ["web"],
      execution: name === "asuser" ? "asUser" : "asApp",
      audit: name === "critical" ? "critical" : "standard",
      ...(name === "asuser" ? { authority } : {}),
    },
    params: [],
    result: { name: "result", schema: { type: "string" } },
  })),
};
const reviewedPolicy = {
  "write.critical": {
    callPath: ["web"] as const,
    execution: "asApp" as const,
    audit: "critical" as const,
  },
  "write.standard": {
    callPath: ["web"] as const,
    execution: "asApp" as const,
    audit: "standard" as const,
  },
  "write.asuser": {
    callPath: ["web"] as const,
    execution: "asUser" as const,
    audit: "standard" as const,
    authority,
  },
};
const forgeContext = { installation: { id: "install", environment: "test" } };
const request = (method: string): WebtriggerRequest => ({
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Basic test"],
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: {} }),
});
const selection = () => ({
  "write.critical": "asApp" as const,
  "write.standard": "asApp" as const,
  "write.asuser": "asUser" as const,
});

const selectionFailures = [
  {
    cause: "throws",
    selection: () => {
      throw new Error("private selection failure");
    },
  },
  {
    cause: "mode mismatch",
    selection: () => ({ "write.asuser": "asApp" as const }),
  },
];

const sequence = (events: AuditEvent[]): AuditTuple[] =>
  events.map(({ type, data }) => {
    const tuple: AuditTuple = [
      type.slice(type.lastIndexOf(".") + 1),
      data.reason,
    ];
    if (Object.hasOwn(data, "method")) tuple.push(data.method);
    return tuple;
  });

async function runWeb(
  method: string,
  overrides: Record<string, unknown> = {},
  failPublishPhase?: string,
  throwOnFailure = false,
) {
  const events: AuditEvent[] = [];
  const failures: string[] = [];
  const calls: string[] = [];
  const base = {
    catalog,
    reviewedPolicy,
    handlers: {
      "write.critical": async () => {
        calls.push("write.critical");
        return ok("saved");
      },
      "write.standard": async () => {
        calls.push("write.standard");
        return ok("saved");
      },
      "write.asuser": async () => {
        calls.push("write.asuser");
        return ok("saved");
      },
    },
    inputValidators: {
      "write.critical": () => true,
      "write.standard": () => true,
      "write.asuser": () => true,
    },
    outputValidators: {
      "write.critical": () => true,
      "write.standard": () => true,
      "write.asuser": () => true,
    },
    selection,
    authorize: () => true,
    canActAsUser: () => true,
    authorities: { "write:allowed": () => true },
    installation: (context: typeof forgeContext) => context.installation,
    authenticate: async () => ({
      kind: "authenticated" as const,
      principal: { accountId: "verified" },
    }),
    context: (
      installation: typeof forgeContext.installation,
      principal: { accountId: string },
    ) => ({
      installation,
      principal,
    }),
    audit: {
      source: "urn:forge-ahead:rpc:test",
      identity: (installation: typeof forgeContext.installation) => ({
        installationId: installation.id,
        environment: installation.environment,
      }),
      accountId: (principal: { accountId: string }) => principal.accountId,
      publish: async (event: AuditEvent) => {
        events.push(event);
        if (event.type.endsWith(`.${failPublishPhase}`))
          throw new Error("private publish failure");
      },
      onFailure: (phase: string) => {
        failures.push(phase);
        if (throwOnFailure) throw new Error("private callback failure");
      },
      timeoutMs: 100,
    },
  };
  const auditOverride = overrides["audit"] as Partial<typeof base.audit>;
  const handler = createWebtrigger({
    ...base,
    ...overrides,
    audit: { ...base.audit, ...auditOverride },
  } as never);
  const response = await handler(request(method), forgeContext);
  return {
    status: response.statusCode,
    body: JSON.parse(response.body),
    events: sequence(events),
    correlationIds: events.map((event) => event.data.correlationId),
    failures,
    calls,
  };
}

const rpcError = (code: number, message: string) => ({
  jsonrpc: "2.0" as const,
  id: 7,
  error: { code, message },
});
const auth = [["authentication", "authenticated"]] as AuditTuple[];
type WebCase = {
  path: string;
  method: string;
  overrides?: Record<string, unknown>;
  failPublishPhase?: string;
  throwOnFailure?: boolean;
  status: number;
  body: Record<string, unknown> | undefined;
  events: AuditTuple[];
  failures?: string[];
  calls?: string[];
};

const webCases: WebCase[] = [
  {
    path: "invalid credentials",
    method: "write.standard",
    overrides: { authenticate: async () => ({ kind: "unauthorized" }) },
    status: 401,
    body: { error: "Request rejected" },
    events: [["authentication", "invalid-credentials"]],
  },
  {
    path: "not admin",
    method: "write.standard",
    overrides: { authenticate: async () => ({ kind: "forbidden" }) },
    status: 403,
    body: { error: "Request rejected" },
    events: [["authentication", "not-admin"]],
  },
  {
    path: "authentication publish failure with throwing onFailure",
    method: "write.standard",
    failPublishPhase: "authentication",
    throwOnFailure: true,
    status: 200,
    body: { jsonrpc: "2.0", id: 7, result: "saved" },
    events: [
      ...auth,
      ["authorization", "allowed", "write.standard"],
      ["outcome", "succeeded", "write.standard"],
    ],
    failures: ["authentication"],
  },
  {
    path: "installation failure with throwing onFailure",
    method: "write.standard",
    overrides: {
      installation: () => {
        throw new Error("private installation failure");
      },
    },
    throwOnFailure: true,
    status: 503,
    body: { error: "Request rejected" },
    events: [],
    failures: ["authentication"],
  },
  {
    path: "authentication unavailable",
    method: "write.standard",
    overrides: { authenticate: async () => ({ kind: "unavailable" }) },
    status: 503,
    body: { error: "Request rejected" },
    events: [["authentication", "unavailable"]],
  },
  {
    path: "method not found",
    method: "write.missing",
    status: 200,
    body: rpcError(-32601, "Method not found"),
    events: [...auth, ["authorization", "unknown"]],
  },
  {
    path: "authorization denied",
    method: "write.standard",
    overrides: { authorize: () => false },
    status: 200,
    body: rpcError(-32001, "Not permitted"),
    events: [...auth, ["authorization", "denied", "write.standard"]],
  },
  {
    path: "authorization unavailable",
    method: "write.standard",
    overrides: {
      authorize: () => {
        throw new Error("private authorization failure");
      },
    },
    status: 200,
    body: rpcError(-32001, "Not permitted"),
    events: [...auth, ["authorization", "unavailable", "write.standard"]],
  },
  {
    path: "asUser denied because Forge cannot act as the user",
    method: "write.asuser",
    overrides: { canActAsUser: () => false },
    status: 200,
    body: rpcError(-32001, "Not permitted"),
    events: [...auth, ["authorization", "denied", "write.asuser"]],
  },
  {
    path: "critical method with acknowledged attempt",
    method: "write.critical",
    status: 200,
    body: { jsonrpc: "2.0", id: 7, result: "saved" },
    events: [
      ...auth,
      ["authorization", "allowed", "write.critical"],
      ["attempt", "started", "write.critical"],
      ["outcome", "succeeded", "write.critical"],
    ],
  },
  {
    path: "critical method with unacknowledged attempt",
    method: "write.critical",
    failPublishPhase: "attempt",
    throwOnFailure: true,
    status: 200,
    body: rpcError(-32603, "Internal error"),
    events: [
      ...auth,
      ["authorization", "allowed", "write.critical"],
      ["attempt", "started", "write.critical"],
      ["outcome", "failed", "write.critical"],
    ],
    failures: ["attempt"],
    calls: [],
  },
  {
    path: "standard method",
    method: "write.standard",
    status: 200,
    body: { jsonrpc: "2.0", id: 7, result: "saved" },
    events: [
      ...auth,
      ["authorization", "allowed", "write.standard"],
      ["outcome", "succeeded", "write.standard"],
    ],
  },
  {
    path: "open discovery",
    method: "rpc.discover",
    status: 200,
    body: undefined,
    events: auth,
  },
  {
    path: "discovery with authorization enabled",
    method: "rpc.discover",
    overrides: { authorizeDiscovery: true },
    status: 200,
    body: undefined,
    events: [...auth, ["authorization", "allowed", "rpc.discover"]],
  },
  ...selectionFailures.flatMap<WebCase>(({ cause, selection }) => [
    {
      path: `authorized discovery selection ${cause}`,
      method: "rpc.discover",
      overrides: { authorizeDiscovery: true, selection },
      status: 200,
      body: rpcError(-32603, "Internal error"),
      events: [...auth, ["authorization", "unavailable", "rpc.discover"]],
    },
    {
      path: `open discovery selection ${cause}`,
      method: "rpc.discover",
      overrides: { selection },
      status: 200,
      body: rpcError(-32603, "Internal error"),
      events: auth,
    },
    {
      path: `trusted selection ${cause}`,
      method: "write.asuser",
      overrides: { selection },
      status: 200,
      body: rpcError(-32603, "Internal error"),
      events: [...auth, ["authorization", "unavailable", "write.asuser"]],
    },
    {
      path: `trusted selection ${cause} with unacknowledged audit`,
      method: "write.asuser",
      overrides: { selection },
      failPublishPhase: "authorization",
      throwOnFailure: true,
      status: 200,
      body: rpcError(-32603, "Internal error"),
      events: [...auth, ["authorization", "unavailable", "write.asuser"]],
      failures: ["authorization"],
    },
  ]),
];

test.each(webCases)("web audit sequence: $path", async (row) => {
  const actual = await runWeb(
    row.method,
    row.overrides,
    row.failPublishPhase,
    row.throwOnFailure,
  );
  expect(actual.status).toBe(row.status);
  if (row.body === undefined) {
    expect(actual.body.jsonrpc).toBe("2.0");
    expect(actual.body.id).toBe(7);
    expect(
      actual.body.result.methods.map((method: { name: string }) => method.name),
    ).toEqual(["write.critical", "write.standard", "write.asuser"]);
  } else {
    expect(actual.body).toEqual(row.body);
  }
  expect(actual.events).toEqual(row.events);
  if (actual.correlationIds.length > 0) {
    expect(actual.correlationIds[0]).toBeTruthy();
    expect(new Set(actual.correlationIds).size).toBe(1);
  }
  expect(actual.failures).toEqual(row.failures ?? []);
  if (row.calls) expect(actual.calls).toEqual(row.calls);
  else if (
    row.method.startsWith("write.") &&
    row.status === 200 &&
    "result" in (row.body ?? {})
  )
    expect(actual.calls).toEqual([row.method]);
  else expect(actual.calls).toEqual([]);
});

test.each([
  ["null", null],
  ["undefined", undefined],
] as const)(
  "a handler-context callback returning %s produces HTTP 503",
  async (_label, value) => {
    const actual = await runWeb("write.standard", {
      context: () => value,
    });
    expect(actual.status).toBe(503);
    expect(actual.body).toEqual({ error: "Request rejected" });
    expect(actual.events).toEqual(auth);
    expect(actual.calls).toEqual([]);
  },
);

test("a throwing handler-context callback produces HTTP 503 after authentication", async () => {
  const actual = await runWeb("write.standard", {
    context: () => {
      throw new Error("private context failure");
    },
  });
  expect(actual.status).toBe(503);
  expect(actual.body).toEqual({ error: "Request rejected" });
  expect(actual.events).toEqual(auth);
  expect(actual.calls).toEqual([]);
});

test.each([
  ["authenticated", 503],
  ["unauthorized", 401],
  ["forbidden", 403],
  ["unavailable", 503],
] as const)(
  "an audit session failure for %s returns HTTP %i",
  async (kind, status) => {
    const context = mock(() => ({}));
    const actual = await runWeb("write.standard", {
      authenticate: async () =>
        kind === "authenticated"
          ? { kind, principal: { accountId: "verified" } }
          : { kind },
      audit: {
        identity: () => {
          throw new Error("private audit identity failure");
        },
      },
      context,
    });
    expect(actual).toEqual({
      status,
      body: { error: "Request rejected" },
      events: [],
      correlationIds: [],
      failures: ["authentication"],
      calls: [],
    });
    expect(context).not.toHaveBeenCalled();
  },
);

test("a throwing authentication onFailure callback cannot change the decided status", async () => {
  const actual = await runWeb(
    "write.standard",
    {
      installation: () => {
        throw new Error("private installation failure");
      },
    },
    undefined,
    true,
  );
  expect(actual.status).toBe(503);
  expect(actual.body).toEqual({ error: "Request rejected" });
  expect(actual.events).toEqual([]);
  expect(actual.failures).toEqual(["authentication"]);
  expect(actual.calls).toEqual([]);
});

test.each(
  selectionFailures.flatMap(({ cause, selection }) =>
    (["dispatch", "invoke"] as const).map((entry) => ({
      cause,
      selection,
      entry,
    })),
  ),
)(
  "reviewed $entry audit sequence: selection $cause",
  async ({ entry, selection }) => {
    const method = "write.asuser";
    const handler = mock(async () => ok("saved"));
    const authorize = mock(() => true);
    const canActAsUser = mock(() => true);
    const checkAuthority = mock(() => true);
    const dispatcher = createReviewedDispatcher({
      catalog,
      reviewedPolicy,
      handlers: { [method]: handler },
      inputValidators: { [method]: () => true },
      outputValidators: { [method]: () => true },
      selection,
      authorize,
      canActAsUser,
      authorities: { "write:allowed": checkAuthority },
    });
    const events: AuditTuple[] = [];
    const audit = {
      emit: async (...event: AuditTuple) => {
        events.push(event);
        return true;
      },
    };
    if (entry === "dispatch") {
      expect(
        await dispatcher.dispatch(request(method).body, {}, audit),
      ).toEqual(rpcError(-32603, "Internal error"));
    } else {
      const result = await dispatcher.invoke(method, {}, {}, audit);
      expect(result.isErr() ? result.error : result.value).toEqual({
        kind: "internal-error",
        code: -32603,
        message: "Internal error",
      });
    }
    expect(events).toEqual([["authorization", "unavailable", method]]);
    expect(authorize).not.toHaveBeenCalled();
    expect(canActAsUser).not.toHaveBeenCalled();
    expect(checkAuthority).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  },
);

const dispatcherCases: {
  path: string;
  critical: boolean;
  expected: AuditTuple[];
}[] = [
  {
    path: "standard call",
    critical: false,
    expected: [["outcome", "succeeded", "write"]],
  },
  {
    path: "critical call",
    critical: true,
    expected: [
      ["attempt", "started", "write"],
      ["outcome", "succeeded", "write"],
    ],
  },
];

test.each(dispatcherCases)(
  "core dispatcher audit sequence: $path",
  async ({ critical, expected }) => {
    const events: AuditTuple[] = [];
    const dispatch = createDispatcher({
      handlers: { write: async () => ok("saved") },
      inputValidators: { write: () => true },
      outputValidators: { write: () => true },
      critical: () => critical,
    });
    const response = await dispatch(
      { jsonrpc: "2.0", id: 7, method: "write", params: {} },
      {},
      {
        emit: async (phase, reason, method) => {
          events.push(
            method === undefined ? [phase, reason] : [phase, reason, method],
          );
          return true;
        },
      },
    );
    expect(response).toEqual({ jsonrpc: "2.0", id: 7, result: "saved" });
    expect(events).toEqual(expected);
  },
);

test("core dispatcher closes a critical call when attempt audit is not acknowledged", async () => {
  const events: AuditTuple[] = [];
  const calls: string[] = [];
  const dispatch = createDispatcher({
    handlers: {
      write: async () => {
        calls.push("write");
        return ok("saved");
      },
    },
    inputValidators: { write: () => true },
    outputValidators: { write: () => true },
    critical: () => true,
  });
  const response = await dispatch(
    { jsonrpc: "2.0", id: 7, method: "write", params: {} },
    {},
    {
      emit: async (phase, reason, method) => {
        events.push(
          method === undefined ? [phase, reason] : [phase, reason, method],
        );
        return phase !== "attempt";
      },
    },
  );
  expect(response).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32603, message: "Internal error" },
  });
  expect(events).toEqual([
    ["attempt", "started", "write"],
    ["outcome", "failed", "write"],
  ]);
  expect(calls).toEqual([]);
});
