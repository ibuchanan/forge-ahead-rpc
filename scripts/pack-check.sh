#!/usr/bin/env sh
set -eu

# Use the same lifecycle-free consumer tarball for both checkers.
export npm_config_ignore_scripts=true
npm pack --dry-run --ignore-scripts
package_dir=$(mktemp -d "${TMPDIR:-/tmp}/pack-check.XXXXXX")
trap 'rm -rf "$package_dir"' EXIT
trap 'exit 1' HUP INT TERM
npm pack --ignore-scripts --pack-destination "$package_dir"
publint --strict "$package_dir"/*.tgz
attw --profile node16 "$package_dir"/*.tgz

consumer="$package_dir/consumer"
mkdir -p "$consumer/node_modules/forge-ahead-rpc" "$consumer/node_modules/@forge-ahead"
# Prevent self-reference to the workspace package when TMPDIR is inside it.
printf '%s\n' '{}' > "$consumer/package.json"
# Reuse installed dependencies; only the package under test comes from the tarball.
ln -s "$PWD/node_modules/vitest" "$consumer/node_modules/vitest"
ln -s "$PWD/node_modules/json-rpc-2.0" "$consumer/node_modules/json-rpc-2.0"
ln -s "$PWD/node_modules/@forge-ahead/errors" "$consumer/node_modules/@forge-ahead/errors"
tar -xzf "$package_dir"/*.tgz -C "$consumer/node_modules/forge-ahead-rpc" --strip-components=1
for fixture in tests/fixtures/packed-vitest/*.mts; do
  name=$(basename "$fixture" .mts)
  case "$name" in
    *.support) cp "$fixture" "$consumer/$name.mts" ;;
    *) cp "$fixture" "$consumer/$name.test.mts" ;;
  esac
done
cp tests/fixtures/packed-vitest/client.types.cts "$consumer/client.types.cts"
cp tests/fixtures/packed-vitest/client.types.cts "$consumer/client.types.mts"
vitest="$PWD/node_modules/vitest/vitest.mjs"
tsc="$PWD/node_modules/typescript/bin/tsc"
(
  cd "$consumer"
  node "$tsc" --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --target ES2022 --module NodeNext ./*.test.mts ./client.types.cts ./client.types.mts
  node --input-type=module <<'JS'
import { deepStrictEqual, match, strictEqual } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(`${process.cwd()}/pack-check.mjs`);
const manifest = JSON.parse(readFileSync("node_modules/forge-ahead-rpc/package.json", "utf8"));
for (const subpath of Object.keys(manifest.exports)) {
  const entry = `forge-ahead-rpc${subpath.slice(1)}`;
  deepStrictEqual(Object.keys(await import(entry)).sort(), Object.keys(require(entry)).sort(), entry);
}
const root = "forge-ahead-rpc";
const discovery = `${root}/discovery`;
strictEqual((await import(discovery)).checkDiscovery, (await import(root)).checkDiscovery);
strictEqual(require(discovery).checkDiscovery, require(root).checkDiscovery);

for (const [entry, format] of [[await import(root), "mts"], [require(root), "cts"]]) {
  const productionSelection = ({ enabled }) => enabled ? { "document.get": "asUser" } : {};
  const selection = entry.createTestProfileSelection({ "document.get": { execution: "asUser" } }, productionSelection);
  deepStrictEqual(selection({ enabled: false }), {}, format);
  deepStrictEqual(selection({ enabled: true }), { "document.get": "asUser" }, format);
  const declaration = readFileSync(`node_modules/${root}/dist/index.d.${format}`, "utf8");
  match(declaration, /published package always uses `productionSelection`[^]*?export declare function createTestProfileSelection/, format);
}
JS
  bun --no-env-file - <<'JS'
import { doesNotMatch, ok } from "node:assert/strict";
import { readFileSync } from "node:fs";

const isolated = /(?:^|\/)(?:dispatch|web|webtrigger|admission-requirements|audit|notifier|generator)\.ts$|(?:^|\/)node_modules\/ajv\//;
for (const extension of ["mjs", "cjs"]) {
  const result = await Bun.build({
    entrypoints: [`./node_modules/forge-ahead-rpc/dist/discovery.${extension}`],
    target: "node",
    packages: "external",
    plugins: [{
      name: "check-discovery-chunks",
      setup(build) {
        build.onResolve({ filter: /^ajv(?:\/|$)/ }, () => {
          throw new Error("Packed discovery imports Ajv");
        });
        build.onLoad({ filter: /\.[cm]js$/ }, async ({ path }) => {
          doesNotMatch(path, /\/(?:index|webtrigger|generator)\.[cm]js$/);
          const map = Bun.file(`${path}.map`);
          if (await map.exists()) {
            for (const source of (await map.json()).sources) doesNotMatch(source, isolated);
          }
          return { contents: readFileSync(path, "utf8"), loader: "js" };
        });
      },
    }],
  });
  ok(result.success, `Could not build packed discovery.${extension}`);
}
JS
  node "$vitest" run
)
