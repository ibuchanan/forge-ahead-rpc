# Validator extensions

<!-- cspell:words frontmatter workdown -->

Status: accepted library work, 2026-12-26. Ships in one minor release with
[error remediation](error-remediation.md) and
[notifications](notifications.md), which reuses this pipeline.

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

## Contract

Extend the generator, which stays build-time only:

```ts
generateContractFiles({
  mode, spec, out,
  validators: {
    components: ["DocumentId", "RetryStageStatus"],
    schemas: {
      Frontmatter: {
        path: "src/workdown/workdown-frontmatter.schema.json",
        out: "src/generated/frontmatter",
      },
    },
  },
});
```

### Components

- Each name must exist in `components.schemas`. The schema uses the bounded
  profile and the catalog's `$ref` space, as method schemas do.
- `contract.ts` gains `export type <Name> = …`, and `validators.js` (with
  `validators.d.ts`) gains `export const validate<Name>: (value: unknown) =>
  value is <Name>`.

### External schemas

- Each entry names one JSON Schema file and an output module path (without
  extension). The generator writes `<out>.js` and `<out>.d.ts`, exporting
  `type <Name>` and `validate<Name>`.
- Only Ajv's default dialect (draft-07) is supported. A `$schema` naming any
  other dialect fails generation.
- The file keeps its own `$id` and `definitions` and may `$ref` only within
  itself. It is checked by Ajv strict mode, not by the bounded profile.
- Types come from the same schema-to-type logic. A keyword it cannot express
  as a type fails generation and names the keyword.
- External schemas are never published by discovery.

### Shared rules

- Every output has the same guarantees as contract validators: Ajv strict
  mode, standalone ESM, no coercion, defaults, or removal of extra properties,
  and no `require(` (generation fails and names the helper).
- Names are JavaScript identifiers. Generation fails when a name collides with
  another component or external schema, or with a generated name
  (`Commands`, `HandlerMap`, `Caller`, `Notifications`, `RemediationAction`).
- Check mode reports drift per output path, with the existing exit behavior.
- The lower-level module builder stays internal; it is not exported.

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
