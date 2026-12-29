import {
  type CatalogProblemDefinition,
  err,
  isProblemDetailsWithCode,
  ok,
  type Result,
} from "@forge-ahead/errors";
import {
  type AuthorizationOutcome,
  auditEmitter,
  type DispatchAudit,
} from "./audit";
import {
  type BuiltinErrorName,
  type ErrorFailure,
  type ErrorMember,
  errorMember,
  type ReportableErrorName,
  type ResolvedErrors,
  resolveErrors,
} from "./errors";
import type { CallTrace } from "./observation";
import {
  createRemediation,
  type PreHandlerFailure,
  type RemediationOptions,
} from "./remediation";
import { isJsonValue, isPlainObject, isRequestId, ownValue } from "./shapes";

const discoveryMethod = "rpc.discover";

export type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: ErrorMember };

/**
 * A public failure name with optional handler-supplied JSON `data`.
 * The name is a built-in error name or one of the error catalog's application names.
 */
export type ExecutionFailure<ApplicationName extends string = never> =
  ErrorFailure<BuiltinErrorName | ApplicationName>;

export type RpcValidator = (value: unknown) => boolean;
export type RpcHandler<Context> = (
  params: never,
  context: Context,
) => Promise<Result<unknown, unknown>>;

export type DispatcherOptions<Context> = RemediationOptions & {
  handlers: Record<string, RpcHandler<Context>>;
  /** Named app definitions can override built-in titles (not codes) and register failures. */
  errorCatalog?: Record<string, CatalogProblemDefinition>;
  inputValidators: Record<string, RpcValidator>;
  outputValidators: Record<string, RpcValidator>;
  /** Require an acknowledged attempt audit before this Command's handler runs. */
  critical?: (method: string, context: Context) => boolean;
};

type Request = {
  method: string;
  params: Record<string, unknown>;
  id: Exclude<JsonRpcId, null>;
};
type EnvelopeFailure = {
  id: JsonRpcId;
  kind: "parse-error" | "invalid-request";
};

type GuardRejection =
  | { kind: "method-not-found" }
  | { kind: "forbidden"; reason: Exclude<AuthorizationOutcome, "allowed"> };

/** Per-call inputs: the core needs only `emit`; an adapter may add its own and gets them back untouched. */
export type CallInputs = {
  emit: DispatchAudit["emit"];
  trace?: CallTrace;
};

/** Facts an adapter adds to a pre-handler failure; the core forwards them unread. */
type AdapterFailureFields = Pick<PreHandlerFailure, "callPath">;

type Adapter<Context, Inputs extends CallInputs> = {
  failureFields?: (inputs: Inputs) => AdapterFailureFields;
  handlerContext?: (
    method: string,
    context: Context,
    inputs: Inputs,
  ) => Context;
  guard: (
    method: string,
    context: Context,
    inputs: Inputs,
  ) => Promise<GuardRejection | undefined> | undefined;
  discover: (
    method: typeof discoveryMethod,
    params: Request["params"],
    context: Context,
    inputs: Inputs,
  ) => Promise<Result<unknown, ExecutionFailure>> | undefined;
};

const inMemory = {
  guard: () => undefined,
  discover: () => undefined,
};

/** Parse and validate a single JSON-RPC request without producing wire errors. */
function validateEnvelope(request: unknown): Result<Request, EnvelopeFailure> {
  let parsed: unknown = request;
  if (typeof request === "string") {
    try {
      parsed = JSON.parse(request);
    } catch {
      return err({ id: null, kind: "parse-error" });
    }
  }
  const value = isPlainObject(parsed) ? parsed : null;
  const id = isRequestId(value?.["id"]) ? value["id"] : null;
  if (
    !value ||
    Object.keys(value).some(
      (key) => !["jsonrpc", "method", "params", "id"].includes(key),
    ) ||
    value["jsonrpc"] !== "2.0" ||
    typeof value["method"] !== "string" ||
    !value["method"] ||
    id === null ||
    !isPlainObject(value["params"])
  )
    return err({ id, kind: "invalid-request" });
  return ok({ method: value["method"], params: value["params"], id });
}

