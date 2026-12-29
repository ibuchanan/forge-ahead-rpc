import { expect, mock, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import { err, ok } from "@forge-ahead/errors";
import {
  type AuditEvent,
  type AuditPhase,
  createWebtrigger,
  type WebtriggerRequest,
} from "../src/webtrigger";

const catalog = {
  openrpc: "1.3.2",
  info: { title: "Audit", version: "1" },
  methods: [
    {
      name: "write.one",
      paramStructure: "by-name",
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "critical",
      },
      params: [],
      result: { name: "result", schema: { type: "string" } },
    },
  ],
};
const events: unknown[] = [];
const calls: string[] = [];
const options = {
  catalog,
  reviewedPolicy: {
    "write.one": {
      callPath: ["web"] as const,
      execution: "asApp" as const,
      audit: "critical" as const,
    },
  },
  handlers: {
    "write.one": async () => {
      calls.push("write");
      return ok("saved");
    },
  },
  inputValidators: { "write.one": () => true },
  outputValidators: { "write.one": () => true },
  selection: () => ({ "write.one": "asApp" as const }),
  authorize: () => true,
  installation: (context: {
    installation: { id: string; environment: string };
  }) => context.installation,
  authenticate: async () => ({
    kind: "authenticated" as const,
    principal: { accountId: "verified" },
  }),
  context: (
    installation: { id: string; environment: string },
    principal: { accountId: string },
  ) => ({ installation, principal }),
  audit: {
    source: "urn:forge-ahead:rpc:test",
    identity: (installation: { id: string; environment: string }) => ({
      installationId: installation.id,
      environment: installation.environment,
    }),
    accountId: (principal: { accountId: string }) => principal.accountId,
    publish: async (event: unknown) => {
      events.push(event);
      calls.push((event as { type: string }).type);
    },
    onFailure: (_reason: string) => {
      calls.push("failure");
    },
    timeoutMs: 100,
  },
};
const request = {
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Basic secret"],
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "write.one",
    params: { note: "private" },
  }),
};
const trusted = { installation: { id: "install", environment: "development" } };

test("missing authorization emits invalid-credentials without dispatch", async () => {
  events.length = 0;
  calls.length = 0;
  const response = await createWebtrigger(options)(
    { ...request, headers: { "Content-Type": ["application/json"] } },
    trusted,
  );
  expect(response.statusCode).toBe(401);
  expect(calls).not.toContain("write");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "com.forge-ahead.rpc.authentication",
      data: expect.objectContaining({ reason: "invalid-credentials" }),
    }),
  );
});

test("authenticator exceptions emit unavailable without exposing claims", async () => {
  events.length = 0;
  const response = await createWebtrigger({
    ...options,
    authenticate: async () => {
      throw new Error("secret");
    },
  })(request, trusted);
  expect(response.statusCode).toBe(503);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "com.forge-ahead.rpc.authentication",
      data: expect.objectContaining({ reason: "unavailable" }),
    }),
  );
});

test("audit identity failure after authentication does not dispatch", async () => {
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    audit: {
      ...options.audit,
      identity: () => {
        throw new Error("private identity failure");
      },
    },
  })(request, trusted);
  expect(response.statusCode).toBe(503);
  expect(calls).not.toContain("write");
});

test("each authentication outcome emits exactly its mapped audit reason", async () => {
  for (const [kind, status, reason] of [
    ["unauthorized", 401, "invalid-credentials"],
    ["forbidden", 403, "not-admin"],
    ["unavailable", 503, "unavailable"],
  ] as const) {
    events.length = 0;
    const response = await createWebtrigger({
      ...options,
      authenticate: async () => ({ kind }),
    })(request, trusted);
    expect(response.statusCode).toBe(status);
    expect(
      events.filter((event) =>
        (event as { type: string }).type.endsWith(".authentication"),
      ),
    ).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reason }),
      }),
    );
  }
});

