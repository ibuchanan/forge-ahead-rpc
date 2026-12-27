import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import { type AuditPort, type AuditReasonFor, openAuditPort } from "./audit";
import type {
  AdmissionRequirement,
  AuthenticationResult,
  WebtriggerAuthenticator,
} from "./authentication-result";
import { configInvalid } from "./configuration-error";
import { reviewedCatalog } from "./reviewed-catalog";
import { type WebOptions, webDispatcher } from "./web";
import {
  createEnvironmentGate,
  type WebtriggerEnvironmentOptions,
} from "./webtrigger-environment";
import { validateWebtriggerRequest } from "./webtrigger-request";
import type { WebtriggerRequest, WebtriggerResponse } from "./webtrigger-types";

const authenticationOutcomes = {
  authenticated: { status: 200, reason: "authenticated" },
  unauthorized: { status: 401, reason: "invalid-credentials" },
  forbidden: { status: 403, reason: "not-admin" },
  unavailable: { status: 503, reason: "unavailable" },
} satisfies Record<
  AuthenticationResult<unknown>["kind"],
  { status: number; reason: AuditReasonFor<"authentication"> }
>;

const requirementDiagnostics = {
  "environment-gate": "an environment gate",
  "command-authority": "an authority on every web Command",
} satisfies Record<AdmissionRequirement, string>;

/** Accept a bare function (no requirements) or a validated requirements-carrying authenticator. */
function readAuthenticator<Installation, Principal>(
  candidate: WebtriggerOptions<
    unknown,
    unknown,
    Installation,
    Principal
  >["authenticate"],
): WebtriggerAuthenticator<Installation, Principal> {
  // A non-object fails closed per request, as `unavailable`.
  if (typeof candidate !== "object" || candidate === null)
    return { name: "authentication", authenticate: candidate, requires: [] };
  const { name, authenticate, requires } = candidate;
  if (
    typeof name !== "string" ||
    typeof authenticate !== "function" ||
    !Array.isArray(requires) ||
    requires.some((need) => !Object.hasOwn(requirementDiagnostics, need))
  )
    throw configInvalid("invalid authenticator");
  return { name, authenticate, requires: [...requires] };
}

async function authenticate<Installation, Principal>(
  callback: WebtriggerAuthenticator<Installation, Principal>["authenticate"],
  authorization: string | undefined,
  installation: Installation,
): Promise<AuthenticationResult<Principal>> {
  if (!authorization) return { kind: "unauthorized" };
  try {
    const result = await callback(authorization, installation);
    switch (result?.kind) {
      case "unauthorized":
      case "forbidden":
        return { kind: result.kind };
      case "authenticated": {
        const { principal, reader } = result;
        if (
          !principal ||
          typeof principal !== "object" ||
          ("reader" in result && typeof reader !== "function")
        )
          return { kind: "unavailable" };
        return reader
          ? { kind: "authenticated", principal, reader }
          : { kind: "authenticated", principal };
      }
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

export type WebtriggerOptions<Context, ForgeContext, Installation, Principal> =
  WebOptions<Context> & {
    installation: (context: ForgeContext) => Installation | undefined;
    authenticate:
      | WebtriggerAuthenticator<Installation, Principal>["authenticate"]
      | WebtriggerAuthenticator<Installation, Principal>;
    /** Restrict admission to specific non-production Forge environments. */
    environment?: WebtriggerEnvironmentOptions;
    /** Construct handler context only from independently verified values. */
    context: (installation: Installation, principal: Principal) => Context;
    /** App-provided acknowledged CloudEvents publisher; required for critical methods. */
    audit?: AuditPort<Installation, Principal>;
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
  const view = reviewedCatalog(options.catalog, options);
  const web = webDispatcher(options, view);
  const auditPort = options.audit && openAuditPort(options.audit);
  if ((view.hasCritical || options.critical) && !auditPort)
    throw configInvalid("critical web methods require an audit publisher");

  const authenticator = readAuthenticator(options.authenticate);
  const unmet: Record<AdmissionRequirement, boolean> = {
    "environment-gate": !options.environment,
    "command-authority": view.hasUnprotectedCommands,
  };
  for (const need of authenticator.requires)
    if (unmet[need])
      throw configInvalid(
        `${authenticator.name} requires ${requirementDiagnostics[need]}`,
      );
  const environmentGate = createEnvironmentGate(options.environment);

  // Admission failures the audit port must hear about even without a session.
  const reportedFailure = (statusCode: number) => {
    auditPort?.reportFailure("authentication");
    return failure(statusCode);
  };

  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    switch (environmentGate?.()) {
      case "unreadable":
        return reportedFailure(403);
      case "refused":
        return failure(403);
    }
    if (forgeContext === undefined) return failure(503);

    const ingress = validateWebtriggerRequest(request);
    if (ingress.isErr()) return failure(ingress.error);
    const { authorization, body } = ingress.value;

    const installation =
      forgeContext === null
        ? undefined
        : fromThrowable(() => options.installation(forgeContext))().unwrapOr(
            undefined,
          );
    if (installation == null) return reportedFailure(authorization ? 503 : 401);

    const authentication = await authenticate(
      authenticator.authenticate,
      authorization,
      installation,
    );
    const { status, reason } = authenticationOutcomes[authentication.kind];
    const session = fromThrowable(() =>
      auditPort?.createSession(
        installation,
        authentication.kind === "authenticated"
          ? authentication.principal
          : undefined,
      ),
    )();
    if (session.isErr())
      return reportedFailure(
        authentication.kind === "authenticated" ? 503 : status,
      );
    const audit = session.value;
    await audit?.emit("authentication", reason);
    if (authentication.kind !== "authenticated") return failure(status);

    const context = await fromAsyncThrowable(async () =>
      options.context(installation, authentication.principal),
    )();
    if (context.isErr() || context.value == null) return failure(503);

    const { reader } = authentication;
    const response = await fromAsyncThrowable(async () =>
      web.dispatch(body, context.value, audit, reader ? { reader } : undefined),
    )();
    if (response.isErr() || response.value === undefined) return failure(503);
    return json(200, response.value);
  };
}
