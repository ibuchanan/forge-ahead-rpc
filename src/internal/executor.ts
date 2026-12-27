import {
  type CatalogProblemDefinition,
  err,
  isProblemDetailsWithCode,
  ok,
  type Result,
} from "@forge-ahead/errors";
import type {
  BuiltinErrorName,
  ErrorFailure,
  ReportableErrorName,
  ResolvedErrors,
} from "./errors";
import type { createRemediation, RemediationOptions } from "./remediation";
import { isJsonValue, isPlainObject, ownValue } from "./shapes";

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

export type DispatcherOptions<Context> = RemediationOptions & {
  handlers: Record<string, Handler<Context>>;
  /** Named app definitions can override built-in titles (not codes) and register failures. */
  errorCatalog?: Record<string, CatalogProblemDefinition>;
  inputValidators: Record<string, Validator>;
  outputValidators: Record<string, Validator>;
  critical?: (method: string) => boolean;
};

/** Normalize a coded problem or named failure without copying private members. */
function handlerFailure<ApplicationName extends string>(
  error: unknown,
  errors: ResolvedErrors<ApplicationName>,
  sanitizeData: (data: unknown) => unknown,
): ErrorFailure<ReportableErrorName<ApplicationName>> {
  if (isProblemDetailsWithCode(error)) {
    const registered = errors.nameByCode(error.code);
    const name =
      registered === undefined ? undefined : errors.reportable(registered);
    return { kind: name ?? "command-failed" };
  }
  const explicit = isPlainObject(error) ? error : undefined;
  const reported = explicit ? explicit["name"] : error;
  const kind =
    typeof reported === "string" ? errors.reportable(reported) : undefined;
  if (!kind) return { kind: "command-failed" };
  if (!explicit || !Object.hasOwn(explicit, "data")) return { kind };
  const data = sanitizeData(explicit["data"]);
  return isJsonValue(data) ? { kind, data } : { kind: "internal-error" };
}

type Command<Context> = {
  handler: Handler<Context>;
  input: Validator;
  output: Validator;
};

/** Routable Commands: own handler, input validator, and output validator entries. */
export function routableCommands<Context>({
  handlers,
  inputValidators,
  outputValidators,
}: DispatcherOptions<Context>): ReadonlyMap<string, Command<Context>> {
  const commands = new Map<string, Command<Context>>();
  for (const method of Object.getOwnPropertyNames(handlers)) {
    const handler = ownValue(handlers, method);
    const input = ownValue(inputValidators, method);
    const output = ownValue(outputValidators, method);
    if (handler && input && output)
      commands.set(method, { handler, input, output });
  }
  return commands;
}

/** Execute using the supplied routable Command table. */
export function executor<
  Context,
  const Catalog extends Record<string, CatalogProblemDefinition>,
>(
  commands: ReadonlyMap<string, Command<Context>>,
  remediation: ReturnType<typeof createRemediation>,
  errors: ResolvedErrors<Extract<keyof Catalog, string>>,
) {
  type ApplicationName = Extract<keyof Catalog, string>;
  return async (
    method: string,
    params: unknown,
    context: Context,
    invalidParams: () => ExecutionFailure,
  ): Promise<Result<unknown, ExecutionFailure<ApplicationName>>> => {
    const command = commands.get(method);
    if (!command) return err({ kind: "method-not-found" });
    const { handler, input, output } = command;
    if (!input(params)) return err(invalidParams());
    const result = await handler(params as never, context);
    if (result.isErr())
      return err(
        handlerFailure<ApplicationName>(result.error, errors, (data) =>
          remediation.handlerData(method, data),
        ),
      );
    return output(result.value)
      ? ok(result.value)
      : err({ kind: "internal-error" });
  };
}