test("an authenticated answer without an object principal is unavailable", async () => {
  for (const principal of [undefined, null, "verified"]) {
    events.length = 0;
    calls.length = 0;
    const response = await createWebtrigger({
      ...options,
      authenticate: async () => ({ kind: "authenticated", principal }) as never,
    })(request, trusted);
    expect(response.statusCode).toBe(503);
    expect(calls).not.toContain("write");
    expect(
      events.filter((event) =>
        (event as { type: string }).type.endsWith(".authentication"),
      ),
    ).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ reason: "unavailable" }),
      }),
    ]);
  }
});

test("a late audit acknowledgement does not run a critical Command after timeout", async () => {
  const attempt = Promise.withResolvers<void>();
  const write = mock(async () => ok("saved"));
  const publish = mock((event: AuditEvent) =>
    event.type === "com.forge-ahead.rpc.attempt"
      ? attempt.promise
      : Promise.resolve(),
  );
  const onFailure = mock((_phase: AuditPhase) => {});
  const invocation = createWebtrigger({
    ...options,
    handlers: { "write.one": write },
    audit: { ...options.audit, timeoutMs: 5, publish, onFailure },
  })(request, trusted);

  const failure = {
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32603, message: "Internal error" },
  };
  const response = await invocation;
  expect(JSON.parse(response.body)).toEqual(failure);
  expect(write).not.toHaveBeenCalled();
  expect(onFailure.mock.calls).toEqual([["attempt"]]);
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ type: "com.forge-ahead.rpc.attempt" }),
  );
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "com.forge-ahead.rpc.outcome",
      data: expect.objectContaining({ method: "write.one", reason: "failed" }),
    }),
  );

  attempt.resolve();
  // Let work triggered by the acknowledgement run before checking the handler.
  await setImmediate();
  expect(write).not.toHaveBeenCalled();
  expect(JSON.parse(response.body)).toEqual(failure);
});

test("rejected authentication emits a safe best-effort event without changing its status", async () => {
  events.length = 0;
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    authenticate: async () => ({ kind: "forbidden" as const }),
    audit: {
      ...options.audit,
      publish: async (event: unknown) => {
        events.push(event);
        throw new Error("secret");
      },
    },
  })(request, trusted);
  expect(response.statusCode).toBe(403);
  expect(calls).toEqual(["failure"]);
  expect(events).toEqual([
    expect.objectContaining({
      type: "com.forge-ahead.rpc.authentication",
      data: expect.objectContaining({ reason: "not-admin" }),
    }),
  ]);
  expect(JSON.stringify(events)).not.toMatch(/Basic|secret|private/);
});

test("denied authorization is audited and does not execute", async () => {
  events.length = 0;
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    authorize: () => false,
  })(request, trusted);
  expect(JSON.parse(response.body).error.code).toBe(-32001);
  expect(calls).not.toContain("write");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "com.forge-ahead.rpc.authorization",
      data: expect.objectContaining({ reason: "denied" }),
    }),
  );
});

test("lost outcome publication cannot turn a completed write into a retryable failure", async () => {
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    audit: {
      ...options.audit,
      publish: async (event: { type: string }) => {
        if (event.type.endsWith(".outcome"))
          throw new Error("private publisher failure");
      },
    },
  })(request, trusted);
  expect(JSON.parse(response.body).result).toBe("saved");
  expect(calls).toEqual(["write", "failure"]);
});

test("failed critical acknowledgement blocks execution and reports operator failure", async () => {
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    audit: {
      ...options.audit,
      publish: async (event: { type: string }) => {
        if (event.type.endsWith(".attempt"))
          throw new Error("private publisher failure");
      },
    },
  })(request, trusted);
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body).error).toEqual({
    code: -32603,
    message: "Internal error",
  });
  expect(calls).toEqual(["failure"]);
});

