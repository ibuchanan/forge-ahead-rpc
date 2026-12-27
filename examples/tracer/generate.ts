import { generateContractFiles } from "forge-ahead-rpc/generator";

// Usage: bun run examples/tracer/generate.ts generate|check
const result = generateContractFiles({
  mode: process.argv[2],
  spec: "examples/tracer/openrpc.json",
  out: "examples/tracer/generated",
});
if (result.isErr()) {
  console.error(result.error.message);
  process.exitCode = 1;
}
