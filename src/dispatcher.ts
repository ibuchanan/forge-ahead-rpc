import type { DispatchAudit } from "./audit";
import { resolveErrors } from "./errors";
import { createDispatchFrame, commandRunner, type Response } from "./dispatch";
import { executor, type Options } from "./executor";

/** In-memory single-call JSON-RPC 2.0 subset. Context is supplied by the caller, never the request. */
export function createDispatcher<Context>(
  options: Options<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<Response> {
  const errors = resolveErrors(options.errorCatalog);
  const { execute } = executor(options);
  const run = commandRunner(execute, (method) => !!options.critical?.(method));
  return createDispatchFrame(errors, run);
}
