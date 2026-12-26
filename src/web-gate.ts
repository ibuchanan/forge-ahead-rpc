import { err, ok, type Result } from "@forge-ahead/errors";
import type { DispatchAudit } from "./audit";
import type { Mode, ReviewedPolicy } from "./catalog";
import type { ResolvedErrors } from "./errors";
import type { ErrorMember } from "./shapes";

type Selection<Context> = (
  context: Context,
) => ReadonlyMap<string, ReviewedPolicy>;
type Authorize<Context> = (
  method: string,
  mode: Mode,
  context: Context,
) => boolean | Promise<boolean>;

/** Select and authorize a reviewed method before it reaches command execution. */
export function createSelectionAuthorizationGate<Context>(options: {
  select: Selection<Context>;
  authorize: Authorize<Context> | undefined;
  canActAsUser: ((context: Context) => boolean | Promise<boolean>) | undefined;
  errors: ResolvedErrors;
}) {
  const authorize = async (
    method: string,
    mode: Mode,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<true, ErrorMember>> => {
    let reason: "allowed" | "denied" | "unavailable";
    try {
      reason =
        (await options.authorize?.(method, mode, context)) === true &&
        (mode !== "asUser" || (await options.canActAsUser?.(context)) === true)
          ? "allowed"
          : "denied";
    } catch {
      reason = "unavailable";
    }
    await emit("authorization", reason, method);
    return reason === "allowed"
      ? ok(true)
      : err(options.errors.builtin["forbidden"]);
  };

  const selectAndAuthorize = async (
    method: string,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<ReviewedPolicy, ErrorMember>> => {
    let policy: ReviewedPolicy | undefined;
    try {
      policy = options.select(context).get(method);
    } catch {
      return err(options.errors.builtin["internal-error"]);
    }
    if (!policy) {
      await emit("authorization", "unknown");
      return err(options.errors.builtin["method-not-found"]);
    }
    const authorized = await authorize(method, policy.execution, context, emit);
    return authorized.isOk() ? ok(policy) : err(authorized.error);
  };

  return { authorize, selectAndAuthorize };
}
