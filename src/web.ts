import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import { type Response, respond, validateEnvelope } from "./envelope";
import { parseCatalog, type Reviewed } from "./catalog";
import { type BuiltinErrorName, resolveErrors } from "./errors";
import { executor, type Options } from "./executor";
import { type Mode, type Policy, webDocument } from "./exposure";
import type { OpenRpcDocument } from "./openrpc";
import { commandRunner } from "./runner";
import { canonical, type ErrorMember } from "./shapes";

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

declare const __RPC_DEV_PROFILE__: boolean;

/** Select all reviewed web methods only when enabled by the development build. */
export function createTestProfileSelection<Context>(
  webPolicy: WebOptions<Context>["webPolicy"],
  productionSelection: (context: Context) => Record<string, Mode>,
): (context: Context) => Record<string, Mode> {
  return typeof __RPC_DEV_PROFILE__ !== "undefined" && __RPC_DEV_PROFILE__
    ? () =>
        Object.fromEntries(
          Object.entries(webPolicy).map(([name, policy]) => [
            name,
            policy.execution,
          ]),
        )
    : productionSelection;
}

/** Await app-owned authorization; a failing hook denies as unavailable without leaking content. */
async function decide(
  check: () => Promise<boolean>,
): Promise<"allowed" | "denied" | "unavailable"> {
  try {
    return (await check()) ? "allowed" : "denied";
  } catch {
    return "unavailable";
  }
}

/** Reviewed methods present in the selection with their reviewed execution mode. */
function selectedMethods(
  reviewed: ReadonlyMap<string, Reviewed>,
  selection: Record<string, Mode>,
): ReadonlyMap<string, Reviewed> {
  return new Map(
    [...reviewed].filter(
      ([name, { execution }]) =>
        Object.hasOwn(selection, name) && selection[name] === execution,
    ),
  );
}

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
  return webDocument(
    document,
    selection ? selectedMethods(reviewed, selection) : reviewed,
  );
}

/** Create views and a web-scoped in-memory dispatcher; caller authenticates before invoking dispatch. */
export function createWebDispatcher<Context>(options: WebOptions<Context>) {
  const { document, reviewed } = parseCatalog(options.catalog);
  if (canonical(Object.fromEntries(reviewed)) !== canonical(options.webPolicy))
    throw new Error("reviewed web policy drift; regenerate contract");
  const errors = resolveErrors(options.errorCatalog);
  const { execute, routable } = executor(options, errors);
  const maximum = new Map([...reviewed].filter(([name]) => routable(name)));
  const publicDocument = webDocument(document, maximum);
  const selected = (context: Context) =>
    selectedMethods(maximum, options.selection?.(context) ?? {});
  const run = commandRunner(
    execute,
    errors,
    (name) => maximum.get(name)?.audit === "critical",
  );
  const failure = (name: BuiltinErrorName, message?: string) => {
    const definition = errors.builtin[name];
    return err(message ? { ...definition, message } : definition);
  };
  /**
   * Authorize one call and publish its authorization event.
   * The event is best-effort: an unpublished audit never changes the decision.
   */
  const authorized = async (
    method: string,
    mode: Mode,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<boolean> => {
    const decision = await decide(async () => {
      if ((await options.authorize?.(method, mode, context)) !== true)
        return false;
      return (
        mode !== "asUser" || (await options.canActAsUser?.(context)) === true
      );
    });
    await emit("authorization", decision, method);
    return decision === "allowed";
  };
  /** Run one web Command through selection, authorization, validation, and audit. */
  const invokeWith = async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorMember>> => {
    try {
      const policy = selected(context).get(method);
      if (!policy) {
        await emit("authorization", "unknown");
        return failure("method-not-found");
      }
      if (!(await authorized(method, policy.execution, context, emit)))
        return failure("forbidden", "Not permitted");
    } catch {
      // A throwing selection callback fails closed without leaking content.
      return failure("internal-error");
    }
    return run(method, params, context, emit);
  };
  const invoke = (
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Result<unknown, ErrorMember>> =>
    invokeWith(method, params, context, auditEmitter(audit));
  const dispatch = async (
    request: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Response> => {
    const validated = validateEnvelope(request, errors.builtin);
    if ("response" in validated) return validated.response;
    const { method, params, id } = validated.request;
    const emit = auditEmitter(audit);
    if (method === "rpc.discover") {
      // Discovery makes no product call as the user, so it is authorized asApp.
      if (
        options.authorizeDiscovery === true &&
        !(await authorized(method, "asApp", context, emit))
      )
        return respond(id, failure("forbidden", "Not permitted"));
      if (Object.keys(params).length !== 0)
        return respond(id, failure("invalid-params"));
      try {
        return respond(id, ok(webDocument(document, selected(context))));
      } catch {
        return respond(id, failure("internal-error"));
      }
    }
    return respond(id, await invokeWith(method, params, context, emit));
  };
  return { publicDocument, dispatch, invoke };
}
