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
  forbidden: { title: "Not permitted", code: -32001 },
};
export const rpcErrorCatalog = createProblemCatalog(
  "urn:forge-ahead:rpc",
  builtinDefinitions,
);

/** A built-in RPC error name; every resolved catalog maps each one. */
export type BuiltinErrorName = keyof typeof builtinDefinitions;

type HandlerBuiltinErrorName = Exclude<
  BuiltinErrorName,
  "parse-error" | "invalid-request" | "method-not-found"
>;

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

/** A resolved error catalog: total over built-ins and validated app names. */
export type ResolvedErrors<ApplicationName extends string = string> = {
  readonly builtin: Readonly<Record<BuiltinErrorName, ErrorMember>>;
  /** Narrow a handler-reported name to one it may report, or `undefined`. */
  reportable(
    name: string,
  ): ApplicationName | HandlerBuiltinErrorName | undefined;
  /** Look up a name present in this catalog or a built-in name. */
  member(name: ApplicationName | BuiltinErrorName): ErrorMember;
};

/** Validate app definitions once; invalid catalogs fail at construction. */
export function resolveErrors<
  const Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(definitions?: Catalog): ResolvedErrors<Extract<keyof Catalog, string>> {
  const reportableNames = new Set<string>([
    "invalid-params",
    "internal-error",
    "command-failed",
    "forbidden",
  ]);
  const isApplicationName = (
    name: string,
  ): name is Extract<keyof Catalog, string> => reportableNames.has(name);
  const builtin: Record<BuiltinErrorName, ErrorMember> = {
    "parse-error": {
      code: builtinDefinitions["parse-error"].code,
      message: builtinDefinitions["parse-error"].title,
    },
    "invalid-request": {
      code: builtinDefinitions["invalid-request"].code,
      message: builtinDefinitions["invalid-request"].title,
    },
    "method-not-found": {
      code: builtinDefinitions["method-not-found"].code,
      message: builtinDefinitions["method-not-found"].title,
    },
    "invalid-params": {
      code: builtinDefinitions["invalid-params"].code,
      message: builtinDefinitions["invalid-params"].title,
    },
    "internal-error": {
      code: builtinDefinitions["internal-error"].code,
      message: builtinDefinitions["internal-error"].title,
    },
    "command-failed": {
      code: builtinDefinitions["command-failed"].code,
      message: builtinDefinitions["command-failed"].title,
    },
    forbidden: {
      code: builtinDefinitions.forbidden.code,
      message: builtinDefinitions.forbidden.title,
    },
  };
  const members: Record<string, ErrorMember> = Object.assign(
    Object.create(null),
    builtin,
  );
  const internalError = builtin["internal-error"];
  const codes = new Set<number>();
  for (const [name, entry] of Object.entries(definitions ?? {})) {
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
      reportableNames.add(name);
      codes.add(code);
    }
    members[name] = member;
  }
  const isHandlerBuiltin = (name: string): name is HandlerBuiltinErrorName =>
    isBuiltin(name) && !handlerReserved.has(name);
  return {
    builtin,
    reportable: (name) => {
      if (handlerReserved.has(name)) return undefined;
      if (isHandlerBuiltin(name)) return name;
      if (isApplicationName(name)) return name;
      return undefined;
    },
    member: (name) => members[name] ?? internalError,
  };
}
