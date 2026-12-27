# Validator extensions

<!-- cspell:words frontmatter workdown -->

Status: shipped in 0.3.0. Accepted 2026-12-26 alongside
[error remediation](../core/remediation.md) and
[notifications](../core/notifier.md), which reuses this pipeline.

## Problem

`generateContractFiles` emits validators and types only for each method's
input and output. An app that needs a validator for a named component or for a
schema outside the contract must run a second Ajv pass and copy the library's
safeguards:

- Ajv strict mode and standalone ESM output;
- inlining Ajv's `ucs2length` helper and failing on any remaining `require(`
  (already done in `src/generator.ts`);
- generating types from schemas (already done by `emitSchemaType`);
- drift checking (already done by check mode).

Workdown's `generate-contract.mjs` does exactly this for four components
(`DocumentId`, `RetryStageStatus`, `StoredAuditEvent`,
`StoredOperationalEvent`), its notification envelope, and an external
frontmatter schema. Each new validator means copying that pipeline again.

## Shipped behavior

The [OpenRPC profile](../../docs/reference/generator.md#component-validators)
specifies the `validators.components` and `validators.schemas` options,
their outputs, naming rules, and check-mode drift.

## Decisions

- The generator stays build-time only, and the lower-level module builder
  stays internal.
- External schemas keep their own draft-07 Ajv policy instead of the bounded
  catalog profile, and are never published by discovery.
- Every output keeps the contract validators' guarantees: strict mode,
  standalone ESM, no coercion, defaults, or property removal, and no
  remaining `require(`.

## Acceptance tests

1. Generated component and external-schema validators accept and reject the
   same fixtures as hand-compiled Ajv validators for the same schemas.
2. Generated types match the schemas; a type test rejects a mismatched value.
3. Output imports no runtime helper. A schema that needs an unsupported helper
   fails generation and names it.
4. An unknown component name, a non-draft-07 `$schema`, an external `$ref`
   from an external schema, and each kind of name collision fail generation
   with a diagnostic.
5. Editing a source schema without regenerating fails check mode and names the
   path.
6. Without the `validators` option, artifacts are byte-identical to today's.
7. Exercise the built ESM and CommonJS generator entry points.

## Consumer adoption

Workdown's `generate-contract.mjs` becomes one call to `generateContractFiles`,
and its `schema-type.mjs` is deleted if nothing else uses it. Import names
change to `validate<Name>`; that is an app-side edit.
