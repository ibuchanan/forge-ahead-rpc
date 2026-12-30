import {
  type CattleDrive,
  CattleDrivePackageMetadata,
  cattleDrive,
} from "@dagger.io/cattle-drive";
import {
  type Container,
  dag as core,
  type Directory,
  type File,
  type Secret,
  type Workspace,
} from "@dagger.io/core";
import { check, func, object } from "@dagger.io/module";

/** Where the repository sits in every container, checks and releases alike. */
const SRC = "/src";

/** oven/bun 1.5.0 (Debian), the source of the Bun binary added to Node.js. */
const BUN =
  "oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8";

/** Without lifecycle scripts: the root `prepare` builds, which needs the source. */
const INSTALL = ["bun", "install", "--frozen-lockfile", "--ignore-scripts"];
const FORMAT = ["bun", "run", "format"];
const GIT_CLIFF = "node_modules/.bin/git-cliff";

/** Each check's package.json scripts, run in order in one container. */
const CHECKS = {
  lint: ["lint"],
  docs: ["lint:docs"],
  pack: ["build", "pack:check"],
};

/**
 * CI and continuous delivery for forge-ahead-rpc. Checks run the package.json
 * scripts, so the scripts stay the single definition of how the library is
 * verified. Cattle Drive does every Git and GitHub step of a release; this
 * module supplies only the toolchain, the checks and the tarball.
 */
@object()
export class Ci {
  /** Node.js image everything runs on. Keep its major in step with .nvmrc. */
  @func()
  baseImageAddress: string;

  /** Git remote that releases are cut from and pushed to. */
  @func()
  repository: string;

  /** package.json, bun.lock, bunfig.toml and .npmrc: all that install reads. */
  manifest: Directory;

  /** The repository as Git sees it, without local-only state. */
  source: Directory;

  constructor(
    ws: Workspace,
    baseImageAddress = "node:22-bookworm",
    repository = "https://github.com/ibuchanan/forge-ahead-rpc.git",
  ) {
    this.baseImageAddress = baseImageAddress;
    this.repository = repository;
    this.manifest = ws.directory("/", {
      include: ["package.json", "bun.lock", "bunfig.toml", ".npmrc"],
    });
    this.source = ws.directory("/", {
      gitignore: true,
      exclude: [".git", ".claude"],
    });
  }

  /** The workspace with locked dependencies installed, ready to run scripts. */
  @func()
  container(): Container {
    return (
      this.base()
        // Install from the manifest alone so source edits reuse this layer.
        .withDirectory(SRC, this.manifest)
        .withExec(INSTALL)
        .withDirectory(SRC, this.source)
    );
  }

  /** The npm tarball built from the workspace, as a GitHub Release attaches it. */
  @func()
  async tarball(): Promise<File> {
    return packTarball(this.container());
  }

  /** Tests with coverage, then Biome, Fallow and both typechecks. */
  @func()
  @check()
  async lint(): Promise<void> {
    await bunRun(this.container(), CHECKS.lint);
  }

  /** Markdown lint and spelling. */
  @func()
  @check()
  async docs(): Promise<void> {
    await bunRun(this.container(), CHECKS.docs);
  }

  /** Build, then check the packed tarball from clean ESM and CommonJS consumers. */
  @func()
  @check()
  async pack(): Promise<void> {
    await bunRun(this.container(), CHECKS.pack);
  }

  /**
   * Release everything on the remote main branch that is not released yet.
   * Cattle Drive prepares the version and changelog from the remote head;
   * every check runs on the prepared tree and the npm tarball is built from
   * it; only then does Cattle Drive commit, tag, push and publish the GitHub
   * Release with the tarball attached. Local, unpushed commits are never released.
   *
   * Safe to run on every push: when main has nothing releasable, or moves on
   * while a release is being prepared, it changes nothing and says so.
   */
  @func({ cache: "never" })
  async release(
    /** Token that can read the repository, push to main and tags, and create releases. */
    githubToken: Secret,
    /** Prepare and verify the release, then show it instead of pushing. */
    dryRun = false,
  ): Promise<string> {
    const drive = this.cattleDrive(githubToken).prepare(this.base(), INSTALL, {
      format: FORMAT,
      gitCliff: GIT_CLIFF,
    });
    if (!(await drive.releasable())) return drive.reason();
    const prepared = drive.container();
    await Promise.all(
      Object.values(CHECKS).map((scripts) => bunRun(prepared, scripts)),
    );
    const tarball = await packTarball(prepared);
    return drive.ship({ assets: [tarball], dryRun });
  }

  /**
   * Create, or complete, the GitHub Release for a tag that was already
   * pushed, with the npm tarball built from the tagged commit. release() does
   * this itself; use this only to recover when that step failed.
   */
  @func({ cache: "never" })
  async publish(
    /** Token that can read the repository and create releases. */
    githubToken: Secret,
    /** The pushed release tag, such as v1.2.3. */
    tag: string,
    /** Release notes, only for lightweight tags, which carry no message. */
    notes = "",
  ): Promise<string> {
    const cattle = this.cattleDrive(githubToken);
    const tarball = await packTarball(
      cattle.checkout(tag, this.base(), INSTALL),
    );
    return cattle.publish(tag, { assets: [tarball], notes });
  }

  /** Cattle Drive's defaults, except that Bun leaves bun.lock alone. */
  private cattleDrive(githubToken: Secret): CattleDrive {
    return cattleDrive(this.repository, githubToken, {
      branch: "main",
      metadata: CattleDrivePackageMetadata.Bun,
      authorName: "github-actions[bot]",
      authorEmail: "41898282+github-actions[bot]@users.noreply.github.com",
      apiUrl: "https://api.github.com",
      uploadsUrl: "https://uploads.github.com",
    });
  }

  /** Node.js for consumers and npm pack, with Bun for everything else. */
  private base(): Container {
    return core
      .container()
      .from(this.baseImageAddress)
      .withFile(
        "/usr/local/bin/bun",
        core.container().from(BUN).file("/usr/local/bin/bun"),
      )
      .withMountedCache("/root/.bun/install/cache", core.cacheVolume("bun"))
      .withWorkdir(SRC);
  }
}

/** Build dist/ and pack it, as `npm publish` would. */
async function packTarball(installed: Container): Promise<File> {
  const out = installed
    .withExec(["bun", "run", "build"])
    .withExec(["mkdir", "-p", "/pack"])
    .withExec([
      "npm",
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      "/pack",
    ])
    .directory("/pack");
  const [name] = await out.glob("*.tgz");
  if (name === undefined) {
    throw new Error("npm pack did not produce a tarball");
  }
  return out.file(name);
}

async function bunRun(installed: Container, scripts: string[]): Promise<void> {
  await scripts
    .reduce((ctr, script) => ctr.withExec(["bun", "run", script]), installed)
    .sync();
}
