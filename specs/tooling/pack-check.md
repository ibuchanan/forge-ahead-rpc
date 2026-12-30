# Packed-package checks for Forge consumers

<!-- cspell:words attw dogfooding fallowrc jsonc packcheckrc publint -->
<!-- cspell:words ecosol packlist prelint subpaths unnameable -->

Status: proposed, 2026-12-29. Triage: `ready-for-agent`. This spec covers a
new development-dependency package, `@forge-ahead/pack-check`, extracted from
the `pack:check` scripts that every `forge-ahead-*` library maintains. It is
not a `forge-ahead-rpc` entry point. This repository's `pack:check` is the
most complete prior art and its first consumer.

## Problem Statement

Each `forge-ahead-*` library promises Forge apps the same thing: install the
packed tarball, and it loads on the lowest supported Forge runtime (Node.js
22), works from both `import` and `require`, resolves TypeScript declarations
under the module settings Forge apps use, and declares every dependency its
code and types need. Nothing enforces that promise in one place.

Today each library keeps its own copy of a shell script. The copies have
already drifted:

- Every copy packs the tarball once and runs `publint --strict` and `attw`
  against it. `forge-ahead-rpc` uses the attw `node16` profile, while the
  other libraries use the default `strict` profile, and no copy records why.
- The copies try to pack without lifecycle scripts, but npm doesn't honor
  that. With npm 10.9.9, `npm pack` ran `prepare` even though both
  `--ignore-scripts` and `npm_config_ignore_scripts=true` were set. In this
  repository, `prepare` rebuilds `dist`, so the check can end up testing a
  fresh build rather than the existing one.
- No copy compiles a consumer the way Forge apps are set up. Forge Prelint's
  recommended tier sets a Forge app's base `tsconfig.json` to
  `moduleResolution: "Node"`, with `target` and `lib` ES2022,
  `esModuleInterop`, and `skipLibCheck`. A consumer with those settings,
  plus CommonJS modules, fails to type-check `forge-ahead-rpc`'s subpath
  imports (`TS2307: Cannot find module 'forge-ahead-rpc/webtrigger'`). The
  same consumer compiles cleanly with `Bundler` and `NodeNext` resolution.
  The attw `node16` profile that this repository chose hides this failure.
- Only `forge-ahead-rpc` and `@forge-ahead/errors` install the tarball into an
  isolated consumer. Between them they check that ESM and CJS export the same
  names, that an ESM-only subpath rejects `require`, that consumer code
  compiles against the packed declarations, that packed Vitest fixtures pass,
  and that one entry point never loads a build-time dependency. Each library
  does a different subset, in a different way.
- Dependency declarations are checked only by Fallow, which analyzes sources
  rather than what ships. Libraries have to tell it about bundled build-time
  dependencies, as this repository does for Ajv. Its `type-only-dependency`
  rule advises moving a package that is only imported as types to
  `devDependencies`. For a library whose published declarations name that
  package, following the advice breaks every consumer's type check.
- Fallow reports leaked private types only within one source file. The leak
  that hurts library consumers usually crosses files: a public signature uses
  a type that no public entry exports.
- `forge-ahead-rpc` depends on Bun to check entry isolation, but its consumers
  run on Node.js.
- Forge Prelint, run in a Forge app, skips `node_modules`, and it applies its
  frontend and backend boundary rules only to app folders such as
  `frontend/` and `resolvers/`. So nothing checks whether a library carries
  `@forge/bridge` into a backend entry, or `@forge/api` into a frontend one.

As a result, a maintainer can't tell which consumer guarantees a library
actually checks, a fix in one script doesn't reach the others, and a new
library starts by copying whichever script its author saw last.

## Solution

Ship one linter, `@forge-ahead/pack-check`, whose only job is to answer
"would a Forge app be able to consume this packed package?" It works like
Biome, Fallow, and Forge Prelint. Each check is a named rule that can be
documented, configured, and tested on its own. A library adds the checker as
a dev dependency and commits a JSONC config file that turns rules on or off
and sets their severity. The library's `pack:check` script then runs the CLI
instead of a local shell script.

The checker builds the tarball itself, so no lifecycle script can run, and
every rule judges that one tarball:

- **publint** for manifest and packaging problems.
- **Type checks** on the packed declarations:
  - attw, under the profile the config selects;
  - compiling consumers that import every export subpath. One consumer is
    set up like a Forge app on Forge Prelint's recommended tier, and two are
    `NodeNext` ESM and CJS consumers.
- **Runtime checks** in an isolated, offline consumer: ESM/CJS parity for
  every export subpath, real CJS builds behind `require`, declared ESM-only
  subpaths, the Forge Node.js baseline, entry isolation, Forge frontend and
  backend boundaries per export subpath, and the library's own consumer
  fixtures.
