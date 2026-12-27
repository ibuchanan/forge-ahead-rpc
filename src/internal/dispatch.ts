import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import {
  type ErrorFailure,
  type ErrorMember,
  errorMember,
  resolveErrors,
} from "./errors";
import {
  type ExecutionFailure,
  executor,
  type Options,
  routableCommands,
} from "./executor";
import { createRemediation, type PreHandlerFailure } from "./remediation";
import { isPlainObject, isRequestId } from "./shapes";

export type Response =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: ErrorMember };

type Request = {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
  id: string | number;
};

type GuardRejection =
  | { name: "method-not-found" }
  | { name: "forbidden"; reason: "denied" | "unavailable" };

type Adapter<Context> = {
  guard?: (
    method: string,
    context: Context,
    emit: DispatchAudit["emit"],
  ) => Promise<GuardRejection | undefined>;
  discover?: (
    params: Record<string, unknown>,
    context: Context,
    emit: DispatchAudit["emit"],
  ) => Promise<Result<unknown, ExecutionFailure>>;
};

/** Parse and validate a single JSON-RPC request without executing it. */
function validateEnvelope(
  request: unknown,
  errors: Readonly<Record<"parse-error" | "invalid-request", ErrorMember>>,
): Result<Request, Response> {
  let parsed: unknown = request;
  if (typeof request === "string") {
    try {
      parsed = JSON.parse(request);
    } catch {
      return err({ jsonrpc: "2.0", id: null, error: errors["parse-error"] });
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
    return err({ jsonrpc: "2.0", id, error: errors["invalid-request"] });
  return ok(value as Request);
}

/** Own the entry, admission order, and error mapping for dispatch and invocation. */
export function admissionPipeline<
  Context,
  const Catalog extends Record<string, CatalogProblemDefinition>,
>(
  options: Options<Context> & { errorCatalog?: Catalog },
  { guard, discover }: Adapter<Context> = {},
  commands = routableCommands(options),
) {
  type Failure = ExecutionFailure<Extract<keyof Catalog, string>>;
  const errors = resolveErrors<Catalog>(options.errorCatalog);
  const remediation = createRemediation(options);
  const execute = executor<Context, Catalog>(commands, remediation, errors);

  type Call<Params = unknown> = {
    method: string;
    params: Params;
    context: Context;
    entry: PreHandlerFailure["entry"];
  };
  type Emit = DispatchAudit["emit"];
  type Outcome = Result<unknown, Failure>;

  async function safely(run: () => Promise<Outcome>): Promise<Outcome> {
    try {
      return await run();
    } catch {
      return err({ name: "internal-error" });
    }
  }

  function executeCommand({ method, params, context, entry }: Call) {
    return execute(method, params, context, () =>
      remediation.preHandlerFailure({ method, name: "invalid-params", entry }),
    );
  }

  async function auditedExecute(call: Call, emit: Emit): Promise<Outcome> {
    const { method } = call;
    const outcome = await safely(async () =>
      options.critical?.(method) && !(await emit("attempt", "started", method))
        ? err({ name: "internal-error" })
        : executeCommand(call),
    );
    await emit("outcome", outcome.isOk() ? "succeeded" : "failed", method);
    return outcome;
  }

  const guardedExecute = guard
    ? (call: Call, emit: Emit) =>
        safely(async () => {
          const { method, context, entry } = call;
          const rejection = await guard(method, context, emit);
          if (!rejection) return auditedExecute(call, emit);
          return err(
            rejection.name === "forbidden"
              ? remediation.preHandlerFailure({ method, entry, ...rejection })
              : rejection,
          );
        })
    : auditedExecute;

  const routeDispatch = discover
    ? (call: Call<Request["params"]>, emit: Emit) =>
        call.method === "rpc.discover"
          ? safely(() => discover(call.params, call.context, emit))
          : guardedExecute(call, emit)
    : guardedExecute;

  function project(
    outcome: Result<unknown, ErrorFailure>,
  ): Result<unknown, ErrorMember> {
    return outcome.isOk()
      ? ok(outcome.value)
      : err(errorMember(errors, outcome.error));
  }

  return {
    async dispatch(
      request: unknown,
      context: Context,
      audit?: DispatchAudit,
    ): Promise<Response> {
      const validated = validateEnvelope(request, errors.builtin);
      if (validated.isErr()) return validated.error;
      const { method, params, id } = validated.value;
      const outcome = project(
        await routeDispatch(
          { method, params, context, entry: "dispatch" },
          auditEmitter(audit),
        ),
      );
      return outcome.isOk()
        ? { jsonrpc: "2.0", id, result: outcome.value ?? null }
        : { jsonrpc: "2.0", id, error: outcome.error };
    },
    async invoke(
      method: string,
      params: unknown,
      context: Context,
      audit?: DispatchAudit,
    ): Promise<Result<unknown, ErrorMember>> {
      return project(
        await guardedExecute(
          { method, params, context, entry: "invoke" },
          auditEmitter(audit),
        ),
      );
    },
    execute: (method: string, params: unknown, context: Context) =>
      safely(() =>
        executeCommand({ method, params, context, entry: "execute" }),
      ),
  };
}
