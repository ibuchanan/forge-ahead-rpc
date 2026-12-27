import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import type { ExecutionMode, ReviewedPolicyTable } from "./catalog";
import { RpcConfigurationError } from "./configuration-error";
import {
  admissionPipeline,
  type CallInputs,
  type JsonRpcResponse,
} from "./dispatch";
import type { ErrorMember } from "./errors";
import { type DispatcherOptions, routableCommands } from "./executor";
import {
  checkJiraAdminister,
  jiraAdministerAuthority,
} from "./jira-administer";
import type { OpenRpcDocument } from "./openrpc";
import { reviewedCatalog } from "./reviewed-catalog";
import type { UserReader } from "./user-reader";

type Authority<Context, Decision = boolean> = (input: {
  method: string;
  context: Context;
  reader: UserReader | undefined;
}) => Decision | Promise<Decision>;

/** Criticality comes only from the reviewed policy, so the core `critical` callback is not accepted. */
export type WebOptions<Context> = Omit<
  DispatcherOptions<Context>,
  "critical"
> & {
  /** Generated reviewed maximum; must match the catalog before serving requests. */
  webPolicy: ReviewedPolicyTable;
  catalog: OpenRpcDocument;
  /** Trusted installation selection; absence exposes no application method. */
  selection?: (context: Context) => Record<string, ExecutionMode>;
  /** App-owned authorization (not authentication); defaults to deny. */
  authorize?: (
    method: string,
    mode: ExecutionMode,
    context: Context,
  ) => boolean | Promise<boolean>;
  /** Confirm Forge can act as the Jira-verified user in trusted context; required for asUser. */
  canActAsUser?: (context: Context) => boolean | Promise<boolean>;
  /** App-owned checks named by reviewed Commands. */
  authorities?: Readonly<Record<string, Authority<Context>>>;
  /** Authorize and audit `rpc.discover` as `authorize("rpc.discover", "asApp", context)`; defaults to open discovery. */
  authorizeDiscovery?: boolean;
};

/** A reviewed web dispatcher for calls with trusted context. */
export type WebDispatcher<Context> = {
  publicDocument: OpenRpcDocument;
  dispatch(
    request: unknown,
    context: Context,
    audit?: DispatchAudit,
    inputs?: { reader?: UserReader },
  ): Promise<JsonRpcResponse>;
  invoke(
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
    inputs?: { reader?: UserReader },
  ): Promise<Result<unknown, ErrorMember & { kind: string }>>;
};

/** Create views and a web-scoped in-memory dispatcher; caller authenticates before invoking dispatch. */
export function createWebDispatcher<Context>(
  options: WebOptions<Context>,
): WebDispatcher<Context> {
  return webDispatcher(options, reviewedCatalog(options.catalog, options));
}

export function webDispatcher<Context>(
  options: WebOptions<Context>,
  view: ReturnType<typeof reviewedCatalog>,
): WebDispatcher<Context> {
  const authorities = new Map<string, Authority<Context, boolean | undefined>>(
    Object.entries(options.authorities ?? {}),
  );
  for (const name of authorities.keys()) {
    if (name.startsWith("jira:"))
      throw new RpcConfigurationError(
        "config-invalid",
        `Reserved app authority: ${name}`,
      );
  }
  authorities.set(jiraAdministerAuthority, ({ reader }) =>
    checkJiraAdminister(reader),
  );
  for (const name of view.requiredAuthorities) {
    if (typeof authorities.get(name) !== "function")
      throw new RpcConfigurationError(
        "config-invalid",
        `Missing app authority: ${name}`,
      );
  }
  const selection = (context: Context) => options.selection?.(context) ?? {};
  async function selectForCall<T>(
    method: string,
    { emit }: CallInputs,
    select: () => T,
  ): Promise<T> {
    try {
      return select();
    } catch (error) {
      await emit("authorization", "unavailable", method);
      throw error;
    }
  }
  const authorize = async (
    method: string,
    mode: ExecutionMode,
    context: Context,
    { emit, reader }: CallInputs,
    required: readonly string[] = [],
  ): Promise<"allowed" | "denied" | "unavailable"> => {
    let reason: "allowed" | "denied" | "unavailable";
    try {
      reason =
        (await options.authorize?.(method, mode, context)) === true &&
        (mode !== "asUser" || (await options.canActAsUser?.(context)) === true)
          ? "allowed"
          : "denied";
      if (reason === "allowed") {
        for (const name of required) {
          const decision = await authorities.get(name)?.({
            method,
            context,
            reader,
          });
          if (decision !== true) {
            reason = decision === false ? "denied" : "unavailable";
            break;
          }
        }
      }
    } catch {
      reason = "unavailable";
    }
    await emit("authorization", reason, method);
    return reason;
  };
  const commands = routableCommands(options);
  const served = view.serve((name) => commands.has(name));
  // Callers can edit returned documents without changing the reviewed catalog.
  const discoverySnapshot = (selected?: Record<string, ExecutionMode>) =>
    structuredClone(served.publish(selected));
  const { dispatch, invoke } = admissionPipeline(
    {
      ...options,
      critical: view.critical,
      remediationActions: view.remediationActions,
      remediationDescriptions: view.remediationDescriptions,
    },
    {
      async guard(method, context, inputs) {
        const policy = await selectForCall(method, inputs, () =>
          served.select(selection(context)).get(method),
        );
        if (!policy) {
          await inputs.emit("authorization", "unknown");
          return { kind: "method-not-found" };
        }
        const reason = await authorize(
          method,
          policy.execution,
          context,
          inputs,
          policy.authority,
        );
        return reason === "allowed" ? undefined : { kind: "forbidden", reason };
      },
      async discover(params, context, inputs) {
        const hasParams = Object.keys(params).length !== 0;
        let document: OpenRpcDocument | undefined;
        if (options.authorizeDiscovery === true) {
          // Select before authorization, but still authorize before rejecting params.
          if (!hasParams)
            document = await selectForCall("rpc.discover", inputs, () =>
              discoverySnapshot(selection(context)),
            );
          // Discovery makes no product call as the user, so it is authorized asApp.
          if (
            (await authorize("rpc.discover", "asApp", context, inputs)) !==
            "allowed"
          )
            return err({ kind: "forbidden" });
        }
        if (hasParams) return err({ kind: "invalid-params" });
        return ok(document ?? discoverySnapshot(selection(context)));
      },
    },
    commands,
  );
  return {
    publicDocument: discoverySnapshot(),
    dispatch: (request, context, audit, inputs) =>
      dispatch(request, context, { ...inputs, emit: auditEmitter(audit) }),
    invoke: (method, params, context, audit, inputs) =>
      invoke(method, params, context, { ...inputs, emit: auditEmitter(audit) }),
  };
}
