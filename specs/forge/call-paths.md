# Call paths

<!-- cspell:words webtrigger workdown apiRoute actionProvider -->

Status: implemented, 2026-12-28 (P2). Amended 2026-12-28: the `web` alias
described below was removed; `web` is now an unknown key and fails
generation. Section 4 of Workdown's upstream request. Follows the
[principles for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Home: a new `forge-ahead-rpc/forge` entry point that takes Forge
capabilities as options and so has no Forge peer dependency. An ADR records
that choice. Builds on [authorities](../core/authorities.md),
[user-mode execution](user-mode-execution.md),
[command observation](../core/observation.md), and
[non-storable responses](../webtrigger/response-headers.md).

## Problem Statement

An app developer who has reviewed their Commands in OpenRPC can serve them
safely over one route only: HTTP through `createWebtrigger`. Forge apps are
also reached from UI Kit and Custom UI through resolvers, and from
Rovo agents and Automation rules through the `action` module. For each of
those, the developer repeats admission by hand: resolve the site, check the
cloud and account IDs, verify the caller through Jira `myself`, wrap the Jira
budget, open an audit session, call `invoke`, and map throws to `-32603`.
Workdown does all of this for every non-HTTP route.

Doing it by hand is also unsafe. The contract can't say which routes may
reach which Commands, so a reviewer can't see that a destructive Command is
reachable from a Rovo agent. Nothing stops a hand-written resolver from
taking the tenant or account from its payload. Nothing stops a Command that
returns a one-time secret from being wired to an action that retains its
output. And `invoke` can't tell which route a call came through, so apps
infer it from the shape of the principal.

## Solution

A **call path** is the kind of Forge invocation through which a caller
reaches a Command. There are three:

- `web`: an HTTP request to a Forge webtrigger (today's only path);
- `resolver`: a frontend `invoke()` through `@forge/bridge`, from UI Kit,
  Custom UI, or an Automation action's configuration UI;
- `action`: a Forge `action` module function, called by Rovo agents, Rovo
  MCP tools, or Automation rules.

A Command declares in its reviewed `x-forge-ahead` metadata which call paths
may reach it, for example `"callPath": ["web", "resolver"]`. The declaration
is carried into generated policy, so it is part of the review surface. A call
through a path the Command doesn't declare gets `-32601 Method not found`,
the same as an unknown name.

The new `forge-ahead-rpc/forge` entry point ships one adapter per non-web
path: `defineResolvers` registers every resolver-path Command on the app's
`Resolver`, and `createAction` returns the Forge function for one
action-path Command. Each adapter runs the same fail-closed pipeline as the
webtrigger: trusted installation from Forge's invocation context, caller
identity verified through Jira as the caller, the same reviewed dispatch
(selection, `authorize`, `canActAsUser`, Authorities, validation), the same
audit session and observation, and a per-path result shape. The app's
`context(installation, principal, callPath)` factory finally receives a
real `callPath`.

Existing contracts keep working: `"web": true` is an alias for
`"callPath": ["web"]`.

## User Stories

1. As an app developer, I want to declare in the contract which call paths
   may reach each Command, so that exposure is reviewed with the Command.
2. As an app developer, I want my existing `"web": true` declarations to keep
   working, so that upgrading doesn't require editing every method.
3. As an app developer, I want one set of handlers, validators, and reviewed
   policy for every call path, so that a Command behaves the same however it
   is reached.
4. As an app developer, I want to register all my resolver-path Commands on
   my Forge `Resolver` with one call, so that I don't write a resolver
   function per Command.
5. As an app developer, I want UI Kit and Custom UI code to call a Command by
   its method name with `invoke(method, params)`, so that the frontend reads
   like the contract.
6. As an app developer, I want resolver errors to carry the same JSON-RPC
   code, message, and data as the web path, so that frontend code can handle
   `-32001` and Remediation hints the same way an HTTP client does.
7. As an app developer, I want to create a Forge action function for one
   Command, so that a manifest `action` module can point at it.
8. As an app developer, I want construction to fail when I create an action
   for a Command that doesn't declare the `action` path, so that a wiring
   mistake is caught at startup, not by a Rovo user.
9. As an app developer, I want an action's error to fail the Automation step
   by default, so that a refused or failed Command never looks like success
   to a rule.
10. As an app developer, I want to choose how an action presents its result
    or error to Rovo, so that an agent can explain a refusal to the user.
11. As an app developer, I want a presenter that throws to fall back to the
    default presentation, so that a bug in my presenter can't turn a failure
    into success.
12. As an app developer, I want my context factory to receive the call path,
    so that I can stop inferring the route from the principal's shape.
13. As an app developer, I want to reuse `jiraSiteInstallation` on every call
    path, so that tenant resolution is the same everywhere.
14. As an app developer, I want `asUser` handlers to receive
    `context.user.request` on every call path, so that caller-scoped reads
    don't depend on the route.
15. As an app developer, I want to wrap the bound reader on every adapter,
    so that I can apply my Jira budget and timeouts in one place.
16. As an app developer, I want my Authorities, including
    `jira:administer`, to run on every call path, so that admin-only
    Commands stay admin-only from Rovo and from the UI.
17. As an app developer, I want direct `invoke` calls to behave as the `web`
    path unless I say otherwise, so that existing in-process callers and
    tests are unchanged.
18. As an app developer, I want direct `invoke` to accept a call path, so
    that my tests can exercise a resolver-only or action-only Command
    through the same seam.
19. As an app developer, I want the adapters to need no `@forge/api` or
    `@forge/resolver` dependency from this package, so that I control my
    Forge versions.
20. As an app developer, I want generation to fail for an empty, duplicate,
    or unknown call path, so that typos never reach review.
21. As an app developer, I want generation to fail when a Command declares
    both `web` and `callPath`, so that the contract never says two things.
22. As an app developer, I want generation to fail when an action-path
    Command declares a param named `context`, so that Forge's added payload
    field can never be mistaken for caller input.
23. As a security reviewer, I want generation to fail when a Command declares
    a non-storable response and the `action` path, so that a one-time secret
    is never handed to a surface that retains outputs.
24. As a security reviewer, I want a Command reached through an undeclared
    call path to return `method-not-found`, so that its existence isn't
    revealed on that path.
25. As a security reviewer, I want the tenant to come only from Forge's
    invocation context, never from the payload or model input, so that a
    caller can't select another site.
26. As a security reviewer, I want every non-web call verified through Jira
    as the caller, with the verified account required to equal Forge's
    account, so that a wrongly bound reader is refused instead of trusted.
27. As a security reviewer, I want inactive and non-`atlassian` accounts
    refused on every path, as Basic admission refuses them, so that one
    identity rule applies everywhere.
28. As a security reviewer, I want a missing installation, missing account,
    failed identity read, or mismatched account to fail closed, so that
    outages never admit a call.
29. As a security reviewer, I want an action's method fixed by the adapter
    and never by its payload, so that an LLM can't choose which Command
    runs.
30. As a security reviewer, I want runtime tables unable to widen the
    reviewed call paths, so that the contract stays the maximum.
31. As a security reviewer, I want call paths kept out of published
    discovery, so that internal routes stay private.
32. As a developer caller over HTTP, I want `rpc.discover` to list only
    web-path Commands, so that discovery shows what I can actually call.
33. As an operator, I want observation events to carry the real call path,
    so that I can tell webtrigger, resolver, and action traffic apart.
34. As an operator, I want one audit session per call on every path, joined
    to observation by correlation ID, so that existing audit consumers see
    non-web calls too.
35. As an operator, I want identity and installation refusals on non-web
    paths reported with the existing gates, so that dashboards don't need
    new categories.
36. As a remediation consumer, I want pre-handler failures to carry the call
    path, so that advice can differ between a UI and an agent.
37. As a library maintainer, I want every adapter to reuse the reviewed web
    dispatcher's guard, so that no path can dispatch without authorization.
38. As a library maintainer, I want the new entry point to resolve from ESM
    and CommonJS with declarations on Node.js 22, so that every consumer can
    use it.
39. As a Workdown maintainer, I want to replace my hand-written resolver and
    Rovo action admission with these adapters, so that I delete the code
    that repeats admission.
40. As a Workdown maintainer, I want to restrict `workdown.export` to the
    web path in the contract, so that I can drop the HTTP-only check in
    `authorizeWebCommand`.

## Implementation Decisions

### Name

The concept keeps the name **call path**, already shipped as the `CallPath`
type, the observation `callPath` field, and the context factory's third
argument. The proposed contract key `paths` is rejected: at the review
surface it reads as URL paths, and the [user reader](../core/authorities.md)
already takes a `path`. The key is `callPath`, singular like `authority`.
Every alternative collides with a term the library or Forge already uses:

| Candidate | Why not |
| --- | --- |
| binding | Names the existing `binding` observation gate, where an undeclared method is refused. A reader is also "bound." Keep "binding" for the relation, not the kind. |
| transport | Names the client's `fetchTransport` and the `transport` error kind. Resolvers and actions carry no JSON-RPC envelope. |
| surface | Atlassian uses it for product UI locations. Rovo and Automation are different surfaces that share one `action` module, and the library can't tell them apart, so a surface is the wrong unit. |
| entry, entry point | Names Remediation's `entry` (`execute`, `dispatch`, `invoke`) and the package's subpath entry points. |
| module | Resolvers aren't Forge modules: many UI modules share one. Also collides with JavaScript modules. |
| exposure, expose | Already means per-installation selection ("unknown and unexposed methods"). The contract sets a maximum, not exposure. |
| trigger | Names webtriggers and the out-of-scope event and scheduled triggers. |
| channel | Implies messaging; nothing in Forge uses it. |

The values are `web`, `resolver`, and `action`:

- `web` stays, despite also suggesting Custom UI, because it is shipped and
  matches the `web` alias. Seen next to `resolver`, it means HTTP.
- `resolver` is named for the Forge capability, not the UI technology. One
  value covers UI Kit, Custom UI, and Automation configuration UIs.
- `action` is named for the Forge `action` module, not a product. One value
  covers Rovo agents, Rovo MCP tools, and Automation. This value is a Forge
  module name. It isn't a Command (the glossary's "avoid: action") and it
  isn't a Remediation action.

### Contract and generated policy

- `x-forge-ahead` gains an optional `callPath` key: a nonempty array of
  unique values from `web`, `resolver`, and `action`.
- ~~`"web": true` is an alias for `"callPath": ["web"]`.~~ Removed: an
  omitted `callPath` means no call path, and `web` is an unknown key.
- A Command with no call path is not reviewed: it appears in no generated
  policy and no adapter can reach it. There is no default path.
- Any reviewed Command, whatever its paths, needs `execution` and `audit`,
  and may declare `authority` and `response`. The "only web-reviewed
  methods" rules become "only reviewed methods."
- Generation fails, using the existing error vocabulary, for:
  - an empty array, a duplicate, a non-string, or an unknown value;
  - a `web` key;
  - `response.store: false` together with `action`;
  - `action` together with a param named `context`.
- Generated policy carries `callPath` on every entry in canonical order
  (`web`, `resolver`, `action`), whatever the declared order, because order
  has no meaning. Contracts that used `web: true` regenerate with
  `callPath: ["web"]`. Stale artifacts fail construction with
  `contract-drift`, like any other mismatch
  ([ADR 0004](../../docs/adr/0004-use-kind-and-return-comparison-drift.md)).
- Published discovery keeps stripping `x-forge-ahead`, so call paths are
  never published. `publicDocument` and `rpc.discover` over HTTP include
  only Commands that declare `web`.

### Reviewed dispatch

- `CallPath` widens to `"web" | "resolver" | "action"`.
- The per-call options of `createWebDispatcher`'s `invoke` and `dispatch`
  gain `callPath`, defaulting to `"web"`. The webtrigger always passes
  `"web"`. Existing direct `invoke` callers therefore keep today's
  web-only reach and can't widen it by omission.
- A Command that doesn't declare the call's path fails at the existing
  binding step: `method-not-found`, observation gate `binding`, before
  selection, `authorize`, or Authorities run. Selection, `authorize`,
  `canActAsUser`, Authorities, the `authorization` audit event, params
  validation, criticality, and Remediation then apply unchanged on every
  path.
- `PreHandlerFailure` gains `callPath` alongside `entry`.
- `createDispatcher` and `createExecutor` have no reviewed policy and are
  unaffected.

### The `forge-ahead-rpc/forge` entry point

- The entry point imports neither `@forge/api` nor `@forge/resolver`. The
  app passes the capabilities it already has: its `Resolver` instance
  (structurally, anything with `define(key, fn)`) and its `asUser` binder
  (structurally, a function returning an object with `requestJira`). This
  adds no peer dependency. An ADR records the decision and the reason:
  identity verification below refuses a wrongly supplied binder, so
  injection costs no trust.
- Both adapters take the same reviewed dispatch options as
  `createWebtrigger` (catalog, policy, handlers, validators, `selection`,
  `authorize`, `canActAsUser`, `authorities`, Remediation, `critical`), plus
  `installation(forgeContext)`, `context(installation, principal,
  callPath)`, `asUser`, an optional `wrap(reader)`, the audit port, and
  `observe`.
- Construction throws `config-invalid` for a missing or non-function
  capability, and with the existing drift kinds for stale artifacts.

### Shared non-web pipeline

Each adapter runs these steps in order and fails closed at each one:

1. Open observation with the adapter's `callPath`.
2. Resolve the trusted installation by calling `installation(forgeContext)`
   on Forge's invocation context only. `undefined` or a throw refuses the
   call with gate `installation`.
3. Read the caller's account ID from Forge's invocation context. If it is
   missing, the call is refused with gate `identity`.
4. Bind the reader from `asUser()` and the trusted product base, passed
   through `wrap`. It has the same rules as every user reader: relative
   paths only, no redirects, bound per call, never cached. If binding or
   wrapping the reader throws, identity verification is unavailable.
5. Verify identity by reading `/rest/api/3/myself` through the reader. It
   must return `200`, a nonempty `accountId` equal to Forge's account ID,
   `accountType: "atlassian"`, and `active: true`. A `401` or `403`, a
   mismatch, an inactive or non-`atlassian` account, or a malformed `200`
   body is refused. A throw or any other status is unavailable. All of these
   use gate `identity`. The principal is `{ accountId }`, the same shape
   Basic admission returns.
6. Build the context with `context(installation, principal, callPath)`.
7. Open an audit session with the observation correlation ID.
8. Dispatch through the reviewed web dispatcher with `{ reader, callPath }`.
9. Present the response for the path.

The pipeline adds one Jira read per call before dispatch. That is the same
cost as Workdown's hand-written `myself` check.

### Identity failure presentation

- An identity refusal yields `-32001 Not permitted` without a `retry_later`
  hint. If identity verification is unavailable, the adapter yields
  `-32002 Identity verification unavailable`, the non-web equivalent of
  the webtrigger's HTTP 503 for identity unavailability. Reserve `-32002`
  for this adapter error: non-web adapter construction throws
  `config-invalid` if an application error mapping uses it. Existing
  web-only mappings are unaffected.
- Both outcomes stop before reviewed dispatch and never run the handler.
  The unavailable error carries the fixed, adapter-owned hint below in
  `error.data.remediation`. It needs no Command declaration and does not
  invoke the Command's Remediation callback. Do not expose Jira response
  details, account IDs, or exception text. The hint is advisory; the adapter
  does not retry the call.

  ```json
  { "action": "retry_later", "message": "Retry later." }
  ```

### Resolver adapter

- The [Forge resolver reference][resolver] documents backend
  `request.context.accountId`, `installContext` (the installation context
  ARI), and optional `installation` metadata. The Jira helper resolves
  the site from `installContext`, not the installation ID. Only the backend
  context is used for admission; [Forge's security guidance][context-security]
  excludes browser `getContext()` from authorization.
- `Resolver.define` and [bridge `invoke`][invoke] accept matching string
  keys, so a dotted Command name is used directly, with no renaming.
- The [Jira API][request-jira] is already scoped to the invocation site.
  The injected binder uses `api.asUser()` without an account ID and adapts
  library-owned relative paths to Forge's route API. It does not construct
  an absolute URL or impersonate the account from context.

[resolver]: https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/
[context-security]: https://developer.atlassian.com/platform/forge/app-context-security/
[invoke]: https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/invoke/
[request-jira]: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product-requestjira/

- `defineResolvers(resolver, options)` calls `resolver.define(method, fn)`
  once for each Command whose reviewed policy declares `resolver`. The
  frontend calls `invoke(method, params)`. There is no runtime list of
  Commands, which could only narrow what was reviewed.
- The resolver payload is the named params object. A non-object payload is
  `invalid-params`.
- The function returns `{ result }` on success or `{ error }` with the same
  `code`, `message`, and `data`, including any Remediation hint, as the web
  path's JSON-RPC response for dispatch failures. An identity failure uses
  the same `{ error }` shape, including `data.remediation` when unavailable.
  It never throws for a JSON-RPC error, so Forge doesn't replace the error
  with a generic one.
- No `rpc.discover` is defined on the resolver path.

### Action adapter

- `createAction(method, options)` returns a Forge function `(payload,
  context)` for one Command. The method is fixed at construction.
  Construction throws `config-invalid` if the Command doesn't declare
  `action`.
- Forge passes a module-specific payload and a separate backend invocation
  context. The [function arguments reference][function-arguments] documents
  `context.principal?.accountId`, `context.installContext`, and optional
  `context.installation`. Unlike resolvers, actions read the account ID
  from `principal`. The Jira helper resolves the site from `installContext`,
  not the installation ID.
- The adapter removes the [Forge-added `payload.context`][action-module]
  member before validation. The remaining members are the named params. Values from
  `payload.context` never select the tenant, principal, or method.
- Default presentation returns the result on success and throws an `Error`
  whose message is the JSON-RPC message and code on error, so Automation
  marks the step failed and Rovo reports a failure. For unavailable
  identity verification, the thrown message is
  `Identity verification unavailable (-32002). Retry later.`
- An optional `present(response)` receives the JSON-RPC response, including
  the structured hint on identity unavailability, and returns the Forge
  return value. If it throws, the adapter uses the default presentation.
  Presenting an error as a normal return is the app's choice.
  The docs warn that Automation then treats the step as successful.

[function-arguments]: https://developer.atlassian.com/platform/forge/function-reference/arguments/
[action-module]: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/

### Observation and audit

- Non-web adapters emit `started` and `finished` with their `callPath` and
  no `httpStatus`. They use the existing gates. `environment` is web-only.
- Audit events are unchanged and carry no call path. Apps that need it in
  audit records put it in context.

### Glossary

- Add **Call path**: the kind of Forge invocation through which a caller
  reaches a Command: `web`, `resolver`, or `action`. _Avoid_: binding,
  transport, surface, entry point, channel.
- Correct the `CallPath` doc comment, which calls it "the Forge binding a
  call arrived through."

## Testing Decisions

- Test external behavior only: generated files and generation errors,
  `invoke` Results and JSON-RPC responses, what a resolver function or
  action function returns or throws, audit and observation events,
  Remediation inputs, and what a scripted reader received. Don't reach into
  the pipeline steps or policy parsing.
- Three existing seams and one new seam:
  - **Generator:** `generateContractFiles` for `callPath` declaration, the
    `web` alias, every generation error, canonical order, and the
    regenerated `callPath: ["web"]`. Prior art: the contract-generation,
    generator-files, method-annotations, and response-headers suites.
  - **Web dispatcher:** `createWebDispatcher` `invoke` and `dispatch` with
    and without `callPath`, for the binding refusal, the `"web"` default,
    discovery contents, Authorities on every path, and Remediation's
    `callPath`. Prior art: the web-invoke, app-authorities, and
    remediation-and-criticality suites.
  - **Webtrigger:** regression only. A resolver-only Command is
    `method-not-found` over HTTP and absent from discovery. Prior art: the
    webtrigger and observation suites.
  - **New, `forge-ahead-rpc/forge`:** call the functions registered on a
    fake `Resolver` and the function `createAction` returns, with
    Forge-shaped arguments and a scripted `asUser` binder. Because Forge
    capabilities are injected, no module mocking is needed. Prior art: the
    scripted readers in the development-basic-admission and app-authorities
    suites.
- Table tests cover the identity read (status, mismatched account,
  inactive, non-`atlassian`, malformed body, throw), installation and
  account failures, and presenter outcomes (return, throw).
- For both adapters, assert that a Jira `503` or thrown identity read stops
  before dispatch and yields `-32002` with retry-later advice: structured
  in the resolver result and the action presenter input, and in the default
  action exception message even when the presenter throws. Assert that an
  identity refusal yields `-32001` without that advice and that non-web
  construction rejects an application mapping for `-32002`.
- A security test passes an `asUser` binder that answers `myself` for a
  different account and shows the call is refused before any handler runs.
- An action test shows that a `payload.context.cloudId` naming another site
  changes nothing, and that `payload.context` never reaches validation.
- Construction failures are matched on `kind`, never message text.
- The packed consumer fixtures confirm that the new subpath resolves from
  ESM and CommonJS with declarations on the Node.js 22 typecheck.

## Out of Scope

- An external API binding such as `apiRoute`, until its Forge admission
  model is checked.
- Peer webtriggers, Jira event triggers, scheduled triggers, and queue
  consumers.
- Forge Remote endpoints for actions.
- Confluence and other products. Identity and readers are Jira-only, like
  the existing Basic admission and `jira:administer`.
- Callers with no human account, such as an Automation rule whose actor
  can't be verified through `myself`. They are refused.
- Generating manifest `action` or `automation:actionProvider` entries, or
  checking action input types against params schemas. A mismatch surfaces as
  `invalid-params`.
- A JSON-RPC client transport over `@forge/bridge`.
- Distinguishing Rovo from Automation within the `action` path.
- Renaming the "web" in `createWebDispatcher`, `webPolicy`, and
  `WebHandlerMap`, which now means "reviewed," not "HTTP."
- Adding the call path to audit events.

## Further Notes

- **Correction to the original request.** The library's `invoke` already
  runs selection, `authorize` (deny by default), and `canActAsUser`.
  Workdown's "any path can reach any Command" gap came from its
  `invokeCommand` passing `authorize: () => true`. This spec closes the gap
  structurally, because a path the contract doesn't declare can't reach the
  Command.
- **Dropped from the proposal.** `around(run)` could skip admission, so it
  breaks "extensions only add"; `wrap(reader)` covers the Jira budget it
  existed for. Action `installation: "invocation" | "app-context"` is
  dropped, because the installation comes only from Forge's invocation
  context. `createResolver({ commands })` is dropped, because the contract
  already lists the Commands.
- **Release requirement met by construction.** Authorities must run on
  every path before call paths ship. Every adapter dispatches through the
  reviewed web dispatcher's guard, and a test per adapter proves it.
- **Breaking changes.** The regenerated policy, the widened `CallPath`
  union, and `callPath` on `PreHandlerFailure` are breaking. Bundle them
  with the breaking items recorded for this work in the v0.3.0 deferred-work
  notes, if those are still open: one Remediation map per Command, reviewed
  artifacts on web options, a deeper reviewed catalog module, fixed
  admission stages, and the webtrigger `context` type.
- **Check before slice 3.** Confirm against current Forge docs which
  invocation-context field carries the account ID and installation for
  resolvers and for action functions. Also confirm that resolver keys accept
  dotted method names.
- **Workdown migration.** Declare `callPath` per Command and restrict
  `workdown.export` to `["web"]`. Replace hand-written resolver and Scout
  action admission with `defineResolvers` and `createAction`. Drop the
  principal-shape check in favor of the `callPath` context argument.
- **Suggested slices**, each verifiable through the seams above:
  1. Contract and dispatch: `callPath` and the `web` alias in generation,
     generated policy and drift, the binding refusal and `"web"` default in
     `invoke` and `dispatch`, discovery contents, and Remediation's
     `callPath`.
  2. Generation guards: non-storable with `action`, and `context` params
     with `action`.
  3. The `forge-ahead-rpc/forge` entry point and resolver adapter: the
     shared pipeline, identity verification, the reader, observation, and
     audit. Includes the ADR and the package subpath.
  4. The action adapter: the fixed method, `payload.context` stripping, and
     presentation.
  5. Docs: the forge reference, the glossary term, the README index, the
     how-to, and the Workdown migration note.
