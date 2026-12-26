import { expect, test } from "bun:test";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const releaseScript = fileURLToPath(
  new URL("../scripts/release.sh", import.meta.url),
);
const scratch = join(process.cwd(), ".scratch");
const realNpmPath = Bun.which("npm");

if (!realNpmPath)
  throw new Error("npm is required to exercise the release script");
const realNpm = realNpmPath;

type Result = { exitCode: number; stdout: string; stderr: string };

function run(
  command: string[],
  cwd: string,
  env: Record<string, string>,
): Result {
  const result = Bun.spawnSync({
    cmd: command,
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function git(cwd: string, ...args: string[]): string {
  const result = run(
    ["git", ...args],
    cwd,
    process.env as Record<string, string>,
  );
  if (result.exitCode !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

async function executable(path: string, content: string): Promise<void> {
  await writeFile(path, content);
  await chmod(path, 0o755);
}

async function releaseRepo(rejectFirstPush = false) {
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, "tmp_rovo_release-"));
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  const bin = join(root, "bin");
  const logs = join(root, "logs");
  await mkdir(repo);
  await mkdir(bin);
  await mkdir(logs);
  git(root, "init", "--bare", remote);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Release Test");
  git(repo, "config", "user.email", "release-test@example.invalid");
  await writeFile(
    join(repo, "package.json"),
    '{"name":"release-test","version":"1.2.3"}\n',
  );
  await writeFile(join(repo, "CHANGELOG.md"), "# Changelog\n");
  git(repo, "add", "package.json", "CHANGELOG.md");
  git(repo, "commit", "-m", "feat: seed release repository");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-u", "origin", "main");

  const npmLog = join(logs, "npm.log");
  const cliffLog = join(logs, "git-cliff.log");
  const marker = join(logs, "reject-once");
  await executable(
    join(bin, "npm"),
    `#!/bin/sh
set -eu
if [ "\${1:-}" = run ] && [ "\${2:-}" = release:check ]; then
  printf 'check\\n' >> "$RELEASE_CHECKS"
  exit 0
fi
exec "$REAL_NPM" "$@"
`,
  );
  await executable(
    join(bin, "git-cliff"),
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$CLIFF_CALLS"
if [ "\${3:-}" = --bumped-version ]; then
  tag=$(git describe --tags --abbrev=0 2>/dev/null || true)
  if [ -n "$tag" ] && [ "$(git rev-parse "$tag^{}")" = "$(git rev-parse HEAD)" ]; then
    printf '%s\\n' "\${tag#v}"
  else
    printf '1.2.4\\n'
  fi
  exit 0
fi
tag=
out=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tag) tag=$2; shift 2 ;;
    --output) out=$2; shift 2 ;;
    *) shift ;;
  esac
done
printf '# Release %s\\n' "$tag" > "$out"
`,
  );

  if (rejectFirstPush) {
    await executable(
      join(remote, "hooks", "pre-receive"),
      `#!/bin/sh
set -eu
if [ ! -e "${marker}" ]; then touch "${marker}"; echo 'rejecting first release push' >&2; exit 1; fi
`,
    );
  }

  const env = {
    ...(process.env as Record<string, string>),
    PATH: `${bin}:${process.env["PATH"] ?? ""}`,
    REAL_NPM: realNpm,
    RELEASE_CHECKS: npmLog,
    CLIFF_CALLS: cliffLog,
  };
  return { root, repo, remote, marker, env, npmLog, cliffLog };
}

async function release(
  context: Awaited<ReturnType<typeof releaseRepo>>,
): Promise<Result> {
  return run(["bash", releaseScript], context.repo, context.env);
}

async function version(repo: string): Promise<string> {
  return JSON.parse(await readFile(join(repo, "package.json"), "utf8")).version;
}

test("a failed release push resumes the existing commit and tag", async () => {
  const context = await releaseRepo(true);
  try {
    const first = await release(context);
    expect(first.exitCode).not.toBe(0);
    const releaseCommit = git(context.repo, "rev-parse", "HEAD");
    expect(git(context.repo, "show", "-s", "--format=%s", "HEAD")).toBe(
      "chore(release): v1.2.4",
    );
    expect(git(context.repo, "tag", "--list")).toBe("v1.2.4");
    expect(git(context.remote, "rev-parse", "refs/heads/main")).not.toBe(
      releaseCommit,
    );

    const resumed = await release(context);
    expect(resumed.exitCode).toBe(0);
    expect(git(context.repo, "rev-parse", "HEAD")).toBe(releaseCommit);
    expect(git(context.repo, "tag", "--list")).toBe("v1.2.4");
    expect(git(context.remote, "rev-parse", "refs/heads/main")).toBe(
      releaseCommit,
    );
    expect(git(context.remote, "show-ref", "--tags", "-s")).toBe(
      git(context.repo, "rev-parse", "refs/tags/v1.2.4"),
    );
    expect(await version(context.repo)).toBe("1.2.4");
    expect((await readFile(context.npmLog, "utf8")).trim().split("\n")).toEqual(
      ["check"],
    );
    expect(
      (await readFile(context.cliffLog, "utf8")).trim().split("\n"),
    ).toHaveLength(2);
  } finally {
    await rm(context.root, { recursive: true, force: true });
  }
});

test("a normal release is unchanged and a successful rerun makes no duplicate", async () => {
  const context = await releaseRepo();
  try {
    const initialCommitCount = Number(
      git(context.repo, "rev-list", "--count", "HEAD"),
    );
    const first = await release(context);
    expect(first.exitCode).toBe(0);
    const releaseCommit = git(context.repo, "rev-parse", "HEAD");
    expect(Number(git(context.repo, "rev-list", "--count", "HEAD"))).toBe(
      initialCommitCount + 1,
    );
    expect(git(context.repo, "tag", "--list")).toBe("v1.2.4");
    expect(git(context.remote, "rev-parse", "refs/heads/main")).toBe(
      releaseCommit,
    );
    expect(await version(context.repo)).toBe("1.2.4");

    const rerun = await release(context);
    expect(rerun.exitCode).toBe(0);
    expect(git(context.repo, "rev-parse", "HEAD")).toBe(releaseCommit);
    expect(git(context.repo, "tag", "--list")).toBe("v1.2.4");
    expect(Number(git(context.repo, "rev-list", "--count", "HEAD"))).toBe(
      initialCommitCount + 1,
    );
    expect((await readFile(context.npmLog, "utf8")).trim().split("\n")).toEqual(
      ["check"],
    );
    expect(
      (await readFile(context.cliffLog, "utf8")).trim().split("\n"),
    ).toHaveLength(2);
  } finally {
    await rm(context.root, { recursive: true, force: true });
  }
});
