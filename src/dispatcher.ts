import type { DispatchAudit } from "./audit";
import type { Response } from "./envelope";
import { resolveErrors } from "./errors";
import { createDispatchFrame } from "./frame";
import { executor, type Options } from "./executor";
import { commandRunner } from "./runner";

/** In-memory single-call JSON-RPC 2.0 subset. Context is supplied by the caller, never the request. */
export function createDispatcher<Context>(
  options: Options<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<Response> {
  const errors = resolveErrors(options.errorCatalog);
  const { execute } = executor(options, errors);
  const run = commandRunner(
    execute,
    errors,
    (method) => !!options.critical?.(method),
  );
  return createDispatchFrame(errors.builtin, (method, params, context, emit) =>
    run(method, params, context, emit),
  );
}
