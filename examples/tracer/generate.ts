import { generateContractFiles } from "forge-ahead-rpc/generator";

// Usage: bun run examples/tracer/generate.ts generate|check
const mode = process.argv[2];
if (mode !== "generate" && mode !== "check") {
  console.error(`Expected mode "generate" or "check", got ${mode}`);
  process.exit(1);
}

const result = generateContractFiles({
  mode,
  spec: "examples/tracer/openrpc.json",
  out: "examples/tracer/generated",
});
if (result.isErr()) {
  console.error(result.error.message);
  process.exitCode = 1;
}
