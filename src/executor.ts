import {
  type CatalogProblemDefinition,
  err,
  ok,
  type Result,
} from "@forge-ahead/errors";
import {
  type BuiltinErrorName,
  type ErrorFailure,
  type ReportableErrorName,
  reportableErrorName,
  resolveErrors,
} from "./errors";
import { createRemediation, type RemediationOptions } from "./remediation";
import { isJsonValue, isPlainObject } from "./shapes";

/**
 * A public failure name with optional handler-supplied JSON `data`.
 * The name is a built-in error name or one of the error catalog's application names.
 */
export type ExecutionFailure<ApplicationName extends string = never> =
  ErrorFailure<BuiltinErrorName | ApplicationName>;

type Validator = (value: unknown) => boolean;
type Handler<Context> = (
  params: never,
  context: Context,
) => Promise<Result<unknown, unknown>>;

export type Options<Context> = RemediationOptions & {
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
  // Validate catalog definitions at the public construction boundary.
  resolveErrors<Catalog>(options.errorCatalog);
  return executor<Context, Catalog>(options).execute;
}

/** Accept only a catalog name, optionally with plain JSON data; never copy anything else. */
function handlerFailure<ApplicationName extends string>(
  error: unknown,
  definitions: Record<string, CatalogProblemDefinition> | undefined,
  sanitizeData: (data: unknown) => unknown,
): ErrorFailure<ReportableErrorName<ApplicationName>> {
  const explicit = isPlainObject(error) ? error : undefined;
  const reported = explicit ? explicit["name"] : error;
  const name =
    typeof reported === "string"
      ? reportableErrorName<ApplicationName>(reported, definitions)
      : undefined;
  if (!name) return { name: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { name };
  const data = sanitizeData(explicit["data"]);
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
export function executor<
  Context,
  const Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(
  options: Options<Context> & { errorCatalog?: Catalog },
  remediation = createRemediation(options),
) {
  type ApplicationName = Extract<keyof Catalog, string>;
  const commands = routableCommands(options);
  const routable = (method: string) => commands.has(method);
  const execute = async (
    method: string,
    params: unknown,
    context: Context,
    entry: "execute" | "dispatch" | "invoke" = "execute",
  ): Promise<Result<unknown, ExecutionFailure<ApplicationName>>> => {
    const failure = (name: BuiltinErrorName) => err({ name });
    const command = commands.get(method);
    if (!command) return failure("method-not-found");
    const { handler, input, output } = command;
    try {
      if (!input(params))
        return err(
          remediation.preHandlerFailure({
            method,
            name: "invalid-params",
            entry,
          }),
        );
      const result = await handler(params as never, context);
      if (result.isErr())
        return err(
          handlerFailure<ApplicationName>(
            result.error,
            options.errorCatalog,
            (data) => remediation.handlerData(method, data),
          ),
        );
      return output(result.value)
        ? ok(result.value)
        : failure("internal-error");
    } catch {
      return failure("internal-error");
    }
  };
  return { execute, routable };
}
