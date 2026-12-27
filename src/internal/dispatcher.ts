import type { CatalogProblemDefinition, Result } from "@forge-ahead/errors";
import { auditEmitter, type DispatchAudit } from "./audit";
import { admissionPipeline, type JsonRpcResponse } from "./dispatch";
import type { DispatcherOptions, ExecutionFailure } from "./executor";

/** In-memory single-call JSON-RPC 2.0 subset. Context is supplied by the caller, never the request. */
export function createDispatcher<Context>(
  options: DispatcherOptions<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<JsonRpcResponse> {
  const { dispatch } = admissionPipeline(options);
  return (request, context, audit) =>
    dispatch(request, context, { emit: auditEmitter(audit) });
}

/** Execute one catalog command without JSON-RPC framing; failure names are typed by the catalog's keys. */
export function createExecutor<
  Context,
  Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(
  options: DispatcherOptions<Context> & { errorCatalog?: Catalog },
): (
  method: string,
  params: unknown,
  context: Context,
) => Promise<
  Result<unknown, ExecutionFailure<Extract<keyof Catalog, string>>>
> {
  return admissionPipeline<Context, Catalog>(options).execute;
}
