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
import { type ExecutionFailure, executor, type Options } from "./executor";
import { createRemediation } from "./remediation";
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
  Routing extends Adapter<Context> = Adapter<Context>,
>(
  options: Options<Context> & { errorCatalog?: Catalog },
  adapt: (routable: (method: string) => boolean) => Adapter<Context> & Routing,
) {
  type Failure = ExecutionFailure<Extract<keyof Catalog, string>>;
  const errors = resolveErrors<Catalog>(options.errorCatalog);
  const remediation = createRemediation(options);
  const { execute, routable } = executor<Context, Catalog>(
    options,
    remediation,
    errors,
  );
  const adapter = adapt(routable);

  const enter =
    (entry: "dispatch" | "invoke" | "execute") =>
    async (
      method: string,
      params: unknown,
      context: Context,
      emit: DispatchAudit["emit"],
    ): Promise<Result<unknown, Failure>> => {
      let admitted = false;
      let outcome: Result<unknown, Failure>;
      try {
        if (entry !== "execute") {
          if (
            entry === "dispatch" &&
            method === "rpc.discover" &&
            adapter.discover
          )
            return await adapter.discover(
              params as Request["params"],
              context,
              emit,
            );
          const rejection =
            adapter.guard && (await adapter.guard(method, context, emit));
          if (rejection)
            return err(
              rejection.name === "forbidden"
                ? remediation.preHandlerFailure({ method, entry, ...rejection })
                : rejection,
            );
        }
        admitted = entry !== "execute";
        outcome =
          admitted &&
          options.critical?.(method) &&
          !(await emit("attempt", "started", method))
            ? err({ name: "internal-error" })
            : await execute(method, params, context, () =>
                remediation.preHandlerFailure({
                  method,
                  name: "invalid-params",
                  entry,
                }),
              );
      } catch {
        outcome = err({ name: "internal-error" });
      }
      if (admitted)
        await emit("outcome", outcome.isOk() ? "succeeded" : "failed", method);
      return outcome;
    };

  function project(
    outcome: Result<unknown, ErrorFailure>,
  ): Result<unknown, ErrorMember> {
    return outcome.isOk()
      ? ok(outcome.value)
      : err(errorMember(errors, outcome.error));
  }

  const dispatch = enter("dispatch");
  const invoke = enter("invoke");
  const executeDirect = enter("execute");
  return {
    adapter,
    async dispatch(
      request: unknown,
      context: Context,
      audit?: DispatchAudit,
    ): Promise<Response> {
      const validated = validateEnvelope(request, errors.builtin);
      if (validated.isErr()) return validated.error;
      const { method, params, id } = validated.value;
      const outcome = project(
        await dispatch(method, params, context, auditEmitter(audit)),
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
        await invoke(method, params, context, auditEmitter(audit)),
      );
    },
    execute: (method: string, params: unknown, context: Context) =>
      executeDirect(method, params, context, auditEmitter()),
  };
}
