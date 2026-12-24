import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import { isJsonValue } from "./error-metadata";
import { handlerReserved, resolveErrors } from "./errors";
import { type ErrorMember, isPlainObject } from "./shapes";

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
  return executor(options, resolveErrors(options.errorCatalog)).execute;
}

/** Accept only a catalog name, optionally with plain JSON data; never copy anything else. */
function handlerFailure(
  error: unknown,
  errors: ReadonlyMap<string, ErrorMember>,
): ExecutionFailure {
  const explicit = isPlainObject(error) ? error : undefined;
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

type Command<Context> = {
  handler: Handler<Context>;
  input: Validator;
  output: Validator;
};

/** Routable Commands: own handler, input validator, and output validator entries. */
function routableCommands<Context>({
  handlers,
  inputValidators,
  outputValidators,
}: Options<Context>): ReadonlyMap<string, Command<Context>> {
  const own = <T>(table: Record<string, T>, method: string) =>
    Object.hasOwn(table, method) ? table[method] : undefined;
  const commands = new Map<string, Command<Context>>();
  for (const method of Object.getOwnPropertyNames(handlers)) {
    const handler = own(handlers, method);
    const input = own(inputValidators, method);
    const output = own(outputValidators, method);
    if (handler && input && output)
      commands.set(method, { handler, input, output });
  }
  return commands;
}

/** Build the routable Command table once; run Commands and answer routability from it. */
export function executor<Context>(
  options: Options<Context>,
  errors: ReadonlyMap<string, ErrorMember>,
) {
  const commands = routableCommands(options);
  const routable = (method: string) => commands.has(method);
  const execute = async (
    method: string,
    params: unknown,
    context: Context,
  ): Promise<Result<unknown, ExecutionFailure>> => {
    const failure = (name: string) => err({ name });
    const command = commands.get(method);
    if (!command) return failure("method-not-found");
    const { handler, input, output } = command;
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
  return { execute, routable };
}
