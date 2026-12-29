import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

function checkConsumers(source: string) {
  for (const format of ["module", "commonjs"]) {
    const result = spawnSync(
      "node",
      [
        `--input-type=${format}`,
        "-e",
        `${format === "module" ? 'import assert from "node:assert/strict"; const load = (name) => import(name);' : 'const assert = require("node:assert/strict"); const load = require;'}
        (async () => {
          ${source}
        })().catch((error) => { console.error(error); process.exitCode = 1; });`,
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  }
}

test("a mismatched generated reviewed policy is contract drift", () => {
  checkConsumers(`
    const { RpcConfigurationError, createReviewedDispatcher } = await load("forge-ahead-rpc");
    const { readFileSync } = await load("node:fs");
    const catalog = JSON.parse(readFileSync("examples/tracer/openrpc.json", "utf8"));
    assert.throws(() => createReviewedDispatcher({ catalog, reviewedPolicy: {}, handlers: {}, inputValidators: {}, outputValidators: {} }), (error) => {
      assert.ok(error instanceof RpcConfigurationError);
      assert.equal(error.kind, "contract-drift");
      assert.equal(error.message, "reviewed policy drift; regenerate contract");
      assert.deepEqual(error.drift, [{ artifact: "policy", reason: "differs" }]);
      assert.ok(!Object.hasOwn(error, "issue"));
      return true;
    });
  `);
});

test("an HTTP client endpoint is invalid configuration", () => {
  checkConsumers(`
    const { RpcConfigurationError } = await load("forge-ahead-rpc");
    const { fetchTransport } = await load("forge-ahead-rpc/client");
    assert.throws(() => fetchTransport({ endpoint: "http://example.test" }), (error) => {
      assert.ok(error instanceof RpcConfigurationError);
      assert.equal(error.kind, "config-invalid");
      assert.equal(error.message, "RPC endpoint must be an HTTPS URL");
      assert.deepEqual(Object.keys(error).sort(), ["kind", "name"]);
      return true;
    });
  `);
});

test("an installation selection cannot change a reviewed execution mode", () => {
  checkConsumers(`
    const { RpcConfigurationError, publishedDocument } = await load("forge-ahead-rpc");
    const { readFileSync } = await load("node:fs");
    const catalog = JSON.parse(readFileSync("examples/tracer/openrpc.json", "utf8"));
    assert.throws(() => publishedDocument(catalog, { "greeting.hello": "asApp" }), {
      name: RpcConfigurationError.name,
      kind: "selection-invalid",
      message: "selection mode mismatch for greeting.hello",
    });
  `);
});

test("an unsupported generation mode is rejected before reading the spec", () => {
  checkConsumers(`
    const { RpcConfigurationError } = await load("forge-ahead-rpc");
    const { generateContractFiles } = await load("forge-ahead-rpc/generator");
    assert.throws(() => generateContractFiles({ mode: "invalid", spec: "", out: "" }), (error) => {
      assert.ok(error instanceof RpcConfigurationError);
      assert.equal(error.kind, "config-invalid");
      assert.equal(error.message, 'Expected mode "generate" or "check", got invalid');
      return true;
    });
  `);
});

test("external schemas cannot generate to the same resolved output path", () => {
  checkConsumers(`
    const { RpcConfigurationError } = await load("forge-ahead-rpc");
    const { generateContractFiles } = await load("forge-ahead-rpc/generator");
    const { mkdtempSync, rmSync, writeFileSync } = await load("node:fs");
    const root = mkdtempSync("tmp_rovo_schema_");
    try {
      const first = root + "/first.json";
      const second = root + "/second.json";
      writeFileSync(first, JSON.stringify({ type: "string" }));
      writeFileSync(second, JSON.stringify({ type: "number" }));
      const alias = root + "/./validator";
      assert.throws(() => generateContractFiles({
        mode: "generate",
        spec: "examples/tracer/openrpc.json",
        out: root + "/contract",
        validators: { schemas: {
          First: { path: first, out: root + "/validator" },
          Second: { path: second, out: alias },
        } },
      }), (error) => {
        assert.ok(error instanceof RpcConfigurationError);
        assert.equal(error.kind, "config-invalid");
        assert.equal(error.message, "validators.schemas: duplicate output path " + alias + ".js");
        return true;
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  `);
});

test("catalog validation exposes its location and reason to both module formats", () => {
  checkConsumers(`
    const { RpcConfigurationError, publishedDocument } = await load("forge-ahead-rpc");
    const { generateContract } = await load("forge-ahead-rpc/generator");
    for (const validate of [publishedDocument, generateContract]) {
      assert.throws(() => validate({}), (error) => {
        assert.ok(error instanceof RpcConfigurationError);
        assert.equal(error.kind, "catalog-invalid");
        assert.equal(error.message, "openrpc: expected 1.3.2");
        assert.deepEqual(error.issue, { where: "openrpc", reason: "expected 1.3.2" });
        return true;
      });
    }
  `);
});
