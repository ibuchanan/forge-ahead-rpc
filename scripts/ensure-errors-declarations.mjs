import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const installedDist = dirname(require.resolve("@forge-ahead/errors"));
const dependency = dirname(installedDist);

// Bun runs Git dependency lifecycle scripts inside node_modules, where
// rolldown-plugin-dts excludes the dependency's own TypeScript sources.
// A correctly packaged dependency already has its declarations; leave it alone.
if (!existsSync(join(installedDist, "index.d.mts"))) {
  const staging = mkdtempSync(resolve(".errors-declarations-"));
  try {
    for (const file of [
      "package.json",
      "tsdown.config.json",
      "tsconfig.json",
      "tsconfig.declarations.json",
      "scripts",
      "src",
    ]) {
      cpSync(join(dependency, file), join(staging, file), { recursive: true });
    }
    const installedModules = join(dependency, "node_modules");
    if (existsSync(installedModules))
      symlinkSync(installedModules, join(staging, "node_modules"), "junction");

    const build = spawnSync(process.execPath, [require.resolve("tsdown/run")], {
      cwd: staging,
      stdio: "inherit",
    });
    if (build.error) throw build.error;
    const dist = join(staging, "dist");
    if (build.status !== 0 || !existsSync(join(dist, "index.d.mts")))
      throw new Error("Could not build @forge-ahead/errors ESM declarations");

    // Copy the declarations and their companion chunks, not the runtime bundles.
    for (const file of readdirSync(dist)) {
      if (/\.d\.[cm]?ts$/.test(file))
        copyFileSync(join(dist, file), join(installedDist, file));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
