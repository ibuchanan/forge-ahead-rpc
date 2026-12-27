# User-mode execution

<!-- cspell:words webtrigger -->

Status: deferred, not declined, 2026-12-26 (P2, with [call
paths](call-paths.md)). Section 5 of Workdown's upstream request, kept until it
is grilled into a full spec. API names are illustrative. Follows the [principles
for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Proposed home: the `forge-ahead-rpc/forge` entry point proposed by [call
paths](call-paths.md).

## Proposal

- Each call path binds a user-scoped product reader to the verified principal
  (`fetch` with the forwarded credential and `redirect: "error"` for web;
  `api.asUser().requestJira` otherwise). The reader takes a business-owned
  path and an `AbortSignal`, never a caller URL.
- Handler context types depend on execution mode: only `asUser` handlers get
  `context.user.request`.
- `canActAsUser` defaults to "a reader is bound to the authenticated account".
  The library never impersonates from an account ID.
- An app-supplied `wrap(reader)` adds budgets, timeouts, and failure
  classification.
