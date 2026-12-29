import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { err, ok, type Result } from "@forge-ahead/errors";
import { type Catalog, parseCatalog } from "./internal/catalog";
import { fail } from "./internal/catalog-validation";
import {
  configInvalid,
  contractDrift,
  type RpcConfigurationError,
  type RpcContractDriftEntry,
} from "./internal/configuration-error";
import { generateExternalSchema } from "./internal/external-schema";
import { checkTypeName, emitSchemaType } from "./internal/generator-schema";
import { buildValidatorModule } from "./internal/validator-module";

// A literal __proto__ key sets the prototype; a computed key creates data.
function emitTable(
  entries: Iterable<readonly [string, string]>,
  pretty = false,
) {
  const properties = Array.from(entries, ([name, value]) => {
    const key = JSON.stringify(name);
    return `${name === "__proto__" ? `[${key}]` : key}: ${value}`;
  });
  if (!properties.length) return "{}";
  return pretty
    ? `{\n  ${properties.join(",\n").replaceAll("\n", "\n  ")}\n}`
    : `{ ${properties.join(", ")} }`;
}

const emitDataTable = (entries: Iterable<readonly [string, unknown]>) =>
  emitTable(
    Array.from(
      entries,
      ([name, value]) => [name, JSON.stringify(value, null, 2)] as const,
    ),
    true,
  );

export type ValidatorOptions = { components?: readonly string[] };
export type FileValidatorOptions = ValidatorOptions & {
  schemas?: Readonly<Record<string, { path: string; out: string }>>;
};

/** Generate reviewable artifacts from the bounded OpenRPC 1.3.2 / JSON Schema draft-07 profile. */
export function generateContract(
  document: unknown,
  source: string,
  validatorsOption?: ValidatorOptions,
) {
  return emitContract(parseCatalog(document), source, validatorsOption);
}

function emitContract(
  catalog: Catalog,
  source: string,
  validatorsOption?: ValidatorOptions,
) {
  const components = selectComponents(
    catalog.componentSchemas,
    validatorsOption,
  );
  const heading = `// Generated from ${source}; do not edit.\n`;
  return {
    "contract.ts": buildContractTypes(catalog, components, heading),
    ...buildValidators(catalog, components, heading),
    "reviewed-policy.ts": buildReviewedPolicy(catalog, heading),
    "remediation.ts": buildRemediation(catalog, heading),
  };
}

function selectComponents(
  componentSchemas: Catalog["componentSchemas"],
  validatorsOption?: ValidatorOptions,
) {
  const selected = new Set<string>();
  return (validatorsOption?.components ?? []).map((name) => {
    const where = "validators.components";
    const schema = componentSchemas.get(name);
    if (!schema) throw configInvalid(`${where}: unknown component ${name}`);
    if (selected.has(name))
      throw configInvalid(`${where}: duplicate component ${name}`);
    checkTypeName(name, where, "component");
    selected.add(name);
    return { name, schema, validator: `validate${name}` };
  });
}

type SelectedComponents = ReturnType<typeof selectComponents>;

