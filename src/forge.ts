import { type AuditPort, openAuditPort } from "./internal/audit";
import { createCallPipeline } from "./internal/call-pipeline";
import { configInvalid } from "./internal/configuration-error";
import type { JsonRpcResponse } from "./internal/dispatch";
import { type ErrorMember, resolveErrors } from "./internal/errors";
import {
  type ObservationGate,
  type ObservationOptions,
  openObservation,
} from "./internal/observation";
import { reviewedCatalog } from "./internal/reviewed-catalog";
import { isPlainRecord, ownValue } from "./internal/shapes";
import type { UserReader } from "./internal/user-reader";
import { type WebOptions, webDispatcher } from "./internal/web";

export {
  type JiraSiteInstallation,
  jiraSiteInstallation,
} from "./internal/jira/site-installation";

type NonWebPath = "resolver" | "action";
type ForgeOptions<
  Context,
  Installation,
  Path extends NonWebPath,
> = WebOptions<Context> & {
  installation: (context: unknown) => Installation | undefined;
  context: (
    installation: Installation,
    principal: { accountId: string },
    callPath: Path,
  ) => Context;
  /** Bind a Jira client to the current Forge caller and invocation site. */
  asUser: () => {
    requestJira(path: string, init: RequestInit): Promise<Response>;
  };
  wrap?: (reader: UserReader) => UserReader;
  audit?: AuditPort<Installation, { accountId: string }>;
  observe?: ObservationOptions;
};

export type ForgeResolverOptions<Context, Installation> = ForgeOptions<
  Context,
  Installation,
  "resolver"
>;

export type ForgeActionOptions<Context, Installation> = ForgeOptions<
  Context,
  Installation,
  "action"
> & {
  /** Present the JSON-RPC response, falling back to default presentation on failure. */
  present?: (response: JsonRpcResponse) => unknown;
};

export type ForgeResolverResponse =
  { result: unknown } | { error: ErrorMember };

type Resolver = {
  define(
    key: string,
    handler: (request: {
      payload: unknown;
      context: unknown;
    }) => Promise<ForgeResolverResponse>,
  ): unknown;
};

const errors = resolveErrors();
const identityUnavailableCode = -32002;
const envelope = { jsonrpc: "2.0", id: 1 } as const;

async function verifyIdentity(
  asUser: ForgeOptions<unknown, unknown, NonWebPath>["asUser"],
  wrap: ForgeOptions<unknown, unknown, NonWebPath>["wrap"],
  accountId: string,
) {
  try {
    const client = asUser();
    const read: UserReader = async (path, signal) => {
      if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
        throw new TypeError("Expected a single-slash relative product path");
      const response = await client.requestJira(path, {
        method: "GET",
        redirect: "error",
        headers: { Accept: "application/json" },
        ...(signal && { signal }),
      });
      if (response.redirected) throw new Error("Unexpected redirect");
      const body: unknown = await response.json().catch(() => undefined);
      return { status: response.status, body };
    };
    const reader = wrap ? wrap(read) : read;
    const { status, body } = await reader("/rest/api/3/myself");
    if (status === 401 || status === 403) return { kind: "forbidden" } as const;
    if (status !== 200) return { kind: "identity-unavailable" } as const;
    if (
      !isPlainRecord(body) ||
      ownValue(body, "accountId") !== accountId ||
      ownValue(body, "accountType") !== "atlassian" ||
      ownValue(body, "active") !== true
    )
      return { kind: "forbidden" } as const;
    return { kind: "verified", reader } as const;
  } catch {
    return { kind: "identity-unavailable" } as const;
  }
}

