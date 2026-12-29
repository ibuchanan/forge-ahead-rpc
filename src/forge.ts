import type { AuditPort } from "./internal/audit";
import { createCallPipeline } from "./internal/call-pipeline";
import { configInvalid } from "./internal/configuration-error";
import type { JsonRpcResponse } from "./internal/dispatch";
import { type ErrorMember, resolveErrors } from "./internal/errors";
import type {
  ObservationGate,
  ObservationOptions,
} from "./internal/observation";
import { reviewedCatalog } from "./internal/reviewed-catalog";
import { isPlainRecord, ownValue } from "./internal/shapes";
import { productReader, type UserReader } from "./internal/user-reader";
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
  ) => Context | null | undefined | Promise<Context | null | undefined>;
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
/** The Forge-reserved failure when the caller's identity cannot be verified. */
const identityUnavailable = {
  code: -32002,
  message: "Identity verification unavailable",
  advice: "Retry later.",
} as const;
const envelope = { jsonrpc: "2.0", id: 1 } as const;

async function verifyIdentity(
  asUser: ForgeOptions<unknown, unknown, NonWebPath>["asUser"],
  wrap: ForgeOptions<unknown, unknown, NonWebPath>["wrap"],
  accountId: string,
) {
  try {
    const client = asUser();
    const read = productReader((path, init) => client.requestJira(path, init));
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

/** What one Forge entry point changes about the shared call flow. */
type ForgeBinding<Path extends NonWebPath> = {
  callPath: Path;
  /** Narrow the Commands reviewed for this path to the ones served here. */
  serves: (reviewed: readonly string[]) => readonly string[];
  /** The Forge context value that carries the caller's `accountId`. */
  accountOf: (context: unknown) => unknown;
  /** The JSON-RPC params for a plain-record payload. */
  paramsOf: (payload: Record<string, unknown>) => Record<string, unknown>;
};

type Rejection =
  "forbidden" | "identity-unavailable" | "internal-error" | "invalid-params";

const rejectionError = (kind: Rejection): ErrorMember =>
  kind === "identity-unavailable"
    ? {
        code: identityUnavailable.code,
        message: identityUnavailable.message,
        data: {
          remediation: {
            action: "retry_later",
            message: identityUnavailable.advice,
          },
        },
      }
    : errors.member(kind);

function openForgeCalls<Context, Installation, Path extends NonWebPath>(
  binding: ForgeBinding<Path>,
  options: ForgeOptions<Context, Installation, Path>,
) {
  const { callPath } = binding;
  if (
    typeof options?.installation !== "function" ||
    typeof options.context !== "function" ||
    typeof options.asUser !== "function" ||
    (options.wrap !== undefined && typeof options.wrap !== "function")
  )
    throw configInvalid(`invalid Forge ${callPath} capabilities`);
  const view = reviewedCatalog(options.catalog, options);
  if (
    resolveErrors(options.errorCatalog).nameByCode(identityUnavailable.code) !==
    undefined
  )
    throw configInvalid(
      `error code ${identityUnavailable.code} is reserved for identity verification`,
    );
  const dispatcher = webDispatcher(options, view);
  const reviewedPath = view.on(callPath);
  const methods = binding.serves(reviewedPath.methods);
  const start = createCallPipeline(callPath, options, {
    dispatch: dispatcher.dispatch,
    methods,
    critical: reviewedPath.critical,
  });

  async function invoke(
    method: string,
    payload: unknown,
    context: unknown,
  ): Promise<JsonRpcResponse> {
    const call = start();
    const finish = (response: JsonRpcResponse): JsonRpcResponse => {
      call.finish(undefined, response);
      return response;
    };
    const reject = (kind: Rejection, gate?: ObservationGate) => {
      call.trace.failure = kind;
      if (gate) call.trace.gate = gate;
      return finish({ ...envelope, error: rejectionError(kind) });
    };
    let installation: Installation | undefined;
    try {
      installation = options.installation(context);
    } catch {
      return reject("forbidden", "installation");
    }
    if (installation == null) return reject("forbidden", "installation");
    const accountContext = binding.accountOf(context);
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
    const dispatched = await call.dispatch(
      { ...envelope, method, params: binding.paramsOf(payload) },
      installation,
      { accountId },
      identity.reader,
    );
    if (dispatched.kind !== "dispatched") return reject("internal-error");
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
  const { methods, invoke } = openForgeCalls(
    {
      callPath: "resolver",
      serves: (reviewed) => reviewed,
      accountOf: (context) => context,
      paramsOf: (payload) => payload,
    },
    options,
  );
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
  const { invoke } = openForgeCalls(
    {
      callPath: "action",
      serves: (reviewed) => {
        if (!reviewed.includes(method))
          throw configInvalid(
            "Command is not reviewed for the action call path",
          );
        return [method];
      },
      // Forge puts the caller under `context.principal` for actions.
      accountOf: (context) =>
        isPlainRecord(context) ? ownValue(context, "principal") : context,
      // Forge adds `context` to action payloads; it is never caller input.
      paramsOf: ({ context: _added, ...params }) => params,
    },
    options,
  );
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
    const advice =
      code === identityUnavailable.code
        ? `. ${identityUnavailable.advice}`
        : "";
    throw new Error(`${message} (${code})${advice}`);
  };
}
