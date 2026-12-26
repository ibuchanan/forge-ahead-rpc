import { auditEmitter, type DispatchAudit } from "./audit";
import { type Response, respond, validateEnvelope } from "./envelope";
import type { ErrorMember } from "./shapes";
import type { Result } from "@forge-ahead/errors";

type FrameErrors = Readonly<
  Record<"parse-error" | "invalid-request", ErrorMember>
>;
type Route<Context> = (
  method: string,
  params: Record<string, unknown>,
  context: Context,
  emit: DispatchAudit["emit"],
) => Promise<Result<unknown, ErrorMember>>;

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
    const validated = validateEnvelope(request, errors);
    if ("response" in validated) return validated.response;
    const { method, params, id } = validated.request;
    return respond(
      id,
      await route(method, params, context, auditEmitter(audit)),
    );
  };
}
