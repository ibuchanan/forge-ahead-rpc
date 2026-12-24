import { auditEmitter, type DispatchAudit } from "./audit";
import { type Response, respond, validateEnvelope } from "./envelope";
import { resolveErrors } from "./errors";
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
  return async (request, context, audit) => {
    // No batches, notifications, positional params, or unknown envelope fields.
    const validated = validateEnvelope(request, errors.builtin);
    if ("response" in validated) return validated.response;
    const { method, params, id } = validated.request;
    return respond(id, await run(method, params, context, auditEmitter(audit)));
  };
}
