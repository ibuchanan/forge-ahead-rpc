import {
  type CatalogProblemDefinition,
  err,
  isProblemDetailsWithCode,
  ok,
  type Result,
} from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import {
  type BuiltinErrorName,
  type ErrorFailure,
  type ErrorMember,
  errorMember,
  type ReportableErrorName,
  type ResolvedErrors,
  resolveErrors,
} from "./errors";
import {
  createRemediation,
  type PreHandlerFailure,
  type RemediationOptions,
} from "./remediation";
import { isJsonValue, isPlainObject, isRequestId, ownValue } from "./shapes";
import type { UserReader } from "./user-reader";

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
  critical?: (method: string) => boolean;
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
  | { kind: "forbidden"; reason: "denied" | "unavailable" };

export type CallInputs = {
  emit: DispatchAudit["emit"];
  reader?: UserReader;
};

type Adapter<Context> = {
  guard: (
    method: string,
    context: Context,
    inputs: CallInputs,
  ) => Promise<GuardRejection | undefined> | undefined;
  discover: (
    method: string,
    params: Request["params"],
    context: Context,
    inputs: CallInputs,
  ) => Promise<Result<unknown, ExecutionFailure>> | undefined;
};

const inMemory: Adapter<unknown> = {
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
  return explicit && Object.hasOwn(explicit, "data")
    ? { kind, data: explicit["data"] }
    : { kind };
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
>(
  options: DispatcherOptions<Context> & { errorCatalog?: Catalog },
  adapter: Adapter<Context> = inMemory,
  commands = routableCommands(options),
) {
  type Failure = ExecutionFailure<Extract<keyof Catalog, string>>;
  type RawFailure =
    | Failure
    | { rejected: PreHandlerFailure }
    | { reported: Failure; method: string };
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

  function projectFailure(failure: RawFailure): Outcome {
    if ("rejected" in failure)
      return err(remediation.preHandlerFailure(failure.rejected));
    if ("reported" in failure) {
      const { reported, method } = failure;
      if (!Object.hasOwn(reported, "data")) return err(reported);
      const data = remediation.handlerData(method, reported.data);
      return err(
        isJsonValue(data)
          ? { kind: reported.kind, data }
          : { kind: "internal-error" },
      );
    }
    return err(failure);
  }

  function project(result: Result<unknown, RawFailure>): Outcome {
    return result.isErr() ? projectFailure(result.error) : ok(result.value);
  }

  async function executeCommand(
    call: Call,
  ): Promise<Result<unknown, RawFailure>> {
    const { method, params, context, entry } = call;
    const command = commands.get(method);
    if (!command) return err({ kind: "method-not-found" });
    const { handler, input, output } = command;
    if (!input(params))
      return err({ rejected: { kind: "invalid-params", method, entry } });
    const result = await handler(params as never, context);
    if (result.isErr())
      return err({ reported: handlerFailure(result.error, errors), method });
    return output(result.value)
      ? ok(result.value)
      : err({ kind: "internal-error" });
  }

  async function run(
    call: Call | EnvelopeFailure,
    inputs: CallInputs,
  ): Promise<Outcome> {
    if ("kind" in call) return projectFailure({ kind: call.kind });
    const { method, context, entry } = call;
    let auditOutcome = false;
    let outcome: Outcome;
    try {
      if (entry === "dispatch" && method === discoveryMethod) {
        const discovery = adapter.discover(
          method,
          call.params,
          context,
          inputs,
        );
        if (discovery) return project(await discovery);
      }
      const guard = adapter.guard(method, context, inputs);
      const rejection = guard && (await guard);
      if (rejection)
        return projectFailure(
          rejection.kind === "forbidden"
            ? { rejected: { ...rejection, method, entry } }
            : rejection,
        );
      // Only admitted, audited calls emit an outcome, even if execution throws.
      auditOutcome = entry !== "execute";
      outcome =
        auditOutcome &&
        options.critical?.(method) &&
        !(await inputs.emit("attempt", "started", method))
          ? projectFailure({ kind: "internal-error" })
          : project(await executeCommand(call));
    } catch {
      outcome = projectFailure({ kind: "internal-error" });
    }
    if (auditOutcome)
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
      inputs: CallInputs,
    ): Promise<JsonRpcResponse> {
      const envelope = validateEnvelope(request);
      const call = envelope.isErr()
        ? envelope.error
        : { ...envelope.value, context, entry: "dispatch" as const };
      const outcome = await run(call, inputs);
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
      inputs: CallInputs,
    ): Promise<Result<unknown, ErrorMember & { kind: string }>> {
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
    execute: (method: string, params: unknown, context: Context) =>
      run(
        { method, params, context, entry: "execute" },
        { emit: auditEmitter() },
      ),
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
  return admissionPipeline<Context, Catalog>(options).execute;
}
