import {
  type AuditPort,
  type AuditReason,
  assertAuditPort,
  auditSession,
} from "./audit";
import { createWebDispatcher, type WebOptions } from "./web";
import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";
import { validateWebtriggerRequest } from "./webtrigger-request";

export type { WebtriggerRequest, WebtriggerResponse };

/** Stable HTTP status and safe audit reason for each authentication outcome. */
const authenticationOutcomes = {
  missing: { status: 401, reason: "invalid-credentials" },
  unauthorized: { status: 401, reason: "invalid-credentials" },
  forbidden: { status: 403, reason: "not-admin" },
  unavailable: { status: 503, reason: "unavailable" },
  authenticated: { status: 200, reason: "authenticated" },
} as const;

type Authentication<Principal> =
  | { kind: "authenticated"; principal: Principal }
  | { kind: "unauthorized" | "forbidden" | "unavailable" };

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

type AuditSession = ReturnType<typeof auditSession>;
type Authenticated<Installation, Principal> = {
  ok: true;
  installation: Installation;
  principal: Principal;
  /** The request's single session, shared by authentication and dispatch. */
  audit: AuditSession | undefined;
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
  const web = createWebDispatcher(options, { requireAudit: true });
  const auditPort = options.audit && { ...options.audit };
  if (
    Object.values(options.webPolicy).some(
      (policy) => policy.audit === "critical",
    ) &&
    !auditPort
  )
    throw new Error("critical web methods require an audit publisher");
  if (auditPort) assertAuditPort(auditPort);
  /**
   * Open the request's one audit session and publish its authentication event
   * best-effort. Returns `false` when a configured port cannot open a session.
   */
  const auditAuthentication = async (
    installation: Installation,
    principal: Principal | undefined,
    reason: AuditReason,
  ): Promise<AuditSession | undefined | false> => {
    if (!auditPort) return undefined;
    let audit: AuditSession;
    try {
      audit = auditSession(auditPort, installation, principal);
    } catch {
      return false;
    }
    await audit.emit("authentication", reason);
    return audit;
  };
  const authenticate = async (
    authorization: string | undefined,
    forgeContext: ForgeContext,
  ): Promise<Authenticated<Installation, Principal> | Rejected> => {
    // A missing header remains 401 even when trusted installation lookup fails.
    let installation: Installation | undefined;
    try {
      installation = options.installation(forgeContext);
    } catch {
      if (authorization) return rejected(503);
      try {
        auditPort?.onFailure("authentication");
      } catch {
        /* Preserve 401. */
      }
      return rejected(401);
    }
    if (installation == null) return rejected(authorization ? 503 : 401);
    let auth: Authentication<Principal> | { kind: "missing" };
    if (!authorization) auth = { kind: "missing" };
    else {
      try {
        auth = await options.authenticate(authorization, installation);
      } catch {
        auth = { kind: "unavailable" };
      }
    }
    if (
      auth.kind === "authenticated" &&
      (!auth.principal || typeof auth.principal !== "object")
    )
      return rejected(503);
    const outcome = authenticationOutcomes[auth.kind];
    const principal =
      auth.kind === "authenticated" ? auth.principal : undefined;
    // Authentication audit is best-effort; retain the decided HTTP status.
    const audit = await auditAuthentication(
      installation,
      principal,
      outcome.reason,
    );
    if (auth.kind !== "authenticated") return rejected(outcome.status);
    // Without a session, a configured publisher could not audit dispatch.
    if (audit === false) return rejected(503);
    return { ok: true, installation, principal: auth.principal, audit };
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
