import {
  type CatalogProblemDefinition,
  createProblemCatalog,
} from "@forge-ahead/errors";
import type { ErrorMember } from "./shapes";

const builtinDefinitions = {
  "parse-error": { title: "Parse error", code: -32700 },
  "invalid-request": { title: "Invalid request", code: -32600 },
  "method-not-found": { title: "Method not found", code: -32601 },
  "invalid-params": { title: "Invalid params", code: -32602 },
  "internal-error": { title: "Internal error", code: -32603 },
  "command-failed": { title: "Command failed", code: -32000 },
  forbidden: { title: "Forbidden", code: -32001 },
};
export const rpcErrorCatalog = createProblemCatalog(
  "urn:forge-ahead:rpc",
  builtinDefinitions,
);

/** A built-in RPC error name; every resolved catalog maps each one. */
export type BuiltinErrorName = keyof typeof builtinDefinitions;
declare const validatedApplicationName: unique symbol;
/** An application error name validated against a resolved catalog. */
export type ApplicationErrorName = string & {
  readonly [validatedApplicationName]: true;
};
export type ErrorName = BuiltinErrorName | ApplicationErrorName;

/** Built-in names that only the dispatcher may report, never a handler. */
const handlerReserved: ReadonlySet<string> = new Set<BuiltinErrorName>([
  "parse-error",
  "invalid-request",
  "method-not-found",
]);
const isBuiltin = (name: string): name is BuiltinErrorName =>
  Object.hasOwn(builtinDefinitions, name);
const validTitle = (title: unknown): title is string =>
  typeof title === "string" && /^[\x20-\x7e]{1,120}$/.test(title);

function validApplicationCode(
  code: unknown,
  standard: ErrorMember | undefined,
  usedCodes: ReadonlySet<number>,
): code is number {
  if (typeof code !== "number" || !Number.isInteger(code)) return false;
  if (standard) return code === standard.code;
  return code >= -32099 && code <= -32002 && !usedCodes.has(code);
}

/** A resolved error catalog: total over built-in names, validated for application names. */
export type ResolvedErrors = {
  readonly builtin: Readonly<Record<BuiltinErrorName, ErrorMember>>;
  /** Narrow a handler-reported name to one it may report, or `undefined`. */
  reportable(name: string): ErrorName | undefined;
  member(name: ErrorName): ErrorMember;
};

/** Validate app definitions once; invalid catalogs fail at construction. */
export function resolveErrors(
  definitions: Record<string, CatalogProblemDefinition> = {},
): ResolvedErrors {
  const builtin = Object.fromEntries(
    Object.entries(builtinDefinitions).map(([name, { code, title }]) => [
      name,
      { code, message: title },
    ]),
  ) as Record<BuiltinErrorName, ErrorMember>;
  const application = new Map<string, ErrorMember>();
  const codes = new Set<number>();
  for (const [name, entry] of Object.entries(definitions)) {
    const standard = isBuiltin(name) ? builtin[name] : undefined;
    const code = entry?.code;
    if (
      !entry ||
      !validTitle(entry.title) ||
      !validApplicationCode(code, standard, codes)
    )
      throw new Error("invalid application error mapping");
    const member = { code, message: entry.title };
    if (isBuiltin(name)) builtin[name] = member;
    else {
      application.set(name, member);
      codes.add(code);
    }
  }
  return {
    builtin,
    reportable: (name) =>
      handlerReserved.has(name)
        ? undefined
        : isBuiltin(name) || application.has(name)
          ? (name as ErrorName)
          : undefined,
    // An ApplicationErrorName only comes from `reportable`, so it is always mapped.
    member: (name) =>
      isBuiltin(name) ? builtin[name] : (application.get(name) as ErrorMember),
  };
}
