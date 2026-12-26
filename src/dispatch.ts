import { auditEmitter, type DispatchAudit } from "./audit";
import {
  type ErrorMember,
  type ErrorFailure,
  errorMember,
  type ResolvedErrors,
} from "./errors";
import { isPlainObject, isRequestId } from "./shapes";
import { err, ok, type Result } from "@forge-ahead/errors";
import type { ExecutionFailure } from "./executor";

export type Response =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: ErrorMember };

type Request = {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
  id: string | number;
};

type Route<Context> = (
  method: string,
  params: Record<string, unknown>,
  context: Context,
  emit: DispatchAudit["emit"],
) => Promise<Result<unknown, ErrorFailure>>;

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

/** Frame a Command outcome as a JSON-RPC response. */
function respond(
  id: string | number,
  outcome: Result<unknown, ErrorMember>,
): Response {
  return outcome.isOk()
    ? { jsonrpc: "2.0", id, result: outcome.value ?? null }
    : { jsonrpc: "2.0", id, error: outcome.error };
}

/** Run one Command through attempt, execution, then best-effort outcome audit. */
export function commandRunner<Context, ApplicationName extends string>(
  execute: (
    method: string,
    params: unknown,
    context: Context,
    entry: "dispatch" | "invoke",
  ) => Promise<Result<unknown, ExecutionFailure<ApplicationName>>>,
  critical: (method: string) => boolean,
) {
  return async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
    entry: "dispatch" | "invoke" = "dispatch",
  ): Promise<Result<unknown, ErrorFailure>> => {
    let outcome: Result<unknown, ErrorFailure>;
    try {
      if (critical(method) && !(await emit("attempt", "started", method)))
        outcome = err({ name: "internal-error" });
      else {
        const executed = await execute(method, params, context, entry);
        outcome = executed.isOk() ? ok(executed.value) : err(executed.error);
      }
    } catch {
      outcome = err({ name: "internal-error" });
    }
    await emit("outcome", outcome.isOk() ? "succeeded" : "failed", method);
    return outcome;
  };
}

/** Validate one JSON-RPC call, route it, and frame its result. */
export function createDispatchFrame<Context>(
  errors: ResolvedErrors,
  route: Route<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<Response> {
  return async (request, context, audit) => {
    const validated = validateEnvelope(request, errors.builtin);
    if (validated.isErr()) return validated.error;
    const { method, params, id } = validated.value;
    const outcome = await route(method, params, context, auditEmitter(audit));
    const responseOutcome: Result<unknown, ErrorMember> = outcome.isOk()
      ? ok(outcome.value)
      : err(errorMember(errors, outcome.error));
    return respond(id, responseOutcome);
  };
}
