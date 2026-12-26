import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import type { Mode, Policy, ReviewedPolicy } from "./catalog";
import { commandRunner, createDispatchFrame } from "./dispatch";
import {
  type BuiltinErrorName,
  type ErrorFailure,
  type ErrorMember,
  errorMember,
  resolveErrors,
} from "./errors";
import { executor, type Options } from "./executor";
import type { OpenRpcDocument } from "./openrpc";
import { createRemediation } from "./remediation";
import { reviewedCatalog } from "./reviewed-catalog";

/** Criticality comes only from the reviewed policy, so the core `critical` callback is not accepted. */
export type WebOptions<Context> = Omit<Options<Context>, "critical"> & {
  /** Generated reviewed maximum; must match the catalog before serving requests. */
  webPolicy: Policy;
  catalog: OpenRpcDocument;
  /** Trusted installation selection; absence exposes no application method. */
  selection?: (context: Context) => Record<string, Mode>;
  /** App-owned authorization (not authentication); defaults to deny. */
  authorize?: (
    method: string,
    mode: Mode,
    context: Context,
  ) => boolean | Promise<boolean>;
  /** Confirm Forge can act as the Jira-verified user in trusted context; required for asUser. */
  canActAsUser?: (context: Context) => boolean | Promise<boolean>;
  /** Authorize and audit `rpc.discover` as `authorize("rpc.discover", "asApp", context)`; defaults to open discovery. */
  authorizeDiscovery?: boolean;
};

/** Create views and a web-scoped in-memory dispatcher; caller authenticates before invoking dispatch. */
export function createWebDispatcher<Context>(options: WebOptions<Context>) {
  return webDispatcher(options, reviewedCatalog(options.catalog, options));
}

export function webDispatcher<Context>(
  options: WebOptions<Context>,
  view: ReturnType<typeof reviewedCatalog>,
) {
  const errors = resolveErrors(options.errorCatalog);
  const advise = options.remediation;
  const remediation = createRemediation({
    ...(advise === undefined ? {} : { remediation: advise }),
    remediationActions: view.remediationActions,
    remediationDescriptions: view.remediationDescriptions,
  });
  const { execute, routable } = executor(options, remediation);
  const served = view.serve(routable);
  const publicDocument = served.publish();
  const selection = (context: Context) => options.selection?.(context) ?? {};
  const authorize = async (
    method: string,
    mode: Mode,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<"allowed" | "denied" | "unavailable"> => {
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
    return reason;
  };
  const selectAndAuthorize = async (
    method: string,
    context: Context,
    emit: DispatchAudit["emit"],
    entry: "dispatch" | "invoke",
  ): Promise<Result<ReviewedPolicy, ErrorFailure<BuiltinErrorName>>> => {
    let policy: ReviewedPolicy | undefined;
    try {
      policy = served.select(selection(context)).get(method);
    } catch {
      return err({ name: "internal-error" });
    }
    if (!policy) {
      await emit("authorization", "unknown");
      return err({ name: "method-not-found" });
    }
    const reason = await authorize(method, policy.execution, context, emit);
    return reason === "allowed"
      ? ok(policy)
      : err(
          remediation.preHandlerFailure({
            method,
            name: "forbidden",
            reason,
            entry,
          }),
        );
  };
  const run = commandRunner(execute, view.critical);
  /** Run one web Command through selection, authorization, validation, and audit. */
  const invokeWith = async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
    entry: "dispatch" | "invoke",
  ): Promise<Result<unknown, ErrorFailure>> => {
    const authorized = await selectAndAuthorize(method, context, emit, entry);
    if (authorized.isErr()) return authorized;
    return run(method, params, context, emit, entry);
  };
  const invoke = async (
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Result<unknown, ErrorMember>> => {
    const outcome = await invokeWith(
      method,
      params,
      context,
      auditEmitter(audit),
      "invoke",
    );
    return outcome.isOk()
      ? ok(outcome.value)
      : err(errorMember(errors, outcome.error));
  };
  const route = async (
    method: string,
    params: Record<string, unknown>,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorFailure>> => {
    if (method !== "rpc.discover")
      return invokeWith(method, params, context, emit, "dispatch");
    // Discovery makes no product call as the user, so it is authorized asApp.
    if (options.authorizeDiscovery === true) {
      if ((await authorize(method, "asApp", context, emit)) !== "allowed")
        return err({ name: "forbidden" });
    }
    if (Object.keys(params).length !== 0)
      return err({ name: "invalid-params" });
    try {
      return ok(served.publish(selection(context)));
    } catch {
      return err({ name: "internal-error" });
    }
  };
  const dispatch = createDispatchFrame(errors, route);
  return { publicDocument, dispatch, invoke };
}
