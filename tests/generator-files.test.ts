// The generator owns its artifact file names and the generate-or-check workflow.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateContract, generateContractFiles } from "../src/generator";

const spec = "examples/tracer/openrpc.json";
const catalog = JSON.parse(readFileSync(spec, "utf8"));
const committed = "examples/tracer/generated";

function withOutput(run: (out: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "tmp_rovo_generator_"));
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

test("generate writes the committed artifacts and check then passes", () => {
  withOutput((out) => {
    generateContractFiles({ mode: "generate", spec, out });
    expect(snapshot(out)).toEqual(snapshot(committed));
    expect(() =>
      generateContractFiles({ mode: "check", spec, out }),
    ).not.toThrow();
  });
});

test("check fails on a missing artifact without writing it", () => {
  withOutput((out) => {
    generateContractFiles({ mode: "generate", spec, out });
    unlinkSync(join(out, "remediation.ts"));
    expect(() => generateContractFiles({ mode: "check", spec, out })).toThrow(
      `Generated artifact drift: ${join(out, "remediation.ts")} is missing; run generate`,
    );
    expect(readdirSync(out)).not.toContain("remediation.ts");
  });
});

test("check fails on differing content without overwriting it", () => {
  withOutput((out) => {
    generateContractFiles({ mode: "generate", spec, out });
    writeFileSync(join(out, "remediation.ts"), "edited");
    expect(() => generateContractFiles({ mode: "check", spec, out })).toThrow(
      `Generated artifact drift: ${join(out, "remediation.ts")} differs; run generate`,
    );
    expect(readFileSync(join(out, "remediation.ts"), "utf8")).toBe("edited");
  });
});

test("an unknown mode is rejected before touching the output", () => {
  withOutput((out) => {
    expect(() => generateContractFiles({ mode: "write", spec, out })).toThrow(
      'Expected mode "generate" or "check", got write',
    );
    expect(() => readdirSync(out)).toThrow();
  });
});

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

test("a hidden Command named __proto__ has an own entry in the remediation map", () => {
  const hidden = {
    ...catalog.methods[0],
    name: "__proto__",
    "x-forge-ahead": undefined,
  };
  const files = generateContract(
    { ...catalog, methods: [hidden] },
    "fixture.json",
  );
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "--eval",
      `${files["remediation.ts"].replaceAll(" as const;", ";")}\nconsole.log(JSON.stringify(Object.entries(remediationActions)));`,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    ["__proto__", ["correct_input", "retry_later"]],
  ]);
});

test("the reviewed web policy is a pretty-printed JSON literal held as const", () => {
  const files = generateContract(catalog, "openrpc.json");
  expect(files["web-policy.ts"]).toBe(
    `// Generated from openrpc.json; do not edit.
export const webPolicy = {
  "greeting.hello": {
    "execution": "asUser",
    "audit": "standard"
  }
} as const;
`,
  );
});
