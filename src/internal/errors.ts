import {
  type CatalogProblemDefinition,
  createProblemCatalog,
  type DomainProblemDetails,
} from "@forge-ahead/errors";
export type ErrorMember = { code: number; message: string; data?: unknown };
export type ErrorFailure<Name extends string = string> = {
  name: Name;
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
export const rpcErrorCatalog = createProblemCatalog(
  rpcProblemBase,
  builtinDefinitions,
);

/** Project a registered RPC failure name or wire code to Problem Details. */
export function resolveRpcProblem(
  failure: string | number,
  errorCatalog?: Record<string, CatalogProblemDefinition>,
  occurrence?: { detail?: string; instance?: string },
): DomainProblemDetails | undefined {
  const errors = resolveErrors(errorCatalog);
  const name =
    typeof failure === "number" ? errors.nameByCode(failure) : failure;
  if (name === undefined) return undefined;

  const entry = Object.hasOwn(errorCatalog ?? {}, name)
    ? errorCatalog?.[name]
    : undefined;
  const problem = entry
    ? createProblemCatalog(rpcProblemBase, { [name]: entry }).get(name)
    : isBuiltin(name)
      ? rpcErrorCatalog.get(name)
      : undefined;
  const { detail, instance } = occurrence ?? {};
  return problem?.create(
    detail ?? problem.title,
    instance === undefined ? undefined : { instance },
  );
}

/** A built-in RPC error name; every resolved catalog maps each one. */
export type BuiltinErrorName = keyof typeof builtinDefinitions;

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
const isBuiltin = (name: string): name is BuiltinErrorName =>
  Object.hasOwn(builtinDefinitions, name);
const validTitle = (title: unknown): title is string =>
  typeof title === "string" && /^[\x20-\x7e]{1,120}$/.test(title);

function validApplicationCode(
  code: unknown,
  standard: ErrorMember | undefined,
  members: Readonly<Record<string, ErrorMember>>,
): code is number {
  if (typeof code !== "number" || !Number.isInteger(code)) return false;
  if (standard) return code === standard.code;
  return (
    code >= -32099 &&
    code <= -32002 &&
    !Object.values(members).some((member) => member.code === code)
  );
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
  /** Find the registered name for a wire code. */
  nameByCode(code: number): ApplicationName | BuiltinErrorName | undefined;
};

/** Narrow a handler-reported name without resolving wire error members. */
export function reportableErrorName<ApplicationName extends string>(
  name: string,
  definitions?: Record<string, CatalogProblemDefinition>,
): ReportableErrorName<ApplicationName> | undefined {
  return (Object.hasOwn(builtinDefinitions, name) ||
    Object.hasOwn(definitions ?? {}, name)) &&
    !handlerReserved.has(name)
    ? (name as ApplicationName | HandlerBuiltinErrorName)
    : undefined;
}

/** Convert a named internal failure to its public JSON-RPC error member. */
export function errorMember(
  errors: ResolvedErrors,
  failure: ErrorFailure,
): ErrorMember {
  return {
    ...errors.member(failure.name as BuiltinErrorName),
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
  const members = Object.assign(
    Object.create(null) as Record<string, ErrorMember>,
    Object.fromEntries(
      Object.entries(builtinDefinitions).map(([name, { code, title }]) => [
        name,
        { code, message: title },
      ]),
    ),
  );
  for (const [name, entry] of Object.entries(definitions ?? {})) {
    const standard = isBuiltin(name) ? members[name] : undefined;
    const code = entry?.code;
    if (
      !entry ||
      !validTitle(entry.title) ||
      !validApplicationCode(code, standard, members)
    )
      throw new Error("invalid application error mapping");
    members[name] = { code, message: entry.title };
  }
  const namesByCode = new Map(
    Object.entries(members).map(([name, { code }]) => [
      code,
      name as Extract<keyof Catalog, string> | BuiltinErrorName,
    ]),
  );
  return {
    nameByCode: (code) => namesByCode.get(code),
    builtin: members as Readonly<Record<BuiltinErrorName, ErrorMember>>,
    reportable: (name) =>
      Object.hasOwn(members, name) && !handlerReserved.has(name)
        ? (name as Extract<keyof Catalog, string> | HandlerBuiltinErrorName)
        : undefined,
    member: (name) => members[name] as ErrorMember,
  };
}
