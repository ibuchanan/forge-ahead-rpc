# `forge-ahead-rpc/generator` reference

<!-- markdownlint-disable MD013 -->
<!-- cspell:words frontmatter -->

`src/generator.ts` exports build-time contract generation. Do not import it from
deployed handlers. The input catalog follows the
[supported OpenRPC profile](openrpc-profile.md).

The generator exports `ValidatorOptions`, `FileValidatorOptions`, and
`ContractDrift`, plus the configuration error types `RpcConfigurationError`,
`RpcConfigurationErrorKind`, `RpcConfigurationFailure`,
`RpcConfigurationErrorArgs`, `RpcCatalogIssue`, and `RpcContractDriftEntry`.

## Contract generation

`generateContract(document, source)` validates an OpenRPC document against the
[supported profile](openrpc-profile.md) and returns its artifacts keyed by file
name: `contract.ts`, `validators.js`, `validators.d.ts`, `reviewed-policy.ts`, and
`remediation.ts`. Write each entry under its key in one directory so generated
imports resolve. `source` names the catalog in each file's "do not edit" heading.

`remediation.ts` exports `remediationActions` as a read-only map of declaring
Commands to their action names. When at least one Command declares remediation,
`contract.ts` exports `RemediationAction<M>`, the union of the action names for
Command `M`, or `never` if `M` declares none. With no declarations, the map is
empty and the other artifacts are unchanged.

`generateContractFiles({ mode, spec, out })` reads the catalog at `spec`,
generates it with `basename(spec)` as the source, and either writes every
artifact into `out` (`mode: "generate"`, creating the directory) or checks them
without writing (`mode: "check"`). Both modes return a synchronous
`Result<void, Extract<RpcConfigurationError, { kind: "contract-drift" }>>`.
A successful write or a matching check returns `Ok`. If any artifacts are
missing or differ, check mode returns an `Err` with `kind: "contract-drift"`
and a read-only `drift` list of `{ artifact, reason }` entries. `artifact` is
the output path and `reason` is `"missing"` or `"differs"`. The message names
each affected file and ends `run generate`. Reviewed artifacts checked at
runtime use their descriptive name (for example, `policy`) instead of an
output path.

Generate mode is not atomic across the artifact set. A filesystem write failure
throws, and artifacts already written are not rolled back. After removing the
filesystem obstruction, run `check` with the same inputs to identify missing or
changed artifacts without modifying them. Then rerun `generate` and use `check`
to confirm the artifacts match.

An invalid catalog or malformed external schema JSON throws `catalog-invalid`
in either mode, before checking or writing artifacts. For malformed JSON,
`issue.where` identifies the input file. Scripts must narrow raw mode arguments
to `"generate" | "check"` before calling the generator. Untyped callers passing
another mode still get `config-invalid` before file access. The generator uses
only Node.js 22 `node:fs` and `node:path` APIs and works from ESM and CommonJS
consumers.

### Tracer CLI

The tracer CLI reads `examples/tracer/openrpc.json` and writes `examples/tracer/generated`. `bun run examples/tracer/generate.ts generate` writes `contract.ts`, `validators.js`, `validators.d.ts`, `reviewed-policy.ts` (the reviewed web maximum), and `remediation.ts` (the declared remediation action names). `bun run examples/tracer/generate.ts check` detects drift, including missing artifacts, without writing. Both delegate to [`generateContractFiles({ mode, spec, out })`](#contract-generation), which returns a synchronous Result in both modes. The CLI reports a check-mode `Err` (`kind: "contract-drift"`) and exits nonzero. Call the function directly for other catalog paths and check the returned Result for drift; invalid configuration still throws. `bun run typecheck` checks handler-map and typed-caller mismatches. The in-memory JSON-RPC dispatcher does not provide authentication or transport security.

## Component validators

Select named schemas from `components.schemas` to generate standalone type
guards alongside the method validators:

```ts
generateContractFiles({
  mode: "generate",
  spec: "openrpc.json",
  out: "src/generated",
  validators: { components: ["DocumentId"] },
});
```

This adds `DocumentId` to `contract.ts` and `validateDocumentId(value)` to
`validators.js` and `validators.d.ts`. The type guard uses the same bounded
profile and local `$ref` rules as method validators. Names must be usable as
TypeScript type aliases. Unknown names, duplicates, and collisions with the
generated names `Commands`, `Notifications`, `HandlerMap`, `Caller`, and
`RemediationAction` fail generation.

Pass the same `validators` option in `check` mode to detect drift in these
artifacts. Omitting the option leaves generated artifacts unchanged.

## External schema validators

Use `validators.schemas` with `generateContractFiles` to generate a separate
validator module from a JSON Schema file outside the OpenRPC catalog:

```ts
generateContractFiles({
  mode: "generate",
  spec: "openrpc.json",
  out: "src/generated",
  validators: {
    schemas: {
      Frontmatter: {
        path: "src/frontmatter.schema.json",
        out: "src/generated/frontmatter",
      },
    },
  },
});
```

This writes `frontmatter.js` and `frontmatter.d.ts`, exporting the
`Frontmatter` type and the `validateFrontmatter(value)` type guard. The output
module path has no extension and, like the input path, is relative to the
working directory unless absolute. Names must be usable as TypeScript type
aliases and cannot collide with catalog components or generated names.

External schemas share structural and reference checks with the catalog, but
retain their strict draft-07 Ajv policy. A `$schema` naming any other dialect
fails generation. Catalog-only restrictions such as
`maxItems`, `maxLength` on patterns, and closed objects do not apply. External
schemas keep their own `$id` and `definitions`; `$ref` may only point within
the same document. The generator rejects keywords it cannot translate into
a type. Constraints such as `minLength` are enforced by the
validator, not encoded in the TypeScript type. The standalone ESM validator
does not coerce data, insert defaults, or strip extra properties. External
schemas do not appear in `rpc.discover`.

Pass the same options in `check` mode to report missing or changed external
output files without writing them.