function buildValidators(
  { methods, notifications }: Catalog,
  components: SelectedComponents,
  heading: string,
) {
  const notificationSchemas = notifications.map(({ name, payload }, index) => ({
    name: `notification${index}`,
    key: `rpc-notification-${index}`,
    schema: {
      type: "object",
      required: ["jsonrpc", "method", "params"],
      additionalProperties: false,
      properties: {
        jsonrpc: { const: "2.0" },
        method: { const: name },
        params: payload,
      },
    },
  }));
  const validators = buildValidatorModule(
    [
      ...methods.flatMap(({ input, output }, index) => [
        { name: `input${index}`, key: `rpc-input-${index}`, schema: input },
        { name: `output${index}`, key: `rpc-output-${index}`, schema: output },
      ]),
      ...components.map(({ name, schema, validator }) => ({
        name: validator,
        key: `rpc-component-${name}`,
        schema,
      })),
      ...notificationSchemas,
    ],
    [
      ...(
        [
          ["input", "params"],
          ["output", "result"],
        ] as const
      ).map(([kind, field]) => ({
        name: `${kind}Validators`,
        type: `{ [M in keyof Commands]: Validate<Commands[M]["${field}"]> }`,
        value: emitTable(methods.map(({ name }, i) => [name, `${kind}${i}`])),
      })),
      ...components.map(({ name, validator }) => ({
        name: validator,
        type: `Validate<Contract.${name}>`,
      })),
      ...(notifications.length
        ? [
            {
              name: "notificationValidators",
              type: '{ [N in keyof Notifications]: Validate<{ jsonrpc: "2.0"; method: N; params: Notifications[N] }> }',
              value: emitTable(
                notifications.map(({ name }, i) => [name, `notification${i}`]),
              ),
            },
          ]
        : []),
    ],
  );
  const componentImport = components.length
    ? 'import type * as Contract from "./contract";\n'
    : "";
  return {
    "validators.js": `${heading}${validators.code}`,
    "validators.d.ts": `${heading}import type { Commands${notifications.length ? ", Notifications" : ""} } from "./contract";\n${componentImport}type Validate<T> = (value: unknown) => value is T;\n${validators.declarations}`,
  };
}

function buildContractTypes(
  { methods, notifications, remediationDescriptions }: Catalog,
  components: SelectedComponents,
  heading: string,
) {
  const entries = methods.map(
    ({ name, input, output }) =>
      `${JSON.stringify(name)}: { params: ${emitSchemaType(input)}; result: ${emitSchemaType(output)} };`,
  );
  const userCommands = methods
    .filter(({ policy }) => policy?.execution === "asUser")
    .map(({ name }) => JSON.stringify(name));
  return [
    heading.slice(0, -1),
    'import type { DomainProblemDetails, Result, ResultAsync } from "@forge-ahead/errors";',
    'import type { RpcClientFailure } from "forge-ahead-rpc/client";',
    ...(userCommands.length
      ? [
          'import type { UserHandlerContext } from "forge-ahead-rpc/webtrigger";',
        ]
      : []),
    "",
    "export interface Commands {",
    ...entries.map((entry) => `  ${entry}`),
    "}",
    "export type HandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {",
    '  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;',
    "};",
    ...(userCommands.length
      ? [
          `type UserCommands = ${userCommands.join(" | ")};`,
          "export type ReviewedHandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {",
          '  [M in keyof Commands]: (params: Commands[M]["params"], context: M extends UserCommands ? UserHandlerContext<Context> : Context) => Promise<Result<Commands[M]["result"], Failure>>;',
          "};",
        ]
      : [
          "export type ReviewedHandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = HandlerMap<Context, Failure>;",
        ]),
    'export type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => ResultAsync<Commands[M]["result"], RpcClientFailure>;',
    ...(Object.keys(remediationDescriptions).length
      ? [
          "",
          'import type { remediationActions } from "./remediation";',
          "export type RemediationAction<M extends keyof Commands> = M extends keyof typeof remediationActions ? (typeof remediationActions)[M][number] : never;",
        ]
      : []),
    ...components.map(
      ({ name, schema }) => `export type ${name} = ${emitSchemaType(schema)};`,
    ),
    ...(notifications.length
      ? [
          "",
          "export interface Notifications {",
          ...notifications.map(
            ({ name, payload }) =>
              `  ${JSON.stringify(name)}: ${emitSchemaType(payload)};`,
          ),
          "}",
        ]
      : []),
    "",
  ].join("\n");
}

function buildReviewedPolicy({ reviewed }: Catalog, heading: string) {
  return `${heading}export const reviewedPolicy = ${emitDataTable(reviewed)} as const;\n`;
}

