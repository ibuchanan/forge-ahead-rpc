import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import type { OpenRpcDocument } from "../src/index";
import {
  type AuditEvent,
  type CommandObservation,
  createWebtrigger,
  type WebtriggerOptions,
  type WebtriggerRequest,
} from "../src/webtrigger";

type Installation = { id: string };
type Principal = { accountId: string };
type Context = { installation: Installation; principal: Principal };

const catalog: OpenRpcDocument = {
  openrpc: "1.3.2",
  info: { title: "Observation", version: "1" },
  methods: [
    ["note.read", "asApp"],
    ["note.write", "asUser"],
    ["note.denied", "asApp"],
  ].map(([name, execution]) => ({
    name: name as string,
    paramStructure: "by-name" as const,
    "x-forge-ahead": { callPath: ["web"], execution, audit: "standard" },
    params: [
      {
        name: "text",
        required: false,
        schema: { type: "string", maxLength: 5 },
      },
    ],
    result: { name: "result", schema: { type: "string" } },
  })),
};
const reviewedPolicy = {
  "note.read": {
    callPath: ["web"] as const,
    execution: "asApp" as const,
    audit: "standard" as const,
  },
  "note.write": {
    callPath: ["web"] as const,
    execution: "asUser" as const,
    audit: "standard" as const,
  },
  "note.denied": {
    callPath: ["web"] as const,
    execution: "asApp" as const,
    audit: "standard" as const,
  },
};
const accept = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !("text" in value && typeof value.text !== "string");
const errorCatalog = {
  "note-locked": { title: "Note locked", code: -32010 },
  "note-corrupt": { title: "Note corrupt", code: -32011 },
};

const forgeContext = { installation: { id: "install-1" } };
const post = (
  body: unknown,
  headers: Record<string, string[]> = {},
): WebtriggerRequest => ({
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Bearer secret-token"],
    ...headers,
  },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const rpc = (method: string, params: Record<string, unknown> = {}) =>
  post({ jsonrpc: "2.0", id: 1, method, params });

type Options = WebtriggerOptions<
  Context,
  typeof forgeContext | null,
  Installation,
  Principal
>;

type Overrides = { [Key in keyof Options]?: Options[Key] | undefined };

function fixture(overrides: Overrides = {}) {
  const observed: CommandObservation[] = [];
  const audited: AuditEvent[] = [];
  const options = {
    catalog,
    reviewedPolicy,
    errorCatalog,
    handlers: {
      "note.read": async (params: { text?: string }) => {
        if (params.text === "lock") return err("note-locked");
        if (params.text === "bad") return err("note-corrupt");
        if (params.text === "boom") throw new Error("private handler detail");
        if (params.text === "deny") return err("forbidden");
        return ok("saved");
      },
      "note.write": async () => ok("written"),
      "note.denied": async () => ok("never"),
    },
    inputValidators: {
      "note.read": accept,
      "note.write": accept,
      "note.denied": accept,
    },
    outputValidators: {
      "note.read": () => true,
      "note.write": () => true,
      "note.denied": () => true,
    },
    selection: () => ({
      "note.read": "asApp",
      "note.write": "asUser",
      "note.denied": "asApp",
    }),
    authorize: (method) => method !== "note.denied",
    canActAsUser: () => true,
    installation: (context) => context?.installation,
    authenticate: async () => ({
      kind: "authenticated",
      principal: { accountId: "verified" },
      reader: async () => ({ status: 200, body: null }),
    }),
    context: (installation, principal) => ({ installation, principal }),
    audit: {
      source: "urn:test",
      identity: (installation) => ({
        installationId: installation.id,
        environment: "test",
      }),
      publish: async (event) => {
        audited.push(event);
      },
      onFailure: () => {},
      timeoutMs: 100,
    },
    observe: {
      observers: [(event) => observed.push(event)],
      refused: ["note-locked"],
    },
    ...overrides,
  } as Options;
  const handler = createWebtrigger(options);
  return {
    observed,
    audited,
    handler,
    call: async (
      request: WebtriggerRequest,
      ...context: [(typeof forgeContext | null | undefined)?]
    ) => {
      const response = await handler(
        request,
        context.length ? context[0] : forgeContext,
      );
      const finished = observed.at(-1);
      if (finished?.phase !== "finished") throw new Error("not finished");
      const { durationMs, correlationId: _id, ...rest } = finished;
      expect(durationMs).toBeGreaterThanOrEqual(0);
      return { response, finished: rest };
    },
  };
}

const web = { phase: "finished", callPath: "web" } as const;

test("each call emits one started and one finished event with one correlation ID", async () => {
  const { observed, audited, call } = fixture();
  const { response, finished } = await call(rpc("note.read"));
  expect(response.statusCode).toBe(200);
  expect(observed.map((event) => event.phase)).toEqual(["started", "finished"]);
  expect(finished).toEqual({
    ...web,
    outcome: "succeeded",
    httpStatus: 200,
    method: "note.read",
    mode: "asApp",
  });
  const ids = new Set([
    ...observed.map((event) => event.correlationId),
    ...audited.map((event) => event.data.correlationId),
  ]);
  expect(ids.size).toBe(1);
  expect(audited.length).toBeGreaterThan(0);

  await call(rpc("note.read"));
  expect(new Set(observed.map((event) => event.correlationId)).size).toBe(2);
});

test("a null handler context preserves the authentication audit and finishes the call", async () => {
  const { observed, audited, call } = fixture({
    context: (() => null) as unknown as Options["context"],
  });
  const { response, finished } = await call(rpc("note.read"));

  expect(response.statusCode).toBe(503);
  expect(JSON.parse(response.body)).toEqual({ error: "Request rejected" });
  expect(finished).toEqual({ ...web, outcome: "failed", httpStatus: 503 });
  expect(observed.map((event) => event.phase)).toEqual(["started", "finished"]);
  expect(
    audited.map(({ type, data }) => [type, data.reason, data.correlationId]),
  ).toEqual([
    [
      "com.forge-ahead.rpc.authentication",
      "authenticated",
      observed[0]?.correlationId ?? "missing observation",
    ],
  ]);
});

test("a selected asUser Command whose handler context fails has no gate", async () => {
  const { call, audited } = fixture({
    context: (installation) => ({
      installation,
      get principal(): Principal {
        throw new Error("private context");
      },
    }),
  });
  const { response, finished } = await call(rpc("note.write"));

  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });
  expect(finished).toEqual({
    ...web,
    outcome: "failed",
    httpStatus: 200,
    code: -32603,
    method: "note.write",
    mode: "asUser",
  });
  expect(audited.map(({ data }) => data.reason)).toEqual([
    "authenticated",
    "allowed",
    "failed",
  ]);
});