function openForgeCalls<Context, Installation, Path extends NonWebPath>(
  callPath: Path,
  options: ForgeOptions<Context, Installation, Path>,
  actionMethod?: string,
) {
  if (
    typeof options?.installation !== "function" ||
    typeof options.context !== "function" ||
    typeof options.asUser !== "function" ||
    (options.wrap !== undefined && typeof options.wrap !== "function")
  )
    throw configInvalid(`invalid Forge ${callPath} capabilities`);
  const view = reviewedCatalog(options.catalog, options);
  if (
    resolveErrors(options.errorCatalog).nameByCode(identityUnavailableCode) !==
    undefined
  )
    throw configInvalid(
      "error code -32002 is reserved for identity verification",
    );
  const dispatcher = webDispatcher(options, view);
  const methods = Object.keys(options.webPolicy).filter((method) =>
    options.webPolicy[method]?.callPath.includes(callPath),
  );
  if (
    callPath === "action" &&
    !methods.some((method) => method === actionMethod)
  )
    throw configInvalid("Command is not reviewed for the action call path");
  const activeMethods = actionMethod === undefined ? methods : [actionMethod];
  const auditPort = options.audit && openAuditPort(options.audit);
  if ((activeMethods.some(view.critical) || options.critical) && !auditPort)
    throw configInvalid(
      `critical ${callPath} methods require an audit publisher`,
    );
  const start = createCallPipeline({
    context: options.context,
    dispatch: dispatcher.dispatch,
    auditPort,
    observe: openObservation(
      options.observe,
      Object.keys(options.errorCatalog ?? {}),
    ),
  });

  async function invoke(
    method: string,
    payload: unknown,
    context: unknown,
  ): Promise<JsonRpcResponse> {
    const call = start(callPath);
    const finish = (response: JsonRpcResponse): JsonRpcResponse => {
      call.finish(undefined, response);
      return response;
    };
    const reject = (
      kind:
        | "forbidden"
        | "identity-unavailable"
        | "internal-error"
        | "invalid-params",
      gate?: ObservationGate,
    ) => {
      call.trace.failure = kind;
      if (gate) call.trace.gate = gate;
      return finish({
        ...envelope,
        error:
          kind === "identity-unavailable"
            ? {
                code: identityUnavailableCode,
                message: "Identity verification unavailable",
                data: {
                  remediation: {
                    action: "retry_later",
                    message: "Retry later.",
                  },
                },
              }
            : errors.member(kind),
      });
    };
    let installation: Installation | undefined;
    try {
      installation = options.installation(context);
    } catch {
      return reject("forbidden", "installation");
    }
    if (installation == null) return reject("forbidden", "installation");
    const accountContext =
      callPath === "action" && isPlainRecord(context)
        ? ownValue(context, "principal")
        : context;
    const accountId = isPlainRecord(accountContext)
      ? ownValue(accountContext, "accountId")
      : undefined;
    if (typeof accountId !== "string" || !accountId)
      return reject("forbidden", "identity");
    const identity = await verifyIdentity(
      options.asUser,
      options.wrap,
      accountId,
    );
    if (identity.kind !== "verified") return reject(identity.kind, "identity");
    if (!isPlainRecord(payload)) return reject("invalid-params", "input");
    const params =
      callPath === "action"
        ? Object.fromEntries(
            Object.keys(payload)
              .filter((key) => key !== "context")
              .map((key) => [key, payload[key]]),
          )
        : payload;
    const dispatched = await call.dispatch(
      { ...envelope, method, params },
      installation,
      { accountId },
      identity.reader,
    );
    if (dispatched.kind !== "dispatched") {
      if (dispatched.kind === "audit-unavailable")
        auditPort?.reportFailure("authentication");
      return reject("internal-error");
    }
    return finish(dispatched.response);
  }

  return { methods, invoke };
}

/** Register only the Commands reviewed for the resolver call path. */
export function defineResolvers<Context, Installation>(
  resolver: Resolver,
  options: ForgeResolverOptions<Context, Installation>,
): void {
  if (typeof resolver?.define !== "function")
    throw configInvalid("invalid Forge resolver capabilities");
  const { methods, invoke } = openForgeCalls("resolver", options);
  for (const method of methods) {
    resolver.define(method, async ({ payload, context }) => {
      const response = await invoke(method, payload, context);
      return "error" in response
        ? { error: response.error }
        : { result: response.result };
    });
  }
}

/** Bind a Forge action function to one reviewed Command. */
export function createAction<Context, Installation>(
  method: string,
  options: ForgeActionOptions<Context, Installation>,
): (payload: unknown, context: unknown) => Promise<unknown> {
  const present = options?.present;
  if (present !== undefined && typeof present !== "function")
    throw configInvalid("invalid Forge action presenter");
  const { invoke } = openForgeCalls("action", options, method);
  return async (payload, context) => {
    const response = await invoke(method, payload, context);
    // Capture the default before app code can alter the response envelope.
    const result = "result" in response ? response.result : undefined;
    const { message, code } = "error" in response ? response.error : {};
    if (present) {
      try {
        return await present(response);
      } catch {
        // Presentation must not mask the Command's outcome.
      }
    }
    if (code === undefined) return result;
    const advice = code === identityUnavailableCode ? ". Retry later." : "";
    throw new Error(`${message} (${code})${advice}`);
  };
}
