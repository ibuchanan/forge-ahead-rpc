# Command observation

<!-- cspell:words webtrigger -->

Status: implemented for the `web` call path, 2026-12-27. Section 9 of
Workdown's upstream request. Follows the [principles for deferred
capabilities](../README.md#principles-for-deferred-capabilities). The event
types and classification live in the core runtime
(`src/internal/observation.ts`), alongside the [audit](audit.md) port they do
not replace. Only `createWebtrigger` emits events until [call
paths](../forge/call-paths.md) add more adapters. The
[webtrigger reference](../../docs/reference/webtrigger.md#observation)
specifies the shipped behavior.

## Original proposal

- `observe?: CommandObserver[]` receives one `started` and one `finished` event
  per call on every path: `{ phase, callPath, correlationId, method?, mode?,
  outcome, code?, httpStatus?, gate?, durationMs? }`, never params, results,
  credentials, principal, messages, or exception detail. `correlationId`
  equals the audit session's.
- `gate` is one of `environment`, `installation`, `identity`, `binding`,
  `input`, `authority`.
- Built-in client and authorization errors are *refused*; everything else is
  *failure*; `refused: [...]` marks app errors as refused.
- Observers are synchronous and fire-and-forget. They do not replace the audit
  port.

## Decisions

- **Option shape.** `createWebtrigger({ observe: { observers, refused? } })`.
  `refused` sits with the observers because it changes only observation.
- **Scope.** Only the webtrigger observes. `createDispatcher`,
  `createWebDispatcher`, and direct `invoke` callers emit nothing, because
  the library cannot know their call path. Each future call-path adapter adds
  its own `callPath` value and reuses the same pipeline trace.
- **`started` comes first.** It fires before the environment gate, so a
  production webtrigger that refuses every stray request still shows up in
  telemetry. Audit, by contrast, stays silent for expected gate refusals.
- **Correlation.** The webtrigger generates the ID at entry and opens the
  audit session with it, so both streams join on one value. Without
  observation, audit sessions generate their own IDs as before.
- **Bounded method names.** `method` and `mode` come only from the reviewed
  policy of a selected Command, or the fixed `rpc.discover`. A caller's
  unknown name never reaches telemetry.
- **Gates name library steps only.** Once the handler is invoked, no gate is
  reported, even for a handler-reported `invalid-params` or `forbidden`.
  Failures outside admission (audit session, context factory, critical
  attempt) carry no gate.
- **Refused versus failed.** Over HTTP, a 4xx the caller caused is `refused`.
  A 5xx, an unreadable environment, a missing installation, or a failed audit
  session is `failed`, even when the status is 4xx to avoid leaking why.
  Over JSON-RPC, the built-in client and authorization errors are `refused`
  and everything else is `failed`, plus any app names listed in `refused`.
- **`refused` validation.** Only application names in `errorCatalog` are
  accepted. Built-in names are rejected, even when the catalog overrides
  their titles, so a built-in's classification can't change.
- **Fail safe.** Events are frozen, observers are called synchronously and not
  awaited, and throws and rejections are swallowed. `durationMs` uses
  `performance.now()`, available on Node.js 22.

## Open questions

- Should a future `invoke`-based adapter observe through the same option, or
  through a per-adapter option?
- Should operators get a signal when an observer throws? Today it's silent,
  so a broken exporter goes unnoticed.
