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

const draft07 = "http://json-schema.org/draft-07/schema#";
const schema = {
  $schema: draft07,
  $id: "https://example.test/frontmatter.json",
  definitions: { Label: { type: "string", pattern: "^a", minLength: 2 } },
  type: "object",
  properties: {
    labels: { type: "array", items: { $ref: "#/definitions/Label" } },
  },
  required: ["labels"],
  additionalProperties: false,
};

async function withSchema(
  run: (options: {
    mode: "generate";
    spec: string;
    out: string;
    validators: { schemas: { Frontmatter: { path: string; out: string } } };
  }) => Promise<void> | void,
  input: unknown = schema,
) {
  mkdirSync(".scratch", { recursive: true });
  const dir = mkdtempSync(join(".scratch", "tmp_rovo_external_"));
  try {
    const path = join(dir, "schema.json");
    writeFileSync(path, JSON.stringify(input));
    await run({
      mode: "generate",
      spec: "examples/tracer/openrpc.json",
      out: join(dir, "contract"),
      validators: {
        schemas: {
          Frontmatter: { path, out: join(dir, "schemas", "frontmatter") },
        },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("external schemas reject other dialects, outside references, and unrepresentable keywords", async () => {
  for (const [input, diagnostic] of [
    [
      { ...schema, $schema: "https://json-schema.org/draft/2020-12/schema" },
      "expected draft-07",
    ],
    [{ $ref: draft07 }, "external $ref"],
    [{ type: "string", not: { const: "x" } }, "unsupported keyword not"],
    [{ minLength: 2 }, "strict mode: missing type"],
    [{ type: "object", const: {} }, "unsupported keyword const"],
  ] as const) {
    await withSchema((options) => {
      expect(() => generateContractFiles(options)).toThrow(diagnostic);
    }, input);
  }
});

test.each([
  [
    "$ref constraint sibling",
    { $ref: "#/definitions/Label", minLength: 2 },
    "unsupported siblings of $ref",
  ],
  [
    "oneOf constraint sibling",
    { oneOf: [{ type: "string" }], type: "string" },
    "unsupported siblings of oneOf",
  ],
  [
    "tuple items",
    { type: "array", items: [{ type: "string" }] },
    "unsupported keyword items: tuples cannot be emitted",
  ],
  [
    "schema-valued additionalProperties",
    { type: "object", additionalProperties: { type: "string" } },
    "unsupported keyword additionalProperties: schema-valued constraints cannot be emitted",
  ],
  [
    "non-nullable type union",
    { type: ["string", "boolean"] },
    "unsupported keyword type: only nullable unions can be emitted",
  ],
  [
    "object without a type",
    { properties: { label: { type: "string" } } },
    "missing keyword type for object or array schema",
  ],
  [
    "array without a type",
    { items: { type: "string" } },
    "missing keyword type for object or array schema",
  ],
  [
    "non-pointer fragment",
    { $ref: "#Label" },
    "unsupported $ref #Label: expected a JSON Pointer",
  ],
  [
    "unresolved pointer",
    { $ref: "#/definitions/Missing" },
    "unresolved $ref #/definitions/Missing",
  ],
] as const)(
  "external schemas reject %s at the referring location",
  async (_name, input, reason) => {
    await withSchema(
      (options) => {
        const { path } = options.validators.schemas.Frontmatter;
        expect(() => generateContractFiles(options)).toThrow(
          expect.objectContaining({
            kind: "catalog-invalid",
            issue: { where: `${path}.properties.value`, reason },
          }),
        );
      },
      { type: "object", properties: { value: input } },
    );
  },
);

test.each([
  [
    "$ref",
    { $ref: "#/definitions/Label", definitions: { Label: { type: "string" } } },
    "string",
  ],
  [
    "oneOf",
    { oneOf: [{ type: "string" }, { type: "integer" }] },
    "string | number",
  ],
] as const)(
  "external %s allows annotation and metadata siblings",
  async (_keyword, input, type) => {
    await withSchema(
      (options) => {
        generateContractFiles(options);
        const { out } = options.validators.schemas.Frontmatter;
        expect(readFileSync(`${out}.d.ts`, "utf8")).toContain(
          `export type Frontmatter = ${type};`,
        );
      },
      { ...input, title: "Label", examples: ["a"], $comment: "Metadata" },
    );
  },
);

test("external required keys without properties emit unknown fields", async () => {
  await withSchema(
    (options) => {
      generateContractFiles(options);
      const { out } = options.validators.schemas.Frontmatter;
      expect(readFileSync(`${out}.d.ts`, "utf8")).toContain(
        ' | { "extra": unknown; [key: string]: unknown };',
      );
    },
    {
      oneOf: [
        // Ajv strict mode recognizes the declaration in the other branch.
        { type: "object", properties: { extra: { type: "string" } } },
        { type: "object", required: ["extra"] },
      ],
    },
  );
});

test("malformed external JSON reports a catalog issue at the schema file", async () => {
  await withSchema((options) => {
    const { path } = options.validators.schemas.Frontmatter;
    writeFileSync(path, "{");
    expect(() => generateContractFiles(options)).toThrow(
      expect.objectContaining({
        kind: "catalog-invalid",
        issue: { where: path, reason: expect.any(String) },
      }),
    );
  });
});

test("external references report malformed pointer syntax at the referring schema", async () => {
  await withSchema(
    (options) => {
      expect(() => generateContractFiles(options)).toThrow(
        "schema.json.properties.labels.items: invalid JSON Pointer #/definitions/%ZZ",
      );
    },
    {
      ...schema,
      properties: {
        labels: { type: "array", items: { $ref: "#/definitions/%ZZ" } },
      },
    },
  );
});

test("external standalone output rejects unsupported Ajv runtime helpers by name", async () => {
  await withSchema(
    (options) => {
      expect(() => generateContractFiles(options)).toThrow(
        "unsupported Ajv runtime helper in ESM output: ajv/dist/runtime/equal",
      );
    },
    { type: "array", uniqueItems: true, items: { type: "object" } },
  );
});

test("external schemas without an ID report per-file drift without publishing to discovery", async () => {
  await withSchema(
    (options) => {
      const { path, out } = options.validators.schemas.Frontmatter;
      const { validators: _validators, ...contractOnly } = options;
      generateContractFiles(contractOnly);
      generateContractFiles(options);
      const check = { ...options, mode: "check" as const };
      expect(generateContractFiles(check).isOk()).toBe(true);
      // External schemas don't change any artifact consumed by the dispatcher.
      expect(
        generateContractFiles({ ...contractOnly, mode: "check" }).isOk(),
      ).toBe(true);
      writeFileSync(path, JSON.stringify({ type: "integer" }));
      const changed = generateContractFiles(check);
      if (!changed.isErr()) throw new Error("Expected external schema drift");
      expect(changed.error.drift).toEqual([
        { artifact: `${out}.js`, reason: "differs" },
        { artifact: `${out}.d.ts`, reason: "differs" },
      ]);
      expect(readFileSync(`${out}.d.ts`, "utf8")).toContain(
        "Frontmatter = string",
      );
      rmSync(`${out}.js`);
      const missing = generateContractFiles(check);
      if (!missing.isErr()) throw new Error("Expected external schema drift");
      expect(missing.error.drift).toContainEqual({
        artifact: `${out}.js`,
        reason: "missing",
      });
    },
    { type: "string" },
  );
});

test("external declarations support type narrowing and reject mismatched values", async () => {
  await withSchema((options) => {
    generateContractFiles(options);
    const { out } = options.validators.schemas.Frontmatter;
    const consumer = join(out, "..", "consumer.ts");
    writeFileSync(
      consumer,
      `
import { type Frontmatter, validateFrontmatter } from "./frontmatter.js";
const valid: Frontmatter = { labels: ["aa"] };
// @ts-expect-error a label must be a string
const invalid: Frontmatter = { labels: [1] };
declare const value: unknown;
if (validateFrontmatter(value)) {
  const label: string = value.labels[0];
  // @ts-expect-error narrowed labels are strings, not numbers
  const mismatch: number = value.labels[0];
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

for (const format of ["module", "commonjs"]) {
  test(`${format} Node entry point generates a loadable external validator`, async () => {
    await withSchema((options) => {
      const { out } = options.validators.schemas.Frontmatter;
      const load =
        format === "module"
          ? 'import { generateContractFiles } from "forge-ahead-rpc/generator";'
          : 'const { generateContractFiles } = require("forge-ahead-rpc/generator");';
      const result = spawnSync(
        "node",
        [
          "--input-type",
          format,
          "-e",
          `
${load}
generateContractFiles(${JSON.stringify(options)});
import(${JSON.stringify(`./${out}.js`)}).then(({ validateFrontmatter }) => {
  if (!validateFrontmatter({ labels: ["aa"] }) || validateFrontmatter({ labels: [1] })) process.exitCode = 1;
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

test("external schema names cannot shadow components or generated types", async () => {
  await withSchema((options) => {
    const spec = join(options.out, "..", "openrpc.json");
    const document = JSON.parse(readFileSync(options.spec, "utf8"));
    document.components = { schemas: { Label: { type: "string" } } };
    writeFileSync(spec, JSON.stringify(document));
    const entry = options.validators.schemas.Frontmatter;
    for (const [name, diagnostic] of [
      ["Label", "collides with component Label"],
      ["Commands", "reserved external schema name Commands"],
      ["Notifications", "reserved external schema name Notifications"],
      ["not-an-identifier", "invalid external schema name not-an-identifier"],
      ["class", "invalid external schema name class"],
    ] as const) {
      expect(() =>
        generateContractFiles({
          ...options,
          spec,
          validators: { schemas: { [name]: entry } },
        }),
      ).toThrow(
        expect.objectContaining({
          kind: "config-invalid",
          message: expect.stringContaining(diagnostic),
        }),
      );
    }
  });
});

test("external schema declarations model open objects and arrays without items", async () => {
  await withSchema(
    (options) => {
      generateContractFiles(options);
      const { out } = options.validators.schemas.Frontmatter;
      expect(readFileSync(`${out}.d.ts`, "utf8")).toContain(
        'export type Frontmatter = { "list"?: Array<unknown>; [key: string]: unknown } | null;',
      );
    },
    { type: ["object", "null"], properties: { list: { type: "array" } } },
  );
});

test("external schemas generate standalone type guards with Ajv behavior", async () => {
  await withSchema((options) => {
    generateContractFiles(options);
    const out = options.validators.schemas.Frontmatter.out;
    const handCompiled = new Ajv({ strict: true, ownProperties: true }).compile(
      schema,
    );
    const fixtures = [
      { labels: ["a😀"] },
      { labels: [] },
      { labels: ["a"] },
      { labels: ["bbb"] },
      { labels: [4] },
      { labels: [], extra: true },
      {},
    ];
    const result = spawnSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `
import { validateFrontmatter } from ${JSON.stringify(`./${out}.js`)};
console.log(JSON.stringify(${JSON.stringify(fixtures)}.map(value => validateFrontmatter(value))));
`,
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(
      fixtures.map((value) => handCompiled(value)),
    );
    expect(readFileSync(`${out}.js`, "utf8")).not.toContain("require(");
    expect(readFileSync(`${out}.d.ts`, "utf8")).toContain(
      'export type Frontmatter = { "labels": Array<string> };',
    );
  });
});
