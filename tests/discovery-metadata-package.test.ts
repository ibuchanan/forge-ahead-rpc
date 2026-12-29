import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { OpenRpcDocument } from "forge-ahead-rpc";

// Compile against distributed declarations, not just source types.
const typedCatalog: OpenRpcDocument = {
  openrpc: "1.3.2",
  info: { title: "Public types", version: "1" },
  methods: [
    {
      name: "export.document",
      params: [],
      result: { name: "document", schema: { type: "string" } },
      errors: [
        {
          code: -32004,
          message: "Unreadable",
          data: { public: [null, 1, true] },
        },
      ],
      "x-retryable-errors": [-32004],
      "x-error-remediation": {
        description: "Next steps after an error",
        actions: { correct_input: "Fix the input" },
      },
    },
  ],
};
void typedCatalog;

for (const profile of ["dist", "dist-development"]) {
  for (const format of ["esm", "cjs"]) {
    test(`${profile} ${format} discovery metadata through public package boundaries`, () => {
      const extension = format === "esm" ? "mjs" : "cjs";
      const entry = (name: string) =>
        profile === "dist"
          ? `forge-ahead-rpc${name === "index" ? "" : `/${name}`}`
          : `./${profile}/${name}.${extension}`;
      const load = (binding: string, path: string) =>
        format === "esm"
          ? `import { ${binding} } from ${JSON.stringify(path)};`
          : `const { ${binding} } = require(${JSON.stringify(path)});`;
      const script = `
        ${load("createReviewedDispatcher", entry("index"))}
        ${load("createWebtrigger", entry("webtrigger"))}
        ${load("generateContract", "forge-ahead-rpc/generator")}
        ${load("err", "@forge-ahead/errors")}
        ${load("deepStrictEqual, throws", "node:assert/strict")}
        (async () => {
          const errors = [{ code: -32004, message: "Unreadable", data: { public: [null, true] } }];
          const remediation = { description: "Next steps after an error", actions: { correct_input: "Fix the input" } };
          const method = {
            name: "export.document", paramStructure: "by-name", params: [], result: { name: "document", schema: { type: "string" } },
            errors, "x-retryable-errors": [-32004], "x-error-remediation": remediation,
            "x-forge-ahead": { callPath: ["web"], execution: "asApp", audit: "standard" },
          };
          const catalog = { openrpc: "1.3.2", info: { title: "Metadata", version: "1" }, methods: [method] };
          const hint = { action: "correct_input", message: "Fix the input" };
          const options = {
            catalog, reviewedPolicy: { "export.document": { callPath: ["web"], execution: "asApp", audit: "standard" } },
            handlers: { "export.document": async () => err({ name: "command-failed", data: { remediation: hint } }) },
            authorize: () => true,
            inputValidators: { "export.document": () => true }, outputValidators: { "export.document": () => true },
            selection: () => ({ "export.document": "asApp" }),
          };
          const expected = { ...catalog, methods: [{ name: "export.document", params: [], result: method.result, paramStructure: "by-name", errors, "x-retryable-errors": [-32004], "x-error-remediation": remediation }] };
          const discover = { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} };
          const web = createReviewedDispatcher(options);
          deepStrictEqual(web.publicDocument, expected);
          deepStrictEqual(await web.dispatch(discover, {}), { jsonrpc: "2.0", id: 1, result: expected });
          const call = { ...discover, id: 2, method: "export.document" };
          const failure = { jsonrpc: "2.0", id: 2, error: { code: -32000, message: "Command failed", data: { remediation: hint } } };
          deepStrictEqual(await web.dispatch(call, {}), failure);
          const stale = { ...options, remediationActions: { "export.document": ["stale"] } };
          throws(() => createReviewedDispatcher(stale), /remediation actions drift/);
          const trigger = createWebtrigger({ ...options,
            installation: context => context.installation,
            authenticate: async () => ({ kind: "authenticated", principal: { accountId: "verified" } }),
            context: (installation, principal) => ({ installation, principal }),
          });
          const response = await trigger({ method: "POST", headers: { authorization: ["Basic fixture"], "content-type": ["application/json"] }, body: JSON.stringify(discover) }, { installation: { id: "trusted" } });
          deepStrictEqual(response.statusCode, 200);
          deepStrictEqual(JSON.parse(response.body), { jsonrpc: "2.0", id: 1, result: expected });
          const failed = await trigger({ method: "POST", headers: { authorization: ["Basic fixture"], "content-type": ["application/json"] }, body: JSON.stringify(call) }, { installation: { id: "trusted" } });
          deepStrictEqual(failed.statusCode, 200);
          deepStrictEqual(JSON.parse(failed.body), failure);
          const generated = generateContract(catalog, "fixture.json");
          deepStrictEqual(typeof generated["contract.ts"], "string");
          deepStrictEqual(generated["remediation.ts"].includes('"correct_input"'), true);
          for (const metadata of [{ errors: [{ code: 1.5, message: "Invalid" }] }, { "x-retryable-errors": [-32005] }]) {
            const invalid = { ...catalog, methods: [{ ...method, ...metadata }] };
            throws(() => generateContract(invalid, "fixture.json"), /export.document/);
            throws(() => createReviewedDispatcher({ ...options, catalog: invalid }), /export.document/);
          }
        })().catch(error => { console.error(error); process.exitCode = 1; });
      `;
      const result = spawnSync(
        "node",
        [...(format === "esm" ? ["--input-type=module"] : []), "-e", script],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });
  }
}
