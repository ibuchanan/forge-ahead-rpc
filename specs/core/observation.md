# Command observation

<!-- cspell:words webtrigger -->

Status: deferred, not declined, 2026-12-26 (P3, best after [call
paths](../forge/call-paths.md)). Section 9 of Workdown's upstream request, kept
until it is grilled into a full spec. API names are illustrative. Follows the
[principles for deferred
capabilities](../README.md#principles-for-deferred-capabilities). Proposed home:
the core runtime, alongside the [audit](audit.md) port it does not replace.

## Proposal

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
