import { err, ok, type Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import {
  parseCatalog,
  type Mode,
  type Policy,
  type ReviewedPolicy,
} from "./catalog";
import { resolveErrors } from "./errors";
import { createDispatchFrame } from "./frame";
import { executor, type Options } from "./executor";
import { webDocument } from "./exposure";
import type { OpenRpcDocument } from "./openrpc";
import { commandRunner } from "./runner";
import { createSelectionAuthorizationGate } from "./web-gate";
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

/** Reviewed methods present in the selection with their reviewed execution mode. */
function selectedMethods(
  reviewed: ReadonlyMap<string, ReviewedPolicy>,
  selection: Record<string, Mode>,
): ReadonlyMap<string, ReviewedPolicy> {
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
  const gate = createSelectionAuthorizationGate({
    select: selected,
    authorize: options.authorize,
    canActAsUser: options.canActAsUser,
    errors,
  });
  const failure = (name: "forbidden" | "invalid-params" | "internal-error") =>
    err(errors.builtin[name]);
  /** Run one web Command through selection, authorization, validation, and audit. */
  const invokeWith = async (
    method: string,
    params: unknown,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorMember>> => {
    const authorized = await gate.selectAndAuthorize(method, context, emit);
    if (authorized.isErr()) return authorized;
    return run(method, params, context, emit);
  };
  const invoke = (
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Result<unknown, ErrorMember>> =>
    invokeWith(method, params, context, auditEmitter(audit));
  const route = async (
    method: string,
    params: Record<string, unknown>,
    context: Context,
    emit: DispatchAudit["emit"],
  ): Promise<Result<unknown, ErrorMember>> => {
    if (method !== "rpc.discover")
      return invokeWith(method, params, context, emit);
    // Discovery makes no product call as the user, so it is authorized asApp.
    if (options.authorizeDiscovery === true) {
      const authorized = await gate.authorize(method, "asApp", context, emit);
      if (authorized.isErr()) return authorized;
    }
    if (Object.keys(params).length !== 0) return failure("invalid-params");
    try {
      return ok(webDocument(document, selected(context)));
    } catch {
      return failure("internal-error");
    }
  };
  const dispatch = createDispatchFrame(errors.builtin, route);
  return { publicDocument, dispatch, invoke };
}
