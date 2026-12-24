import { err, ok, type Result } from "@forge-ahead/errors";
import type { AuditPhase, AuditReason } from "./audit";
import { requiredError } from "./errors";
import type { ExecutionFailure } from "./executor";
import type { ErrorMember } from "./shapes";

export type DispatchAudit = {
  emit: (
    phase: AuditPhase,
    reason: AuditReason,
    method?: string,
  ) => Promise<boolean>;
};

/**
 * Run one Command: critical attempt-audit gate, execution, then best-effort outcome audit.
 * Any thrown error becomes the catalog internal error; nothing from it is copied.
 */
export function commandRunner<Context>(
  execute: (
    method: string,
    params: unknown,
    context: Context,
  ) => Promise<Result<unknown, ExecutionFailure>>,
  errors: ReadonlyMap<string, ErrorMember>,
  critical: (method: string) => boolean,
) {
  return async (
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Result<unknown, ErrorMember>> => {
    let outcome: Result<unknown, ErrorMember>;
    try {
      if (
        critical(method) &&
        !(audit && (await audit.emit("attempt", "started", method)))
      )
        outcome = err(requiredError(errors, "internal-error"));
      else {
        const executed = await execute(method, params, context);
        outcome = executed.isOk()
          ? ok(executed.value)
          : err({
              ...requiredError(errors, executed.error.name),
              ...(Object.hasOwn(executed.error, "data") && {
                data: executed.error.data,
              }),
            });
      }
    } catch {
      outcome = err(requiredError(errors, "internal-error"));
    }
    try {
      await audit?.emit(
        "outcome",
        outcome.isOk() ? "succeeded" : "failed",
        method,
      );
    } catch {
      /* An outcome publication failure cannot change the result. */
    }
    return outcome;
  };
}