/** Normalize a coded problem or named failure without copying private members. */
function handlerFailure<ApplicationName extends string>(
  error: unknown,
  errors: ResolvedErrors<ApplicationName>,
  sanitizeData: (data: unknown) => unknown,
): ErrorFailure<ReportableErrorName<ApplicationName>> {
  if (isProblemDetailsWithCode(error)) {
    const registered = errors.nameByCode(error.code);
    const name =
      registered === undefined ? undefined : errors.reportable(registered);
    return { kind: name ?? "command-failed" };
  }
  const explicit = isPlainObject(error) ? error : undefined;
  const reported = explicit ? explicit["name"] : error;
  const kind =
    typeof reported === "string" ? errors.reportable(reported) : undefined;
  if (!kind) return { kind: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { kind };
  const data = sanitizeData(explicit["data"]);
  return isJsonValue(data) ? { kind, data } : { kind: "internal-error" };
}

type Command<Context> = {
  handler: RpcHandler<Context>;
  input: RpcValidator;
  output: RpcValidator;
};

/** Routable Commands: own handler, input validator, and output validator entries. */
export function routableCommands<Context>({
  handlers,
  inputValidators,
  outputValidators,
}: DispatcherOptions<Context>): ReadonlyMap<string, Command<Context>> {
  const commands = new Map<string, Command<Context>>();
  for (const method of Object.getOwnPropertyNames(handlers)) {
    const handler = ownValue(handlers, method);
    const input = ownValue(inputValidators, method);
    const output = ownValue(outputValidators, method);
    if (handler && input && output)
      commands.set(method, { handler, input, output });
  }
  return commands;
}

/** Own admission order and failure projection for every entry. */
export function admissionPipeline<
  Context,
  const Catalog extends Record<string, CatalogProblemDefinition>,
  Inputs extends CallInputs = CallInputs,
>(
  options: DispatcherOptions<Context> & { errorCatalog?: Catalog },
  adapter: Adapter<Context, Inputs> = inMemory,
  commands = routableCommands(options),
) {
  type Failure = ExecutionFailure<Extract<keyof Catalog, string>>;
  type Outcome = Result<unknown, Failure>;
  type Call = { method: string; context: Context } & (
    | { entry: "dispatch"; params: Request["params"] }
    | { entry: "execute" | "invoke"; params: unknown }
  );
  const errors = resolveErrors<Catalog>(options.errorCatalog);
  const remediation = createRemediation(
    options,
    (method) => method !== discoveryMethod,
  );
  const internalError = { kind: "internal-error" } as const;
  /** Advise a rejection before the handler runs, with the adapter's own facts. */
  const preHandlerFailure = (failure: PreHandlerFailure, inputs: Inputs) =>
    remediation.preHandlerFailure({
      ...failure,
      ...adapter.failureFields?.(inputs),
    });

  /** Contain a throw as `internal-error`; callers decide what is audited. */
  async function contained<T>(work: () => Promise<T>): Promise<T | Outcome> {
    try {
      return await work();
    } catch {
      return err(internalError);
    }
  }

  /** Settle discovery or a guard rejection, or return undefined to execute. */
  async function admit(
    call: Call,
    inputs: Inputs,
  ): Promise<Outcome | undefined> {
    const { method, context, entry } = call;
    if (call.entry === "dispatch" && method === discoveryMethod) {
      const discovery = adapter.discover(method, call.params, context, inputs);
      if (discovery) return discovery;
    }
    const rejection = await adapter.guard(method, context, inputs);
    if (!rejection) return undefined;
    return err(
      rejection.kind === "forbidden"
        ? preHandlerFailure({ ...rejection, method, entry }, inputs)
        : rejection,
    );
  }

  async function executeCommand(call: Call, inputs: Inputs): Promise<Outcome> {
    const { method, params, context, entry } = call;
    const command = commands.get(method);
    if (!command) return err({ kind: "method-not-found" });
    const { handler, input, output } = command;
    if (!input(params))
      return err(
        preHandlerFailure({ kind: "invalid-params", method, entry }, inputs),
      );
    // Execution includes constructing the handler context, even if it throws.
    const state = inputs.trace?.state;
    if (state?.kind === "command") state.execution = "entered";
    const handlerContext = adapter.handlerContext
      ? adapter.handlerContext(method, context, inputs)
      : context;
    const result = await handler(params as never, handlerContext);
    if (result.isErr())
      return err(
        handlerFailure(result.error, errors, (data) =>
          remediation.handlerData(method, data),
        ),
      );
    return output(result.value) ? ok(result.value) : err(internalError);
  }

  async function run(
    call: Call | EnvelopeFailure,
    inputs: Inputs,
  ): Promise<Outcome> {
    if ("kind" in call) return err({ kind: call.kind });
    const settled = await contained(() => admit(call, inputs));
    if (settled) return settled;
    if (call.entry === "execute")
      return contained(() => executeCommand(call, inputs));

    // Only admitted, audited calls emit an outcome, even if execution throws.
    const { method, context } = call;
    const outcome = await contained(async () => {
      // A critical Command runs only after its attempt is acknowledged.
      if (
        options.critical?.(method, context) &&
        !(await inputs.emit("attempt", "started", method))
      )
        return err(internalError);
      return executeCommand(call, inputs);
    });
    await inputs.emit(
      "outcome",
      outcome.isOk() ? "succeeded" : "failed",
      method,
    );
    return outcome;
  }

  return {
    async dispatch(
      request: unknown,
      context: Context,
      inputs: Inputs,
    ): Promise<JsonRpcResponse> {
      const envelope = validateEnvelope(request);
      const call = envelope.isErr()
        ? envelope.error
        : { ...envelope.value, context, entry: "dispatch" as const };
      const outcome = await run(call, inputs);
      if (inputs.trace && outcome.isErr())
        inputs.trace.failure = outcome.error.kind;
      return outcome.isOk()
        ? { jsonrpc: "2.0", id: call.id, result: outcome.value ?? null }
        : {
            jsonrpc: "2.0",
            id: call.id,
            error: errorMember(errors, outcome.error),
          };
    },
    async invoke(
      method: string,
      params: unknown,
      context: Context,
      inputs: Inputs,
    ) {
      const outcome = await run(
        { method, params, context, entry: "invoke" },
        inputs,
      );
      return outcome.isOk()
        ? ok(outcome.value)
        : err({
            kind: outcome.error.kind,
            ...errorMember(errors, outcome.error),
          });
    },
    execute: (
      method: string,
      params: unknown,
      context: Context,
      inputs: Inputs,
    ) => run({ method, params, context, entry: "execute" }, inputs),
  };
}

/** In-memory single-call JSON-RPC 2.0 subset. Context is supplied by the caller, never the request. */
export function createDispatcher<Context>(
  options: DispatcherOptions<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<JsonRpcResponse> {
  const { dispatch } = admissionPipeline(options);
  return (request, context, audit) =>
    dispatch(request, context, { emit: auditEmitter(audit) });
}

/** Execute one catalog command without JSON-RPC framing; failure names are typed by the catalog's keys. */
export function createExecutor<
  Context,
  Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(
  options: DispatcherOptions<Context> & { errorCatalog?: Catalog },
): (
  method: string,
  params: unknown,
  context: Context,
) => Promise<
  Result<unknown, ExecutionFailure<Extract<keyof Catalog, string>>>
> {
  const { execute } = admissionPipeline<Context, Catalog>(options);
  return (method, params, context) =>
    execute(method, params, context, { emit: auditEmitter() });
}