- **Dependency checks** on the packed files: every package that shipped code
  or shipped declarations refer to must be declared, and `@forge/*` packages
  must be peer dependencies.
- **Extra TypeScript checks**, behind one on/off switch:
  - compile the same consumers with the stricter typecheck flags from
    Forge Prelint's ecosol tier;
  - compile the library's type fixtures the same way;
  - compile with only Node.js 22 types;
  - report public types that consumers can't name.

The checker is one of three tools with separate jobs. None of them wraps
another:

- **pack-check** judges the packed tarball.
- **Forge Prelint** checks the library's sources, through a new library tier.
  That covers deprecated Forge imports, lifecycle scripts, third-party HTTP
  clients, and security patterns such as module-scope mutable state. The
  tier has its own spec, "Forge Prelint library tier", and is a separate
  change in the prelint repository.
- **Fallow** stays in each library's lint gate for complexity, duplication,
  dead code, and architecture boundaries.

One run produces one report, in human-readable form or as JSON, with an exit
code that CI and the release scripts can act on.

## User Stories

1. As a library maintainer, I want one dev dependency that checks everything
   a Forge app needs from my packed package, so that I don't maintain a shell
   script per repository.
2. As a library maintainer, I want to turn individual rules on or off in a
   JSONC config file, so that I configure this checker the same way I
   configure Biome and Fallow.
3. As a library maintainer, I want comments in the config file, so that I can
   record why a rule is off or why I chose a non-default option.
4. As a library maintainer, I want a single switch for the extra TypeScript
   checks, so that I can turn on strict consumer compilation without listing
   each TypeScript rule.
5. As a library maintainer, I want the extra TypeScript checks to stay off
   until I turn them on, so that adopting the checker in a small library
   doesn't require type fixtures or the strictest compiler flags.
6. As a library maintainer, I want unknown rule names, unknown options, and
   invalid severities in the config to fail the run, so that a typo can't
   silently turn a check off.
7. As a library maintainer, I want a published JSON schema for the config
   file, so that my editor completes and validates rule names and options.
8. As a library maintainer, I want sensible defaults when there is no config
   file, so that a new library gets the shared baseline with no setup.
9. As a library maintainer, I want `pack-check explain <rule>` to describe
   what a rule checks, why it matters to Forge apps, and how to fix it, so
   that a finding is actionable without reading the checker's source.
10. As a library maintainer, I want the checker to pack my library once and
    run every rule on that one tarball, so that every rule sees exactly what
    consumers install.
11. As a library maintainer, I want the tarball built without running any
    lifecycle script, even on npm versions that ignore `--ignore-scripts`,
    so that `prepare` or `prepack` can't rebuild or change the artifact under
    test.
12. As a library maintainer, I want the tarball to contain exactly the files
    `npm pack` would include, so that the checker judges what I actually
    publish.
13. As a library maintainer, I want the checker to check my existing build and
    never rebuild it, so that I control build order, as with the other leaf
    commands.
14. As a library maintainer, I want to point the checker at an existing
    tarball, so that I can check the artifact a release script already
    produced.
15. As a library maintainer, I want publint to run in strict mode by default,
    so that packaging warnings fail the check the way they do today.
16. As a library maintainer, I want to choose the attw profile in config, with
    a comment saying why, so that the difference between `strict` and
    `node16` is a recorded decision rather than drift.
17. As a library maintainer, I want to ignore specific attw problem kinds in
    config, so that a known, accepted resolution problem doesn't hide new
    ones.
18. As a library maintainer, I want every export subpath type-checked by a
    consumer set up like a Forge app on Forge Prelint's recommended tier, so
    that I find out when a Forge app can't resolve my types. Today
    `forge-ahead-rpc`'s subpaths fail this.
19. As a library maintainer, I want every export subpath type-checked by
    `NodeNext` ESM and CJS consumers, so that modern Node.js consumers can
    resolve my types too.
20. As a library maintainer, I want every export subpath to expose the same
    export names through `import` and `require`, so that ESM and CJS Forge
    apps get the same API.
21. As a library maintainer, I want the checker to confirm that `require`
    resolves to a real CommonJS file, so that Node.js 22's ability to
    `require` ESM can't hide a missing CJS build.
22. As a library maintainer, I want to declare a subpath as ESM-only and have
    the checker confirm that `require` rejects it with
    `ERR_PACKAGE_PATH_NOT_EXPORTED`, so that an intentional ESM-only entry
    fails loudly rather than loading something half-working.
