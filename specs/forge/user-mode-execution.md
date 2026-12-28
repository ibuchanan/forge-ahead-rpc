# User-mode execution

<!-- cspell:words webtrigger -->

Status: implemented for web, resolver, and action call paths. Section 5 of
Workdown's upstream request. See the [call paths spec](call-paths.md) for
admission and the [Forge reference](../../docs/reference/forge.md) for wiring.

## Reader binding

- Basic webtrigger admission binds a verified reader. In-process callers supply
  one via `invoke(method, params, context, audit, { reader })`.
- Resolver and action adapters bind a per-call reader through the app's
  `api.asUser()` capability. Jira's `/rest/api/3/myself` must verify the active
  Atlassian account from Forge's trusted invocation context. The library never
  impersonates from an account ID.
- The Forge adapters accept an app-supplied `wrap(reader)` for budgets or
  timeouts. The same wrapped reader verifies identity and serves subsequent
  reads. The Jira binder accepts relative paths, rejects redirects, and never
  builds a URL from caller input.

## Reviewed execution

- `asUser` requires a callable reader. An explicit `canActAsUser` is an
  additional gate, not a way to invoke a handler without a reader.
- Only `asUser` handlers receive `context.user.request`. The generated
  `WebHandlerMap` types it by reviewed execution mode; the in-memory
  `HandlerMap` is unchanged. Authorities can read through the bound reader
  independently of the handler's execution mode.
- Basic admission still requires a declared Authority. An app may declare
  `verified-caller` and check for a reader when no other permission is needed.
- The context factory receives the call path as its third argument, never the
  reader. Auditing and discovery do not receive the handler context.
