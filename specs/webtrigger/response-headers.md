# HTTP response extensions

<!-- cspell:words webtrigger -->

Status: deferred, not declined, 2026-12-26 (P3). Section 8 of Workdown's
upstream request, kept until it is grilled into a full spec. API names are
illustrative. Follows the
[principles for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Proposed home: the webtrigger adapter, with the header declaration in the
catalog and generated policy.

## Proposal

- Per method `x-forge-ahead.http.headers`: a static map limited to an allowlist
  of caching and sniffing headers (`Cache-Control`, `Pragma`,
  `X-Content-Type-Options`). Reject `Content-Type`, `Set-Cookie`, `Location`,
  `Access-Control-*`, and authentication headers at generation.
- The webtrigger adds them to every response once the body names that method,
  including authentication and validation failures. Not published.
- Widen `WebtriggerResponse.headers` to `Record<string, string[]>` with
  `Content-Type` still required.
