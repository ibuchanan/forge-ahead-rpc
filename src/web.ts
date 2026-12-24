import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import { type Response, respond, validateEnvelope } from "./envelope";
import { validateErrorMetadata } from "./error-metadata";
import { requiredError, resolveErrors } from "./errors";
import { executor, type Options } from "./executor";
import {
  type Mode,
  type Policy,
  reviewedPolicy,
  webDocument,
} from "./exposure";
import type { OpenRpcDocument } from "./openrpc";
import { commandRunner } from "./runner";
import type { ErrorMember } from "./shapes";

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

/** Reviewed web policy per method; rejects reserved names and malformed metadata. */
function reviewedMethods(catalog: OpenRpcDocument): Policy {
  const reviewed: Policy = {};
  for (const method of catalog.methods) {
    if (method["name"] === "rpc.discover")
      throw new Error("reserved method name rpc.discover");
    validateErrorMetadata(method);
    const policy = reviewedPolicy(method);
    if (policy && typeof method["name"] === "string")
      reviewed[method["name"]] = policy;
  }
  return reviewed;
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

/** Selected names: present in the selection with the reviewed execution mode. */
function selectedNames(
  reviewed: Policy,
  names: Iterable<string>,
  selection: Record<string, Mode>,
): Set<string> {
  return new Set(
    [...names].filter(
      (name) =>
        Object.hasOwn(selection, name) &&
        selection[name] === reviewed[name]?.execution,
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
  const reviewed = reviewedMethods(catalog);
  const names = Object.keys(reviewed);
  return webDocument(
    catalog,
    selection ? selectedNames(reviewed, names, selection) : new Set(names),
  );
}

/** Create views and a web-scoped in-memory dispatcher; caller authenticates before invoking dispatch. */
export function createWebDispatcher<Context>(options: WebOptions<Context>) {
  const reviewed = reviewedMethods(options.catalog);
  if (
    Object.keys(reviewed).length !== Object.keys(options.webPolicy).length ||
    Object.entries(reviewed).some(
      ([name, policy]) =>
        !Object.hasOwn(options.webPolicy, name) ||
        options.webPolicy[name]?.execution !== policy.execution ||
        options.webPolicy[name]?.audit !== policy.audit,
    )
  )
    throw new Error("reviewed web policy drift; regenerate contract");
  const errors = resolveErrors(options.errorCatalog);
  const { execute, routable } = executor(options, errors);
  const maximum = new Set(Object.keys(reviewed).filter(routable));
  const asSelection = (names: Iterable<string>) =>
    Object.fromEntries(
      [...names].map((name) => [name, reviewed[name]?.execution as Mode]),
    );
  const publicDocument = publishedDocument(
    options.catalog,
    asSelection(maximum),
  );
  const selected = (context: Context) =>
    selectedNames(reviewed, maximum, options.selection?.(context) ?? {});
  const run = commandRunner(
    execute,
    errors,
    (name) => reviewed[name]?.audit === "critical",
  );
  const failure = (name: string, message?: string) => {
    const definition = requiredError(errors, name);
    return err(message ? { ...definition, message } : definition);
  };
  /**
   * Authorize one call and publish its authorization event.
   * The event is best-effort: an unpublished audit never changes the decision.
   */
  const authorized = async (
    method: string,
    mode: Mode | undefined,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<boolean> => {
    const decision = !mode
      ? "denied"
      : await decide(async () => {
          if ((await options.authorize?.(method, mode, context)) !== true)
            return false;
          return (
            mode !== "asUser" ||
            (await options.canActAsUser?.(context)) === true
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
      if (!selected(context).has(method)) {
        await emit("authorization", "unknown");
        return failure("method-not-found");
      }
      if (
        !(await authorized(method, reviewed[method]?.execution, context, emit))
      )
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
    const validated = validateEnvelope(request, errors);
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
        const exposed = asSelection(selected(context));
        return respond(id, ok(publishedDocument(options.catalog, exposed)));
      } catch {
        return respond(id, failure("internal-error"));
      }
    }
    return respond(id, await invokeWith(method, params, context, emit));
  };
  return { publicDocument, dispatch, invoke };
}
