# Call paths

<!-- cspell:words webtrigger workdown apiRoute -->

Status: deferred, not declined, 2026-12-26 (P2). Section 4 of Workdown's
upstream request, kept until it is grilled into a full spec. API names are
illustrative. Follows the
[principles for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Proposed home: a new `forge-ahead-rpc/forge` entry point with `@forge/api` and
`@forge/resolver` as peer dependencies, which needs an ADR.

## Problem

A **call path** is a Forge binding through which a caller reaches a Command:
HTTP RPC (`webtrigger`), UI resolver (UI Kit `invoke()`), Rovo Action, and
Automation action. Each has its own source of trust and result shape. Every
non-HTTP path in Workdown repeats admission by hand (resolve the site, check
cloud and account IDs, verify identity through Jira `myself`, wrap the Jira
budget, open an audit session, call `invoke`, map throws to `-32603`).

## Correction to the original request

The library's `invoke` already runs selection, `authorize` (deny by default),
and `canActAsUser` (`src/internal/web.ts`). The "any path can reach any
Command" gap comes from Workdown's `invokeCommand` passing
`authorize: () => true`, not from the library skipping authorization.

## Proposal

- Replace `x-forge-ahead.web: true` with
  `x-forge-ahead.paths: ["web" | "resolver" | "action", …]`, with `web: true`
  as a migration alias. Generated policy carries `paths`.
- One shared pipeline per adapter, failing closed at each step: resolve
  trusted installation; verify identity and require it to equal any
  Forge-supplied account; fix the method by binding (undeclared →
  `method-not-found`); strip documented Forge-added fields and deny conflicts;
  build context through `context(installation, principal, callPath)`; open an
  audit session and dispatch; present the result through a per-path default or
  `present(result)`. An app-supplied `around(run)` wraps the steps.
- Adapters: `createResolver({ commands, define? })`,
  `createAction(method, { installation: "invocation" | "app-context",
  present })`, and `createWebtrigger` as the `web` adapter.
- Out of scope: an external API binding such as `apiRoute` until its Forge
  admission model is checked; peer webtriggers, Jira event triggers, and queue
  consumers.
- When this lands, error remediation gains `callPath` alongside `entry`.
- Reviewed Rovo and Automation action bindings must reject Commands declaring
  [non-storable responses](../webtrigger/response-headers.md).

## Open questions

- Should `paths` default to `["web"]` for methods that do not declare it?
- What is the Forge admission model for an external API binding?
