import { generateContractFiles } from "../src/generator";

// Usage: bun run scripts/generate-tracer.ts generate|check [spec.json] [output-dir]
const [
  mode,
  spec = "examples/tracer/openrpc.json",
  out = "examples/tracer/generated",
] = process.argv.slice(2);
generateContractFiles({ mode, spec, out });
