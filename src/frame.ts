import { auditEmitter, type DispatchAudit } from "./audit";
import { type Response, respond, validateEnvelope } from "./envelope";
import {
  type ErrorMember,
  type ErrorFailure,
  errorMember,
  type ResolvedErrors,
} from "./errors";
import { err, ok, type Result } from "@forge-ahead/errors";

type FrameErrors = ResolvedErrors;
type Route<Context> = (
  method: string,
  params: Record<string, unknown>,
  context: Context,
  emit: DispatchAudit["emit"],
) => Promise<Result<unknown, ErrorFailure>>;

/** Validate one JSON-RPC call, route it, and frame its result. */
export function createDispatchFrame<Context>(
  errors: FrameErrors,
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
