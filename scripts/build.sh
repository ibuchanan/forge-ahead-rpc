#!/usr/bin/env sh
set -eu

node scripts/ensure-errors-declarations.mjs

tsdown --no-dts
tsc -p tsconfig.declarations.json

bun run scripts/declarations.mjs
