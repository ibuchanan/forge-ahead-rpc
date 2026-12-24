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
  reason?: AuditReason;
  /** Whether `onFailure("authentication")` is called directly for this outcome. */
  reportsFailure?: true;
};

/**
 * The one table from each classified authentication outcome to its HTTP status,
 * authentication audit reason, and direct failure report. No status is decided elsewhere.
 */
const authenticationOutcomes = {
  /** Installation lookup threw or returned nothing, and a credential was sent. */
  "no-installation": { status: 503, reportsFailure: true },
  /** Installation lookup failed and no credential was sent: still generic 401. */
  "no-installation-or-credentials": { status: 401, reportsFailure: true },
  missing: { status: 401, reason: "invalid-credentials" },
  unauthorized: { status: 401, reason: "invalid-credentials" },
  forbidden: { status: 403, reason: "not-admin" },
  unavailable: { status: 503, reason: "unavailable" },
  /** Authenticator answered "authenticated" without an object principal: an outage. */
  "invalid-principal": { status: 503, reason: "unavailable" },
  authenticated: { status: 200, reason: "authenticated" },
  /** Authenticated, but a configured port could not open the request's audit session. */
  unaudited: { status: 503 },
} as const satisfies Record<string, OutcomeRow>;
type Outcome = keyof typeof authenticationOutcomes;

type Authentication<Principal> =
  | { kind: "authenticated"; principal: Principal }
  | { kind: "unauthorized" | "forbidden" | "unavailable" };

/** One request's authentication, classified before any status or audit decision. */
type Classified<Installation, Principal> =
  | { outcome: "no-installation" | "no-installation-or-credentials" }
  | {
      outcome:
        | "missing"
        | "invalid-principal"
        | Exclude<Authentication<Principal>["kind"], "authenticated">;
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
  ok: true;
  installation: Installation;
  principal: Principal;
  /** The request's single session, shared by authentication and dispatch. */
  audit: DispatchAudit | undefined;
};
type Rejected = { ok: false; status: number };
const rejected = (status: number): Rejected => ({ ok: false, status });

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
  /**
   * Open the request's one audit session: a session, or none when no port is
   * configured. Throws when the port's `identity` cannot identify the installation.
   */
  const openAudit = (
    installation: Installation,
    principal: Principal | undefined,
  ): DispatchAudit | undefined =>
    auditPort && auditSession(auditPort, installation, principal);
  /** Classify the request's authentication into exactly one outcome. */
  const classify = async (
    authorization: string | undefined,
    forgeContext: ForgeContext,
  ): Promise<Classified<Installation, Principal>> => {
    let installation: Installation | undefined;
    try {
      installation = options.installation(forgeContext);
    } catch {
      installation = undefined;
    }
    if (installation == null)
      return {
        outcome: authorization
          ? "no-installation"
          : "no-installation-or-credentials",
      };
    if (!authorization) return { outcome: "missing", installation };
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
          : { outcome: "invalid-principal", installation };
      default:
        return { outcome: "unavailable", installation };
    }
  };
  const authenticate = async (
    authorization: string | undefined,
    forgeContext: ForgeContext,
  ): Promise<Authenticated<Installation, Principal> | Rejected> => {
    const classified = await classify(authorization, forgeContext);
    const row: OutcomeRow = authenticationOutcomes[classified.outcome];
    if (row.reportsFailure) reportFailure();
    if (!("installation" in classified)) return rejected(row.status);
    const principal =
      classified.outcome === "authenticated" ? classified.principal : undefined;
    let audit: DispatchAudit | undefined;
    try {
      audit = openAudit(classified.installation, principal);
    } catch {
      reportFailure();
      const outcome: Outcome =
        classified.outcome === "authenticated"
          ? "unaudited"
          : classified.outcome;
      return rejected(authenticationOutcomes[outcome].status);
    }
    // Authentication audit is best-effort; the session reports its own failures.
    if (row.reason) await audit?.emit("authentication", row.reason);
    if (classified.outcome !== "authenticated") return rejected(row.status);
    return {
      ok: true,
      installation: classified.installation,
      principal: classified.principal,
      audit,
    };
  };
  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    if (forgeContext === undefined || forgeContext === null)
      return failure(503);
    const validated = validateWebtriggerRequest(request);
    if (typeof validated === "number") return failure(validated);
    try {
      const authenticated = await authenticate(
        validated.authorization,
        forgeContext,
      );
      if (!authenticated.ok) return failure(authenticated.status);
      const { installation, principal, audit } = authenticated;
      const context = options.context(installation, principal);
      if (context == null) return failure(503);
      return json(200, await web.dispatch(validated.body, context, audit));
    } catch {
      return failure(503);
    }
  };
}
