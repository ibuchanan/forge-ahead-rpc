import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import { isJsonValue } from "./error-metadata";
import { handlerReserved, type PublicError, resolveErrors } from "./errors";

/** A public failure name with optional handler-supplied JSON `data`. */
export type ExecutionFailure = { name: string; data?: unknown };

type Validator = (value: unknown) => boolean;
type Handler<Context> = (
  params: never,
  context: Context,
) => Promise<Result<unknown, unknown>>;
export type Options<Context> = {
  handlers: Record<string, Handler<Context>>;
  /** Named app definitions can override built-in titles (not codes) and register failures. */
  errorCatalog?: Record<string, CatalogProblemDefinition>;
  inputValidators: Record<string, Validator>;
  outputValidators: Record<string, Validator>;
  critical?: (method: string) => boolean;
};

/** Execute one catalog command without JSON-RPC framing. */
export function createExecutor<Context>(options: Options<Context>) {
  return executor(options, resolveErrors(options.errorCatalog));
}

/** Accept only a catalog name, optionally with plain JSON data; never copy anything else. */
function handlerFailure(
  error: unknown,
  errors: ReadonlyMap<string, PublicError>,
): ExecutionFailure {
  const explicit =
    error && typeof error === "object" && !Array.isArray(error)
      ? (error as Record<string, unknown>)
      : undefined;
  const name = explicit ? explicit["name"] : error;
  if (
    typeof name !== "string" ||
    handlerReserved.has(name) ||
    !errors.has(name)
  )
    return { name: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { name };
  const data = explicit["data"];
  return isJsonValue(data, new Set())
    ? { name, data }
    : { name: "internal-error" };
}

export function executor<Context>(
  options: Options<Context>,
  errors: ReadonlyMap<string, PublicError>,
) {
  return async (
    method: string,
    params: unknown,
    context: Context,
  ): Promise<Result<unknown, ExecutionFailure>> => {
    const failure = (name: string) => err({ name });
    const handler = Object.hasOwn(options.handlers, method)
      ? options.handlers[method]
      : undefined;
    const input = Object.hasOwn(options.inputValidators, method)
      ? options.inputValidators[method]
      : undefined;
    const output = Object.hasOwn(options.outputValidators, method)
      ? options.outputValidators[method]
      : undefined;
    if (!handler || !input || !output) return failure("method-not-found");
    try {
      if (!input(params)) return failure("invalid-params");
      const result = await handler(params as never, context);
      if (result.isErr()) return err(handlerFailure(result.error, errors));
      return output(result.value)
        ? ok(result.value)
        : failure("internal-error");
    } catch {
      return failure("internal-error");
    }
  };
}