test("web serialization rejection finishes observation after the successful Command audit", async () => {
  const serializationError = new Error("private serialization detail");
  const result = {
    privateValue: "private result",
    toJSON() {
      throw serializationError;
    },
  };
  const events: (CommandObservation | AuditEvent)[] = [];
  const { handler } = fixture({
    handlers: { "note.read": async () => ok(result) },
    observe: { observers: [(event) => events.push(event)] },
    audit: {
      source: "urn:test",
      identity: (installation) => ({
        installationId: installation.id,
        environment: "test",
      }),
      publish: async (event) => {
        events.push(event);
      },
      onFailure: () => {},
      timeoutMs: 100,
    },
  });

  await expect(handler(rpc("note.read"), forgeContext)).rejects.toBe(
    serializationError,
  );
  const started = events[0];
  if (!started || !("phase" in started) || started.phase !== "started")
    throw new Error("expected observation to start before audit");
  const { correlationId } = started;
  expect(events).toEqual([
    { phase: "started", callPath: "web", correlationId },
    ...["authenticated", "allowed", "succeeded"].map((reason) =>
      expect.objectContaining({
        data: expect.objectContaining({ correlationId, reason }),
      }),
    ),
    {
      ...web,
      correlationId,
      outcome: "failed",
      durationMs: expect.any(Number),
      method: "note.read",
      mode: "asApp",
    },
  ]);
});

test("started fires before any admission check, even for gated-off requests", async () => {
  const { observed, call } = fixture({
    environment: { read: () => "PRODUCTION" },
  });
  const { finished } = await call(rpc("note.read"));
  expect(observed[0]).toEqual({
    phase: "started",
    callPath: "web",
    correlationId: expect.any(String),
  });
  expect(finished).toEqual({
    ...web,
    outcome: "refused",
    httpStatus: 403,
    gate: "environment",
  });
});

