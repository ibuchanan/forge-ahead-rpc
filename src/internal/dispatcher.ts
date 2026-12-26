import type { CatalogProblemDefinition, Result } from "@forge-ahead/errors";
import type { DispatchAudit } from "./audit";
import { admissionPipeline, type Response } from "./dispatch";
import type { ExecutionFailure, Options } from "./executor";

/** In-memory single-call JSON-RPC 2.0 subset. Context is supplied by the caller, never the request. */
export function createDispatcher<Context>(
  options: Options<Context>,
): (
  request: unknown,
  context: Context,
  audit?: DispatchAudit,
) => Promise<Response> {
  return admissionPipeline(options, () => ({})).dispatch;
}

/** Execute one catalog command without JSON-RPC framing; failure names are typed by the catalog's keys. */
export function createExecutor<
  Context,
  Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(
  options: Options<Context> & { errorCatalog?: Catalog },
): (
  method: string,
  params: unknown,
  context: Context,
) => Promise<
  Result<unknown, ExecutionFailure<Extract<keyof Catalog, string>>>
> {
  return admissionPipeline<Context, Catalog>(options, () => ({})).execute;
}