test("webtrigger preserves safe responses and one audit outcome for handler success, failure, and throw", async () => {
  for (const scenario of ["success", "failure", "throw"] as const) {
    const published: { type: string; data: { reason: string } }[] = [];
    const handle = createWebtrigger({
      ...options,
      handlers: {
        "write.one": async () => {
          if (scenario === "throw")
            throw new Error("private handler exception");
          return scenario === "failure" ? err("forbidden") : ok("saved");
        },
      },
      audit: {
        ...options.audit,
        publish: async (event) => {
          published.push(event);
        },
      },
    });
    const response = await handle(request, trusted);
    expect(response).toEqual({
      statusCode: 200,
      headers: { "Content-Type": ["application/json; charset=utf-8"] },
      body: JSON.stringify(
        scenario === "success"
          ? { jsonrpc: "2.0", id: 7, result: "saved" }
          : {
              jsonrpc: "2.0",
              id: 7,
              error:
                scenario === "failure"
                  ? { code: -32001, message: "Not permitted" }
                  : { code: -32603, message: "Internal error" },
            },
      ),
    });
    expect(published.map((event) => [event.type, event.data.reason])).toEqual([
      ["com.forge-ahead.rpc.authentication", "authenticated"],
      ["com.forge-ahead.rpc.authorization", "allowed"],
      ["com.forge-ahead.rpc.attempt", "started"],
      [
        "com.forge-ahead.rpc.outcome",
        scenario === "success" ? "succeeded" : "failed",
      ],
    ]);
    expect(JSON.stringify(published)).not.toMatch(/secret|private|Basic/);
  }
});

test("critical configuration requires a publisher before serving", () => {
  const { audit: _audit, ...withoutAudit } = options;
  expect(() => createWebtrigger(withoutAudit)).toThrow(/audit publisher/);
  expect(() =>
    createWebtrigger({ ...options, audit: { ...options.audit, timeoutMs: 0 } }),
  ).toThrow(/audit configuration/);
});

test("audit timeout is captured after construction validation", async () => {
  const audit = { ...options.audit, timeoutMs: 100 };
  const handler = createWebtrigger({ ...options, audit });
  audit.timeoutMs = 0;
  calls.length = 0;
  const response = await handler(request, trusted);
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body).result).toBe("saved");
  expect(calls).not.toContain("failure");
});

test("critical writes await an acknowledged attempt and publish their outcome without secrets", async () => {
  events.length = 0;
  calls.length = 0;
  const response = await createWebtrigger(options)(request, trusted);
  expect(response.statusCode).toBe(200);
  expect(calls).toEqual([
    "com.forge-ahead.rpc.authentication",
    "com.forge-ahead.rpc.authorization",
    "com.forge-ahead.rpc.attempt",
    "write",
    "com.forge-ahead.rpc.outcome",
  ]);
  expect(JSON.stringify(events)).not.toMatch(/secret|private|Basic/);
  expect(events).toEqual(
    events.map(() =>
      expect.objectContaining({
        specversion: "1.0",
        source: "urn:forge-ahead:rpc:test",
        id: expect.any(String),
        time: expect.any(String),
        data: expect.objectContaining({
          installationId: "install",
          environment: "development",
          accountId: "verified",
          correlationId: expect.any(String),
        }),
      }),
    ),
  );
});

test("every audit event of one webtrigger request shares one correlation ID", async () => {
  events.length = 0;
  const webtrigger = createWebtrigger(options);
  await webtrigger(request, trusted);
  const first = events.splice(0);
  await webtrigger(request, trusted);
  const second = events.splice(0);
  const phasesAndIds = (recorded: unknown[]) =>
    recorded.map((event) => {
      const { type, data } = event as AuditEventShape;
      return [type.replace("com.forge-ahead.rpc.", ""), data.correlationId];
    });
  const [[, firstId]] = phasesAndIds(first) as [[string, string]];
  const [[, secondId]] = phasesAndIds(second) as [[string, string]];
  expect(phasesAndIds(first)).toEqual([
    ["authentication", firstId],
    ["authorization", firstId],
    ["attempt", firstId],
    ["outcome", firstId],
  ]);
  expect(phasesAndIds(second)).toEqual([
    ["authentication", secondId],
    ["authorization", secondId],
    ["attempt", secondId],
    ["outcome", secondId],
  ]);
  expect(firstId).not.toBe(secondId);
});
type AuditEventShape = {
  type: string;
  data: { correlationId: string; reason: string; accountId?: string };
};

