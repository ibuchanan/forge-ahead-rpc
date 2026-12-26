import {
  err,
  errAsync,
  fromPromise,
  ok,
  okAsync,
  type Result,
} from "@forge-ahead/errors";
import {
  type AuditPort,
  type AuditReason,
  assertAuditPort,
  auditSession,
  type DispatchAudit,
} from "./audit";
import { createWebDispatcher, type WebOptions } from "./web";
import { validateWebtriggerRequest } from "./webtrigger-request";
import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

export type { WebtriggerRequest, WebtriggerResponse };

type OutcomeRow = {
  /** HTTP status; 200 lets the request reach dispatch. */
  status: number;
  /** Safe reason for the authentication event; absent when no session can exist. */
  reason?: Extract<
    AuditReason,
    "authenticated" | "invalid-credentials" | "not-admin" | "unavailable"
  >;
  /** Whether `onFailure("authentication")` is called directly for this outcome. */
  reportsFailure?: true;
};

/**
 * Authentication decisions map here; ingress validation decides 400/405/413/415,
 * and missing runtime/handler context or unexpected adapter errors decide 503.
 */
const authenticationOutcomes = {
  /** Installation lookup threw or returned nothing, and a credential was sent. */
  "no-installation": { status: 503, reportsFailure: true },
  /** Installation lookup failed and no credential was sent: still generic 401. */
  "no-installation-or-credentials": { status: 401, reportsFailure: true },
  /** No credential sent, or the authenticator rejected it. */
  unauthorized: { status: 401, reason: "invalid-credentials" },
  forbidden: { status: 403, reason: "not-admin" },
  /** Authenticator threw, answered nonsense, or answered without an object principal. */
  unavailable: { status: 503, reason: "unavailable" },
  authenticated: { status: 200, reason: "authenticated" },
  /** Authenticated, but a configured port could not open the request's audit session. */
  unaudited: { status: 503 },
} as const satisfies Record<string, OutcomeRow>;
type Authentication<Principal> =
  | { kind: "authenticated"; principal: Principal }
  | { kind: "unauthorized" | "forbidden" | "unavailable" };

/** One request's authentication, classified before any status or audit decision. */
type Classified<Installation, Principal> =
  | { outcome: "no-installation" | "no-installation-or-credentials" }
  | {
      outcome: Exclude<Authentication<Principal>["kind"], "authenticated">;
      installation: Installation;
    }
  | {
      outcome: "authenticated";
      installation: Installation;
      principal: Principal;
    };

export type WebtriggerOptions<Context, ForgeContext, Installation, Principal> =
  WebOptions<Context> & {
    installation: (context: ForgeContext) => Installation | undefined;
    authenticate: (
      authorization: string,
      installation: Installation,
    ) => Promise<Authentication<Principal>>;
    /** Construct handler context only from independently verified values. */
    context: (installation: Installation, principal: Principal) => Context;
    /** App-provided acknowledged CloudEvents publisher; required for critical methods. */
    audit?: AuditPort<Installation, Principal>;
  };

type Authenticated<Installation, Principal> = {
  installation: Installation;
  principal: Principal;
  /** The request's single session, shared by authentication and dispatch. */
  audit: DispatchAudit | undefined;
};

const json = (statusCode: number, value: unknown): WebtriggerResponse => ({
  statusCode,
  headers: { "Content-Type": ["application/json; charset=utf-8"] },
  body: JSON.stringify(value),
});
const failure = (statusCode: number) =>
  json(statusCode, { error: "Request rejected" });

/** Authenticate each request before allowing JSON-RPC dispatch or discovery. */
export function createWebtrigger<
  Context,
  ForgeContext,
  Installation,
  Principal,
>(options: WebtriggerOptions<Context, ForgeContext, Installation, Principal>) {
  const web = createWebDispatcher(options);
  const auditPort = options.audit && { ...options.audit };
  if (
    Object.values(options.webPolicy).some(
      (policy) => policy.audit === "critical",
    ) &&
    !auditPort
  )
    throw new Error("critical web methods require an audit publisher");
  if (auditPort) assertAuditPort(auditPort);
  /** Report an audit failure; the operator callback cannot change the decision. */
  const reportFailure = () => {
    try {
      auditPort?.onFailure("authentication");
    } catch {
      /* Preserve the decided status. */
    }
  };
  /** Classify the request's authentication into exactly one outcome. */
  const classify = async (
    authorization: string | undefined,
    forgeContext: ForgeContext,
  ): Promise<Classified<Installation, Principal>> => {
    let installation: Installation | undefined;
    try {
      installation = options.installation(forgeContext);
    } catch {
      /* Fall through as no installation. */
    }
    if (installation == null)
      return {
        outcome: authorization
          ? "no-installation"
          : "no-installation-or-credentials",
      };
    if (!authorization) return { outcome: "unauthorized", installation };
    let auth: Authentication<Principal>;
    try {
      auth = await options.authenticate(authorization, installation);
    } catch {
      return { outcome: "unavailable", installation };
    }
    switch (auth?.kind) {
      case "unauthorized":
      case "forbidden":
        return { outcome: auth.kind, installation };
      case "authenticated":
        return auth.principal && typeof auth.principal === "object"
          ? {
              outcome: "authenticated",
              installation,
              principal: auth.principal,
            }
          : { outcome: "unavailable", installation };
      default:
        return { outcome: "unavailable", installation };
    }
  };
  const authenticate = async (
    authorization: string | undefined,
    forgeContext: ForgeContext,
  ): Promise<Result<Authenticated<Installation, Principal>, number>> => {
    const classified = await classify(authorization, forgeContext);
    const row: OutcomeRow = authenticationOutcomes[classified.outcome];
    if (row.reportsFailure) reportFailure();
    if (!("installation" in classified)) return err(row.status);
    const principal =
      classified.outcome === "authenticated" ? classified.principal : undefined;
    let audit: DispatchAudit | undefined;
    try {
      // The request's one session; throws when `identity` cannot identify the installation.
      audit =
        auditPort &&
        auditSession(auditPort, classified.installation, principal);
    } catch {
      reportFailure();
      return err(
        classified.outcome === "authenticated"
          ? authenticationOutcomes.unaudited.status
          : row.status,
      );
    }
    // Authentication audit is best-effort; the session reports its own failures.
    if (row.reason) await audit?.emit("authentication", row.reason);
    if (classified.outcome !== "authenticated") return err(row.status);
    return ok({
      installation: classified.installation,
      principal: classified.principal,
      audit,
    });
  };
  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    if (forgeContext == null) return failure(503);
    const ingress = okAsync(validateWebtriggerRequest(request)).andThen(
      (result) => result,
    );
    return ingress
      .andThen(({ authorization, body }) =>
        fromPromise(
          Promise.resolve().then(() =>
            authenticate(authorization, forgeContext),
          ),
          () => 503,
        )
          .andThen((result) => result)
          .andThen(({ installation, principal, audit }) =>
            fromPromise(
              Promise.resolve().then(() =>
                options.context(installation, principal),
              ),
              () => 503,
            ).andThen((context) =>
              context == null
                ? errAsync(503)
                : fromPromise(
                    Promise.resolve().then(() =>
                      web.dispatch(body, context, audit),
                    ),
                    () => 503,
                  ),
            ),
          ),
      )
      .match((response) => json(200, response), failure);
  };
}
