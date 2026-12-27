# Supported OpenRPC contract profile

<!-- markdownlint-disable MD013 -->
<!-- cspell:words frontmatter openrpc webtrigger unanchored -->

The generator and runtime catalog construction enforce OpenRPC `1.3.2` and JSON Schema draft-07 semantics (Ajv 8 default) through the same parser and diagnostics. Runtime construction rejects catalogs outside the same bounded profile as generation. This is a bounded subset, not general OpenRPC or JSON Schema support.

- `methods`: a nonempty array with unique simple or dotted JavaScript-identifier segments (`name`), `paramStructure: "by-name"`, `params` array (empty is valid), and `result.schema`. `rpc.discover` is reserved. Each param has a unique identifier `name`, optional boolean `required`, optional `description` (see [Param descriptions](#param-descriptions)), and a `schema`. Named params form a closed object; extra fields fail validation.
- Optional reviewed method extension `x-forge-ahead`: `{ "web": true, "execution": "asApp" | "asUser", "audit": "standard" | "critical" }`. Web eligibility defaults to false when omitted; web-eligible methods require both execution mode and minimum audit criticality. Invalid values and unknown extension keys fail generation. This metadata sets a maximum, not installation exposure or permission. The in-memory web dispatcher does not authenticate or publish audit events, but it fails a critical method closed unless the caller passes an audit that acknowledges the attempt; the webtrigger adapter requires app-provided authentication, selection, authorization, and an acknowledged audit publisher for critical methods.
- `components.schemas`: optional local named schemas. `$ref` alone may refer to `#/components/schemas/Name`. Missing, external, circular, or combined references fail generation. Unused components are also checked.
- Schema keywords: `type`, `properties`, `required`, `additionalProperties`, `const`, `enum`, `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `items`, `minItems`, `maxItems`, `oneOf`, `$ref`, and the annotations `title`, `description`, and `examples` (see [Annotations](#annotations)). Types: `object`, `array`, `string`, `integer`, `number`, `boolean`, `null`, or an array of one supported non-null type plus `null`. `const` accepts a matching string, boolean, or null literal; `enum` accepts nonempty matching string or boolean literals. Nullable literals are unsupported; use nullable primitive types. String limits are nonnegative integer lengths. `pattern` applies to strings only, must compile as a JavaScript regular expression with the Unicode (`u`) flag (as Ajv compiles it), and requires `maxLength`; it is unanchored unless the pattern uses `^`/`$`. Numeric bounds `minimum` and `maximum` apply to `integer` and `number` only, are inclusive finite numbers, and `minimum` must not exceed `maximum`; both types emit TypeScript `number`, and numeric `const`/`enum` literals are unsupported. Arrays require one `items` schema (tuple arrays are unsupported) and `maxItems`; `minItems` is optional. Item limits are nonnegative integers, and `minItems` must not exceed `maxItems`. `items` may be any supported schema, including a `$ref` or another array, and arrays emit TypeScript `Array<T>`. Out-of-bounds or non-matching params fail as `invalid-params`; handler results that violate them fail as `internal-error`. Objects require `additionalProperties: false`, optional `properties`, and optional `required` listing declared properties. All other keywords fail generation. Object property names are quoted in generated TypeScript.
- Input and output standalone Ajv validators compile without coercion, defaults, removal of additional properties, or normalization. Validation does not mutate input. Handwritten handlers are never regenerated.

The tracer CLI reads `examples/tracer/openrpc.json` and writes `examples/tracer/generated`. `bun run examples/tracer/generate.ts generate` writes `contract.ts`, `validators.js`, `validators.d.ts`, `web-policy.ts` (the reviewed web maximum), and `remediation.ts` (the declared remediation action names). `bun run examples/tracer/generate.ts check` detects drift, including missing artifacts, without writing. Both delegate to [`generateContractFiles({ mode, spec, out })`](reference.md#contract-generation), which returns a synchronous Result in both modes. The CLI reports a check-mode `Err` (`kind: "contract-drift"`) and exits nonzero. Call the function directly for other catalog paths and check the returned Result for drift; invalid configuration still throws. `bun run typecheck` checks handler-map and typed-caller mismatches. The in-memory JSON-RPC dispatcher does not provide authentication or transport security.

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
TypeScript type aliases; unknown names, duplicates, and collisions with names
used by the generator (such as `Commands`) fail generation.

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
retain their strict draft-07 Ajv policy. Catalog-only restrictions such as
`maxItems`, `maxLength` on patterns, and closed objects do not apply. External
schemas keep their own `$id` and `definitions`; `$ref` may only point within
the same document. The generator rejects keywords it cannot translate into
a type. Constraints such as `minLength` are enforced by the
validator, not encoded in the TypeScript type. The standalone ESM validator
does not coerce data, insert defaults, or strip extra properties. External
schemas do not appear in `rpc.discover`.

Pass the same options in `check` mode to report missing or changed external
output files without writing them.

## Outbound notifications

Declare outbound JSON-RPC notifications in an optional top-level
`x-notifications` array:

```json
{
  "x-notifications": [
    {
      "name": "publication.published",
      "summary": "A document was published.",
      "payload": { "$ref": "#/components/schemas/PublicationPublished" }
    }
  ]
}
```

Names follow the method-name syntax, must be unique, cannot match a method,
and cannot start with `rpc.`. The optional `summary` and `description` are
strings. `payload` is a non-nullable object schema in the bounded profile and
may reference components. Unknown fields are rejected.

For a nonempty array, generation adds `Notifications` to `contract.ts` and
`notificationValidators` to `validators.js` and `validators.d.ts`. Each
validator requires exactly `jsonrpc: "2.0"`, the declared `method`, and `params`
matching the payload schema. It rejects `id` and other envelope fields.
Notifications are not published by `rpc.discover` and are not accepted as
inbound requests.

## Public error metadata

Methods may declare `errors`: an array of inline objects with a finite integer
`code`, a string `message`, and optional `data`. Codes must be unique within the
method. `data` is static public JSON metadata, not JSON Schema: null, booleans,
finite numbers, strings, arrays, and plain objects are supported recursively.
Undefined values, sparse arrays, cycles, functions, symbols, big integers, and
non-JSON objects are rejected. Error `$ref` objects are not supported; neither
are component error references. Generation and web dispatcher construction use
the same validation rules, with method/field diagnostics.

The optional method extension `x-retryable-errors` is an array of unique integer
codes declared in that method's `errors`. A listed code classifies a failure as
potentially transient; it does not promise success on retry. With an explicit
list, unlisted errors are not classified as retryable by this extension. An
omitted list means classification is unspecified. Explicit empty arrays remain
empty; omitted fields remain absent.

A Command may declare `x-error-remediation` whether or not it is web-exposed.
The declaration contains exactly a nonempty string `description` and a nonempty
`actions` object mapping action names to nonempty descriptions. Names must match
`^[a-z][a-z0-9_]*$`, for example `correct_input`. Generation and web dispatcher
construction reject malformed declarations with method/field diagnostics.

All three fields are preserved in `publicDocument` and context-selected
`rpc.discover` for exposed methods only. Inline errors are projected with only
`code`, `message`, and `data`; arbitrary extensions and `x-forge-ahead` policy remain
private. Declare only metadata intended for public discovery. These declarations
are separate from the executable error catalog and do not alter runtime error
sanitization, authorization, auditing, HTTP statuses, or generated success
input/output types and validators.

Retry classification is advisory only: no automatic retries, backoff, or
scheduling is added. It establishes neither idempotency nor permission to repeat
a mutation after an uncertain outcome. Clients must separately establish safe
repetition, retry budgets, and delay policy.

## Annotations

Any schema node except a `$ref` may document itself with the JSON Schema
annotation keywords `title` and `description`. This covers component, param,
and result schemas, including nested `properties`, `items`, and `oneOf`
members, as well as the `oneOf` node itself.

| Keyword       | Value  | Limit                   |
| ------------- | ------ | ----------------------- |
| `title`       | string | at most 200 characters  |
| `description` | string | at most 2000 characters |

Characters are counted as Unicode code points, the same way `maxLength` counts
them. A non-string value or a value over its limit fails generation with the
schema location and the keyword, for example
`#/components/schemas/Label: title exceeds 200 characters`.

`$ref` still cannot have siblings. Draft-07 ignores siblings of `$ref`, so put
annotations on the referenced component instead.

Annotations don't affect validation. The generated contract, validators, and
web policy are byte-identical to those of the same catalog with every
annotation removed. Annotations are published: `publicDocument` and
context-selected `rpc.discover` keep them on inline schemas and on every
transitively referenced component, and `checkDiscovery` compares them like any
other member of the published view.

### Schema examples

Any schema node except a `$ref`, including a `oneOf` node, may also keep worked
values in the JSON Schema annotation `examples`.

| Rule  | Limit                                                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------- |
| Value | an array of static JSON values, checked like public error `data`                                         |
| Count | at most 10 values                                                                                        |
| Size  | each value at most 2000 characters when serialized with `JSON.stringify`, counted as Unicode code points |

Static JSON means null, booleans, finite numbers, strings, arrays, and plain
objects, recursively. A violation fails generation with the schema location,
for example `#/components/schemas/Label: examples[0] must be static JSON` or
`#/components/schemas/Label: examples exceeds 10 values`.

Values are not validated against the schema they annotate, and like the other
annotations they don't change the generated contract, validators, or web
policy. Unlike `title` and `description`, `examples` is not published:
`publicDocument` and `rpc.discover` omit it from every schema. Method-level
OpenRPC `examples` already carry published worked values, and omitting schema
examples keeps discovery smaller.

### Param descriptions

A method param may carry a `description` next to its `name`, `required`, and
`schema`. It is a string of at most 2000 characters, counted as Unicode code
points, the same limit as a schema `description`. Generation and web dispatcher
construction apply the same check, with method/param diagnostics, for example
`issue.read.params.key: description exceeds 2000 characters`.

A param `description` doesn't change the generated contract, validators, or web
policy. It is published: `publicDocument` and context-selected `rpc.discover`
keep it on params of exposed methods and omit it where it is absent, and
`checkDiscovery` reports a dropped or changed param description as a change to
the method's `params`.

### Method summaries and descriptions

A method may carry a `summary` of at most 200 characters (the schema `title`
limit) and a `description` of at most 2000 characters (the schema `description`
limit). Both are optional strings, counted as Unicode code points. Generation
and web dispatcher construction reject invalid values with a diagnostic that
names the method and field, for example `issue.read: summary exceeds 200 characters`.

These fields don't change the generated contract, validators, or web policy.
`publicDocument` and context-selected `rpc.discover` keep them unchanged on
exposed methods and omit them where absent.

## Pattern cost

The profile bounds pattern cost by requiring `maxLength` on every schema that
declares `pattern`, so a validator never matches a regular expression against
input longer than the declared limit; the 64 KiB webtrigger request limit
applies on top. Ajv checks `maxLength` before `pattern`, but the bound limits
input size, not backtracking. Prefer linear patterns: avoid nested or
overlapping quantifiers such as `(a+)+` or `(a|a)*`, and keep `maxLength` as
small as the value allows.

## Array bounds

Every array declares `maxItems`, so the number of items a validator walks is
declared in the contract instead of left to the 64 KiB webtrigger request
limit. Nested arrays multiply: an array of at most 10 arrays of at most 10
items admits 100 items. Discovery serves `items`, `minItems`, and `maxItems`
unchanged and includes component schemas reached through `items`.

## Unions

`oneOf` lists two or more supported member schemas and stands alone: like
`$ref`, it cannot be combined with sibling keywords such as `type`. Unlike
`$ref`, it may carry the annotations `title`, `description`, and `examples`. Members may
be any supported schema, including a `$ref`, an array, or `{ "type": "null" }`.
The generator emits the TypeScript union of the members, and validators accept
a value only when it matches exactly one member. A value that matches two
overlapping members fails, so give members a discriminator, such as a required
property with a different `const` in each. Discovery serves `oneOf` unchanged
and includes component schemas reached through its members.
