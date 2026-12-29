import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import {
  type AuthorizationOutcome,
  auditEmitter,
  type DispatchAudit,
} from "./audit";
import { type Authority, resolveAuthorities } from "./authority";
import {
  byCallPath,
  type CallPath,
  type ExecutionMode,
  type ReviewedPolicyTable,
} from "./catalog";
import { configInvalid } from "./configuration-error";
import {
  admissionPipeline,
  type CallInputs,
  type DispatcherOptions,
  type ExecutionFailure,
  type JsonRpcResponse,
  type RpcHandler,
  routableCommands,
} from "./dispatch";
import type { ErrorMember } from "./errors";
import type { CallTrace } from "./observation";
import type { OpenRpcDocument } from "./openrpc";
import { type ReviewedCatalog, reviewedCatalog } from "./reviewed-catalog";
import type { UserReader } from "./user-reader";

export type UserHandlerContext<Context> = Context & {
  readonly user: { readonly request: UserReader };
};

/** Options shared by every reviewed call path. */
export type ReviewedOptions<Context> = Omit<
  DispatcherOptions<Context>,
  "critical" | "handlers"
> & {
  /** Use the generated ReviewedHandlerMap to match each handler to its reviewed mode. */
  handlers: Record<string, RpcHandler<UserHandlerContext<Context>>>;
  /**
   * Trusted installation policy that makes more Commands critical, never fewer.
   * Only an explicit `true` strengthens; a throw fails the call closed.
   */
  critical?: (method: string, context: Context) => boolean;
  /** Optional generated policy snapshot; when supplied, it must match the catalog. */
  reviewedPolicy?: ReviewedPolicyTable;
  catalog: OpenRpcDocument;
  /** Trusted installation selection; absence exposes no application method. */
  selection?: (context: Context) => Record<string, ExecutionMode>;
  /** App-owned authorization (not authentication); defaults to deny. */
  authorize?: (
    method: string,
    mode: ExecutionMode,
    context: Context,
  ) => boolean | Promise<boolean>;
  /** Optionally restrict asUser further; a callable reader is always required. */
  canActAsUser?: (context: Context) => boolean | Promise<boolean>;
  /** App-owned checks named by reviewed Commands. */
  authorities?: Readonly<Record<string, Authority<Context>>>;
};

/** Options for `rpc.discover`, which only the web call path publishes. */
export type DiscoveryOptions = {
  /** Authorize and audit `rpc.discover` as `authorize("rpc.discover", "asApp", context)`; defaults to open discovery. */
  authorizeDiscovery?: boolean;
};

/** Select a reviewed call path and bind the reader separately from trusted context. */
type ReviewedCallOptions = { reader?: UserReader; callPath?: CallPath };
/** Inputs inside reviewed dispatch, where the call path is always resolved. */
type ReviewedInputs = CallInputs &
  ReviewedCallOptions & { callPath: CallPath; trace?: CallTrace };

type ErrorCatalog = Record<string, CatalogProblemDefinition>;

/** A reviewed invocation failure, with a registered name and wire details. */
export type ReviewedInvokeFailure<ApplicationName extends string = never> =
  ErrorMember & { kind: ExecutionFailure<ApplicationName>["kind"] };

type Calls<Context, Inputs, ApplicationName extends string> = {
  dispatch(
    request: unknown,
    context: Context,
    audit?: DispatchAudit,
    inputs?: Inputs,
  ): Promise<JsonRpcResponse>;
  invoke(
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
    inputs?: Inputs,
  ): Promise<Result<unknown, ReviewedInvokeFailure<ApplicationName>>>;
};

/** A reviewed dispatcher for calls with trusted context. */
export type ReviewedDispatcher<
  Context,
  ApplicationName extends string = string,
> = Calls<Context, ReviewedCallOptions, ApplicationName> & {
  /** The maximum web discovery view. */
  publicDocument: OpenRpcDocument;
};

/** The adapter-facing dispatcher, which also accepts a per-call observation trace. */
export type AdapterDispatcher<Context> = Calls<
  Context,
  ReviewedCallOptions & { trace?: CallTrace },
  string
> & {
  /** Build the maximum web discovery view; only the public dispatcher needs it. */
  publicDocument(): OpenRpcDocument;
};

/** Create a reviewed in-memory dispatcher, with web discovery, for trusted callers. */
export function createReviewedDispatcher<
  Context,
  const Catalog extends ErrorCatalog = ErrorCatalog,
>(
  options: ReviewedOptions<Context> &
    DiscoveryOptions & { errorCatalog: Catalog },
): ReviewedDispatcher<Context, Extract<keyof Catalog, string>>;
export function createReviewedDispatcher<Context>(
  options: ReviewedOptions<Context> &
    DiscoveryOptions & { errorCatalog?: never },
): ReviewedDispatcher<Context, never>;
export function createReviewedDispatcher<Context>(
  options: ReviewedOptions<Context> & DiscoveryOptions,
): ReviewedDispatcher<Context>;
export function createReviewedDispatcher<Context>(
  options: ReviewedOptions<Context> & DiscoveryOptions,
): ReviewedDispatcher<Context> {
  const reviewed = reviewedDispatcher(
    options,
    reviewedCatalog(options.catalog, options),
  );
  // Observation stays adapter-internal.
  const only = (inputs?: ReviewedCallOptions): ReviewedCallOptions => ({
    ...(inputs?.reader && { reader: inputs.reader }),
    ...(inputs?.callPath !== undefined && { callPath: inputs.callPath }),
  });
  return {
    publicDocument: reviewed.publicDocument(),
    dispatch: (request, context, audit, inputs) =>
      reviewed.dispatch(request, context, audit, only(inputs)),
    invoke: (method, params, context, audit, inputs) =>
      reviewed.invoke(method, params, context, audit, only(inputs)),
  };
}