function buildRemediation(
  { remediationDescriptions }: Catalog,
  heading: string,
) {
  const descriptions = Object.entries(remediationDescriptions);
  const actions = emitDataTable(
    descriptions.map(
      ([name, messages]) => [name, Object.keys(messages)] as const,
    ),
  );
  return `${heading}export const remediationActions = ${actions} as const;\n${descriptions.length ? `export const remediationDescriptions = ${emitDataTable(descriptions)} as const;\n` : ""}`;
}

export type ContractDrift = Extract<
  RpcConfigurationError,
  { kind: "contract-drift" }
>;
export type {
  RpcCatalogIssue,
  RpcConfigurationError,
  RpcConfigurationErrorArgs,
  RpcConfigurationErrorKind,
  RpcConfigurationFailure,
  RpcContractDriftEntry,
} from "./internal/configuration-error";

/**
 * Write the catalog's artifacts, or check them without writing and return any
 * drift as an Err. Invalid configuration and unexpected failures still throw.
 */
export function generateContractFiles(options: {
  mode: "generate" | "check";
  spec: string;
  out: string;
  validators?: FileValidatorOptions;
}): Result<void, ContractDrift> {
  const { mode, spec, out, validators } = options;
  if (mode !== "generate" && mode !== "check")
    throw configInvalid(`Expected mode "generate" or "check", got ${mode}`);
  const files = planContractFiles(spec, out, validators);
  if (mode === "check") return checkContractFiles(files);
  writeContractFiles(files);
  return ok(undefined);
}

type ContractFilePlan = readonly (readonly [path: string, content: string])[];

function planContractFiles(
  spec: string,
  out: string,
  validators?: FileValidatorOptions,
): ContractFilePlan {
  const catalog = parseCatalog(readJson(spec));
  const contractFiles = Object.entries(
    emitContract(catalog, basename(spec), validators),
  ).map(([file, content]) => [join(out, file), content] as const);
  return [
    ...contractFiles,
    ...buildExternalFiles(
      contractFiles,
      catalog.componentSchemas,
      validators?.schemas,
    ),
  ];
}

function writeContractFiles(files: ContractFilePlan): void {
  for (const [path, content] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

function checkContractFiles(
  files: ContractFilePlan,
): Result<void, ContractDrift> {
  const drift: RpcContractDriftEntry[] = [];
  for (const [artifact, content] of files) {
    if (!existsSync(artifact)) drift.push({ artifact, reason: "missing" });
    else if (readFileSync(artifact, "utf8") !== content)
      drift.push({ artifact, reason: "differs" });
  }
  if (!drift.length) return ok(undefined);
  const report = drift.map(
    ({ artifact, reason }) =>
      `${artifact} ${reason === "missing" ? "is missing" : "differs"}`,
  );
  return err(
    contractDrift(
      `Generated artifact drift: ${report.join(", ")}; run generate`,
      drift,
    ),
  );
}

function readJson(path: string): unknown {
  const source = readFileSync(path, "utf8");
  try {
    return JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    fail(path, error.message);
  }
}

function buildExternalFiles(
  contractFiles: readonly (readonly [string, string])[],
  componentSchemas: Catalog["componentSchemas"],
  schemas: FileValidatorOptions["schemas"],
) {
  const paths = new Set(contractFiles.map(([path]) => resolve(path)));
  const files: (readonly [string, string])[] = [];
  for (const [name, entry] of Object.entries(schemas ?? {})) {
    const where = "validators.schemas";
    checkTypeName(name, where, "external schema");
    if (componentSchemas.has(name))
      throw configInvalid(
        `${where}: external schema name collides with component ${name}`,
      );
    const { code, declarations } = generateExternalSchema(
      readJson(entry.path),
      entry.path,
      name,
    );
    for (const [path, content] of [
      [`${entry.out}.js`, code],
      [`${entry.out}.d.ts`, declarations],
    ] as const) {
      if (paths.has(resolve(path)))
        throw configInvalid(`${where}: duplicate output path ${path}`);
      paths.add(resolve(path));
      files.push([path, content]);
    }
  }
  return files;
}
