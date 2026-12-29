import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import {
  type AuditEvent,
  type AuditPhase,
  type AuditPort,
  type AuditReason,
  createAuditSession,
  createReviewedDispatcher,
} from "../src/index";
import { createWebtrigger } from "../src/webtrigger";

type Installation = { id: string; environment: string };
type Principal = { accountId: string };

const catalog = {
  openrpc: "1.3.2",
  info: { title: "Audit session", version: "1" },
  methods: [
    {
      name: "write.one",
      paramStructure: "by-name",
      params: [],
      result: { name: "result", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "critical",
      },
    },
  ],
};
const installation = { id: "install", environment: "development" };
const principal = { accountId: "verified" };

function recorder(publish?: (event: AuditEvent) => Promise<void>) {
  const calls: string[] = [];
  const events: AuditEvent[] = [];
  const port: AuditPort<Installation, Principal> = {
    source: "urn:forge-ahead:rpc:session",
    identity: (trusted) => ({
      installationId: trusted.id,
      environment: trusted.environment,
    }),
    accountId: (verified) => verified.accountId,
    publish:
      publish ??
      (async (event) => {
        events.push(event);
        calls.push(event.type);
      }),
    onFailure: (phase: AuditPhase) => {
      calls.push(`failure:${phase}`);
    },
    timeoutMs: 20,
  };
  return { calls, events, port };
}

const reviewedOptions = (calls: string[]) => ({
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
});

async function viaWebtrigger(
  port: AuditPort<Installation, Principal>,
  calls: string[],
) {
  const handler = createWebtrigger({
    ...reviewedOptions(calls),
    installation: (context: { installation: Installation }) =>
      context.installation,
    authenticate: async () => ({
      kind: "authenticated" as const,
      principal,
    }),
    context: () => ({}),
    audit: port,
  });
  return handler(
    {
      method: "POST",
      headers: {
        "Content-Type": ["application/json"],
        Authorization: ["Basic credential"],
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "write.one",
        params: {},
      }),
    },
    { installation },
  );
}

/** Drop per-event and per-session generated values so shapes can be compared. */
const stable = (events: AuditEvent[]) =>
  events.map(({ id, time, data: { correlationId, ...data }, ...event }) => {
    expect(id).toEqual(expect.any(String));
    expect(Number.isNaN(Date.parse(time))).toBe(false);
    expect(correlationId).toBe(events[0]?.data.correlationId ?? "");
    return { ...event, data };
  });

test("a session created directly emits the webtrigger's events around invoke", async () => {
  const direct = recorder();
  const web = createReviewedDispatcher(reviewedOptions(direct.calls));
  const audit = createAuditSession(direct.port, installation, principal);
  const outcome = await web.invoke("write.one", {}, {}, audit);
  expect(outcome.isOk() && outcome.value).toBe("saved");

  const adapter = recorder();
  await viaWebtrigger(adapter.port, adapter.calls);
  const dispatched = adapter.events.filter(
    (event) => event.type !== "com.forge-ahead.rpc.authentication",
  );

  expect(direct.calls).toEqual([
    "com.forge-ahead.rpc.authorization",
    "com.forge-ahead.rpc.attempt",
    "write",
    "com.forge-ahead.rpc.outcome",
  ]);
  expect(stable(direct.events)).toEqual(stable(dispatched));
  expect(stable(direct.events)[0]).toEqual({
    specversion: "1.0",
    source: "urn:forge-ahead:rpc:session",
    type: "com.forge-ahead.rpc.authorization",
    data: {
      installationId: "install",
      environment: "development",
      accountId: "verified",
      reason: "allowed" satisfies AuditReason,
      method: "write.one",
    },
  });
});

test("creating a session rejects a port that could not publish or report failures", () => {
  const { port } = recorder();
  const unusable = [
    { ...port, source: "" },
    { ...port, identity: undefined },
    { ...port, publish: undefined },
    { ...port, onFailure: undefined },
    { ...port, timeoutMs: 0 },
    { ...port, timeoutMs: Number.POSITIVE_INFINITY },
  ] as unknown as AuditPort<Installation, Principal>[];
  for (const candidate of unusable)
    expect(() =>
      createAuditSession(candidate, installation, principal),
    ).toThrow("invalid audit configuration");
});

test("an unacknowledged attempt times out and blocks the handler as in the webtrigger", async () => {
  const never = () => new Promise<void>(() => {});
  const direct = recorder(never);
  const web = createReviewedDispatcher(reviewedOptions(direct.calls));
  const outcome = await web.invoke(
    "write.one",
    {},
    {},
    createAuditSession(direct.port, installation, principal),
  );
  expect(outcome.isErr() && outcome.error.code).toBe(-32603);
  expect(direct.calls).toEqual([
    "failure:authorization",
    "failure:attempt",
    "failure:outcome",
  ]);

  const adapter = recorder(never);
  const response = await viaWebtrigger(adapter.port, adapter.calls);
  expect(JSON.parse(response.body).error.code).toBe(-32603);
  expect(adapter.calls).toEqual(["failure:authentication", ...direct.calls]);
});

test("a lost outcome reports failure without undoing a completed write", async () => {
  const lostOutcome = (calls: string[]) => async (event: AuditEvent) => {
    if (event.type === "com.forge-ahead.rpc.outcome") throw new Error("lost");
    calls.push(event.type);
  };
  const directCalls: string[] = [];
  const direct = recorder(lostOutcome(directCalls));
  const web = createReviewedDispatcher(reviewedOptions(directCalls));
  const outcome = await web.invoke(
    "write.one",
    {},
    {},
    createAuditSession(direct.port, installation, principal),
  );
  expect(outcome.isOk() && outcome.value).toBe("saved");
  expect([...directCalls, ...direct.calls]).toEqual([
    "com.forge-ahead.rpc.authorization",
    "com.forge-ahead.rpc.attempt",
    "write",
    "failure:outcome",
  ]);

  const adapterCalls: string[] = [];
  const adapter = recorder(lostOutcome(adapterCalls));
  const response = await viaWebtrigger(adapter.port, adapterCalls);
  expect(JSON.parse(response.body).result).toBe("saved");
  expect(adapter.calls).toEqual(["failure:outcome"]);
});

test("a session keeps the port it was created with", async () => {
  const { calls, port } = recorder();
  const audit = createAuditSession(port, installation, principal);
  port.publish = async () => {
    throw new Error("replaced");
  };
  port.timeoutMs = 0;
  expect(await audit.emit("attempt", "started", "write.one")).toBe(true);
  expect(calls).toEqual(["com.forge-ahead.rpc.attempt"]);
});

test("each published event has its own ID and only allowlisted data", async () => {
  const { events, port } = recorder();
  const audit = createAuditSession(port, installation, principal);
  await audit.emit("authorization", "denied", "write.one");
  await audit.emit("outcome", "failed");
  const [first, second] = events;
  expect(first).toEqual({
    specversion: "1.0",
    id: expect.any(String),
    source: "urn:forge-ahead:rpc:session",
    type: "com.forge-ahead.rpc.authorization",
    time: expect.any(String),
    data: {
      correlationId: expect.any(String),
      installationId: "install",
      environment: "development",
      accountId: "verified",
      reason: "denied",
      method: "write.one",
    },
  });
  expect(second?.data).toEqual({
    correlationId: first?.data.correlationId ?? "",
    installationId: "install",
    environment: "development",
    accountId: "verified",
    reason: "failed",
  });
  expect(second?.id).not.toBe(first?.id);
});
