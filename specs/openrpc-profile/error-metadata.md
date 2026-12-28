# RPC capability request: discoverable errors and retry classification

<!-- cspell:words webtrigger openrpc workdown unroutable -->

Status: shipped in 0.1.0. Proposed 2026-11-17 as a portable handoff for
`forge-ahead-rpc` (imported by the consuming app as `@forge-ahead/rpc`), not an
application workaround.

## Problem and observed evidence

The consuming Forge app declares method-level OpenRPC `errors` and an
`x-retryable-errors` extension in its application contract. The installed
library's bounded `OpenRpcMethod` type does not include either field.
`webDocument` reconstructs methods from an allowlist and drops both fields.
Both `createWebDispatcher().publicDocument` and `rpc.discover` use that
projection. Meanwhile, `generateContract` accepts the source document and
artifact freshness checks pass without establishing metadata preservation.

Consequently, four consuming-app discovery tests fail: direct dispatcher and
both authenticated webtrigger adapters return a document that differs from the
application contract. Standard OpenRPC validity passes; completeness does not.
Do not fix this by weakening equality tests, copying metadata into responses
in each application, or editing installed/generated files by hand.

## Required outcome

One application-owned OpenRPC document defines public method errors and their
retry classification. Library validation and discovery preserve the supported
public metadata for exposed methods, while retaining all existing exposure,
authentication, authorization, execution-mode, and audit boundaries.

Intent flows through these existing surfaces:

1. Application OpenRPC document: authoritative public method declaration.
2. Library profile/types and generator: validate the supported declaration.
3. Web projection: retain supported public metadata only for included methods.
4. Discovery consumers: inspect error meanings and advisory retry classification.
5. Runtime dispatcher: continue using the separately supplied error catalog;
   declarations do not implement handlers or generate executable error behavior.

## Minimum supported declaration

The following is a complete, sanitized example of the required metadata. The
Forge extension shown here is the existing policy; the retry extension is new.

```json
{
  "openrpc": "1.3.2",
  "info": { "title": "Example", "version": "0.1.0" },
  "methods": [
    {
      "name": "workdown.export",
      "paramStructure": "by-name",
      "params": [],
      "result": { "name": "Document", "schema": { "type": "string" } },
      "errors": [
        { "code": -32004, "message": "Field unreadable" },
        { "code": -32005, "message": "Issue ineligible" },
        { "code": -32006, "message": "Eligibility undetermined" }
      ],
      "x-retryable-errors": [-32004, -32006],
      "x-forge-ahead": {
        "callPath": ["web"],
        "execution": "asUser",
        "audit": "standard"
      }
    }
  ]
}
```

## Shipped behavior

[Public error metadata](../../docs/reference/openrpc-profile.md#public-error-metadata)
in the OpenRPC profile specifies the accepted `errors` and
`x-retryable-errors` declarations, their validation, and their publication.
The [published discovery view](../../docs/reference/core.md#published-discovery-view)
specifies which methods keep them.

## Decisions

- Inline errors are enough. Component error references are rejected
  explicitly rather than silently dropped.
- `x-retryable-errors` is descriptive metadata only. It adds no retries,
  backoff, status changes, or permission, and it does not establish
  idempotency. The library does not hard-code any app's codes.
- Extend the existing discovery projection rather than spreading the raw
  document. Supporting this named extension does not publish arbitrary `x-*`
  properties, and `x-forge-ahead` policy stays private.
- Generation and runtime catalog construction share one validation path, so
  malformed metadata fails at both instead of disappearing at discovery.
- Declarations stay separate from the executable error catalog and do not
  change runtime sanitization.

## Acceptance tests

Use local, deterministic synthetic catalogs and contexts; this library change
requires neither Forge deployment nor a second installation.

1. A method declaring inline errors, optional static data, and retry codes is
   accepted by types/generation and runtime construction. Standard OpenRPC
   meta-schema validation passes for the source and discovered documents.
   Separately validate the extension's stronger subset/uniqueness rules.
2. Direct `rpc.discover` returns the supported public contract fields exactly
   in value. Assert the errors, data, and retry array explicitly; retain a
   whole-document equality check with only intentional private fields removed.
3. Exercise both `publicDocument` and context-selected discovery. A hidden or
   unselected second method's errors do not leak; selection/mode mismatch and
   missing handlers/validators retain existing exposure behavior.
4. Contracts with neither field preserve existing discovery shape. Empty
   arrays remain arrays; omitted fields remain absent. Preserve input objects
   unchanged and ensure context-specific calls cannot contaminate each other.
5. Invalid code/message types, duplicate error codes, malformed error data
   outside JSON, unsupported references, malformed retry arrays, duplicate
   retry codes, and undeclared retry codes fail through the documented
   validation boundaries. Include generation/runtime agreement tests.
6. Existing runtime error mapping and sanitization are unchanged: successful
   results, error envelopes, authorization denial, and audit behavior retain
   their existing tests. Merely declaring a retry list causes no extra calls.
7. Verify that a deliberately unknown method extension is not accidentally
   published, and that `x-forge-ahead` policy still stays private.
8. Exercise the built package entry points, then run the library's normal
   build, type, test, and package checks. Record actual commands and results.

## Consumer verification and handoff

After building and publishing or otherwise making the library revision
available through the consumer's approved dependency workflow:

1. Update the app's dependency/lockfile to that revision; do not patch
   `node_modules` or hand-edit generated artifacts.
2. Run `npm run contract:generate`, then `npm run lint:check:contract`.
3. Run `npm run check`. Baseline for this request: 110/114 tests pass; four
   discovery assertions fail because the two fields are missing. All four
   must pass without removing their contract equality checks.
4. Confirm the structured deployed test's discovery comparison still uses the
   same source contract. Deployed verification requires a separately approved
   app deployment; it is not implied by local library test success.

Updating discovery capabilities does not implement the consuming app's pending
eligibility policy. Record library support and application behavior separately.
No scope/egress, authentication, storage, retry engine, provisioning, or
application-specific behavior change is required by this capability request.
