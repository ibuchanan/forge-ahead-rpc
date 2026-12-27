import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import { admissionRequirements } from "./admission-requirements";
import { type AuditPort, type AuditReason, openAuditPort } from "./audit";
import type { AuthenticationResult } from "./authentication-result";
import { RpcConfigurationError } from "./configuration-error";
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
  { status: number; reason: AuditReason }
>;

async function authenticate<Installation, Principal>(
  callback: (
    authorization: string,
    installation: Installation,
  ) => Promise<AuthenticationResult<Principal>>,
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
    authenticate: (
      authorization: string,
      installation: Installation,
    ) => Promise<AuthenticationResult<Principal>>;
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
  if (view.hasCritical && !auditPort)
    throw new RpcConfigurationError(
      "config-invalid",
      "critical web methods require an audit publisher",
    );

  const { environment } = options;
  const requirements = admissionRequirements.get(options.authenticate);
  if (requirements?.environmentGate !== undefined && !environment)
    throw new RpcConfigurationError(
      "config-invalid",
      requirements.environmentGate,
    );
  if (
    requirements?.commandAuthority !== undefined &&
    view.hasUnprotectedCommands
  )
    throw new RpcConfigurationError(
      "config-invalid",
      requirements.commandAuthority,
    );
  const environmentGate = createEnvironmentGate(environment);

  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    const environmentDecision = environmentGate?.();
    if (environmentDecision === "unreadable")
      auditPort?.reportFailure("authentication");
    if (environmentDecision && environmentDecision !== "admitted")
      return failure(403);
    if (forgeContext === undefined) return failure(503);

    const ingress = validateWebtriggerRequest(request);
    if (ingress.isErr()) return failure(ingress.error);
    const { authorization, body } = ingress.value;

    const installation = fromThrowable(() =>
      forgeContext === null ? undefined : options.installation(forgeContext),
    )().unwrapOr(undefined);
    if (installation == null) {
      auditPort?.reportFailure("authentication");
      return failure(authorization ? 503 : 401);
    }

    const authentication = await authenticate(
      options.authenticate,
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
    if (session.isErr()) {
      auditPort?.reportFailure("authentication");
      return failure(authentication.kind === "authenticated" ? 503 : status);
    }

    const audit = session.value;
    await audit?.emit("authentication", reason);
    if (authentication.kind !== "authenticated") return failure(status);

    const response = await fromAsyncThrowable(async () => {
      const context = await options.context(
        installation,
        authentication.principal,
      );
      return context == null
        ? undefined
        : web.dispatch(
            body,
            context,
            audit,
            authentication.reader
              ? { reader: authentication.reader }
              : undefined,
          );
    })();
    if (response.isErr() || response.value === undefined) return failure(503);
    return json(status, response.value);
  };
}
