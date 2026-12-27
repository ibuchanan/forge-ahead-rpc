import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { err, ok, type Result } from "@forge-ahead/errors";
import { type Catalog, parseCatalog } from "./internal/catalog";
import {
  RpcConfigurationError,
  type RpcContractDriftEntry,
} from "./internal/configuration-error";
import { generateExternalSchema } from "./internal/external-schema";
import { emitSchemaType } from "./internal/generator-schema";
import { checkTypeName } from "./internal/schema-profile";
import { fail } from "./internal/shapes";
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

type ValidatorOptions = { components?: readonly string[] };
type FileValidatorOptions = ValidatorOptions & {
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
  {
    methods,
    reviewed,
    remediationActions,
    remediationDescriptions,
    componentSchemas,
    notifications,
  }: Catalog,
  source: string,
  validatorsOption?: ValidatorOptions,
) {
  const selected = new Set<string>();
  const components = (validatorsOption?.components ?? []).map((name) => {
    const where = "validators.components";
    const schema = componentSchemas.get(name);
    if (!schema) fail(where, `unknown component ${name}`);
    if (selected.has(name)) fail(where, `duplicate component ${name}`);
    checkTypeName(name, where, "component");
    selected.add(name);
    return { name, schema, validator: `validate${name}` };
  });
  const entries = methods.map(
    ({ name, input, output }) =>
      `${JSON.stringify(name)}: { params: ${emitSchemaType(input)}; result: ${emitSchemaType(output)} };`,
  );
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
  const descriptions = Object.entries(remediationDescriptions);
  const heading = `// Generated from ${source}; do not edit.\n`;
  const contract = [
    heading.slice(0, -1),
    'import type { DomainProblemDetails, Result, ResultAsync } from "@forge-ahead/errors";',
    'import type { RpcClientFailure } from "forge-ahead-rpc/client";',
    "",
    "export interface Commands {",
    ...entries.map((entry) => `  ${entry}`),
    "}",
    "export type HandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {",
    '  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;',
    "};",
    'export type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => ResultAsync<Commands[M]["result"], RpcClientFailure>;',
    ...(descriptions.length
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
  const componentImport = components.length
    ? 'import type * as Contract from "./contract";\n'
    : "";
  return {
    "contract.ts": contract,
    "validators.js": `${heading}${validators.code}`,
    "validators.d.ts": `${heading}import type { Commands${notifications.length ? ", Notifications" : ""} } from "./contract";\n${componentImport}type Validate<T> = (value: unknown) => value is T;\n${validators.declarations}`,
    "web-policy.ts": `${heading}export const webPolicy = ${emitDataTable(reviewed)} as const;\n`,
    "remediation.ts": `${heading}export const remediationActions = ${emitDataTable(Object.entries(remediationActions))} as const;\n${descriptions.length ? `export const remediationDescriptions = ${emitDataTable(descriptions)} as const;\n` : ""}`,
  };
}

type ContractDrift = Extract<RpcConfigurationError, { kind: "contract-drift" }>;

/**
 * Write the catalog's artifacts, or check them without writing and return any
 * drift as an Err. Invalid configuration and unexpected failures still throw.
 */
export function generateContractFiles(options: {
  mode: string | undefined;
  spec: string;
  out: string;
  validators?: FileValidatorOptions;
}): Result<void, ContractDrift> {
  const { mode, spec, out, validators } = options;
  if (mode !== "generate" && mode !== "check")
    throw new RpcConfigurationError(
      "config-invalid",
      `Expected mode "generate" or "check", got ${mode}`,
    );
  const source = readFileSync(spec, "utf8");
  let document: unknown;
  try {
    document = JSON.parse(source);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new RpcConfigurationError("catalog-invalid", error.message, {
      where: spec,
      reason: error.message,
    });
  }
  const catalog = parseCatalog(document);
  const files = Object.entries(
    emitContract(catalog, basename(spec), validators),
  ).map(([file, content]) => [join(out, file), content] as const);
  addExternalFiles(files, catalog.componentSchemas, validators?.schemas);
  if (mode === "generate") {
    for (const [path, content] of files) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    return ok(undefined);
  }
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
    new RpcConfigurationError(
      "contract-drift",
      `Generated artifact drift: ${report.join(", ")}; run generate`,
      drift,
    ) as ContractDrift,
  );
}

function addExternalFiles(
  files: (readonly [string, string])[],
  componentSchemas: Catalog["componentSchemas"],
  schemas: FileValidatorOptions["schemas"],
) {
  const paths = new Set(files.map(([path]) => resolve(path)));
  for (const [name, entry] of Object.entries(schemas ?? {})) {
    const where = "validators.schemas";
    checkTypeName(name, where, "external schema");
    if (componentSchemas.has(name))
      fail(where, `external schema name collides with component ${name}`);
    const { code, declarations } = generateExternalSchema(
      JSON.parse(readFileSync(entry.path, "utf8")),
      entry.path,
      name,
    );
    for (const [path, content] of [
      [`${entry.out}.js`, code],
      [`${entry.out}.d.ts`, declarations],
    ] as const) {
      if (paths.has(resolve(path)))
        fail("validators.schemas", `duplicate output path ${path}`);
      paths.add(resolve(path));
      files.push([path, content]);
    }
  }
}
