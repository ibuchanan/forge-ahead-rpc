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
vitest="$PWD/node_modules/vitest/vitest.mjs"
tsc="$PWD/node_modules/typescript/bin/tsc"
(
  cd "$consumer"
  node "$tsc" --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --target ES2022 --module NodeNext ./*.test.mts
  node -e 'if (typeof require("forge-ahead-rpc/testing").createRpcTestHarness !== "function") process.exit(1)'
  node "$vitest" run
)