23. As a library maintainer, I want the checker to confirm that my
    `engines.node` range admits the Forge Node.js baseline, so that I don't
    accidentally drop the lowest supported Forge runtime.
24. As a library maintainer, I want the report to say which Node.js version
    ran the consumer checks and to warn when it is newer than the baseline, so
    that I know whether the runtime checks really covered Node.js 22.
25. As a library maintainer, I want to declare modules that an entry point
    must never load, so that build-time code such as Ajv can't leak into a
    deployed Forge function.
26. As a library maintainer, I want entry isolation to work without Bun, so
    that the checker runs on the same runtime as my consumers.
27. As a library maintainer, I want to mark each export subpath as Forge
    backend or Forge frontend code, and have the checker report a backend
    entry that reaches `@forge/bridge` or a frontend entry that reaches
    `@forge/api` or `@forge/kvs`, so that a library can't carry browser-only
    or backend-only APIs to the wrong side of a Forge app.
28. As a library maintainer, I want to run my own consumer fixtures, both
    plain scripts and Vitest files, against the packed package, so that
    library-specific behavior gets checked through the installed artifact.
29. As a library maintainer, I want the isolated consumer to reuse my
    installed dependencies and peers instead of downloading them, so that the
    check works offline and in a restricted sandbox.
30. As a library maintainer, I want the isolated consumer to be unable to
    resolve back to my workspace, so that a check can't pass by importing my
    sources instead of the tarball.
31. As a library maintainer, I want the checker to report any package that
    shipped code imports but that I didn't declare as a dependency or peer,
    including packages I only listed in `devDependencies`, so that a Forge app
    doesn't fail with a missing module after deploy.
32. As a library maintainer, I want a package that only my shipped
    declarations refer to to count as a required dependency, so that I never
    move it to `devDependencies` and break my consumers' type checks.
33. As a library maintainer, I want the checker to report declared
    dependencies that no packed file refers to, so that Forge apps don't
    install packages my library never loads.
34. As a library maintainer, I want dependencies that my build bundles, such
    as Ajv, to need no ignore list, so that the dependency rules follow what
    actually shipped.
35. As a library maintainer, I want the checker to report a packed file that
    imports another file missing from the tarball, so that a lazily loaded
    chunk excluded by `files` can't break a Forge function at runtime.
36. As a library maintainer, I want dynamic imports that the checker can't
    resolve statically reported as warnings, so that I know which imports the
    dependency rules couldn't see.
37. As a library maintainer, I want `@forge/*` packages flagged when they are
    regular dependencies instead of peer dependencies, so that a Forge app
    never ends up with two copies of the Forge SDK.
38. As a library maintainer, I want to keep Fallow in my lint gate for
    complexity and dead code while the checker doesn't depend on it, so that
    adopting the checker doesn't add a platform-specific native binary to
    every library.
39. As a library maintainer who turns on the extra TypeScript checks, I want
    the consumers compiled again with Forge Prelint's ecosol-tier typecheck
    flags, including `exactOptionalPropertyTypes`, and with my declarations
    checked rather than skipped, so that Forge apps on the strictest tier
    can use my types.
40. As a library maintainer who turns on the extra TypeScript checks, I want
    my type fixtures compiled as both `.mts` and `.cts` against the packed
    package, so that type-level guarantees are checked through the artifact.
41. As a library maintainer who turns on the extra TypeScript checks, I want
    the declarations compiled with only Node.js 22 types, so that a Bun or DOM
    global can't leak into a public type.
42. As a library maintainer who turns on the extra TypeScript checks, I want
    a finding when a public signature uses a type that no export subpath
    exports, even when the type comes from another source file, so that
    consumers can always name the types they receive.
43. As a library maintainer, I want the TypeScript checks to use my
    library's own TypeScript version, so that the checker compiles with the
    same compiler I support.
44. As a library maintainer, I want each finding to name its rule, the export
    subpath, and the module format where relevant, so that I can go straight
    to the failing entry.
45. As a library maintainer, I want to set any rule to `warn`, so that I can
    adopt a rule gradually without failing CI.
46. As a CI pipeline, I want exit code 0 when there are no error findings, 1
    when there are error findings, and 2 for invalid config, a tool failure,
    or a rule that crashed, so that a broken setup is never mistaken for a
    clean package.
47. As a CI pipeline, I want JSON output with a stable shape, so that I can
    annotate pull requests or archive results.
48. As a release script, I want the same check that pull requests run, so
    that a release can't pass on weaker checks than review did.
49. As a library maintainer, I want temporary packs and consumers removed on
    success, failure, and interruption, so that repeated runs don't fill my
    temporary directory or workspace.
50. As a library maintainer, I want the checker itself to run on Node.js 22,
    so that it works on the lowest Forge runtime without new APIs.
