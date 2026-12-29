import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateContract, generateContractFiles } from "../src/generator";
import { publishedDocument } from "../src/index";
// fallow-ignore-next-line boundary-violation -- Exercises the catalog parser interface.
import { parseCatalog } from "../src/internal/catalog";

const name = "publication.published";
const payload = {
  type: "object",
  properties: { title: { type: "string", minLength: 2 } },
  required: ["title"],
  additionalProperties: false,
} as const;
const declaration = {
  name,
  summary: "A document was published.",
  description: "Carries the document title.",
  payload: { $ref: "#/components/schemas/Publication" },
};
const base = {
  openrpc: "1.3.2",
  info: { title: "Publishing", version: "1" },
  methods: [
    {
      name: "publication.read",
      paramStructure: "by-name",
      params: [],
      result: { name: "value", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
  ],
  components: { schemas: { Publication: payload } },
};
const catalog = { ...base, "x-notifications": [declaration] };

test("generated notification validators accept only the complete matching envelope", () => {
  const artifacts = generateContract(
    {
      ...catalog,
      "x-notifications": [declaration, { ...declaration, name: "__proto__" }],
    },
    "openrpc.json",
    { components: ["Publication"] },
  );
  const validatorCode = artifacts["validators.js"];
  expect(validatorCode).not.toContain("require(");
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(validatorCode).toString("base64")}`;
  const envelope = { jsonrpc: "2.0", method: name, params: { title: "ok" } };
  const invalid = [
    { ...envelope, id: 1 },
    { ...envelope, extra: true },
    { ...envelope, method: "publication.read" },
    { ...envelope, jsonrpc: "1.0" },
    { jsonrpc: "2.0", method: name },
    { ...envelope, params: { title: "x" } },
    { ...envelope, params: { title: "ok", extra: true } },
    { ...envelope, params: [] },
    { ...envelope, params: null },
  ];
  const result = spawnSync("node", ["--input-type=module"], {
    input: `import * as generated from ${JSON.stringify(moduleUrl)};
const { notificationValidators } = generated;
const envelope = ${JSON.stringify(envelope)};
const validate = notificationValidators[envelope.method];
console.log(JSON.stringify({
  exports: Object.keys(generated),
  names: Object.keys(notificationValidators),
  valid: validate(envelope),
  prototypeName: notificationValidators.__proto__({ ...envelope, method: "__proto__" }),
  invalid: ${JSON.stringify(invalid)}.map(value => validate(value)),
}));`,
    encoding: "utf8",
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    exports: [
      "inputValidators",
      "notificationValidators",
      "outputValidators",
      "validatePublication",
    ],
    names: [name, "__proto__"],
    valid: true,
    prototypeName: true,
    invalid: invalid.map(() => false),
  });
});

test("notifications stay out of discovery and empty declarations leave artifacts unchanged", () => {
  expect(publishedDocument(catalog)).toEqual(publishedDocument(base));
  expect(publishedDocument(catalog).components).toBeUndefined();
  expect(
    generateContract({ ...base, "x-notifications": [] }, "openrpc.json"),
  ).toEqual(generateContract(base, "openrpc.json"));
});

test("component aliases cannot use the reserved Notifications name", () => {
  const document = {
    ...catalog,
    components: {
      schemas: { ...base.components.schemas, Notifications: payload },
    },
  };
  expect(() =>
    generateContract(document, "openrpc.json", {
      components: ["Notifications"],
    }),
  ).toThrow("reserved component name Notifications");
});

test("built Node entry points emit usable notification declarations and check mode detects drift", async () => {
  const dir = mkdtempSync("tmp_rovo_notifications_");
  try {
    const spec = join(dir, "openrpc.json");
    const out = join(dir, "generated");
    writeFileSync(spec, JSON.stringify(catalog));
    for (const format of ["module", "commonjs"]) {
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
          `${load}
        generateContractFiles(${JSON.stringify({ mode: "generate", spec, out })});
        import(${JSON.stringify(`./${join(out, "validators.js")}`)}).then(async ({ notificationValidators }) => {
          const { deepStrictEqual } = await import("node:assert/strict");
          const { createNotifier } = ${format === "module" ? 'await import("forge-ahead-rpc")' : 'require("forge-ahead-rpc")'};
          const { createRecordingSend } = ${format === "module" ? 'await import("forge-ahead-rpc/testing")' : 'require("forge-ahead-rpc/testing")'};
          const { send, envelopes } = createRecordingSend();
          const notify = createNotifier({ catalog: ${JSON.stringify(catalog)}, validators: notificationValidators, send });
          const name = ${JSON.stringify(name)};
          const valid = await notify(name, { title: "ok" });
          deepStrictEqual(valid.isOk(), true);
          deepStrictEqual(valid.value, undefined);
          deepStrictEqual((await notify(name, { title: "x" })).error, { kind: "invalid-params" });
          deepStrictEqual((await notify("toString", {})).error, { kind: "method-not-found" });
          deepStrictEqual(envelopes, [{ jsonrpc: "2.0", method: name, params: { title: "ok" } }]);
        });
      `,
        ],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    }
    const consumer = join(out, "consumer.ts");
    writeFileSync(
      consumer,
      `
import { createNotifier, type NotificationEnvelope, type NotificationFailure, type ReviewedOptions } from "forge-ahead-rpc";
import type { Notifications } from "./contract";
import { notificationValidators } from "./validators.js";
const catalog: ReviewedOptions<unknown>["catalog"] = ${JSON.stringify(catalog)};
// @ts-expect-error a notifier requires an OpenRPC catalog
createNotifier({ catalog: {}, validators: notificationValidators, send: () => 0 });
const notify = createNotifier({ catalog, validators: notificationValidators, send: (envelope) => envelope.params.title.length });
const send = (envelope: NotificationEnvelope<typeof notificationValidators>) => envelope.params.title.length;
const explicit = createNotifier<typeof notificationValidators, number>({ catalog, validators: notificationValidators, send });
explicit("publication.published", { title: "ok" });
const result = notify("publication.published", { title: "ok" });
result.then((outcome) => {
  if (outcome.isOk()) {
    const receipt: number = outcome.value;
  } else {
    const failure: NotificationFailure = outcome.error;
    if (failure.kind === "send-failed") {
      const cause: unknown = failure.cause;
    }
  }
});
// @ts-expect-error name must be declared
notify("publication.missing", { title: "ok" });
// @ts-expect-error payload must match the name
notify("publication.published", { title: 7 });
const ok: Notifications["publication.published"] = { title: "ok" };
// @ts-expect-error a title is a string
const invalid: Notifications["publication.published"] = { title: 7 };
declare const value: unknown;
if (notificationValidators["publication.published"](value)) {
  const method: "publication.published" = value.method;
  const title: string = value.params.title;
  // @ts-expect-error notification envelopes have no id
  value.id;
}
`,
    );
    const checkTypes = spawnSync(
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
    expect(checkTypes.stdout + checkTypes.stderr).toBe("");
    expect(checkTypes.status).toBe(0);
    const options = { mode: "check" as const, spec, out };
    generateContractFiles(options);
    writeFileSync(
      spec,
      JSON.stringify({
        ...base,
        "x-notifications": [{ ...declaration, name: "publication.updated" }],
      }),
    );
    const drift = generateContractFiles(options);
    if (!drift.isErr()) throw new Error("Expected notification artifact drift");
    expect(drift.error.message).toContain("contract.ts differs");
    expect(drift.error.message).toContain("validators.js differs");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("generation and catalog construction reject invalid notification declarations with context", () => {
  const invalid = [
    [null, /x-notifications: expected array/],
    [[null], /x-notifications\[0\]: expected object/],
    [[declaration, declaration], /publication\.published.*name.*duplicate/],
    [
      [{ ...declaration, name: "publication.read" }],
      /publication\.read.*name.*collides/,
    ],
    [[{ ...declaration, name: "rpc.other" }], /rpc\.other.*name.*reserved/],
    [
      [{ ...declaration, name: "bad name" }],
      /x-notifications\[0\].*name.*bad name/,
    ],
    [[{ ...declaration, summary: 7 }], /publication\.published.*summary/],
    [
      [{ ...declaration, unexpected: true }],
      /publication\.published.*unexpected/,
    ],
    [
      [{ ...declaration, payload: { type: "string" } }],
      /publication\.published.*payload.*object/,
    ],
    [
      [{ ...declaration, payload: { type: ["object", "null"] } }],
      /publication\.published.*payload.*object/,
    ],
    [
      [{ ...declaration, payload: { $ref: "#/components/schemas/Missing" } }],
      /publication\.published.*payload.*unresolved/,
    ],
  ] as const;
  for (const [notifications, diagnostic] of invalid) {
    const document = { ...base, "x-notifications": notifications };
    expect(() => generateContract(document, "openrpc.json")).toThrow(
      diagnostic,
    );
    expect(() => parseCatalog(document)).toThrow(diagnostic);
  }
});
