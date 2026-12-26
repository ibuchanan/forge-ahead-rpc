import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import {
  type BuiltinErrorName,
  type ResolvedErrors,
  resolveErrors,
} from "./errors";
import { isJsonValue, isPlainObject } from "./shapes";

/**
 * A public failure name with optional handler-supplied JSON `data`.
 * The name is a built-in error name or one of the error catalog's application names.
 */
export type ExecutionFailure<ApplicationName extends string = never> = {
  name: BuiltinErrorName | ApplicationName;
  data?: unknown;
};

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
  // Validated names come only from `reportable`: built-in names or this catalog's keys.
  return executor(options, resolveErrors<Catalog>(options.errorCatalog))
    .execute;
}

/** Accept only a catalog name, optionally with plain JSON data; never copy anything else. */
function handlerFailure<ApplicationName extends string>(
  error: unknown,
  errors: ResolvedErrors<ApplicationName>,
): ExecutionFailure<ApplicationName> {
  const explicit = isPlainObject(error) ? error : undefined;
  const reported = explicit ? explicit["name"] : error;
  const name =
    typeof reported === "string" ? errors.reportable(reported) : undefined;
  if (!name) return { name: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { name };
  const data = explicit["data"];
  return isJsonValue(data) ? { name, data } : { name: "internal-error" };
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
export function executor<Context, ApplicationName extends string>(
  options: Options<Context>,
  errors: ResolvedErrors<ApplicationName>,
) {
  const commands = routableCommands(options);
  const routable = (method: string) => commands.has(method);
  const execute = async (
    method: string,
    params: unknown,
    context: Context,
  ): Promise<Result<unknown, ExecutionFailure<ApplicationName>>> => {
    const failure = (name: BuiltinErrorName) => err({ name });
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
