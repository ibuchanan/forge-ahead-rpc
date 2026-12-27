import {
  type CatalogProblemDefinition,
  createProblemCatalog,
  defineProblem,
  type DomainProblemDetails,
  type ProblemCatalog,
  type ProblemDefinition,
} from "@forge-ahead/errors";
import { catalogInvalid } from "./configuration-error";

export type ErrorMember = { code: number; message: string; data?: unknown };
export type ErrorFailure<Name extends string = string> = {
  kind: Name;
  data?: unknown;
};

const builtinDefinitions = {
  "parse-error": { title: "Parse error", code: -32700 },
  "invalid-request": { title: "Invalid request", code: -32600 },
  "method-not-found": { title: "Method not found", code: -32601 },
  "invalid-params": { title: "Invalid params", code: -32602 },
  "internal-error": { title: "Internal error", code: -32603 },
  "command-failed": { title: "Command failed", code: -32000 },
  forbidden: { title: "Not permitted", code: -32001 },
};
const rpcProblemBase = "urn:forge-ahead:rpc";
let publicCatalog: ProblemCatalog | undefined;
export const rpcErrorCatalog: ProblemCatalog = Object.freeze({
  get(nameOrType: string) {
    publicCatalog ??= createProblemCatalog(rpcProblemBase, builtinDefinitions);
    return publicCatalog.get(nameOrType);
  },
});

/** Project a registered RPC failure name or wire code to Problem Details. */
export function resolveRpcProblem(
  failure: string | number,
  errorCatalog?: Record<string, CatalogProblemDefinition>,
  occurrence?: { detail?: string; instance?: string },
): DomainProblemDetails | undefined {
  const { byName, namesByCode } = getResolvedCatalog(errorCatalog);
  const name = typeof failure === "number" ? namesByCode.get(failure) : failure;
  const problem = name === undefined ? undefined : byName.get(name)?.problem;
  const { detail, instance } = occurrence ?? {};
  return problem?.create(
    detail ?? problem.title,
    instance === undefined ? undefined : { instance },
  );
}

/** A built-in RPC error name; every resolved catalog maps each one. */
export type BuiltinErrorName = keyof typeof builtinDefinitions;

export const isBuiltinErrorName = (name: string): name is BuiltinErrorName =>
  Object.hasOwn(builtinDefinitions, name);

type HandlerBuiltinErrorName = Exclude<
  BuiltinErrorName,
  "parse-error" | "invalid-request" | "method-not-found"
>;
export type ReportableErrorName<ApplicationName extends string = string> =
  ApplicationName | HandlerBuiltinErrorName;

/** Built-in names that only the dispatcher may report, never a handler. */
const handlerReserved: ReadonlySet<string> = new Set<BuiltinErrorName>([
  "parse-error",
  "invalid-request",
  "method-not-found",
]);
const validTitle = (title: unknown): title is string =>
  typeof title === "string" && /^[\x20-\x7e]{1,120}$/.test(title);

type ResolvedEntry = { code: number; problem: ProblemDefinition };

function resolveCatalog(
  definitions?: Record<string, CatalogProblemDefinition>,
) {
  const byName = new Map<string, ResolvedEntry>();
  const namesByCode = new Map<number, string>();
  function add(
    name: string,
    code: number,
    title: string,
    entry: CatalogProblemDefinition,
  ) {
    const reference = entry.type ?? name;
    const { status } = entry;
    const type = /^[a-z][a-z\d+.-]*:/i.test(reference)
      ? reference
      : `${rpcProblemBase}/${reference.replace(/^\/+/, "")}`;
    const problem = defineProblem({
      type,
      title,
      code,
      ...(status === undefined ? {} : { status }),
    });
    byName.set(name, { code, problem });
    namesByCode.set(code, name);
  }
  for (const [name, entry] of Object.entries(builtinDefinitions)) {
    add(name, entry.code, entry.title, entry);
  }
  for (const [name, entry] of Object.entries(definitions ?? {})) {
    const standard = byName.get(name);
    const code = entry?.code;
    const title = entry?.title;
    if (
      !entry ||
      !validTitle(title) ||
      typeof code !== "number" ||
      !Number.isInteger(code) ||
      (standard
        ? code !== standard.code
        : code < -32099 || code > -32002 || namesByCode.has(code))
    ) {
      const reason = "invalid application error mapping";
      throw catalogInvalid({ where: name, reason }, reason);
    }
    add(name, code, title, entry);
  }
  return { byName, namesByCode };
}

let builtinCatalog: ReturnType<typeof resolveCatalog> | undefined;
const resolvedCatalogs = new WeakMap<
  object,
  ReturnType<typeof resolveCatalog>
>();

function getResolvedCatalog(
  definitions?: Record<string, CatalogProblemDefinition>,
) {
  if (definitions === undefined) {
    builtinCatalog ??= resolveCatalog();
    return builtinCatalog;
  }
  const cached = resolvedCatalogs.get(definitions);
  if (cached) return cached;
  const resolved = resolveCatalog(definitions);
  resolvedCatalogs.set(definitions, resolved);
  return resolved;
}

/** A resolved error catalog: total over built-ins and validated app names. */
export type ResolvedErrors<ApplicationName extends string = string> = {
  /** Narrow a handler-reported name to one it may report, or `undefined`. */
  reportable(
    name: string,
  ): ApplicationName | HandlerBuiltinErrorName | undefined;
  /** Look up a name present in this catalog or a built-in name. */
  member(name: ApplicationName | BuiltinErrorName): ErrorMember;
  /** Find the registered name for a wire code. */
  nameByCode(code: number): ApplicationName | BuiltinErrorName | undefined;
};

/** Convert a named internal failure to its public JSON-RPC error member. */
export function errorMember(
  errors: ResolvedErrors,
  failure: ErrorFailure,
): ErrorMember {
  return {
    ...errors.member(failure.kind),
    ...(Object.hasOwn(failure, "data") && { data: failure.data }),
  };
}

/** Validate app definitions once; invalid catalogs fail at construction. */
export function resolveErrors<
  const Catalog extends Record<string, CatalogProblemDefinition> = Record<
    never,
    never
  >,
>(definitions?: Catalog): ResolvedErrors<Extract<keyof Catalog, string>> {
  type ApplicationName = Extract<keyof Catalog, string>;
  const { byName, namesByCode } = getResolvedCatalog(definitions);
  return {
    nameByCode: (code) =>
      namesByCode.get(code) as ApplicationName | BuiltinErrorName | undefined,
    reportable: (name) =>
      byName.has(name) && !handlerReserved.has(name)
        ? (name as ReportableErrorName<ApplicationName>)
        : undefined,
    member(name) {
      const entry = byName.get(name);
      if (!entry) throw new Error(`Unregistered RPC error: ${name}`);
      return { code: entry.code, message: entry.problem.title };
    },
  };
}
