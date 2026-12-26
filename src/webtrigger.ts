import {
  type AuditPort,
  type AuditReason,
  openAuditPort,
} from "./internal/audit";
import { RpcConfigurationError } from "./internal/configuration-error";
import { reviewedCatalog } from "./internal/reviewed-catalog";
import { type WebOptions, webDispatcher } from "./internal/web";
import { validateWebtriggerRequest } from "./internal/webtrigger-request";
import type {
  WebtriggerRequest,
  WebtriggerResponse,
} from "./internal/webtrigger-types";

export type { WebtriggerRequest, WebtriggerResponse };

/** The result of verifying credentials for a webtrigger installation. */
export type AuthenticationResult<Principal> = Authentication<Principal>;

type Authentication<Principal> =
  | { kind: "authenticated"; principal: Principal }
  | { kind: "unauthorized" | "forbidden" | "unavailable" };

type AuthenticationReason = Extract<
  AuditReason,
  "authenticated" | "invalid-credentials" | "not-admin" | "unavailable"
>;

async function authenticate<Installation, Principal>(
  callback: (
    authorization: string,
    installation: Installation,
  ) => Promise<Authentication<Principal>>,
  authorization: string | undefined,
  installation: Installation,
): Promise<Authentication<Principal>> {
  if (!authorization) return { kind: "unauthorized" };
  try {
    const result = await callback(authorization, installation);
    switch (result?.kind) {
      case "unauthorized":
      case "forbidden":
        return { kind: result.kind };
      case "authenticated":
        return result.principal && typeof result.principal === "object"
          ? result
          : { kind: "unavailable" };
      default:
        return { kind: "unavailable" };
    }
  } catch {
    return { kind: "unavailable" };
  }
}

function authenticationOutcome<Principal>(
  authentication: Authentication<Principal>,
): {
  status: number;
  reason: AuthenticationReason;
} {
  switch (authentication.kind) {
    case "authenticated":
      return { status: 200, reason: "authenticated" };
    case "unauthorized":
      return { status: 401, reason: "invalid-credentials" };
    case "forbidden":
      return { status: 403, reason: "not-admin" };
    case "unavailable":
      return { status: 503, reason: "unavailable" };
  }
}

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

  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    if (forgeContext == null) return failure(503);

    const ingress = validateWebtriggerRequest(request);
    if (ingress.isErr()) return failure(ingress.error);
    const { authorization, body } = ingress.value;

    let installation: Installation | undefined;
    try {
      installation = options.installation(forgeContext);
    } catch {
      /* Treat a failed lookup like a missing installation. */
    }
    if (installation == null) {
      auditPort?.reportFailure("authentication");
      return failure(authorization ? 503 : 401);
    }

    const authentication = await authenticate(
      options.authenticate,
      authorization,
      installation,
    );
    const { status, reason } = authenticationOutcome(authentication);

    let response: unknown;
    let auditSessionOpened = false;
    try {
      const principal =
        authentication.kind === "authenticated"
          ? authentication.principal
          : undefined;
      const audit = auditPort?.createSession(installation, principal);
      auditSessionOpened = true;
      await audit?.emit("authentication", reason);
      if (authentication.kind !== "authenticated") return failure(status);

      const context = await options.context(
        installation,
        authentication.principal,
      );
      if (context == null) return failure(503);
      response = await web.dispatch(body, context, audit);
    } catch {
      if (!auditSessionOpened) auditPort?.reportFailure("authentication");
      return failure(authentication.kind === "authenticated" ? 503 : status);
    }
    return json(200, response);
  };
}
