import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCatalog } from "./catalog";
import { emitSchemaType } from "./generator-schema";
import { buildValidatorModule } from "./validator-module";

/** Generate reviewable artifacts from the bounded OpenRPC 1.3.2 / JSON Schema draft-07 profile. */
export function generateContract(document: unknown, source: string) {
  const { methods, reviewed } = parseCatalog(document);
  const entries = methods.map(
    ({ name, input, output }) =>
      `${JSON.stringify(name)}: { params: ${emitSchemaType(input)}; result: ${emitSchemaType(output)} };`,
  );
  const validators = buildValidatorModule(
    methods.flatMap(({ input, output }, index) => [
      { name: `input${index}`, key: `rpc-input-${index}`, schema: input },
      { name: `output${index}`, key: `rpc-output-${index}`, schema: output },
    ]),
    (
      [
        ["input", "params"],
        ["output", "result"],
      ] as const
    ).map(([kind, field]) => ({
      name: `${kind}Validators`,
      type: `{ [M in keyof Commands]: Validate<Commands[M]["${field}"]> }`,
      value: `{ ${methods.map(({ name }, i) => `${JSON.stringify(name)}: ${kind}${i}`).join(", ")} }`,
    })),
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
    "",
  ].join("\n");
  return {
    "contract.ts": contract,
    "validators.js": `${heading}${validators.code}`,
    "validators.d.ts": `${heading}import type { Commands } from "./contract";\ntype Validate<T> = (value: unknown) => value is T;\n${validators.declarations}`,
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
}) {
  const { mode, spec, out } = options;
  if (mode !== "generate" && mode !== "check")
    throw new Error(`Expected mode "generate" or "check", got ${mode}`);
  const files = generateContract(
    JSON.parse(readFileSync(spec, "utf8")),
    basename(spec),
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