51. As a contributor to the checker, I want to add a rule as one module with
    its own documentation, options schema, and passing and failing fixtures,
    so that each rule can be built, reviewed, and released on its own.
52. As a contributor to the checker, I want the config schema, the defaults,
    and the `explain` text generated from the rule registry, so that adding a
    rule can't leave any of them out of date.
53. As a new `forge-ahead-*` library author, I want to adopt the checker by
    adding one dev dependency, one script, and an optional config file, so
    that my library meets the shared consumer baseline on day one.
54. As a Forge app developer, I want every `forge-ahead-*` library checked
    against the same consumer rules, so that I can depend on any of them
    with the same expectations about runtime, module format, and types.
55. As a coding agent working in a `forge-ahead-*` repository, I want one
    command with structured findings and rule explanations, so that I can
    check and fix consumer compatibility without reading a bespoke shell
    script.

## Implementation Decisions

### Package and responsibility

- The checker is a new package, `@forge-ahead/pack-check`, used only as a dev
  dependency. Its single responsibility is the consumer compatibility of one
  packed package. Building, publishing, bundle size, and general code quality
  are other tools' jobs.
- It runs on Node.js 22 and uses no newer Node APIs. It doesn't need Bun.
- publint and attw are regular dependencies. The checker calls them through
  their programmatic APIs, not their CLIs, so every library checks against the
  same versions and only bumps them deliberately.
- TypeScript is a peer dependency with a minimum supported version, so the
  TypeScript rules compile with the library's own compiler. attw's core pins
  its own TypeScript (5.6.1-rc in attw core 0.18.5), so attw findings come
  from that compiler and not the library's.
- The checker doesn't depend on Fallow. The checks that the libraries rely on
  Fallow for today are reimplemented on the packed files.
- The checker doesn't use ast-grep or Forge Prelint. Checks that read a
  library's sources belong to prelint's library tier, which is specified
  separately.
- The checker is ESM-only and ships TypeScript declarations. It runs its own
  rules on itself, declaring its root entry ESM-only.

### Rule architecture

- **One rule, one module.** Each rule module exports its metadata and an
  async check:
  - The metadata has the rule name, group, default level, documentation (what
    the rule checks, why it matters to Forge apps, how to fix a finding), and
    a JSON Schema for its options.
  - The check receives the shared context and the rule's validated options,
    and returns findings.
- **The registry is the source of truth.** The registry is the list of rule
  modules. Four things are generated from it: the published config schema,
  the default config, the `explain` output, and the rule list in the docs.
  A rule that isn't registered can't be configured.
- **Shared context.** The checker builds the context once per run, and each
  piece only when an enabled rule needs it:
  - the packed manifest and the tarball's file list;
  - the packed module graph;
  - a TypeScript program over the packed declarations;
  - the isolated consumer.
  Rules never pack, install, or create their own consumer.
- **Running rules.** Enabled rules run concurrently. If a rule throws, the run
  exits with code 2 and names the rule. A crashed rule is a tool failure, not
  a finding, so a broken rule can't pass silently.
- **Wrapped tools.** publint and attw are ordinary rules. Their checks call
  the tool on the tarball and turn each tool message into a finding that
  keeps the tool's own code. If the tool itself fails, the rule throws.
- **Config handling.** The checker parses JSONC with TypeScript's config-file
  parser, because TypeScript is already a peer dependency. It validates rule
  options with Ajv against each rule's schema.
- **Frameworks considered.** None of these fit as the rule framework:
  - ESLint custom languages lint one text file at a time, their rules can't
    wait on slow work, and ESLint is configured in JavaScript, not JSONC.
  - ast-grep rules match patterns within single files.
  - API Extractor treats a package as having a single entry point.
  The registry borrows ESLint's rule shape and `RuleTester` pattern, and
  Forge Prelint's practice of keeping fixtures with each rule.

### Interfaces

- **CLI.**
  - `pack-check [target]` checks `target`: a package directory (default: the
    current directory) or an existing `.tgz`.
  - `pack-check explain <rule>` prints the rule's documentation.
  - Options: `--config <file>` and `--format human|json`.
  - Exit codes: 0 for no error findings; 1 for one or more error findings; 2
    for an invalid config, a usage error, a tool failure, or a crashed rule.
- **Programmatic.** One function takes the target and an optional config
  path, and resolves to a report. The CLI is a thin adapter over this
  function. They share config discovery, so the function and the CLI always
  check the same thing.
