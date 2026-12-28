# Development Basic credential admission

<!-- cspell:words webtrigger workdown mypermissions -->

Status: Implemented, 2026-12-27. Release remains blocked on the installed-app
checks in [Further Notes](#further-notes). This addresses section 7 of
Workdown's upstream request and uses [authorities](../core/authorities.md)
on the web call path. Home: `forge-ahead-rpc/webtrigger`.

## Problem Statement

A Forge app developer wants to call their app's Commands from outside Jira
during development: from a terminal, a script, a test runner, or an AI agent.
That caller has no Forge invocation context of its own. The only credential
it can easily present is a Jira email and API token over HTTP Basic.

Before this change, Basic admission was only available as a consumer
fixture. Workdown copied its Jira admin authenticator and supplied a site
URL that the invocation context did not carry. Each consumer then owned
credential parsing, the Jira `myself` call, failure classification, and
keeping the route out of production. The copied authenticator had no
library-enforced environment gate.

## Solution

The webtrigger adapter ships three opt-in pieces. An app that configures none
of them sees no change. `createWebtrigger` keeps taking any app-supplied
installation resolver and authenticator, and that stays the primary route.
The gate works for any Forge app, whatever product it runs in. The two Jira
pieces apply only to Jira site installations. A Confluence app, for example,
can use the gate with its own authenticator and ignore the Jira pieces.

- An **environment gate** on `createWebtrigger`, independent of product and
  authenticator. It reads the Forge
  environment type through an app-supplied reader. It admits only the
  environments the app lists, `DEVELOPMENT` by default. `PRODUCTION` cannot be
  listed. Outside the list, or when the environment can't be read, every
  request gets the fixed rejection before the body is read.
- A **Jira site installation** resolver. It derives `{ cloudId, apiBase }`
  only from the trusted `installContext` ARI in the Forge invocation context,
  never from the request.
- A **Jira Basic authenticator**. It verifies a Basic email and API-token
  credential with one Jira `myself` call against the installation's API base,
  and admits only active `atlassian` accounts. The principal it returns
  carries only the verified account ID. It never logs, audits, or echoes the
  credential. It runs only behind the environment gate.

Admission isn't authorization. The Basic authenticator no longer checks
`ADMINISTER`. That check moves to the shipped `jira:administer` authority.
When Basic admission is configured, every web-exposed Command must declare an
authority, so no Command is reachable just by holding a valid Atlassian
credential. This reverses the README's position that Basic admission is
fixture code only, in this gated form, and retires the consumer fixture's
Jira admin authenticator.

## User Stories

1. As an app developer, I want to call my app's webtrigger with my Jira email
   and API token, so that I can exercise Commands from a terminal without
   building a UI.
2. As an app developer, I want the library to own Basic credential parsing
   and Jira verification, so that I don't copy and maintain fixture code.
3. As an app developer, I want Basic admission to work only in the Forge
   environments I list, so that a development convenience can't become a
   production entry point.
4. As an app developer, I want `DEVELOPMENT` to be the default allowed
   environment, so that the safe choice needs no configuration.
5. As an app developer, I want construction to fail if I list `PRODUCTION`,
   so that I can't enable Basic admission in production by mistake.
6. As an app developer, I want construction to fail if I list an unknown
   environment name or an empty list, so that a typo fails at startup instead
   of silently admitting or refusing.
7. As an app developer, I want construction to fail if I configure the Basic
   authenticator without an environment gate, so that I can't skip the gate.
8. As an app developer, I want construction to fail if Basic admission is
   configured and any web-exposed Command declares no authority, so that a
   valid credential alone never reaches a Command.
9. As an app developer, I want to inject the environment reader, so that the
   adapter stays free of `@forge/api` and I can test it without Forge.
10. As an app developer, I want to inject `fetch`, so that I can test the
    authenticator against a scripted Jira without network access.
11. As an app developer, I want an optional wrapper around the Jira call, so
    that I can add my own budgets, timeouts, and failure classification.
12. As an app developer, I want the installation derived from the Forge
    `installContext` ARI, so that I don't supply or trust a site URL.
13. As an app developer, I want a non-Jira or malformed `installContext` to be
    treated as a missing installation, so that the existing fail-closed
    statuses apply.
14. As an app developer, I want the principal to contain only the verified
    Jira account ID, so that my context factory can't leak the credential,
    email, or raw Jira response to handlers.
15. As an app developer, I want the same request order and statuses as every
    other webtrigger, so that my existing wire tests and client stay valid.
16. As a developer caller, I want a malformed Basic header to get a generic
    401, so that the response doesn't reveal which part was wrong.
17. As a developer caller, I want a credential that Jira rejects to get a
    generic 401, so that I know to fix my token.
18. As a developer caller, I want a deactivated account, or an account that
    isn't an `atlassian` account, to get the same 401, so that ineligible
    accounts are indistinguishable from bad credentials.
19. As a developer caller, I want a Jira outage, redirect, timeout, or
    malformed `myself` response to get a sanitized 503, so that I can tell an
    infrastructure failure from a credential failure.
20. As a developer caller, I want `rpc.discover` to need the same admission as
    any Command, so that discovery doesn't leak the contract.
21. As a developer caller, I want a request to a gated-off installation to get
    the fixed 403 rejection, so that I learn admission is off without learning
    why.
22. As a security reviewer, I want the gate to run before the body is read, so
    that a production installation doesn't parse, size-check, or
    authenticate untrusted Basic traffic.
23. As a security reviewer, I want the credential sent only to the API base
    derived from the trusted installation, and redirects refused, so that it
    can't be steered to another host.
24. As a security reviewer, I want verification on every request with no
    identity cache, so that a revoked token stops working on the next call.
25. As a security reviewer, I want the credential never logged, audited,
    returned, or put in thrown errors, so that it doesn't persist anywhere.
26. As a security reviewer, I want a throwing environment reader, a throwing
    wrapper, and a throwing `fetch` to fail closed, so that no hook can admit
    a request.
27. As a security reviewer, I want `PRODUCTION` refused at construction and
    at request time, so that one mistake isn't enough to enable it.
28. As a security reviewer, I want Basic admission to require `jira:administer`
    or an app authority on every exposed Command, so that admission and
    authorization stay separate and both stay deny-by-default.
29. As an operator, I want an unreadable environment to call the audit port's
    `onFailure("authentication")`, so that a misconfiguration is visible.
30. As an operator, I want an expected gate refusal to emit no audit event and
    no failure alert, so that a deployed production webtrigger doesn't page
    anyone on every stray request.
31. As an operator, I want admitted and rejected Basic requests to emit the
    same authentication audit events as other authenticators, so that one
    audit trail covers every admission route.
32. As a library maintainer, I want the three pieces exported from
    `forge-ahead-rpc/webtrigger` with ESM, CommonJS, and type declarations, so
    that consumer compatibility holds.
33. As a library maintainer, I want the pieces to run on Node.js 22 using only
    the global `fetch`, `AbortSignal`, and `Buffer` APIs, so that the runtime
    baseline holds.
34. As a library maintainer, I want the consumer fixture's Jira admin
    authenticator removed when this ships, so that there's one supported
    route and no stale example.
35. As a Workdown maintainer, I want to replace my copied authenticator and
    site binding with the shipped pieces, so that I delete app code without
    changing caller behavior.
36. As an app developer who doesn't want Basic admission, I want my
    webtrigger to behave exactly as before and need no new options, so that
    this feature costs me nothing.
37. As a Confluence app developer, I want to use the environment gate with my
    own authenticator and installation resolver, so that I get the same
    production guard without a Jira API.
38. As a Confluence app developer, I want the construction guards to apply
    only when the Jira Basic authenticator is configured, so that my own
    authenticator isn't held to Jira-specific rules.

## Implementation Decisions

### Ownership and boundaries

- Every piece is optional. With none of them configured, `createWebtrigger`
  keeps its current options, order, statuses, and audit events, and adds no
  construction requirement.
- The environment gate is product-neutral. It depends on neither Jira piece
  and works with any installation resolver and authenticator.
- `jiraSiteInstallation` and `jiraBasicAuthenticator` are Jira-specific and
  named so. Apps for other products supply their own resolver and
  authenticator, as they do today.
- All three pieces live in the webtrigger adapter and its entry point. None
  imports `@forge/api` or `@forge/resolver`. The app injects the environment
  reader, typically from Forge's `getAppContext().environmentType`. No new
  entry point, peer dependency, or ADR is needed.
- The webtrigger request and response wire contract doesn't change
  ([ADR 0001](../../docs/adr/0001-keep-json-rpc-webtrigger-transport-local.md)).
  Rejections keep the fixed `{"error":"Request rejected"}` body and JSON
  content type.
- Library failures keep matching on `kind`
  ([ADR 0004](../../docs/adr/0004-use-kind-and-return-comparison-drift.md)).
  Invalid configuration throws `RpcConfigurationError` with
  `config-invalid` at construction.

### Environment gate

- A new optional `createWebtrigger` option, `environment: { allow?, read }`,
  replaces the illustrative standalone `environmentGate`. Keeping it an option
  keeps the whole admission order in one place.
- `allow` defaults to `["DEVELOPMENT"]`. It must be a nonempty list of
  `DEVELOPMENT` and `STAGING` only. Listing `PRODUCTION`, an unknown name, a
  duplicate, or an empty list throws at construction. `STAGING` is admitted
  only when explicitly listed.
- `read()` is synchronous and returns the environment type string.
  Comparison is exact and case-sensitive.
- The gate runs first, before the absent-context check, the POST check, and
  every header or body check. A value outside `allow` returns 403 with the
  fixed rejection. So do a non-string value and a throwing `read()`.
- The gate never reads the installation, so it emits no audit event. An
  expected refusal (a readable value outside `allow`) calls nothing. An
  unreadable environment calls `onFailure("authentication")` on a configured
  audit port, like the existing installation-lookup failure rows.
- The resulting order is: environment gate (403) → absent context (503) →
  ingress (405, 400, 415, 413) → nonempty authorization (401) → installation
  (401 or 503) → authentication (401, 403, 503) → context → dispatch.

### Jira site installation

- `jiraSiteInstallation(forgeContext)` reads only the `installContext` string
  from the trusted invocation context.
- It accepts exactly `ari:cloud:jira::site/{cloudId}`, where `cloudId` is a
  UUID. Anything else returns `undefined` and falls into the existing
  missing-installation statuses: a Confluence site, a workspace ARI, extra
  path segments, whitespace, a non-string value, or a missing field.
- It returns `{ cloudId, apiBase }`. `apiBase` is
  `https://api.atlassian.com/ex/jira/{cloudId}`. Nothing in the request,
  params, or headers can influence either value.
- The app's audit `identity(installation)` stays app-owned. It may combine
  `cloudId` with the Forge installation ID and environment.

### Jira Basic authenticator

- `jiraBasicAuthenticator({ fetch?, wrap? })` returns an `authenticate`
  function for `createWebtrigger` that takes the authorization header and an
  installation carrying `apiBase`. `fetch` defaults to the global `fetch`.
- Syntax check: the header must be `Basic` followed by canonical base64 that
  round-trips through UTF-8 and decodes to a single-line `email:token`. This
  carries forward the fixture's strict check. Anything else is
  `unauthorized` with no network call.
- Verification is one `GET {apiBase}/rest/api/3/myself`. It sends the
  original authorization header, accepts JSON, and refuses redirects. There's
  no `mypermissions` call.
- Classification:
  - Jira 200 with a nonempty string `accountId`, `accountType: "atlassian"`,
    and `active: true` is `authenticated` with principal `{ accountId }`.
  - Jira 200 with any other `accountType` or with `active` not `true` is
    `unauthorized`.
  - Jira 401 or 403 is `unauthorized`.
  - Any other status, a redirect, a network error, an abort, a non-JSON or
    malformed body, or a missing `accountId` is `unavailable`.
  - The authenticator never returns `forbidden`. The `not-admin` audit reason
    stays reserved for authenticators that check permission.
- `wrap` receives the injected `fetch` and returns a function with the same
  shape. It owns budgets, timeouts, and retry classification, consistent with
  `wrap(reader)` in [user-mode execution](../forge/user-mode-execution.md).
  A throwing `wrap`, or a wrapped call that throws, is `unavailable`. There's
  no built-in timeout.
- The credential is never logged, put in an audit event, returned in a
  principal, or included in an error. Thrown errors are swallowed and
  classified. There's no identity cache.
- An `authenticated` result also returns a user reader bound to the
  forwarded credential and `apiBase`, as defined by
  [authorities](../core/authorities.md). It goes to Authorities and to
  `asUser` handlers as described in [user-mode execution](../forge/user-mode-execution.md),
  never to the context factory.
- The factory returns a `WebtriggerAuthenticator`:
  `{ name, authenticate, requires }`, where `requires` lists the
  `environment-gate` and `command-authority` requirements. The requirements
  travel with the value, so wrapping the authenticator means rebuilding the
  object. A naive function wrapper is a type error, and at runtime it fails
  closed as `unavailable`. `createWebtrigger` checks `requires` at
  construction without identifying the product or authentication scheme.

### Construction guards

- `authenticate` accepts either a bare function, which has no requirements,
  or a `WebtriggerAuthenticator`. Jira Basic is the only shipped
  authenticator that declares requirements. An app authenticator can declare
  them the same way. A malformed authenticator object, or an unknown
  requirement, throws `config-invalid` at construction.
- If the configured authenticator is the Basic authenticator,
  `createWebtrigger` throws when `environment` is absent.
- It also throws when any Command in the reviewed web policy declares no
  `x-forge-ahead.authority`. This depends on authorities carried in generated
  policy by [authorities](../core/authorities.md).
- The `jira:administer` authority reads `ADMINISTER` through the user
  reader that the Basic authenticator returns with its `authenticated`
  result. That reader is the injected `fetch`, through `wrap`, with the
  forwarded credential. It's joined to the same `apiBase`, with redirects
  refused.

### Retirements

- The consumer fixture's Jira admin authenticator, and the README, reference,
  and tracer guidance calling Basic admission fixture-only, are removed or
  rewritten in the same release that exports the Basic authenticator.
- The rewritten docs keep an app-supplied authenticator as the primary
  route. They present Basic admission as an optional add-on for Jira apps in
  development, and the environment gate as usable by any app.

## Testing Decisions

- One seam: the handler that `createWebtrigger` returns. Each test sends a
  `WebtriggerRequest` and a synthetic Forge context, and asserts the status,
  headers, body, audit events, `onFailure` calls, and scripted Jira calls.
  Tests inject a fake environment reader, a scripted `fetch` standing in for
  Jira `myself`, and synthetic `installContext` ARIs. No test calls Forge or
  Jira.
- Construction guards are tested by calling `createWebtrigger` and matching
  the thrown error's `kind`, never its message text.
- Good tests assert external behavior only. That covers the status for each
  input, which Jira URL and headers the scripted `fetch` received, whether
  `fetch` was called at all, and which audit events were emitted. Tests don't
  reach into gate internals, parsing helpers, or the Basic marker.
- Ordering tests prove the gate runs first. In a gated-off environment, a
  request that would otherwise fail every later check gets 403, and neither
  the installation resolver nor `fetch` is called.
- Table tests cover each classification row: environment values, ARI shapes,
  Basic header shapes, and `myself` status and body combinations.
- A property test checks that, for arbitrary headers and bodies in a
  disallowed environment, the response is always the fixed 403 and no
  callback runs.
- Credential-hygiene tests send a recognizable credential and assert that it
  appears in no response body, audit event, principal, or recorded
  `onFailure` argument.
- Package tests confirm the new exports resolve from ESM and CommonJS
  consumers with type declarations, on the Node.js 22 typecheck.
- Prior art:
  - the webtrigger adapter suite: fresh fixture and recorder per test, table
    tests, and audit assertions;
  - the configuration-error suite for construction failures;
  - the webtrigger-request property tests for ingress;
  - the consumer-package and packed Vitest fixtures for export shape;
  - the existing Workdown before and after fixtures, for the migration story.

## Out of Scope

- Checking `ADMINISTER` inside the authenticator. That belongs to the
  `jira:administer` authority.
- Allowing `PRODUCTION` under any configuration.
- Issuing, storing, rotating, or scoping API tokens, or OAuth or bearer
  admission.
- Forge user impersonation or `asUser` calls from an account ID.
- Non-webtrigger call paths: resolvers, Rovo Actions, and Automation actions.
- Basic authenticators and installation resolvers for Confluence, Bitbucket,
  or workspace installations. The environment gate already works for those
  apps, with an app-supplied authenticator. A later product-specific
  authenticator would carry the same Basic admission marker, so the
  construction guards would apply to it too.
- Identity or permission caching, rate limiting, and retries. Apps add these
  through `wrap`.
- Generating manifest entries, egress declarations, or deployment
  configuration.
- HTTP response headers, which belong to
  [HTTP response extensions](response-headers.md).

## Further Notes

- **Release dependency.** [Authorities](../core/authorities.md) ship first,
  on the existing web call path. This spec ships after them and no longer
  waits on call paths or user-mode execution. Slices may merge earlier, but
  the Basic authenticator and the installation resolver stay unexported
  until `jira:administer` and the user reader handoff have shipped.
- **Egress.** The library declares nothing. An app using these pieces must
  declare `api.atlassian.com` as a backend fetch domain in its own manifest,
  and its reviewer decides whether that is acceptable.
- **Verify on an installed app before release.** Confirm that the token
  types developers use authenticate with Basic against the
  `api.atlassian.com/ex/jira/{cloudId}` base. Confirm the exact
  `installContext` shape in dynamic webtrigger invocations. Confirm that
  `environmentType` is `DEVELOPMENT` in custom development environments.
  **Result:** Not yet verified on an installed Forge app; release is blocked
  pending all three confirmations. Local fixture and package tests do not
  establish these deployment facts. `v0.4.0` is tagged with these exports, so
  confirm them before publishing it. Follow
  [Verify Jira Basic admission on an installed app](../../docs/how-to/how-to.md#verify-jira-basic-admission-on-an-installed-app)
  and record each result here.
- **`STAGING`.** It is admitted only when explicitly listed. A security
  review may narrow `allow` to `DEVELOPMENT` only. That would remove one
  accepted value and wouldn't change any slice.
- **Suggested slices**, each independently testable through the seam:
  1. The environment gate option: construction validation, first-position
     ordering, the fixed 403, and audit behavior.
  2. The Jira site installation resolver and its ARI table, wired through
     the existing missing-installation statuses.
  3. The Jira Basic authenticator: syntax check, `myself` classification,
     `wrap`, and credential hygiene, still unexported.
  4. Construction guards: the gate is required for Basic, and authorities are
     required on every web-exposed Command. Blocked on authorities.
  5. Export, documentation, and retirement: public exports and declarations,
     reference and README rewrite, fixture removal, and Workdown migration
     notes.
