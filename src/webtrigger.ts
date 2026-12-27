import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import {
  type AuditPort,
  type AuditReason,
  openAuditPort,
} from "./internal/audit";
import { RpcConfigurationError } from "./internal/configuration-error";
import { isJiraBasicAuthenticator } from "./internal/jira-basic-authenticator";
import { reviewedCatalog } from "./internal/reviewed-catalog";
import type { UserReader } from "./internal/user-reader";
import { type WebOptions, webDispatcher } from "./internal/web";
import { validateWebtriggerRequest } from "./internal/webtrigger-request";
import type {
  WebtriggerRequest,
  WebtriggerResponse,
} from "./internal/webtrigger-types";

export {
  type JiraBasicAuthenticationResult,
  type JiraBasicAuthenticatorOptions,
  jiraBasicAuthenticator,
} from "./internal/jira-basic-authenticator";
export {
  type JiraSiteInstallation,
  jiraSiteInstallation,
} from "./internal/jira-site-installation";
export type { UserReader, WebtriggerRequest, WebtriggerResponse };

/** The result of verifying credentials for a webtrigger installation. */
export type AuthenticationResult<Principal> =
  | { kind: "authenticated"; principal: Principal; reader?: UserReader }
  | { kind: "unauthorized" | "forbidden" | "unavailable" };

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
    environment?: {
      allow?: readonly ("DEVELOPMENT" | "STAGING")[];
      read: () => string;
    };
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
  if (isJiraBasicAuthenticator(options.authenticate)) {
    if (!environment)
      throw new RpcConfigurationError(
        "config-invalid",
        "Jira Basic authentication requires an environment gate",
      );
    if (view.hasUnprotectedCommands)
      throw new RpcConfigurationError(
        "config-invalid",
        "Jira Basic authentication requires an authority on every web Command",
      );
  }
  const allow =
    environment?.allow === undefined ? ["DEVELOPMENT"] : environment.allow;
  if (!Array.isArray(allow))
    throw new RpcConfigurationError(
      "config-invalid",
      "invalid environment allowlist",
    );
  const allowedEnvironments = new Set<string>(allow);
  if (
    allow.length === 0 ||
    allowedEnvironments.size !== allow.length ||
    [...allowedEnvironments].some(
      (name) => name !== "DEVELOPMENT" && name !== "STAGING",
    )
  )
    throw new RpcConfigurationError(
      "config-invalid",
      "invalid environment allowlist",
    );

  return async (
    request: WebtriggerRequest,
    forgeContext?: ForgeContext,
  ): Promise<WebtriggerResponse> => {
    if (environment) {
      const current = fromThrowable(() => environment.read())().unwrapOr(
        undefined,
      );
      if (typeof current !== "string") {
        auditPort?.reportFailure("authentication");
        return failure(403);
      }
      if (!allowedEnvironments.has(current)) return failure(403);
    }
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
