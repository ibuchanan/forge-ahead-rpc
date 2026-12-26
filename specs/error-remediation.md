# Error remediation

<!-- cspell:words webtrigger workdown -->

Status: accepted library work, 2026-12-26. Ships in one minor release with
[validator extensions](validator-extensions.md) and
[notifications](notifications.md). Terms follow the [glossary](../GLOSSARY.md).
The design rationale is in
[ADR 0003](../docs/adr/0003-constrain-remediation-hints-to-declared-vocabulary.md).

## Problem

A Command can declare the next steps a caller may take after an error, but the
library gives that declaration no meaning:

- `x-error-remediation` is neither validated nor published. The catalog parser
  ignores unknown method keys, and `typedMethod` does not copy it, so
  `rpc.discover` drops it silently.
- Handlers can already return `{ name, data }` with any JSON `data`, and
  [the reference](../docs/reference/reference.md) suggests remediation
  guidance as one use. Nothing checks a hint against the method's declaration.
- Pre-handler failures carry no `data`. `invalid-params` comes from
  `src/internal/executor.ts` and `forbidden` from `src/internal/web.ts`;
  neither accepts app input. An app that wants a hint on those failures must
  rewrite serialized responses.

The only known consumer (Workdown) rewrites webtrigger responses inside
`AsyncLocalStorage` and recomputes hints for its Rovo Action. Both workarounds
should become unnecessary.

## Contract

Add an optional method extension, a sibling of `x-retryable-errors`:

```json
"x-error-remediation": {
  "description": "Next steps a caller may take after an error.",
  "actions": {
    "correct_input": "Fix the parameters and call again.",
    "check_reference_and_access": "Confirm the issue exists and you can read it.",
    "retry_later": "Retry after a short delay."
  }
}
```

- `description` is a nonempty string. `actions` is a nonempty object mapping
  each remediation action to a nonempty description.
- Action names match `^[a-z][a-z0-9_]*$`. They are not error names, so they do
  not follow the kebab-case error naming.
- Any other member, an empty `actions`, or a malformed name or description
  fails generation and web dispatcher construction, using the shared catalog
  diagnostics with the method and field named.
- Any method may declare it, whether or not it is web-exposed.

## Generation

- `contract.ts` gains `RemediationAction<M>`: for a method that declares
  remediation, the union of its action names; otherwise `never`.
- A new `remediation.ts` artifact exports `remediationActions`, a map from
  each declaring method to its action names (`as const`). Check mode reports
  it as missing or different like any other artifact.

## Runtime

### Supplying the vocabulary

- `createWebDispatcher` (and so `createWebtrigger`) reads the vocabulary from
  `catalog`. If `remediationActions` is also supplied and differs, construction
  throws, as reviewed web policy drift does today. Supplied
  `remediationDescriptions` must also match the catalog; otherwise construction
  throws `reviewed remediation descriptions drift; regenerate contract`.
  Omitting `remediationDescriptions` still uses the catalog's descriptions.
- `createExecutor` and `createDispatcher` accept `remediationActions`. Without
  it, no method has a vocabulary.

### Remediation hints

A **valid hint** is a plain object with exactly the members `action` and
`message`, where `action` is declared for the method and `message` is a string
of 1–500 characters (UTF-16 code units) with no control characters
(U+0000–U+001F, U+007F–U+009F).

`data.remediation` is reserved for every method:

- A handler failure whose `data` is a plain object and has a `remediation`
  member keeps it only if it is a valid hint for that method. Otherwise the
  member is removed and the rest of `data` survives. An object left empty
  stays `{}`.
- A method without a vocabulary never carries a hint, including from its own
  handler.
- Non-object `data` (including `null` and arrays) is unchanged, as today. An
  invalid hint never turns the failure into `internal-error`.

### Pre-handler failures

Add one synchronous option to `createExecutor`, `createDispatcher`, and
`createWebDispatcher`, passed through by `createWebtrigger`:

```ts
remediation?: (failure: {
  method: M;
  name: "invalid-params" | "forbidden";
  reason?: "denied" | "unavailable"; // forbidden only, matching the audit reason
  entry: "execute" | "dispatch" | "invoke";
}) => { action: RemediationAction<M>; message?: string } | undefined;
```

- Called only for a selected Command that has a vocabulary, after the library
  has decided to return the failure:
  - `invalid-params` when the input validator rejects params;
  - `forbidden` with `denied` when `authorize` or `canActAsUser` returns other
    than `true`;
  - `forbidden` with `unavailable` when either of them throws.
- `entry` names the library function that produced the failure: `execute` for
  the standalone executor, `dispatch` for JSON-RPC dispatch (including the
  webtrigger), and `invoke` for the web dispatcher's `invoke`.
- A missing `message` defaults to the action's declared description. The
  result is then checked as a valid hint.
- A missing callback, `undefined`, an invalid result, or a throw leaves the
  failure unchanged with `data` omitted.
- Never called for transport or authentication failures, malformed envelopes,
  unknown or unselected methods, `rpc.discover` (including its own
  `invalid-params` and `authorizeDiscovery` denial), internal errors, or any
  handler result.
- The callback receives no params, credentials, principal, context, or
  exception detail, and cannot change the failure name, code, message, or
  request ID. It never admits a request or causes a handler to run.
- Authorization order is unchanged: a denied call is not validated, so it gets
  the `forbidden` hint even when params are invalid.

A pre-handler failure has no other `data`, so a hint becomes
`data: { remediation }`.

### Where hints appear

The same failure reaches every entry: the executor's named failure
(`{ name, data }`), `invoke`'s mapped error, the JSON-RPC error object from
`dispatch`, and the webtrigger body. Hints never appear in audit events.

## Discovery

`publicDocument` and context-selected `rpc.discover` publish
`x-error-remediation` unchanged for exposed methods only, alongside `errors`
and `x-retryable-errors`. Hidden and unselected methods' vocabularies do not
leak. Remediation is not versioned separately: changing a vocabulary changes the
contract. The release notes must call out the newly published field.

## Documentation

- Document the extension in
  [the OpenRPC profile](../docs/reference/openrpc-profile.md).
- Rewrite the handler `data` guidance in
  [the reference](../docs/reference/reference.md) to say that
  `data.remediation` is reserved and checked.
- Add the `remediation` option and `remediationActions` artifact to the
  reference and the tracer example.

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
