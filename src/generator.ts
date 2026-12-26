import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCatalog } from "./catalog";
import { emitSchemaType } from "./generator-schema";
import { fail } from "./shapes";
import { buildValidatorModule } from "./validator-module";

type ValidatorOptions = { components?: readonly string[] };

// Contract exports, imports, and utility types referenced by emitted aliases.
const reservedComponentNames = new Set([
  "Commands",
  "HandlerMap",
  "Caller",
  "RemediationAction",
  "Result",
  "remediationActions",
  "Array",
  "Promise",
  "Record",
]);
// A catalog key may also be a JavaScript keyword or a TypeScript built-in type.
const invalidTypeName =
  /^(?:any|await|bigint|boolean|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|never|new|null|number|object|package|private|protected|public|return|string|super|switch|symbol|this|throw|true|try|typeof|undefined|unknown|var|void|while|with|yield)$/;

/** Generate reviewable artifacts from the bounded OpenRPC 1.3.2 / JSON Schema draft-07 profile. */
export function generateContract(
  document: unknown,
  source: string,
  validatorsOption?: ValidatorOptions,
) {
  const { methods, reviewed, componentSchemas } = parseCatalog(document);
  const selected = new Set<string>();
  const components = (validatorsOption?.components ?? []).map((name) => {
    const where = "validators.components";
    const schema = componentSchemas.get(name);
    if (!schema) fail(where, `unknown component ${name}`);
    if (selected.has(name)) fail(where, `duplicate component ${name}`);
    if (reservedComponentNames.has(name))
      fail(where, `reserved component name ${name}`);
    if (invalidTypeName.test(name))
      fail(where, `invalid component type name ${name}`);
    selected.add(name);
    return { name, schema, validator: `validate${name}` };
  });
  const entries = methods.map(
    ({ name, input, output }) =>
      `${JSON.stringify(name)}: { params: ${emitSchemaType(input)}; result: ${emitSchemaType(output)} };`,
  );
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
        value: `{ ${methods.map(({ name }, i) => `${JSON.stringify(name)}: ${kind}${i}`).join(", ")} }`,
      })),
      ...components.map(({ name, validator }) => ({
        name: validator,
        type: `Validate<Contract.${name}>`,
      })),
    ],
  );
  const descriptions = methods.flatMap(({ name, method }) => {
    const declaration = method["x-error-remediation"];
    return declaration ? [[name, declaration.actions] as const] : [];
  });
  // A literal __proto__ key sets the prototype; a computed key creates data.
  const remediationLiteral = (
    entries: readonly (readonly [string, unknown])[],
  ) =>
    JSON.stringify(Object.fromEntries(entries), null, 2).replace(
      '\n  "__proto__":',
      '\n  ["__proto__"]:',
    );
  const actionNames = descriptions.map(
    ([name, actions]) => [name, Object.keys(actions)] as const,
  );
  const heading = `// Generated from ${source}; do not edit.\n`;
  const contract = [
    heading.slice(0, -1),
    'import type { Result } from "@forge-ahead/errors";',
    "",
    "export interface Commands {",
    ...entries.map((entry) => `  ${entry}`),
    "}",
    "export type HandlerMap<Context, Failure> = {",
    '  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;',
    "};",
    'export type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => Promise<Commands[M]["result"]>;',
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
    "",
  ].join("\n");
  const componentImport = components.length
    ? 'import type * as Contract from "./contract";\n'
    : "";
  return {
    "contract.ts": contract,
    "validators.js": `${heading}${validators.code}`,
    "validators.d.ts": `${heading}import type { Commands } from "./contract";\n${componentImport}type Validate<T> = (value: unknown) => value is T;\n${validators.declarations}`,
    "web-policy.ts": `${heading}export const webPolicy = ${JSON.stringify(Object.fromEntries(reviewed), null, 2)} as const;\n`,
    "remediation.ts": `${heading}export const remediationActions = ${remediationLiteral(actionNames)} as const;\n${descriptions.length ? `export const remediationDescriptions = ${remediationLiteral(descriptions)} as const;\n` : ""}`,
  };
}

/**
 * Generate the artifacts for the catalog at `spec` into `out`, or, in `check`
 * mode, fail without writing when any artifact is missing or differs.
 */
export function generateContractFiles(options: {
  mode: string | undefined;
  spec: string;
  out: string;
  validators?: ValidatorOptions;
}) {
  const { mode, spec, out, validators } = options;
  if (mode !== "generate" && mode !== "check")
    throw new Error(`Expected mode "generate" or "check", got ${mode}`);
  const files = generateContract(
    JSON.parse(readFileSync(spec, "utf8")),
    basename(spec),
    validators,
  );
  if (mode === "generate") {
    mkdirSync(out, { recursive: true });
    for (const [file, content] of Object.entries(files))
      writeFileSync(join(out, file), content);
    return;
  }
  const drift: string[] = [];
  for (const [file, content] of Object.entries(files)) {
    const path = join(out, file);
    if (!existsSync(path)) drift.push(`${path} is missing`);
    else if (readFileSync(path, "utf8") !== content)
      drift.push(`${path} differs`);
  }
  if (drift.length)
    throw new Error(
      `Generated artifact drift: ${drift.join(", ")}; run generate`,
    );
}
