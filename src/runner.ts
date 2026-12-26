import { err, ok, type Result } from "@forge-ahead/errors";
import type { DispatchAudit } from "./audit";
import type { ResolvedErrors } from "./errors";
import type { ExecutionFailure } from "./executor";
import type { ErrorMember } from "./shapes";

/**
 * Run one Command through a normalized emitter (see `auditEmitter`): critical attempt-audit gate, execution, then best-effort outcome audit.
 * Any thrown error becomes the catalog internal error; nothing from it is copied.
 */
export function commandRunner<Context, ApplicationName extends string>(
  execute: (
    method: string,
    params: unknown,
    context: Context,
  ) => Promise<Result<unknown, ExecutionFailure<ApplicationName>>>,
  errors: ResolvedErrors<ApplicationName>,
  critical: (method: string) => boolean,
) {
  return async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorMember>> => {
    let outcome: Result<unknown, ErrorMember>;
    try {
      if (critical(method) && !(await emit("attempt", "started", method)))
        outcome = err(errors.builtin["internal-error"]);
      else {
        const executed = await execute(method, params, context);
        outcome = executed.isOk()
          ? ok(executed.value)
          : err({
              ...errors.member(executed.error.name),
              ...(Object.hasOwn(executed.error, "data") && {
                data: executed.error.data,
              }),
            });
      }
    } catch {
      outcome = err(errors.builtin["internal-error"]);
    }
    // Best-effort: an unpublished outcome cannot change the result.
    await emit("outcome", outcome.isOk() ? "succeeded" : "failed", method);
    return outcome;
  };
}
