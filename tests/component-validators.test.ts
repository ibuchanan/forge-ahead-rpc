import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Ajv from "ajv";
import { generateContractFiles } from "../src/generator";

test("component selections reject missing, repeated, and reserved names", async () => {
  await withCatalog((spec, out) => {
    writeFileSync(
      spec,
      JSON.stringify({
        ...catalog,
        components: {
          schemas: {
            ...catalog.components.schemas,
            Commands: label,
            HandlerMap: label,
            Caller: label,
            RemediationAction: label,
            Result: label,
            Array: label,
            Record: label,
            remediationActions: label,
            string: label,
            class: label,
          },
        },
      }),
    );
    const run =
      (...components: string[]) =>
      () =>
        generateContractFiles({
          mode: "generate",
          spec,
          out,
          validators: { components },
        });
    const rejects = (diagnostic: string) =>
      expect.objectContaining({
        kind: "config-invalid",
        message: expect.stringContaining(diagnostic),
      });
    expect(run("Missing")).toThrow(rejects("unknown component Missing"));
    expect(run("Item", "Item")).toThrow(rejects("duplicate component Item"));
    for (const name of [
      "Commands",
      "HandlerMap",
      "Caller",
      "RemediationAction",
      "Result",
      "Array",
      "Record",
      "remediationActions",
    ]) {
      expect(run(name)).toThrow(rejects(`reserved component name ${name}`));
    }
    for (const name of ["string", "class"]) {
      expect(run(name)).toThrow(rejects(`invalid component type name ${name}`));
    }
  });
});

const label = { type: "string", minLength: 2 };
const item = {
  type: "object",
  properties: { label: { $ref: "#/components/schemas/Label" } },
  required: ["label"],
  additionalProperties: false,
};
const catalog = {
  openrpc: "1.3.2",
  info: { title: "Component validators", version: "1" },
  methods: [
    {
      name: "sample.read",
      paramStructure: "by-name",
      params: [],
      result: { name: "value", schema: { type: "boolean" } },
    },
  ],
  components: { schemas: { Label: label, Item: item } },
};

async function withCatalog(
  run: (spec: string, out: string) => Promise<void> | void,
) {
  mkdirSync(".scratch", { recursive: true });
  const dir = mkdtempSync(join(".scratch", "tmp_rovo_components_"));
  try {
    const spec = join(dir, "openrpc.json");
    writeFileSync(spec, JSON.stringify(catalog));
    await run(spec, join(dir, "generated"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("selected component validators agree with Ajv on catalog references", async () => {
  await withCatalog(async (spec, out) => {
    generateContractFiles({
      mode: "generate",
      spec,
      out,
      validators: { components: ["Item"] },
    });
    const ajv = new Ajv({ strict: true });
    const validate = ajv.compile({
      ...item,
      properties: { label: { $ref: "#/definitions/Label" } },
      definitions: { Label: label },
    });
    const fixtures = [
      { label: "ok" },
      { label: "😀" },
      { label: "😀a" },
      { label: 12 },
      { label: "ok", extra: true },
      {},
      null,
    ];
    const result = spawnSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `
import * as generated from ${JSON.stringify(`./${join(out, "validators.js")}`)};
console.log(JSON.stringify({
  exports: Object.keys(generated).sort(),
  results: ${JSON.stringify(fixtures)}.map(value => generated.validateItem(value)),
}));
`,
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      exports: ["inputValidators", "outputValidators", "validateItem"],
      results: fixtures.map((value) => validate(value)),
    });
  });
});

test("component aliases and validators type-check as consumer imports", async () => {
  await withCatalog((spec, out) => {
    generateContractFiles({
      mode: "generate",
      spec,
      out,
      validators: { components: ["Item", "Label"] },
    });
    const consumer = join(out, "consumer.ts");
    writeFileSync(
      consumer,
      `
import type { Item, Label } from "./contract";
import { validateItem, validateLabel } from "./validators.js";
const ok: Item = { label: "ok" };
// @ts-expect-error a component reference preserves its string type
const bad: Item = { label: 12 };
function narrow(value: unknown): Label | undefined {
  if (validateItem(value)) return value.label;
  if (validateLabel(value)) return value;
}
`,
    );
    const result = spawnSync(
      "node",
      [
        "node_modules/typescript/bin/tsc",
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--module",
        "ESNext",
        "--moduleResolution",
        "bundler",
        consumer,
      ],
      { encoding: "utf8" },
    );
    expect(result.stdout + result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

test("check reports drift from a changed component reference without rewriting", async () => {
  await withCatalog((spec, out) => {
    const options = { spec, out, validators: { components: ["Item"] } };
    generateContractFiles({ mode: "generate", ...options });
    expect(generateContractFiles({ mode: "check", ...options }).isOk()).toBe(
      true,
    );
    const validatorsPath = join(out, "validators.js");
    const before = readFileSync(validatorsPath, "utf8");
    writeFileSync(
      spec,
      JSON.stringify({
        ...catalog,
        components: {
          schemas: { Label: { ...label, minLength: 3 }, Item: item },
        },
      }),
    );
    const result = generateContractFiles({ mode: "check", ...options });
    if (!result.isErr()) throw new Error("Expected generated artifact drift");
    expect(result.error.drift).toContainEqual({
      artifact: validatorsPath,
      reason: "differs",
    });
    expect(readFileSync(validatorsPath, "utf8")).toBe(before);
  });
});

for (const format of ["esm", "cjs"] as const) {
  test(`${format} Node consumers can generate and load a component validator`, async () => {
    await withCatalog((spec, out) => {
      const load =
        format === "esm"
          ? 'import { generateContractFiles } from "forge-ahead-rpc/generator";'
          : 'const { generateContractFiles } = require("forge-ahead-rpc/generator");';
      const options = {
        mode: "generate",
        spec,
        out,
        validators: { components: ["Item"] },
      };
      const result = spawnSync(
        "node",
        [
          "--input-type",
          format === "esm" ? "module" : "commonjs",
          "-e",
          `
${load}
generateContractFiles(${JSON.stringify(options)});
import(${JSON.stringify(`./${join(out, "validators.js")}`)}).then(({ validateItem }) => {
  if (!validateItem({ label: "ok" }) || validateItem({ label: 12 })) process.exitCode = 1;
});
`,
        ],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });
  });
}
