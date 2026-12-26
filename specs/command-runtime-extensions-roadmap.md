# Roadmap: Command runtime extensions

<!-- cspell:words webtrigger webtriggers workdown mypermissions apiRoute -->

Status: deferred, not declined, 2026-12-26. This keeps sections 4–9 of
Workdown's upstream request until each is grilled into its own spec. Sections
1–3 became [error remediation](error-remediation.md),
[validator extensions](validator-extensions.md), and
[notifications](notifications.md). API names below are illustrative. File
names in "Replaces" refer to the Workdown repository.

## Principles carried forward

- **The contract is the review surface.** Exposure, execution mode,
  authorization requirements, and HTTP headers are declared in OpenRPC and
  generated into reviewed policy. No runtime table can widen what was reviewed.
- **Trust comes only from Forge invocation context.** Caller params, model
  input, and Forge-added payload fields never select the tenant, principal, or
  method. Missing or contradictory context fails closed.
- **Extensions only add.** No hook admits a request, skips validation or
  authorization, or replaces an error code, message, or request ID.
- **Hooks fail safe.** A throwing or invalid hook leaves the response
  unchanged. Observation never changes an outcome.
- **The core stays Forge-free.** Anything importing `@forge/api` or
  `@forge/resolver` lives in a new optional entry point (for example
  `forge-ahead-rpc/forge`) with those as peer dependencies. That would be the
  package's first Forge peer dependency and needs an ADR.
- **No new scopes or egress.**

## Corrections to the original request

- The library's `invoke` already runs selection, `authorize` (deny by
  default), and `canActAsUser` (`src/internal/web.ts`). The "any path can reach
  any Command" gap comes from Workdown's `invokeCommand` passing
  `authorize: () => true`, not from the library skipping authorization.
- The generator already replaces Ajv's `ucs2length` helper, rejects leftover
  `require(`, generates types, and checks drift.
- `forbidden` with audit reason `unavailable` already exists for a throwing
  `authorize` or `canActAsUser`.

## 4. Call paths (P2)

A **call path** is a Forge binding through which a caller reaches a Command:
HTTP RPC (`webtrigger`), UI resolver (UI Kit `invoke()`), Rovo Action, and
Automation action. Each has its own source of trust and result shape. Every
non-HTTP path in Workdown repeats admission by hand (resolve the site, check
cloud and account IDs, verify identity through Jira `myself`, wrap the Jira
budget, open an audit session, call `invoke`, map throws to `-32603`).

Proposed:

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

## 5. User-mode execution (P2, with 4)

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

## 6. Site Admin authorization (P2, with 4)

- Declare `x-forge-ahead.authority: ["jira:site-admin"]`, carried in generated
  policy.
- The shipped `jira:site-admin` authority checks `mypermissions` `ADMINISTER`
  through the identity-bound reader, only for declaring methods.
- Authorities run in dispatch after method selection and before input
  validation, on every call path.
- Denial is `forbidden`/`denied`; an unavailable read is
  `forbidden`/`unavailable` and emits an observation event.
- App authorities: `authorities: { name: (context) => boolean | undefined }`
  for installation-dependent checks. Param-dependent checks stay in handlers.
- Release 4, 5, and 6 together so no path dispatches without authorization.

## 7. Development Basic credential admission (P3)

Reverses the README's position that the Jira admin authenticator is fixture
code only, in a narrowly gated form:

- `environmentGate({ allow, readEnvironment })`: `allow` defaults to
  `["DEVELOPMENT"]` and rejects `"PRODUCTION"` at construction. Outside
  `allow` or when unreadable, return 403 with a fixed body before reading the
  request body.
- `jiraBasicAuthenticator({ fetch?, wrap? })`: Basic credential checked with
  Jira `myself`, active `atlassian` accounts only; never logs, audits, or
  echoes the credential.
- `jiraSiteInstallation(forgeContext)`: derive `{ cloudId, apiBase }` from a
  Jira site `installContext` ARI.
- Open: whether `STAGING` may be allowed at all.

## 8. HTTP response extensions (P3)

- Per method `x-forge-ahead.http.headers`: a static map limited to an allowlist
  of caching and sniffing headers (`Cache-Control`, `Pragma`,
  `X-Content-Type-Options`). Reject `Content-Type`, `Set-Cookie`, `Location`,
  `Access-Control-*`, and authentication headers at generation.
- The webtrigger adds them to every response once the body names that method,
  including authentication and validation failures. Not published.
- Widen `WebtriggerResponse.headers` to `Record<string, string[]>` with
  `Content-Type` still required.

## 9. Command observation (P3, best after 4)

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

## Open questions

- Should `paths` default to `["web"]` for methods that do not declare it?
- What is the Forge admission model for an external API binding?
- Should the Basic gate allow `STAGING`?
