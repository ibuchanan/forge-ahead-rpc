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
export type Options<Context> = {
  handlers: Record<string, Handler<Context>>;
  /** Named app definitions can override built-in titles (not codes) and register failures. */
  errorCatalog?: Record<string, CatalogProblemDefinition>;
  inputValidators: Record<string, Validator>;
  outputValidators: Record<string, Validator>;
  /** Declared remediation action names by Command. Omission declares none. */
  remediationActions?: Readonly<Record<string, readonly string[]>>;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the hint contract excludes C0 and C1 controls.
const controlCharacter = /[\x00-\x1f\x7f-\x9f]/;

function validHint(hint: unknown, actions: readonly string[]): boolean {
  if (!isPlainRecord(hint) || Reflect.ownKeys(hint).length !== 2) return false;
  const action = Object.getOwnPropertyDescriptor(hint, "action")?.value;
  const message = Object.getOwnPropertyDescriptor(hint, "message")?.value;
  return (
    Object.prototype.propertyIsEnumerable.call(hint, "action") &&
    Object.prototype.propertyIsEnumerable.call(hint, "message") &&
    typeof action === "string" &&
    actions.includes(action) &&
    typeof message === "string" &&
    message.length >= 1 &&
    message.length <= 500 &&
    !controlCharacter.test(message)
  );
}

function checkHandlerHint(data: unknown, actions: readonly string[]): unknown {
  if (!isPlainRecord(data)) return data;
  const hint = Object.getOwnPropertyDescriptor(data, "remediation");
  if (
    !hint ||
    (hint.enumerable && actions.length && validHint(hint.value, actions))
  )
    return data;
  return Object.fromEntries(
    Object.keys(data)
      .filter((key) => key !== "remediation")
      .map((key) => [key, data[key]]),
  );
}

/** Accept only a catalog name, optionally with plain JSON data; never copy anything else. */
function handlerFailure<ApplicationName extends string>(
  error: unknown,
  definitions: Record<string, CatalogProblemDefinition> | undefined,
  actions: readonly string[],
): ErrorFailure<ReportableErrorName<ApplicationName>> {
  const explicit = isPlainObject(error) ? error : undefined;
  const reported = explicit ? explicit["name"] : error;
  const name =
    typeof reported === "string"
      ? reportableErrorName<ApplicationName>(reported, definitions)
      : undefined;
  if (!name) return { name: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { name };
  const data = checkHandlerHint(explicit["data"], actions);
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
>(options: Options<Context> & { errorCatalog?: Catalog }) {
  type ApplicationName = Extract<keyof Catalog, string>;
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
      if (result.isErr()) {
        const actions = options.remediationActions;
        return err(
          handlerFailure<ApplicationName>(
            result.error,
            options.errorCatalog,
            actions && Object.hasOwn(actions, method)
              ? (actions[method] ?? [])
              : [],
          ),
        );
      }
      return output(result.value)
        ? ok(result.value)
        : failure("internal-error");
    } catch {
      return failure("internal-error");
    }
  };
  return { execute, routable };
}
