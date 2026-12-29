import { err, ok } from "@forge-ahead/errors";
import type {
  Caller,
  HandlerMap,
  RemediationAction,
  ReviewedHandlerMap,
} from "../examples/tracer/generated/contract";
import type {
  AuditEvent,
  AuditPhase,
  AuditPort,
  AuditReason,
  DispatchAudit,
  OpenRpcDocument,
} from "../src/index";

export type OpenRpcSchema =
  OpenRpcDocument["methods"][number]["result"]["schema"];

const webHandlers = {
  "greeting.hello": async ({ name }, context) => {
    await context.user.request("/rest/api/3/myself");
    return ok({ message: name });
  },
  "greeting.ping": async (_params, context) => {
    // @ts-expect-error asApp handlers do not get the user reader
    void context.user;
    return ok(true);
  },
} satisfies ReviewedHandlerMap<{ prefix: string }, string>;
void webHandlers;

const handlers = {
  "greeting.hello": async ({ name }) => ok({ message: name }),
  "greeting.ping": async () => ok(true),
} satisfies HandlerMap<object, string>;
void handlers;

// @ts-expect-error a handler cannot opt in to an unsupported failure shape
const unsupportedFailure: HandlerMap<object, { reason: string }> = {
  "greeting.hello": async () => err({ reason: "not a catalog failure" }),
  "greeting.ping": async () => ok(true),
};
void unsupportedFailure;

const invalidAdvice = (_failure: {
  method: "greeting.hello";
}): { action: RemediationAction<"greeting.hello"> } => ({
  // @ts-expect-error a callback cannot return an action undeclared for this Command
  action: "reconnect",
});
void invalidAdvice;

// @ts-expect-error the generated catalog requires every method
const incomplete: HandlerMap<object, string> = {
  "greeting.hello": async () => ok({ message: "hi" }),
};
void incomplete;

const incorrect: HandlerMap<object, string> = {
  // @ts-expect-error result type is derived from the OpenRPC schema
  "greeting.hello": async () => ok({ message: 42 }),
  "greeting.ping": async () => ok(true),
};
void incorrect;

declare const call: Caller;
void call("greeting.hello", { name: "Ada" }).match(
  (value): string => value.message,
  (failure): number | undefined =>
    failure.kind === "rpc" ? failure.code : undefined,
);
void call("greeting.ping", {});
// @ts-expect-error empty named params reject unknown fields
void call("greeting.ping", { extra: true });
// @ts-expect-error wrong named param type
void call("greeting.hello", { name: 42 });
// @ts-expect-error unknown method
void call("greeting.unknown", {});

declare const emitAudit: DispatchAudit["emit"];

void emitAudit("authentication", "authenticated");
void emitAudit("authentication", "invalid-credentials");
void emitAudit("authentication", "not-admin");
void emitAudit("authentication", "unavailable");
void emitAudit("authorization", "allowed");
void emitAudit("authorization", "denied");
void emitAudit("authorization", "unavailable");
void emitAudit("authorization", "unknown");
void emitAudit("attempt", "started");
void emitAudit("outcome", "succeeded");
void emitAudit("outcome", "failed");

// @ts-expect-error reasons belong to their audit phase
void emitAudit("attempt", "authenticated");

const legacyEmit: (
  phase: AuditPhase,
  reason: AuditReason,
  method?: string,
) => Promise<boolean> = async () => true;
const legacyDispatchAudit: DispatchAudit = { emit: legacyEmit };
void legacyDispatchAudit;

const legacyAuditEvent: AuditEvent = {
  specversion: "1.0",
  id: "event-id",
  source: "urn:example:audit",
  type: "com.forge-ahead.rpc.authentication",
  time: "2026-01-01T00:00:00.000Z",
  data: {
    correlationId: "correlation-id",
    installationId: "installation-id",
    environment: "development",
    reason: "authenticated",
  },
};
void legacyAuditEvent;

// @ts-expect-error event reason must match its CloudEvents phase
const mismatchedAuditEvent: AuditEvent = {
  specversion: "1.0",
  id: "event-id",
  source: "urn:example:audit",
  type: "com.forge-ahead.rpc.attempt",
  time: "2026-01-01T00:00:00.000Z",
  data: {
    correlationId: "correlation-id",
    installationId: "installation-id",
    environment: "development",
    reason: "authenticated",
  },
};
void mismatchedAuditEvent;

declare const auditPort: AuditPort<{ id: string }, { accountId: string }>;
void auditPort;
