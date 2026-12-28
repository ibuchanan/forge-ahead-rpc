# User-mode execution

<!-- cspell:words webtrigger -->

Status: web dispatcher and Basic webtrigger slice implemented (ticket 20).
The other [call paths](call-paths.md) remain deferred. Section 5 of Workdown's
upstream request. API names for deferred paths are illustrative. Follows the [principles
for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Proposed home: the `forge-ahead-rpc/forge` entry point proposed by [call
paths](call-paths.md).

## Implemented web slice

- Basic admission binds a verified reader. In-process callers supply one via
  `invoke(method, params, context, audit, { reader })`. It remains per-call.
- `asUser` requires a callable reader. An explicit `canActAsUser` is an
  additional gate, not a way to invoke a handler without a reader.
- The dispatcher adds `context.user.request` only at the `asUser` handler.
  The generated `WebHandlerMap` types it by reviewed execution mode;
  the in-memory `HandlerMap` is unchanged.
- Basic admission still requires a declared Authority. An app may declare
  `verified-caller` and check for a reader when no other permission is needed.
- The web context factory receives `"web"` as its third argument, never the
  reader. Auditing and discovery do not receive the handler context.

## Remaining proposal for other call paths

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