const httpCases: {
  path: string;
  overrides?: Overrides;
  request?: WebtriggerRequest;
  context?: typeof forgeContext | null | undefined;
  expected: Record<string, unknown>;
}[] = [
  {
    path: "unreadable environment",
    overrides: {
      environment: {
        read: () => {
          throw new Error("private");
        },
      },
    },
    expected: { outcome: "failed", httpStatus: 403, gate: "environment" },
  },
  {
    path: "absent invocation context",
    context: undefined,
    expected: { outcome: "failed", httpStatus: 503, gate: "installation" },
  },
  {
    path: "wrong HTTP method",
    request: { ...rpc("note.read"), method: "GET" },
    expected: { outcome: "refused", httpStatus: 405, gate: "input" },
  },
  {
    path: "unsupported content type",
    request: post("{}", { "Content-Type": ["text/plain"] }),
    expected: { outcome: "refused", httpStatus: 415, gate: "input" },
  },
  {
    path: "missing installation without a credential",
    context: null,
    request: post("{}", { Authorization: [] }),
    expected: { outcome: "failed", httpStatus: 401, gate: "installation" },
  },
  {
    path: "missing installation with a credential",
    context: null,
    expected: { outcome: "failed", httpStatus: 503, gate: "installation" },
  },
  {
    path: "rejected credential",
    overrides: { authenticate: async () => ({ kind: "unauthorized" }) },
    expected: { outcome: "refused", httpStatus: 401, gate: "identity" },
  },
  {
    path: "authenticator denial",
    overrides: { authenticate: async () => ({ kind: "forbidden" }) },
    expected: { outcome: "refused", httpStatus: 403, gate: "identity" },
  },
  {
    path: "authenticator unavailable",
    overrides: {
      authenticate: async () => {
        throw new Error("private");
      },
    },
    expected: { outcome: "failed", httpStatus: 503, gate: "identity" },
  },
  {
    path: "context factory failure",
    overrides: {
      context: () => {
        throw new Error("private");
      },
    },
    expected: { outcome: "failed", httpStatus: 503 },
  },
];

test.each(httpCases)("HTTP rejection: $path", async (scenario) => {
  const { call } = fixture(scenario.overrides);
  const { finished } = await call(
    scenario.request ?? rpc("note.read"),
    "context" in scenario ? scenario.context : forgeContext,
  );
  expect(finished as object).toEqual({ ...web, ...scenario.expected });
});

const rpcCases: {
  path: string;
  request: WebtriggerRequest;
  overrides?: Overrides;
  expected: Record<string, unknown>;
}[] = [
  {
    path: "parse error",
    request: post("{"),
    expected: { outcome: "refused", code: -32700, gate: "input" },
  },
  {
    path: "invalid request",
    request: post({ jsonrpc: "2.0", id: 1, method: "note.read" }),
    expected: { outcome: "refused", code: -32600, gate: "input" },
  },
  {
    path: "unknown method keeps the caller's name out",
    request: rpc("caller.supplied.name"),
    expected: { outcome: "refused", code: -32601, gate: "binding" },
  },
  {
    path: "authorization denial",
    request: rpc("note.denied"),
    expected: {
      outcome: "refused",
      code: -32001,
      gate: "authority",
      method: "note.denied",
      mode: "asApp",
    },
  },
  {
    path: "invalid params",
    request: rpc("note.read", { text: 42 }),
    expected: {
      outcome: "refused",
      code: -32602,
      gate: "input",
      method: "note.read",
      mode: "asApp",
    },
  },
  {
    path: "selection failure",
    request: rpc("note.read"),
    overrides: {
      selection: () => {
        throw new Error("private");
      },
    },
    expected: { outcome: "failed", code: -32603, gate: "binding" },
  },
  {
    path: "application error marked refused",
    request: rpc("note.read", { text: "lock" }),
    expected: {
      outcome: "refused",
      code: -32010,
      method: "note.read",
      mode: "asApp",
    },
  },
  {
    path: "unmarked application error",
    request: rpc("note.read", { text: "bad" }),
    expected: {
      outcome: "failed",
      code: -32011,
      method: "note.read",
      mode: "asApp",
    },
  },
  {
    path: "handler-reported forbidden carries no gate",
    request: rpc("note.read", { text: "deny" }),
    expected: {
      outcome: "refused",
      code: -32001,
      method: "note.read",
      mode: "asApp",
    },
  },
  {
    path: "throwing handler",
    request: rpc("note.read", { text: "boom" }),
    expected: {
      outcome: "failed",
      code: -32603,
      method: "note.read",
      mode: "asApp",
    },
  },
  {
    path: "asUser Command",
    request: rpc("note.write"),
    expected: { outcome: "succeeded", method: "note.write", mode: "asUser" },
  },
  {
    path: "discovery",
    request: rpc("rpc.discover"),
    expected: { outcome: "succeeded", method: "rpc.discover" },
  },
  {
    path: "discovery with params",
    request: rpc("rpc.discover", { x: 1 }),
    expected: {
      outcome: "refused",
      code: -32602,
      gate: "input",
      method: "rpc.discover",
    },
  },
];