- **Report.** The report contains the package name and version, the tarball
  checked, the Node.js and TypeScript versions used, the resolved config
  (rule levels after the TypeScript switch is applied), and a list of
  findings. Each finding has its rule name, group, severity, message, and,
  where they apply, the export subpath, the module format (`import` or
  `require`), the packed file, and the wrapped tool's own code. JSON output is
  this report. The JSON shape is versioned, and changing it is a breaking
  change.

### Configuration

- The config file is `.packcheckrc.jsonc` at the package root, named to sit
  beside `.fallowrc.jsonc`. It accepts comments and trailing commas, and its
  `$schema` property points at the schema that the package ships.
- `rules` maps each rule name to `"error"`, `"warn"`, or `"off"`. A rule that
  takes options uses an object with a `level` and its options, as Biome does.
- `typescript.extra` is the one switch for the extra TypeScript checks. It
  defaults to `false`. While it is `false`, the rules in the `typescript`
  group don't run, whatever levels they have. When it is `true`, they run at
  their configured levels, which default to `error`. The baseline consumer
  compilation in the `types` group runs either way.
- Unknown keys, unknown rule names, unknown options, and invalid levels are
  config errors (exit code 2).
- Without a config file, every rule outside the `typescript` group runs at
  its default, which is `error` unless stated below.
- Config files don't inherit from shared presets in this version. The
  defaults are the shared baseline.

### Packing and the shared context

- **Pack without a package manager.** The checker never runs `npm pack` or
  any lifecycle script, because npm doesn't reliably honor the opt-outs.
  npm 10.9.9 ran `prepare` with both `--ignore-scripts` and
  `npm_config_ignore_scripts=true` set. Instead, the checker builds the
  tarball itself, once per run, in a fresh temporary directory:
  - It selects files with npm's own file-selection library, `npm-packlist`,
    rather than reimplementing the rules for `files`, `.npmignore`, and the
    files npm always includes.
  - It writes those files, under npm's `package/` prefix, into a gzipped
    tarball.
  - A `.tgz` target skips this step. Temporary directories are removed on
    exit and on signals.
- **Packing spike first.** The first implementation task is a quick
  experiment confirming that, for every `forge-ahead-*` library, the
  checker's file list matches the list `npm pack` reports in a throwaway
  checkout. If it can't match, the fallback is to run `npm pack` from a
  staging copy whose manifest has no `scripts`.
- **Consumer profiles.** The type rules compile generated consumers under
  three named profiles:
  - `forge-app` reproduces the base `tsconfig.json` that Forge Prelint's
    recommended tier asks of a Forge app: `moduleResolution: "Node"`,
    CommonJS modules, `target` and `lib` ES2022, `strict`,
    `esModuleInterop`, and `skipLibCheck`.
  - `nodenext-esm` and `nodenext-cjs` compile `.mts` and `.cts` consumers
    with `module` and `moduleResolution` set to `NodeNext`.

  The extra TypeScript checks add a strict overlay to any profile. It turns
  on the typecheck flags that prelint's ecosol tier requires:
  `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`,
  `noPropertyAccessFromIndexSignature`, `noImplicitOverride`,
  `noImplicitReturns`, and `noUncheckedSideEffectImports`. The overlay also
  checks the declarations of the package under test. It compiles without
  `skipLibCheck`, then discards diagnostics from third-party declarations.

  The checker owns these values and records which prelint version they came
  from. Changing a profile is a breaking change.
- **Packed module graph.** The graph starts from every export subpath under
  both the `import` and `require` conditions. The checker reads each packed
  file's specifiers with TypeScript's `preProcessFile`: static imports,
  `export … from`, `require()`, and dynamic `import()` with literal
  specifiers. It follows relative specifiers within the tarball and records
  bare specifiers by package name, ignoring Node.js built-ins and
  self-references. It also reads the source lists of shipped source maps. It
  never executes package code. The graph covers runtime files and declaration
  files separately, so rules can tell what code needs from what types need.
- **Isolated consumer.** The consumer lives in a temporary directory outside
  the workspace. It has an empty manifest, so it can't resolve back to the
  package under development. The checker unpacks the tarball into the
  consumer's `node_modules` and links each runtime dependency and peer
  dependency from the host's installed `node_modules`. It never installs or
  downloads anything. A dependency that the host hasn't installed is a setup
  error (exit code 2), not a finding.

### Rules

The checker groups its rules by the question each one answers. Rule names
are unique across groups.

**publint group.**

- `publint`: runs publint on the tarball. Option `strict` (default `true`)
  reports publint warnings as errors. Missing export targets are reported
  here.

**types group.**

- `attw`: runs attw on the tarball. Options: `profile` (`strict`, `node16`,
  or `esm-only`; default `strict`, matching most libraries today) and
  `ignoreRules`, a list of attw problem kinds. A library choosing `node16`,
  as `forge-ahead-rpc` does, records its reason in a config comment.
