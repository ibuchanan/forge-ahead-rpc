import type { DispatchAudit } from "./dispatcher";
import { type Response, validateEnvelope } from "./envelope";
import { validateErrorMetadata } from "./error-metadata";
import { err, ok, type Result } from "@forge-ahead/errors";
import { requiredError, resolveErrors } from "./errors";
import type { ErrorMember } from "./shapes";
import { executor, type Options } from "./executor";
import {
  type Mode,
  type Policy,
  reviewedPolicy,
  webDocument,
} from "./exposure";
import type { OpenRpcDocument } from "./openrpc";

export type WebOptions<Context> = Options<Context> & {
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
export function createWebDispatcher<Context>(
  options: WebOptions<Context>,
  { requireAudit = false }: { requireAudit?: boolean } = {},
) {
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
  const routable = (name: string) =>
    Object.hasOwn(options.handlers, name) &&
    Object.hasOwn(options.inputValidators, name) &&
    Object.hasOwn(options.outputValidators, name);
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
  const errors = resolveErrors(options.errorCatalog);
  const critical = (name: string) =>
    requireAudit && reviewed[name]?.audit === "critical";
  const execute = executor(options, errors);
  const failure = (name: string, message?: string) => {
    const definition = requiredError(errors, name);
    return err(message ? { ...definition, message } : definition);
  };
  /** Run one web Command through selection, authorization, validation, and audit. */
  const invoke = async (
    method: string,
    params: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Result<unknown, ErrorMember>> => {
    try {
      if (!selected(context).has(method)) {
        await audit?.emit("authorization", "unknown");
        return failure("method-not-found");
      }
      const mode = reviewed[method]?.execution;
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
      await audit?.emit("authorization", decision, method);
      if (decision !== "allowed") return failure("forbidden", "Not permitted");
    } catch {
      return failure("internal-error");
    }
    let outcome: Result<unknown, ErrorMember>;
    try {
      if (
        critical(method) &&
        !(audit && (await audit.emit("attempt", "started", method)))
      )
        outcome = failure("internal-error");
      else {
        const executed = await execute(method, params, context);
        outcome = executed.isOk()
          ? ok(executed.value)
          : err({
              ...requiredError(errors, executed.error.name),
              ...(Object.hasOwn(executed.error, "data") && {
                data: executed.error.data,
              }),
            });
      }
    } catch {
      outcome = failure("internal-error");
    }
    try {
      await audit?.emit(
        "outcome",
        outcome.isOk() ? "succeeded" : "failed",
        method,
      );
    } catch {
      /* An outcome publication failure cannot change the result. */
    }
    return outcome;
  };
  const dispatch = async (
    request: unknown,
    context: Context,
    audit?: DispatchAudit,
  ): Promise<Response> => {
    const validated = validateEnvelope(request, errors);
    if ("response" in validated) return validated.response;
    const { method, params, id } = validated.request;
    const frame = (outcome: Result<unknown, ErrorMember>): Response =>
      outcome.isOk()
        ? { jsonrpc: "2.0", id, result: outcome.value }
        : { jsonrpc: "2.0", id, error: outcome.error };
    if (method === "rpc.discover") {
      if (options.authorizeDiscovery === true) {
        const decision = await decide(
          async () =>
            (await options.authorize?.(method, "asApp", context)) === true,
        );
        try {
          await audit?.emit("authorization", decision, method);
        } catch {
          /* The decision stands even if its audit cannot be published. */
        }
        if (decision !== "allowed")
          return frame(failure("forbidden", "Not permitted"));
      }
      if (Object.keys(params).length !== 0)
        return frame(failure("invalid-params"));
      try {
        const exposed = asSelection(selected(context));
        return frame(ok(publishedDocument(options.catalog, exposed)));
      } catch {
        return frame(failure("internal-error"));
      }
    }
    return frame(await invoke(method, params, context, audit));
  };
  return { publicDocument, dispatch, invoke };
}
