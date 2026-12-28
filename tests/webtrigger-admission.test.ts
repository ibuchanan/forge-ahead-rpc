import { expect, test } from "bun:test";
import type { AuditEvent, AuditPhase } from "../src/index";
import { createWebtrigger } from "../src/webtrigger";
import { fixture, forgeContext, request } from "./fixtures/webtrigger";

type Options = ReturnType<typeof fixture>["options"];
type Outcome = {
  name: string;
  status: number;
  input?: ReturnType<typeof request>;
  invocation?: typeof forgeContext | null | undefined;
  environment?: () => string;
  installation?: Options["installation"];
  authenticate?: () => Promise<unknown>;
  context?: () => never | Promise<undefined>;
  identityFails?: boolean;
  publishFails?: boolean;
  reason?: string;
  accountId?: string;
  reportsFailure?: boolean;
};

const throws = () => {
  throw new Error("private detail");
};
const noCredential = request({
  headers: { "Content-Type": ["application/json"] },
});
// Keep these in admission order, matching the outcome table in the webtrigger reference.
const outcomes: Outcome[] = [
  { name: "environment refused", environment: () => "PRODUCTION", status: 403 },
  {
    name: "environment unreadable",
    environment: throws,
    status: 403,
    reportsFailure: true,
  },
  {
    name: "Forge context omitted",
    invocation: undefined,
    input: request({ method: "GET" }),
    status: 503,
  },
  { name: "ingress rejected", input: request({ method: "GET" }), status: 405 },
  {
    name: "null Forge context without a credential",
    invocation: null,
    input: noCredential,
    status: 401,
    reportsFailure: true,
  },
  {
    name: "null Forge context with a credential",
    invocation: null,
    status: 503,
    reportsFailure: true,
  },
  {
    name: "installation absent without a credential",
    installation: () => undefined,
    input: noCredential,
    status: 401,
    reportsFailure: true,
  },
  {
    name: "installation lookup throws with a credential",
    installation: throws,
    status: 503,
    reportsFailure: true,
  },
  {
    name: "no credential",
    input: noCredential,
    status: 401,
    reason: "invalid-credentials",
  },
  {
    name: "credential rejected",
    authenticate: async () => ({ kind: "unauthorized" }),
    status: 401,
    reason: "invalid-credentials",
  },
  {
    name: "not an administrator",
    authenticate: async () => ({ kind: "forbidden" }),
    status: 403,
    reason: "not-admin",
  },
  {
    name: "authenticator unavailable",
    authenticate: async () => ({ kind: "unavailable" }),
    status: 503,
    reason: "unavailable",
  },
  {
    name: "authenticator throws",
    authenticate: throws,
    status: 503,
    reason: "unavailable",
  },
  {
    name: "unknown authentication result",
    authenticate: async () => ({ kind: "unknown" }),
    status: 503,
    reason: "unavailable",
  },
  {
    name: "authenticated without an object principal",
    authenticate: async () => ({ kind: "authenticated", principal: "invalid" }),
    status: 503,
    reason: "unavailable",
  },
  {
    name: "audit identity fails after denial",
    authenticate: async () => ({ kind: "forbidden" }),
    identityFails: true,
    status: 403,
    reportsFailure: true,
  },
  {
    name: "audit identity fails after authentication",
    identityFails: true,
    status: 503,
    reportsFailure: true,
  },
  {
    name: "authentication publish fails on rejection",
    input: noCredential,
    publishFails: true,
    status: 401,
    reason: "invalid-credentials",
    reportsFailure: true,
  },
  {
    name: "trusted handler context fails",
    context: throws,
    status: 503,
    reason: "authenticated",
    accountId: "verified",
  },
  {
    name: "asynchronous trusted context is unavailable",
    context: async () => undefined,
    status: 503,
    reason: "authenticated",
    accountId: "verified",
  },
  {
    name: "authenticated",
    status: 200,
    reason: "authenticated",
    accountId: "verified",
  },
];

function arrangeOutcome(row: Outcome) {
  const { calls, options } = fixture();
  const events: AuditEvent[] = [];
  const failures: AuditPhase[] = [];
  const installationContexts: (typeof forgeContext | null)[] = [];
  const handle = createWebtrigger({
    ...options,
    installation: (context: typeof forgeContext | null) => {
      installationContexts.push(context);
      return (row.installation ?? options.installation)(context ?? {});
    },
    authenticate:
      (row.authenticate as Options["authenticate"] | undefined) ??
      options.authenticate,
    context: row.context ?? options.context,
    ...(row.environment && { environment: { read: row.environment } }),
    audit: {
      source: "urn:admission-test",
      timeoutMs: 1000,
      identity: ({ id }) =>
        row.identityFails
          ? throws()
          : { installationId: id, environment: "development" },
      accountId: ({ accountId }) => accountId,
      publish: async (event) => {
        events.push(event);
        if (
          row.publishFails &&
          event.type === "com.forge-ahead.rpc.authentication"
        )
          throws();
      },
      onFailure: (phase) => failures.push(phase),
    },
  });
  return { handle, calls, events, failures, installationContexts };
}

test.each(outcomes)("webtrigger admission: $name", async (row) => {
  const { handle, calls, events, failures, installationContexts } =
    arrangeOutcome(row);
  const invocation = "invocation" in row ? row.invocation : forgeContext;
  const response = await handle(row.input ?? request(), invocation);
  expect(response.statusCode).toBe(row.status);
  expect(JSON.parse(response.body)).toEqual(
    row.status === 200
      ? { jsonrpc: "2.0", id: 7, result: "saved" }
      : { error: "Request rejected" },
  );
  expect(
    events
      .filter(({ type }) => type === "com.forge-ahead.rpc.authentication")
      .map(({ data }) => [data.reason, data.accountId]),
  ).toEqual(row.reason ? [[row.reason, row.accountId]] : []);
  expect(failures).toEqual(row.reportsFailure ? ["authentication"] : []);
  expect(calls).toEqual(row.status === 200 ? ["verified"] : []);
  if (invocation == null) expect(installationContexts).toEqual([]);
});