- `consumer-declarations`: compiles a generated consumer that imports every
  export subpath, under each profile in option `profiles`. The default is
  all three: `forge-app`, `nodenext-esm`, and `nodenext-cjs`. Subpaths
  listed in `esmOnly` are skipped under the CommonJS profiles. A subpath
  that doesn't resolve, or doesn't compile, is a finding that names the
  profile. A library that removes `forge-app` from `profiles` records why in
  a config comment.

**runtime group.** These rules use the isolated consumer or the packed
module graph.

- `format-parity`: for every subpath in `exports`, loading it with `import`
  and with `require` yields the same set of export names. Option `esmOnly`
  lists subpaths that must instead fail `require` with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`, which reproduces the
  `@forge-ahead/errors/testing` check.
- `cjs-build`: for every subpath not listed in `esmOnly`, the `require`
  condition must resolve to a CommonJS file. Node.js 22.12 and later can
  `require` an ES module, so a successful `require` alone doesn't prove the
  CJS build exists.
- `node-baseline`: `engines.node` must admit the Forge baseline. Option
  `node`, the baseline major version, defaults to 22. Separately, when the
  Node.js that ran the consumer checks is newer than the baseline, the report
  includes a `warn` finding, because the runtime checks then didn't run on
  the baseline itself.
- `entry-isolation`: option `forbid` maps an export subpath to module
  patterns that it must not reach under either condition, according to the
  packed module graph. It needs no bundler. The rule is off until a library
  configures `forbid`.
- `forge-runtime-boundaries`: option `entries` marks export subpaths as
  `backend` or `frontend`. In the packed module graph, a backend entry must
  not reach `@forge/bridge`, and a frontend entry must not reach
  `@forge/api` or `@forge/kvs`. These are the package rules from Forge
  Prelint's strict `imports` and `runtime-boundaries` rules. Prelint can
  only apply them to app folders such as `frontend/` and `resolvers/`; for a
  library, the boundary is its export subpaths. Unmarked subpaths aren't
  checked, so the rule has no effect until a library marks its entries.
- `consumer-fixtures`: option `fixtures` lists globs of consumer files that
  the checker copies into the consumer and runs against the packed package.
  `.mjs` and `.cjs` files run with Node.js. Test files run with Vitest when
  the host has Vitest installed. Option `link` lists extra host packages to
  link, such as `vitest`. The rule is off until a library configures
  fixtures. Library-specific assertions, such as `forge-ahead-rpc`'s
  discovery identity and test-profile declaration checks, move into fixtures
  instead of the checker.

**dependencies group.** These rules use the packed module graph and the
packed manifest. Build-time dependencies that the build bundles don't appear
in the packed files, so they need no ignore list.

- `undeclared-dependency`: a runtime file refers to a package that isn't in
  `dependencies`, `peerDependencies`, or `optionalDependencies`. The message
  says whether the package is listed only in `devDependencies`.
- `undeclared-type-dependency`: a shipped declaration file refers to a
  package whose types consumers can't get. The package must be in
  `dependencies` or `peerDependencies`; for a package without its own types,
  its `@types/` package must be in `dependencies`. This rule deliberately
  contradicts Fallow's `type-only-dependency` advice for libraries.
- `unused-dependency`: a package in `dependencies` or `peerDependencies` that
  no packed file refers to. Option `allow` lists packages kept for other
  reasons, with a config comment saying why.
- `missing-packed-file`: a relative specifier in a packed file doesn't
  resolve to a file in the tarball. This catches lazily loaded chunks that
  `files` excluded, which the runtime rules can miss.
- `dynamic-specifier`: default `warn`. A dynamic `import()` or `require()`
  whose specifier isn't a literal, so the dependency rules can't see what it
  loads.
- `forge-peer-dependencies`: any `@forge/*` package in `dependencies` is a
  finding; it belongs in `peerDependencies`.

**typescript group.** These rules run only when `typescript.extra` is
`true`. They use the library's TypeScript.

- `strict-consumer-declarations`: repeats `consumer-declarations` for the
  same profiles, with the strict overlay.
- `consumer-type-fixtures`: option `fixtures` lists type-only fixture files
  that the checker compiles against the packed package with the strict
  overlay. They compile as `.ts` under `forge-app`, and as `.mts` and `.cts`
  under the `NodeNext` profiles. This generalizes `forge-ahead-rpc`'s client
  type fixture.
- `node-types-only`: the consumer compiles with only Node.js types at the
  baseline major version. A public declaration that needs Bun, DOM, or newer
  Node.js globals then fails.
- `unnameable-public-type`: an exported declaration in a packed entry refers
  to a type that no export subpath exports. A type exported from a different
  subpath counts as nameable. tsdown merges each entry's declarations into
  one file, so a leak across source files shows up as a non-exported local
  declaration. That lets this rule catch what Fallow's same-file
  `private-type-leak` can't.

### Adoption

- Each library replaces its local `pack:check` script body with the CLI. The
  script name stays the same, so `check`, `release:check`, and Git hooks don't
  change.
- Each library keeps Fallow in its lint gate. Its Fallow config doesn't
  change, because the checker doesn't read it.
- `forge-ahead-rpc` turns on `typescript.extra` and configures:
  - `esmOnly`;
  - `entry-isolation`: discovery must not reach Ajv or the dispatch,
    webtrigger, audit, notifier, or generator modules;
  - `forge-runtime-boundaries`: for example, `./forge` is backend;
  - its packed Vitest fixtures.

  Its Bun-based isolation check goes away.
- `forge-ahead-rpc` fails `consumer-declarations` under `forge-app` today:
  its subpath imports don't resolve under `moduleResolution: "Node"`. Before
  adopting, it must choose one of two fixes. It can add a fallback for that
  resolution mode, such as a `typesVersions` map. Or it can remove
  `forge-app` from `profiles` with a recorded reason, which tells Forge apps
  on prelint's recommended `tsconfig.json` that its subpaths need different
  settings. Either way, it should revisit its attw `node16` choice, which
  hides the same failure.
- `@forge-ahead/errors` configures `esmOnly` for its testing subpath, and its
  hand-written ESM and CJS smoke scripts become fixtures.

## Testing Decisions

- **One seam.** Tests call the programmatic check on a fixture package
  directory and assert on the report. Config discovery is part of that seam:
  each fixture carries its own `.packcheckrc.jsonc`, exactly as a real
  library does.
- **What makes a good test.** Assert on rule names, severities, export
  subpaths, formats, packed files, and exit codes, never on message wording,
  rule internals, or how a wrapped tool was invoked.
- **Per-rule fixtures through the same seam.** Each rule keeps `valid` and
  `invalid` fixture packages next to its module. One shared rule tester runs
  every rule's fixtures through the programmatic check, with a config that
  enables only that rule. Valid fixtures must produce no findings for the
  rule, and each invalid fixture must produce the findings it declares.
- **Registry test.** One test fails when a registered rule has no
  documentation, no options schema, or no invalid fixture. It also fails when
  the published config schema and the registry disagree.
- **Fixture packages.** Each fixture is a minimal package with a committed,
  prebuilt `dist`, so tests never run a build. There is also one healthy
  fixture that passes every rule with `typescript.extra` on. Invalid fixtures
  include:
  - a subpath whose CJS build is missing an export;
  - a `require` condition that points at an ES module;
  - an ESM-only subpath that `require` loads anyway;
  - `engines.node` set to `>=24`;
  - an entry that reaches a forbidden module through a shared chunk;
  - runtime code that imports a dev dependency;
  - a declaration that refers to a package listed only in `devDependencies`;
  - a declared dependency that no packed file refers to;
  - a lazily loaded chunk missing from the tarball;
  - `@forge/api` in `dependencies`;
  - a backend entry that reaches `@forge/bridge` through a shared chunk;
  - a subpath that resolves only through `exports`, so the `forge-app`
    profile can't find it;
  - a public declaration that uses a Bun global;
  - a declaration that only `exactOptionalPropertyTypes` rejects;
  - a public function that returns a type exported only from an internal
    module.
- **Config behavior.** Tests cover:
  - an unknown rule name, an unknown option, and an invalid level (exit
    code 2);
  - `warn` (finding reported, exit code 0);
  - `off` (no finding);
  - the TypeScript switch: the same fixture reports `typescript` group
    findings only when `typescript.extra` is `true`;
  - no config file (defaults).
- **Failure behavior.** A test rule that throws makes the run exit with
  code 2 and names the rule.
- **Isolation behavior.** A fixture whose workspace sources differ from its
  tarball proves that the consumer loads the tarball. A test confirms that no
  temporary directory remains after a failing run.
- **Packing behavior.**
  - A fixture whose `prepare` and `prepack` scripts would write a marker
    file proves that no lifecycle script ran: no marker appears, and the
    tarball matches the committed `dist`.
  - For fixtures without lifecycle scripts, the tarball's file list equals
    the list that `npm pack --dry-run --json` reports, covering `files`,
    `.npmignore`, and the files npm always includes.
- **CLI.** A few subprocess tests cover exit codes 0, 1, and 2, the JSON
  format, and `explain`. Everything else goes through the programmatic seam.
- **Runtime.** The suite runs with Vitest on Node.js 22, matching the
  baseline the checker enforces.
- **Acceptance by dogfooding.** Before a library switches over, running the
  checker on it at its current commit must agree with that library's existing
  `pack:check` result. New rules with no existing equivalent, such as
  `unnameable-public-type`, `undeclared-type-dependency`, and the
  `forge-app` profile of `consumer-declarations`, may report new findings.
  Each is either fixed in the library or recorded there as a config
  decision. `forge-ahead-rpc`'s `forge-app` failure is already known.
- **Prior art.**
  - `forge-ahead-rpc`'s pack-check script and its packed Vitest fixtures:
    isolated consumer, format parity, consumer type fixtures, entry
    isolation.
  - `@forge-ahead/errors`'s packed-exports check: an ESM-only subpath
    rejecting `require`.
  - `forge-ahead-rpc`'s development-profile test, which asserts on built
    artifacts.
  - Forge Prelint's per-rule tests and tiered configs, ESLint's `RuleTester`,
    and `fallow explain`.
  - Forge Prelint's recommended and ecosol `typescript` rules, which define
    the consumer profiles and the strict overlay.

## Out of Scope

- Building, versioning, publishing, provenance, and release automation.
- Bundle-size budgets. Some libraries' `size:check` stays a separate tool.
- Fallow's health, complexity, duplication, dead-code, and architecture
  gates, and Biome linting. These stay in each library's lint gate.
- API reports and diffs of the public interface, such as API Extractor
  produces.
- Forge app validation, such as manifest linting, `forge lint`, or deploy
  checks.
- Checks that read a library's sources, such as deprecated Forge imports,
  lifecycle scripts, HTTP client choices, and security patterns. They belong
  to Forge Prelint's library tier, which is specified separately.
- Using ast-grep or a fork of Forge Prelint as the checker's rule engine.
- Consumers that install from Git and rely on `prepare` to build, as
  `forge-ahead-rpc` does with `@forge-ahead/errors`.
- Packing with Bun, Yarn, or pnpm; workspaces and monorepos; and checking
  several packages in one run.
- Auto-fixing findings, config presets, and inheritance.
- Third-party rule plugins. Rules live in the checker's registry.
- Running the checker on Node.js versions older than 22.

## Further Notes

- **Vocabulary.** In this repository, "contract" means the
  application-owned OpenRPC document. This spec therefore says "consumer
  compatibility" for what a packed package promises a Forge app, and names
  the package after the existing `pack:check` scripts.
- **Defaults are policy.** Changing a default level, the default attw
  profile, or the Node.js baseline changes every adopting library's gate, so
  it is a breaking change for the checker. Raising the baseline also needs
  the approval that this repository's agent guidance requires.
- **Planned attw retirement.** `consumer-declarations` already covers most
  of what attw checks for Forge apps, using the library's own compiler. The
  `forge-app` profile covers the `node10` resolution that attw's `strict`
  profile adds, and the `NodeNext` profiles cover `node16`. `cjs-build`
  covers attw's checks for declarations that misstate their module format.
  Once libraries have run both for a while, a later version may drop the
  `attw` rule, adding a `Bundler` profile first if Forge apps need it.
- **Prelint notes to verify.** Before any rule encodes a Forge runtime fact
  taken from a prelint rule note, check the fact against current Forge
  documentation. Some notes disagree:
  - `require-tsconfig-lib-es2022` refers to Forge's Node 18 runtime.
  - `no-native-fetch-in-resolvers` says the backend doesn't expose native
    `fetch`.
  - `review-child-process-import` says the current Node.js runtime allows
    built-in modules.
- **Where rules come from.** Most rules reproduce a check that at least one
  `forge-ahead-*` library already runs, in its pack-check script or through
  Fallow, or that Forge Prelint applies to apps. That includes
  `forge-runtime-boundaries` and the consumer profiles. Seven are new:
  - `forge-peer-dependencies` and `node-types-only` encode principles the
    libraries already follow: Forge SDKs as peer dependencies, and no
    Bun-only globals reaching Node.js consumers.
  - `cjs-build` covers a gap that Node.js 22's ability to `require` ES
    modules opens.
  - `undeclared-type-dependency` and `unnameable-public-type` cover gaps in
    Fallow's source-based view.
  - `missing-packed-file` and `dynamic-specifier` cover what loading entries
    at runtime and reading the module graph statically can each miss.
- **Open question.** Whether `consumer-fixtures` should also accept
  `bun test` files. `forge-ahead-rpc`'s unit tests use Bun, but its packed
  fixtures already use Vitest, so this version supports only Node.js and
  Vitest.
