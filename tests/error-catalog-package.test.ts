import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { ProblemCatalog } from "@forge-ahead/errors";
import type { rpcErrorCatalog } from "forge-ahead-rpc";

for (const format of ["module", "commonjs"]) {
  for (const entry of ["forge-ahead-rpc", "forge-ahead-rpc/webtrigger"]) {
    test(`${format} ${entry} defers built-in problem construction`, () => {
      const script = `
        (async () => {
          const { equal, ok, strictEqual } = await import('node:assert/strict');
          const freeze = Object.freeze;
          let definitions = 0;
          // Observe the frozen ProblemDefinition values from @forge-ahead/errors.
          Object.freeze = value => {
            if (value?.type?.startsWith?.('urn:forge-ahead:rpc/')) definitions++;
            return freeze(value);
          };
          try {
            const rpc = await ${format === "module" ? "import" : "require"}(${JSON.stringify(entry)});
            equal(definitions, 0, 'loading the package entry constructs problems');
            if (${JSON.stringify(entry)} === 'forge-ahead-rpc') {
              const { rpcErrorCatalog: catalog } = rpc;
              strictEqual(rpc.rpcErrorCatalog, catalog);
              equal(catalog.get('forbidden').code, -32001);
              ok(definitions > 0, 'the probe sees deferred construction');
              const afterLookup = definitions;
              strictEqual(catalog.get('forbidden'), catalog.get('urn:forge-ahead:rpc/forbidden'));
              equal(definitions, afterLookup, 'catalog lookups reuse the built-ins');
            }
          } finally {
            Object.freeze = freeze;
          }
        })().catch(error => { console.error(error); process.exitCode = 1; });
      `;
      const result = spawnSync(
        "node",
        [`--input-type=${format}`, "-e", script],
        { encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });
  }
}

// Check the published declaration, not just the source type.
test("the published catalog has the ProblemCatalog type", () => {
  type Equal = typeof rpcErrorCatalog extends ProblemCatalog
    ? ProblemCatalog extends typeof rpcErrorCatalog
      ? true
      : false
    : false;
  const sameType: Equal = true;
  expect(sameType).toBe(true);
});
