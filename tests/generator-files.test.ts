// The generator owns its artifact file names and the generate-or-check workflow.
import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { generateContract, generateContractFiles } from "../src/generator";
import { RpcConfigurationError } from "../src/index";

const spec = "examples/tracer/openrpc.json";
const catalog = JSON.parse(readFileSync(spec, "utf8"));
const committed = "examples/tracer/generated";

function withOutput(run: (out: string) => void) {
  const dir = mkdtempSync("tmp_rovodev_generator_");
  try {
    run(join(dir, "generated"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const snapshot = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir).map((file) => [
      file,
      readFileSync(join(dir, file), "utf8"),
    ]),
  );

test("generate writes canonical call paths and preserves the web alias", () => {
  withOutput((out) => {
    const fixture = join(dirname(out), "call-paths.json");
    const reviewed = { execution: "asApp", audit: "standard" };
    writeFileSync(
      fixture,
      JSON.stringify({
        ...catalog,
        methods: [
          {
            name: "multiple",
            "x-forge-ahead": {
              ...reviewed,
              callPath: ["action", "web", "resolver"],
            },
          },
          { name: "alias", "x-forge-ahead": { ...reviewed, web: true } },
          {
            name: "explicit",
            "x-forge-ahead": { ...reviewed, callPath: ["web"] },
          },
          { name: "disabled", "x-forge-ahead": { web: false } },
          { name: "internal" },
        ].map((method) => ({
          paramStructure: "by-name",
          params: [],
          result: { name: "value", schema: { type: "string" } },
          ...method,
        })),
      }),
    );
    expect(
      generateContractFiles({ mode: "generate", spec: fixture, out }).isOk(),
    ).toBe(true);
    const policy = readFileSync(join(out, "web-policy.ts"), "utf8");
    const literal = /^export const webPolicy = ([\s\S]+) as const;$/m.exec(
      policy,
    )?.[1];
    assert(literal, "Expected generated web policy literal");
    expect(JSON.parse(literal)).toEqual({
      alias: { ...reviewed, callPath: ["web"] },
      explicit: { ...reviewed, callPath: ["web"] },
      multiple: { ...reviewed, callPath: ["web", "resolver", "action"] },
    });
  });
});

test.each([
  { callPath: [] },
  { callPath: ["web", "web"] },
  { callPath: ["web", 1] },
  { callPath: ["web", "unknown"] },
  { callPath: ["resolver"], web: false },
  { callPath: ["resolver"], web: true },
  { callPath: ["resolver"], execution: undefined },
  { callPath: ["resolver"], audit: undefined },
])("generation rejects invalid reviewed metadata %j", (metadata) => {
  withOutput((out) => {
    const fixture = join(dirname(out), "call-paths.json");
    const review = { execution: "asApp", audit: "standard", ...metadata };
    writeFileSync(
      fixture,
      JSON.stringify({
        ...catalog,
        methods: [{ ...catalog.methods[0], "x-forge-ahead": review }],
      }),
    );
    expect(() =>
      generateContractFiles({ mode: "generate", spec: fixture, out }),
    ).toThrow(expect.objectContaining({ kind: "catalog-invalid" }));
  });
});

test("generate writes the committed artifacts and check then passes", () => {
  withOutput((out) => {
    expect(generateContractFiles({ mode: "generate", spec, out }).isOk()).toBe(
      true,
    );
    expect(snapshot(out)).toEqual(snapshot(committed));
    expect(generateContractFiles({ mode: "check", spec, out }).isOk()).toBe(
      true,
    );
  });
});

test("check can inspect partial output after a failed artifact write", () => {
  withOutput((out) => {
    const blocked = join(out, "remediation.ts");
    mkdirSync(blocked, { recursive: true });

    expect(() =>
      generateContractFiles({ mode: "generate", spec, out }),
    ).toThrow(expect.objectContaining({ code: "EISDIR", path: blocked }));
    expect(readFileSync(join(out, "contract.ts"), "utf8")).toBe(
      readFileSync(join(committed, "contract.ts"), "utf8"),
    );

    rmSync(blocked, { recursive: true });
    const partial = snapshot(out);
    const result = generateContractFiles({ mode: "check", spec, out });
    if (!result.isErr()) throw new Error("Expected generated artifact drift");
    expect(result.error.kind).toBe("contract-drift");
    expect(result.error.drift).toContainEqual({
      artifact: blocked,
      reason: "missing",
    });
    expect(snapshot(out)).toEqual(partial);

    expect(generateContractFiles({ mode: "generate", spec, out }).isOk()).toBe(
      true,
    );
    expect(generateContractFiles({ mode: "check", spec, out }).isOk()).toBe(
      true,
    );
  });
});

test("check reports every missing or differing artifact without modifying it", () => {
  withOutput((out) => {
    generateContractFiles({ mode: "generate", spec, out });
    const missing = join(out, "validators.d.ts");
    const differs = join(out, "remediation.ts");
    unlinkSync(missing);
    writeFileSync(differs, "edited");

    const result = generateContractFiles({ mode: "check", spec, out });
    if (!result.isErr()) throw new Error("Expected generated artifact drift");
    expect(result.error.kind).toBe("contract-drift");
    expect(result.error.drift).toEqual([
      { artifact: missing, reason: "missing" },
      { artifact: differs, reason: "differs" },
    ]);
    expect(result.error.message).toBe(
      `Generated artifact drift: ${missing} is missing, ${differs} differs; run generate`,
    );
    expect(readdirSync(out)).not.toContain("validators.d.ts");
    expect(readFileSync(differs, "utf8")).toBe("edited");
  });
});

test("the tracer CLI reports drift to stderr and exits nonzero", () => {
  withOutput((out) => {
    const cwd = dirname(out);
    const fixtureSpec = join(cwd, spec);
    mkdirSync(dirname(fixtureSpec), { recursive: true });
    writeFileSync(fixtureSpec, readFileSync(spec));

    const result = spawnSync(
      process.execPath,
      ["run", resolve("examples/tracer/generate.ts"), "check"],
      { cwd, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    expect(
      result.stderr.startsWith(
        `Generated artifact drift: ${join(committed, "contract.ts")} is missing`,
      ),
    ).toBe(true);
    expect(result.stderr).toContain("; run generate");
    expect(() => readdirSync(join(cwd, committed))).toThrow();
  });
});

test("the tracer CLI rejects an unknown mode before reading the catalog", () => {
  withOutput((out) => {
    const cwd = dirname(out);
    const result = spawnSync(
      process.execPath,
      ["run", resolve("examples/tracer/generate.ts"), "write"],
      { cwd, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      'Expected mode "generate" or "check", got write',
    );
    expect(() => readdirSync(join(cwd, committed))).toThrow();
  });
});

test.each(["generate", "check"])(
  "%s throws on a missing catalog file",
  (mode) => {
    withOutput((out) => {
      const spec = join(dirname(out), "missing.json");
      assert.throws(() => generateContractFiles({ mode, spec, out }), {
        code: "ENOENT",
      });
    });
  },
);

test.each([
  ["generate", "{}"],
  ["check", "{}"],
  ["generate", "{"],
  ["check", "{"],
] as const)(
  "%s rejects catalog %s before touching artifacts",
  (mode, source) => {
    withOutput((out) => {
      const spec = join(dirname(out), "openrpc.json");
      writeFileSync(spec, source);
      assert.throws(() => generateContractFiles({ mode, spec, out }), {
        name: RpcConfigurationError.name,
        kind: "catalog-invalid",
      });
      expect(() => readdirSync(out)).toThrow();
    });
  },
);

test("generation returns artifacts keyed by the file names their imports use", () => {
  const files = generateContract(catalog, "openrpc.json");
  expect(Object.keys(files)).toEqual([
    "contract.ts",
    "validators.js",
    "validators.d.ts",
    "web-policy.ts",
    "remediation.ts",
  ]);
  expect(
    files["remediation.ts"],
  ).toBe(`// Generated from openrpc.json; do not edit.
export const remediationActions = {
  "greeting.hello": [
    "correct_input",
    "retry_later"
  ]
} as const;
export const remediationDescriptions = {
  "greeting.hello": {
    "correct_input": "Provide a name as a string and retry.",
    "retry_later": "Try greeting again later."
  }
} as const;
`);
  const imports = [
    ...files["validators.d.ts"].matchAll(/from "\.\/([\w-]+)"/g),
  ].map((match) => match[1]);
  expect(imports).toEqual(["contract"]);
  expect(Object.keys(files)).toContain("contract.ts");
});

test("generated tables give a web-exposed Command named __proto__ its own entries", () => {
  const document = {
    ...catalog,
    methods: [{ ...catalog.methods[0], name: "__proto__" }],
  };
  const files = generateContract(document, "fixture.json");
  const typescript = new Bun.Transpiler({ loader: "ts" });
  const result = spawnSync("node", ["--input-type=module"], {
    encoding: "utf8",
    input: `
import assert from "node:assert/strict";
import { ok } from "@forge-ahead/errors";
import { createWebDispatcher } from "forge-ahead-rpc";
${files["validators.js"]}
${typescript.transformSync(files["web-policy.ts"])}
${typescript.transformSync(files["remediation.ts"])}
const method = "__proto__";
const generated = { webPolicy, inputValidators, outputValidators, remediationActions, remediationDescriptions };
assert.deepEqual(
  Object.entries(generated).filter(([, table]) => !Object.hasOwn(table, method)).map(([name]) => name),
  [],
  "generated tables missing the Command's own key",
);
const web = createWebDispatcher({
  ...generated,
  catalog: ${JSON.stringify(document)},
  handlers: { [method]: async ({ name }) => ok({ message: "Hello, " + name }) },
  selection: () => ({ [method]: "asUser" }),
  authorize: () => true,
  canActAsUser: () => true,
});
console.log(JSON.stringify(await web.dispatch({ jsonrpc: "2.0", id: 1, method, params: { name: "Ada" } }, {}, undefined, {
  reader: async () => ({ status: 200, body: null }),
})));`,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: { message: "Hello, Ada" },
  });
});

test("the reviewed web policy is a pretty-printed JSON literal held as const", () => {
  const files = generateContract(catalog, "openrpc.json");
  expect(files["web-policy.ts"]).toBe(
    `// Generated from openrpc.json; do not edit.
export const webPolicy = {
  "greeting.hello": {
    "callPath": [
      "web"
    ],
    "execution": "asUser",
    "audit": "standard"
  }
} as const;
`,
  );
});
