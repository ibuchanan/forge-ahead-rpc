import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import { type ErrorMember, errorMember, resolveErrors } from "./errors";
import {
  type DispatcherOptions,
  type ExecutionFailure,
  executor,
  routableCommands,
} from "./executor";
import { createRemediation, type PreHandlerFailure } from "./remediation";
import { isPlainObject, isRequestId } from "./shapes";
import type { UserReader } from "./user-reader";

const discoveryMethod = "rpc.discover";

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: ErrorMember };

type Request = {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
  id: string | number;
};

type GuardRejection =
  | { kind: "method-not-found" }
  | { kind: "forbidden"; reason: "denied" | "unavailable" };

type Adapter<Context> = {
  guard?: (
    method: string,
    context: Context,
    emit: DispatchAudit["emit"],
    reader: UserReader | undefined,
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
  member: (name: "parse-error" | "invalid-request") => ErrorMember,
): Result<Request, JsonRpcResponse> {
  let parsed: unknown = request;
  if (typeof request === "string") {
    try {
      parsed = JSON.parse(request);
    } catch {
      return err({ jsonrpc: "2.0", id: null, error: member("parse-error") });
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
    return err({ jsonrpc: "2.0", id, error: member("invalid-request") });
  return ok(value as Request);
}

/** Own the entry, admission order, and error mapping for dispatch and invocation. */
export function admissionPipeline<
  Context,
  const Catalog extends Record<string, CatalogProblemDefinition>,
>(
  options: DispatcherOptions<Context> & { errorCatalog?: Catalog },
  { guard, discover }: Adapter<Context> = {},
  commands = routableCommands(options),
) {
  type Failure = ExecutionFailure<Extract<keyof Catalog, string>>;
  const errors = resolveErrors<Catalog>(options.errorCatalog);
  const remediation = createRemediation(
    options,
    (method) => method !== discoveryMethod,
  );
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
      return err({ kind: "internal-error" });
    }
  }

  function executeCommand({ method, params, context, entry }: Call) {
    return execute(method, params, context, () =>
      remediation.preHandlerFailure({ method, kind: "invalid-params", entry }),
    );
  }

  async function auditedExecute(call: Call, emit: Emit): Promise<Outcome> {
    const { method } = call;
    const outcome = await safely(async () =>
      options.critical?.(method) && !(await emit("attempt", "started", method))
        ? err({ kind: "internal-error" })
        : executeCommand(call),
    );
    await emit("outcome", outcome.isOk() ? "succeeded" : "failed", method);
    return outcome;
  }

  const guardedExecute = guard
    ? (call: Call, emit: Emit, reader?: UserReader) =>
        safely(async () => {
          const { method, context, entry } = call;
          const rejection = await guard(method, context, emit, reader);
          if (!rejection) return auditedExecute(call, emit);
          return err(
            rejection.kind === "forbidden"
              ? remediation.preHandlerFailure({ method, entry, ...rejection })
              : rejection,
          );
        })
    : auditedExecute;

  const routeDispatch = discover
    ? (call: Call<Request["params"]>, emit: Emit, reader?: UserReader) =>
        call.method === discoveryMethod
          ? safely(() => discover(call.params, call.context, emit))
          : guardedExecute(call, emit, reader)
    : guardedExecute;

  return {
    async dispatch(
      request: unknown,
      context: Context,
      audit?: DispatchAudit,
      reader?: UserReader,
    ): Promise<JsonRpcResponse> {
      const validated = validateEnvelope(request, errors.member);
      if (validated.isErr()) return validated.error;
      const { method, params, id } = validated.value;
      const outcome = await routeDispatch(
        { method, params, context, entry: "dispatch" },
        auditEmitter(audit),
        reader,
      );
      return outcome.isOk()
        ? { jsonrpc: "2.0", id, result: outcome.value ?? null }
        : { jsonrpc: "2.0", id, error: errorMember(errors, outcome.error) };
    },
    async invoke(
      method: string,
      params: unknown,
      context: Context,
      audit?: DispatchAudit,
      reader?: UserReader,
    ): Promise<Result<unknown, ErrorMember & { kind: string }>> {
      const outcome = await guardedExecute(
        { method, params, context, entry: "invoke" },
        auditEmitter(audit),
        reader,
      );
      return outcome.isOk()
        ? ok(outcome.value)
        : err({
            kind: outcome.error.kind,
            ...errorMember(errors, outcome.error),
          });
    },
    execute: (method: string, params: unknown, context: Context) =>
      safely(() =>
        executeCommand({ method, params, context, entry: "execute" }),
      ),
  };
}
