# Error remediation

<!-- cspell:words webtrigger workdown -->

Status: shipped in 0.3.0. Accepted 2026-12-26 alongside
[validator extensions](../generator/validator-extensions.md) and
[notifications](notifier.md). Terms follow the [glossary](../../GLOSSARY.md).
The design rationale is in
[ADR 0003](../../docs/adr/0003-constrain-remediation-hints-to-declared-vocabulary.md).

## Problem

A Command can declare the next steps a caller may take after an error, but the
library gives that declaration no meaning:

- `x-error-remediation` is neither validated nor published. The catalog parser
  ignores unknown method keys, and `typedMethod` does not copy it, so
  `rpc.discover` drops it silently.
- Handlers can already return `{ name, data }` with any JSON `data`, and
  [the reference](../../docs/reference/reference.md) suggests remediation
  guidance as one use. Nothing checks a hint against the method's declaration.
- Pre-handler failures carry no `data`. `invalid-params` comes from
  `src/internal/executor.ts` and `forbidden` from `src/internal/web.ts`;
  neither accepts app input. An app that wants a hint on those failures must
  rewrite serialized responses.

The only known consumer (Workdown) rewrites webtrigger responses inside
`AsyncLocalStorage` and recomputes hints for its Rovo Action. Both workarounds
should become unnecessary.

## Shipped behavior

The [OpenRPC profile](../../docs/reference/openrpc-profile.md#public-error-metadata)
specifies the `x-error-remediation` declaration and its publication in
discovery. [Contract generation](../../docs/reference/generator.md#contract-generation)
specifies `RemediationAction<M>` and the `remediation.ts` artifact.
[Remediation](../../docs/reference/core.md#remediation)
specifies hint validation and the pre-handler `remediation` callback.

## Decisions

- Remediation action names are not error names, so they use
  `^[a-z][a-z0-9_]*$` rather than kebab-case error naming.
- `data.remediation` is reserved on every Command. An invalid hint is removed
  rather than turning the failure into `internal-error`.
- The callback only adds advice. It cannot admit a request, run a handler, or
  change the failure kind, code, message, or request ID.
- Remediation is not versioned separately: changing a vocabulary changes the
  contract.

## Acceptance tests

Use deterministic synthetic catalogs; no Forge deployment is needed.

1. Generation accepts a valid declaration and rejects a missing
   `description`, an empty `actions`, an unknown member, and a malformed action
   name, naming the method and field. Runtime construction agrees.
2. `RemediationAction<M>` and `remediationActions` match the declaration; a
   type test rejects an undeclared action returned from the callback. Check
   mode reports drift in `remediation.ts`.
3. Invalid params return `-32602` with the configured hint and do not run the
   handler, through `execute`, `dispatch`, `invoke`, and the webtrigger. The
   callback sees the right `entry`.
4. Authorization denial, `canActAsUser` refusal, and a throwing `authorize`
   each return `-32001` with a hint, a `reason` matching the audit
   authorization reason, and no params validation. Audit outcomes are
   unchanged.
5. A callback that returns only `{ action }` gets the declared description as
   `message`.
6. A handler hint with a declared action passes through unchanged. A handler
   hint with an undeclared action, extra members, an overlong or empty message,
   or a control character is removed while other `data` members survive. A
   method without a vocabulary loses any handler `remediation` member.
7. A callback that returns nothing, returns invalid output, or throws changes
   nothing. No callback runs for authentication, envelope, unknown-method,
   unselected-method, discovery, or internal failures, or for a Command without
   a vocabulary.
8. Discovery publishes the declaration for exposed methods only; a hidden
   method's vocabulary does not leak.
9. Catalogs without the extension produce byte-identical artifacts (apart from
   the new empty `remediation.ts`) and unchanged responses.
10. Exercise the built ESM and CommonJS entry points.

## Consumer adoption

Workdown configures the callback for `workdown.export`: `correct_input` for
`invalid-params`, `check_reference_and_access` for `forbidden` with `denied`,
and Chat wording when `entry` is `invoke`. The export handler returns its own
hints, including `retry_later` only after observing a transient Jira read. The
app then removes the async-local flag, the `onTransientJiraRead` context hook,
the response rewrite, and the Rovo Action's hint remapping. Its export
webtrigger tests must pass with unchanged payload expectations, provided
Workdown's existing messages fit the 1–500 character bound.
