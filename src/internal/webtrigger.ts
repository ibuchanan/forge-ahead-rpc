import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import { admissionRequirements } from "./admission-requirements";
import {
  type AuditEvent,
  type AuditPort,
  type DispatchAudit,
  openAuditPort,
} from "./audit";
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

type AuthenticationReason = Extract<
  AuditEvent,
  { type: "com.forge-ahead.rpc.authentication" }
>["data"]["reason"];

type AuthenticationAudit = {
  session: DispatchAudit | undefined;
  reason: AuthenticationReason;
};
type AuditTreatment = "none" | "reportFailure" | AuthenticationAudit;
type StageOutcome =
  | { kind: "continue"; audit?: AuthenticationAudit }
  | { kind: "rejected"; audit: AuditTreatment; response: WebtriggerResponse }
  | { kind: "complete"; response: WebtriggerResponse };

const proceed = { kind: "continue" } as const;
const reject = (
  status: number,
  audit: AuditTreatment = "none",
): StageOutcome => ({
  kind: "rejected",
  audit,
  response: json(status, { error: "Request rejected" }),
});

const authenticationOutcomes = {
  authenticated: { status: 200, reason: "authenticated" },
  unauthorized: { status: 401, reason: "invalid-credentials" },
  forbidden: { status: 403, reason: "not-admin" },
  unavailable: { status: 503, reason: "unavailable" },
} satisfies Record<
  AuthenticationResult<unknown>["kind"],
  { status: number; reason: AuthenticationReason }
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
    // A stage only reads values established by earlier, successful stages.
    let ingress!: { authorization: string | undefined; body: string };
    let installation!: Installation;
    let authentication!: AuthenticationResult<Principal>;
    let caller!: Extract<
      AuthenticationResult<Principal>,
      { kind: "authenticated" }
    >;
    let audit: DispatchAudit | undefined;
    let context!: Context;

    const stages: (() => StageOutcome | Promise<StageOutcome>)[] = [
      function environment() {
        switch (environmentGate?.()) {
          case "unreadable":
            return reject(403, "reportFailure");
          case "refused":
            return reject(403);
          default:
            return proceed;
        }
      },
      function invocationContext() {
        return forgeContext === undefined ? reject(503) : proceed;
      },
      function httpIngress() {
        const result = validateWebtriggerRequest(request);
        if (result.isErr()) return reject(result.error);
        ingress = result.value;
        return proceed;
      },
      function trustedInstallation() {
        const found =
          forgeContext == null
            ? undefined
            : fromThrowable(() =>
                options.installation(forgeContext),
              )().unwrapOr(undefined);
        if (found == null)
          return reject(ingress.authorization ? 503 : 401, "reportFailure");
        installation = found;
        return proceed;
      },
      async function authenticateCaller() {
        authentication = await authenticate(
          options.authenticate,
          ingress.authorization,
          installation,
        );
        return proceed;
      },
      function auditSession() {
        const { status, reason } = authenticationOutcomes[authentication.kind];
        const principal =
          authentication.kind === "authenticated"
            ? authentication.principal
            : undefined;
        const session = fromThrowable(() =>
          auditPort?.createSession(installation, principal),
        )();
        if (session.isErr())
          return reject(
            authentication.kind === "authenticated" ? 503 : status,
            "reportFailure",
          );
        audit = session.value;
        const treatment = { session: audit, reason };
        if (authentication.kind !== "authenticated")
          return reject(status, treatment);
        caller = authentication;
        return { kind: "continue", audit: treatment } as const;
      },
      async function handlerContext() {
        const result = await fromAsyncThrowable(async () =>
          options.context(installation, caller.principal),
        )();
        if (result.isErr() || result.value == null) return reject(503);
        context = result.value;
        return proceed;
      },
      async function dispatch() {
        const result = await fromAsyncThrowable(async () =>
          web.dispatch(
            ingress.body,
            context,
            audit,
            caller.reader ? { reader: caller.reader } : undefined,
          ),
        )();
        if (result.isErr() || result.value === undefined) return reject(503);
        return { kind: "complete", response: json(200, result.value) } as const;
      },
    ];

    for (const stage of stages) {
      const decision = stage();
      const outcome = decision instanceof Promise ? await decision : decision;
      if (outcome.kind !== "complete") {
        const treatment = outcome.audit;
        if (treatment === "reportFailure")
          auditPort?.reportFailure("authentication");
        else if (treatment && treatment !== "none")
          await treatment.session?.emit("authentication", treatment.reason);
      }
      if (outcome.kind !== "continue") return outcome.response;
    }
    throw new Error("Webtrigger admission did not reach dispatch");
  };
}