/** Run one webtrigger request, recording every audit event and failure report. */
const observe = async (
  overrides: Partial<typeof options>,
  input: WebtriggerRequest = request,
) => {
  const recorded: { events: AuditEventShape[]; failures: string[] } = {
    events: [],
    failures: [],
  };
  calls.length = 0;
  const response = await createWebtrigger({
    ...options,
    ...overrides,
    audit: {
      ...options.audit,
      ...overrides.audit,
      publish: async (event: unknown) => {
        recorded.events.push(event as AuditEventShape);
      },
      onFailure: (phase: string) => {
        recorded.failures.push(phase);
      },
    },
  })(input, trusted);
  return { response, ...recorded, dispatched: calls.includes("write") };
};
const withoutCredentials = {
  ...request,
  headers: { "Content-Type": ["application/json"] },
};
const rejectedBody = JSON.stringify({ error: "Request rejected" });

test.each([
  ["throws", "without credentials", 401],
  ["throws", "with credentials", 503],
  ["returns null", "without credentials", 401],
  ["returns null", "with credentials", 503],
] as const)(
  "an installation lookup that %s %s rejects with %i and reports the authentication failure",
  async (lookup, credentials, status) => {
    const { response, events, failures, dispatched } = await observe(
      {
        installation: () => {
          if (lookup === "throws") throw new Error("private lookup failure");
          return null as never;
        },
      },
      credentials === "with credentials" ? request : withoutCredentials,
    );
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe(rejectedBody);
    expect(failures).toEqual(["authentication"]);
    expect(events).toEqual([]);
    expect(dispatched).toBe(false);
  },
);

test.each([
  ["missing", undefined],
  ["null", null],
  ["a string", "verified"],
])(
  "an authenticated result whose principal is %s rejects with 503 and audits it as unavailable",
  async (_label, principal) => {
    const { response, events, failures, dispatched } = await observe({
      authenticate: async () => ({ kind: "authenticated", principal }) as never,
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).toBe(rejectedBody);
    expect(events.map(({ type, data }) => [type, data.reason])).toEqual([
      ["com.forge-ahead.rpc.authentication", "unavailable"],
    ]);
    expect(events[0]?.data).not.toHaveProperty("accountId");
    expect(failures).toEqual([]);
    expect(dispatched).toBe(false);
  },
);

test.each([
  ["unauthorized", 401],
  ["forbidden", 403],
  ["unavailable", 503],
  ["authenticated", 503],
] as const)(
  "a throwing identity callback keeps %s requests at %i and reports the authentication failure",
  async (kind, status) => {
    const { response, events, failures, dispatched } = await observe({
      audit: {
        ...options.audit,
        identity: () => {
          throw new Error("private identity failure");
        },
      },
      authenticate: async () =>
        (kind === "authenticated"
          ? { kind, principal: { accountId: "admin-account" } }
          : { kind }) as never,
    });
    expect(response.statusCode).toBe(status);
    expect(response.body).toBe(rejectedBody);
    expect(failures).toEqual(["authentication"]);
    expect(events).toEqual([]);
    expect(dispatched).toBe(false);
  },
);

test("an authenticator result with an unknown kind is audited as unavailable", async () => {
  const { response, events, dispatched } = await observe({
    authenticate: async () => ({ kind: "maybe" }) as never,
  });
  expect(response.statusCode).toBe(503);
  expect(events.map(({ data }) => data.reason)).toEqual(["unavailable"]);
  expect(dispatched).toBe(false);
});