test.each(rpcCases)("JSON-RPC response: $path", async (scenario) => {
  const { call } = fixture(scenario.overrides);
  const { response, finished } = await call(scenario.request);
  expect(response.statusCode).toBe(200);
  expect(finished as object).toEqual({
    ...web,
    httpStatus: 200,
    ...scenario.expected,
  });
});

test.each([
  { policy: "default", overrides: {}, gate: {} },
  {
    policy: "authorized",
    overrides: { authorizeDiscovery: true },
    gate: { gate: "binding" },
  },
])("discovery selection failure under the $policy policy", async (scenario) => {
  const { audited, call } = fixture({
    ...scenario.overrides,
    selection: () => {
      throw new Error("private selection failure");
    },
  });
  const { response, finished } = await call(rpc("rpc.discover"));

  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });
  expect(finished).toEqual({
    ...web,
    httpStatus: 200,
    code: -32603,
    outcome: "failed",
    method: "rpc.discover",
    ...scenario.gate,
  });
  expect(
    audited.map(({ type, data }) => [type, data.reason, data.method]),
  ).toEqual(
    scenario.policy === "authorized"
      ? [
          ["com.forge-ahead.rpc.authentication", "authenticated", undefined],
          ["com.forge-ahead.rpc.authorization", "unavailable", "rpc.discover"],
        ]
      : [["com.forge-ahead.rpc.authentication", "authenticated", undefined]],
  );
});

test("events carry no params, results, credentials, principal, or messages", async () => {
  const { observed, call } = fixture();
  await call(rpc("note.read", { text: "boom" }));
  await call(rpc("note.read", { text: "hello" }));
  await call(rpc("note.denied"));
  const serialized = JSON.stringify(observed);
  for (const secret of [
    "secret-token",
    "Bearer",
    "verified",
    "hello",
    "saved",
    "private",
    "Not permitted",
    "Internal error",
  ])
    expect(serialized).not.toContain(secret);
  for (const event of observed) expect(Object.isFrozen(event)).toBe(true);
});

test("throwing, rejecting, and mutating observers never change a response", async () => {
  const later: CommandObservation[] = [];
  const quiet = fixture();
  const baseline = await quiet.call(rpc("note.read"));
  const noisy = fixture({
    observe: {
      observers: [
        () => {
          throw new Error("observer failure");
        },
        (() => Promise.reject(new Error("async observer failure"))) as never,
        (event) => {
          (event as { outcome?: string }).outcome = "tampered";
        },
        (event) => later.push(event),
      ],
    },
  });
  const response = await noisy.handler(rpc("note.read"), forgeContext);
  expect(response).toEqual(baseline.response);
  expect(later.map((event) => event.phase)).toEqual(["started", "finished"]);
  expect(later[1]).toMatchObject({ outcome: "succeeded" });
});

test("without observation, audit sessions still correlate per request", async () => {
  const { audited, observed, handler } = fixture({ observe: undefined });
  await handler(rpc("note.read"), forgeContext);
  await handler(rpc("note.read"), forgeContext);
  const ids = audited.map((event) => event.data.correlationId);
  expect(ids.length).toBe(6);
  expect(new Set(ids.slice(0, 3)).size).toBe(1);
  expect(new Set(ids).size).toBe(2);
  expect(observed).toEqual([]);
});

test("an app catalog that overrides a built-in title cannot mark it refused", () => {
  expect(() =>
    fixture({
      errorCatalog: {
        ...errorCatalog,
        "internal-error": { title: "Something broke", code: -32603 },
      },
      observe: { observers: [], refused: ["internal-error"] },
    }),
  ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
});

test.each([
  ["observers that are not an array", { observers: "nope" }],
  ["an observer that is not a function", { observers: [42] }],
  [
    "a refused name outside the error catalog",
    { observers: [], refused: ["x"] },
  ],
  [
    "a built-in name as refused",
    { observers: [], refused: ["internal-error"] },
  ],
  ["no options object", null],
])("observation configuration rejects %s", (_label, observe) => {
  expect(() => fixture({ observe: observe as never })).toThrow(
    expect.objectContaining({ kind: "config-invalid" }),
  );
});
