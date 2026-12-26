import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import {
  parseCatalog,
  type Mode,
  type Policy,
  type ReviewedPolicy,
} from "./catalog";
import {
  errorMember,
  resolveErrors,
  type BuiltinErrorName,
  type ErrorFailure,
  type ErrorMember,
} from "./errors";
import { createDispatchFrame, commandRunner } from "./dispatch";
import { executor, type Options } from "./executor";
import { exposureStates, webDocument } from "./exposure";
import type { OpenRpcDocument } from "./openrpc";
import { canonical } from "./shapes";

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

/**
 * The OpenRPC document `rpc.discover` publishes for this catalog.
 * Without `selection`, the reviewed maximum: every reviewed web method.
 * With an installation `selection`, only reviewed methods selected at their reviewed mode.
 */
export function publishedDocument(
  catalog: OpenRpcDocument,
  selection?: Record<string, Mode>,
): OpenRpcDocument {
  const { document, reviewed } = parseCatalog(catalog);
  const states = exposureStates(reviewed, () => true, selection ?? {});
  return webDocument(document, selection ? states.selected : states.reviewed);
}

/** Create views and a web-scoped in-memory dispatcher; caller authenticates before invoking dispatch. */
export function createWebDispatcher<Context>(options: WebOptions<Context>) {
  const { document, reviewed } = parseCatalog(options.catalog);
  if (canonical(Object.fromEntries(reviewed)) !== canonical(options.webPolicy))
    throw new Error("reviewed web policy drift; regenerate contract");
  const remediationActions = Object.fromEntries(
    document.methods.flatMap((method) => {
      const remediation = method["x-error-remediation"];
      return remediation
        ? [[method.name, Object.keys(remediation.actions)]]
        : [];
    }),
  );
  const supplied = options.remediationActions;
  if (
    supplied !== undefined &&
    (Object.keys(supplied).length !== Object.keys(remediationActions).length ||
      Object.entries(remediationActions).some(([method, actions]) => {
        const names = Object.hasOwn(supplied, method) && supplied[method];
        return (
          !Array.isArray(names) ||
          names.length !== actions.length ||
          actions.some((action) => !names.includes(action))
        );
      }))
  )
    throw new Error("reviewed remediation actions drift; regenerate contract");
  const errors = resolveErrors(options.errorCatalog);
  const { execute, routable } = executor({ ...options, remediationActions });
  const states = exposureStates(reviewed, routable, {});
  const publicDocument = webDocument(document, states.served);
  const selected = (context: Context) =>
    exposureStates(reviewed, routable, options.selection?.(context) ?? {})
      .selected;
  const authorize = async (
    method: string,
    mode: Mode,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<true, ErrorFailure<BuiltinErrorName>>> => {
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
    return reason === "allowed" ? ok(true) : err({ name: "forbidden" });
  };
  const selectAndAuthorize = async (
    method: string,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<ReviewedPolicy, ErrorFailure<BuiltinErrorName>>> => {
    let policy: ReviewedPolicy | undefined;
    try {
      policy = selected(context).get(method);
    } catch {
      return err({ name: "internal-error" });
    }
    if (!policy) {
      await emit("authorization", "unknown");
      return err({ name: "method-not-found" });
    }
    const authorized = await authorize(method, policy.execution, context, emit);
    return authorized.isOk() ? ok(policy) : err(authorized.error);
  };
  const run = commandRunner(
    execute,
    (name) => states.served.get(name)?.audit === "critical",
  );
  /** Run one web Command through selection, authorization, validation, and audit. */
  const invokeWith = async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorFailure>> => {
    const authorized = await selectAndAuthorize(method, context, emit);
    if (authorized.isErr()) return authorized;
    return run(method, params, context, emit);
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
      return invokeWith(method, params, context, emit);
    // Discovery makes no product call as the user, so it is authorized asApp.
    if (options.authorizeDiscovery === true) {
      const authorized = await authorize(method, "asApp", context, emit);
      if (authorized.isErr()) return authorized;
    }
    if (Object.keys(params).length !== 0)
      return err({ name: "invalid-params" });
    try {
      return ok(webDocument(document, selected(context)));
    } catch {
      return err({ name: "internal-error" });
    }
  };
  const dispatch = createDispatchFrame(errors, route);
  return { publicDocument, dispatch, invoke };
}
