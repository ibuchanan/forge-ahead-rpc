// Several tests exercise the built packages (dist/ and dist-development/),
// so build both once before the suite runs. Builds take well under a second.
import { spawnSync } from "node:child_process";

for (const script of ["build", "build:development"]) {
  const result = spawnSync("bun", ["run", script], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `bun run ${script} failed:\n${result.stdout}${result.stderr}`,
    );
  }
}