/** Build the reviewed dispatcher that the transports admit calls into. */
export function reviewedDispatcher<Context>(
  options: ReviewedOptions<Context> & DiscoveryOptions,
  view: ReviewedCatalog,
): AdapterDispatcher<Context> {
  if (options.critical !== undefined && typeof options.critical !== "function")
    throw configInvalid("invalid critical callback");
  const strengthen = options.critical;
  const evaluateAuthorities = resolveAuthorities(
    view.requiredAuthorities,
    options.authorities,
  );
  const selection = (context: Context) => options.selection?.(context) ?? {};
  async function selectForCall<T>(
    method: string,
    { emit, trace }: CallInputs,
    select: () => T,
  ): Promise<T> {
    try {
      return select();
    } catch (error) {
      if (trace) trace.gate = "binding";
      await emit("authorization", "unavailable", method);
      throw error;
    }
  }
  const authorize = async (
    method: string,
    mode: ExecutionMode,
    context: Context,
    required: readonly string[],
    { emit, reader }: ReviewedInputs,
  ): Promise<AuthorizationOutcome> => {
    let reason: AuthorizationOutcome;
    try {
      const authorized =
        (await options.authorize?.(method, mode, context)) === true &&
        (mode !== "asUser" ||
          ((options.canActAsUser === undefined ||
            (await options.canActAsUser(context)) === true) &&
            typeof reader === "function"));
      reason = authorized
        ? await evaluateAuthorities(required, { method, context, reader })
        : "denied";
    } catch {
      reason = "unavailable";
    }
    await emit("authorization", reason, method);
    return reason;
  };
  // The reviewed mode selects the handler context at runtime. The generated
  // ReviewedHandlerMap checks the corresponding per-method types for consumers.
  const dispatchOptions = options as DispatcherOptions<Context>;
  const commands = routableCommands(dispatchOptions);
  const served = byCallPath((path) =>
    view.on(path).serve((name) => commands.has(name)),
  );
  // Callers can edit returned documents without changing the reviewed catalog.
  const discoverySnapshot = (selected?: Record<string, ExecutionMode>) =>
    structuredClone(served.web.publish(selected));
  const { remediationActions: _artifact, ...runtimeOptions } = dispatchOptions;
  const { dispatch, invoke } = admissionPipeline(
    {
      ...runtimeOptions,
      critical: (method, context) =>
        view.critical(method) || strengthen?.(method, context) === true,
      remediationDescriptions: view.remediationDescriptions,
    },
    {
      failureFields: ({ callPath }: ReviewedInputs) => ({ callPath }),
      handlerContext(method, context, { reader }: ReviewedInputs) {
        return view.execution(method) === "asUser"
          ? { ...context, user: { request: reader } }
          : context;
      },
      async guard(method, context, inputs: ReviewedInputs) {
        const path = served[inputs.callPath];
        // A method off this path is unknown without consulting the selection.
        const policy = path.has(method)
          ? await selectForCall(method, inputs, () =>
              path.select(selection(context)).get(method),
            )
          : undefined;
        if (!policy) {
          await inputs.emit("authorization", "unknown");
          return { kind: "method-not-found" };
        }
        if (inputs.trace)
          inputs.trace.state = {
            kind: "command",
            method,
            mode: policy.execution,
            execution: "not-entered",
          };
        const reason = await authorize(
          method,
          policy.execution,
          context,
          policy.authority ?? [],
          inputs,
        );
        return reason === "allowed" ? undefined : { kind: "forbidden", reason };
      },
      async discover(method, params, context, inputs: ReviewedInputs) {
        if (inputs.trace) inputs.trace.state = { kind: "discovery", method };
        const hasParams = Object.keys(params).length !== 0;
        let document: OpenRpcDocument | undefined;
        if (options.authorizeDiscovery === true) {
          // Select before authorization, but still authorize before rejecting params.
          if (!hasParams)
            document = await selectForCall(method, inputs, () =>
              discoverySnapshot(selection(context)),
            );
          // Discovery makes no product call as the user, so it is authorized asApp.
          if (
            (await authorize(method, "asApp", context, [], inputs)) !==
            "allowed"
          )
            return err({ kind: "forbidden" });
        }
        if (hasParams) return err({ kind: "invalid-params" });
        return ok(document ?? discoverySnapshot(selection(context)));
      },
    },
    commands,
  );
  // A call that names no path arrives on the web path.
  const callInputs = (
    audit: DispatchAudit | undefined,
    inputs: (ReviewedCallOptions & { trace?: CallTrace }) | undefined,
  ): ReviewedInputs => ({
    ...inputs,
    callPath: inputs?.callPath ?? "web",
    emit: auditEmitter(audit),
  });
  return {
    publicDocument: () => discoverySnapshot(),
    dispatch: (request, context, audit, inputs) =>
      dispatch(request, context, callInputs(audit, inputs)),
    invoke: (method, params, context, audit, inputs) =>
      invoke(method, params, context, callInputs(audit, inputs)),
  };
}
