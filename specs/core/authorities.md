# Authorities

<!-- cspell:words mypermissions webtrigger workdown -->

Status: implemented, 2026-12-27 (P2). Section 6 of Workdown's
upstream request, formerly "Site Admin authorization". It ships first, on the
existing web call path, ahead of [call paths](../forge/call-paths.md) and
[user-mode execution](../forge/user-mode-execution.md). Follows the
[principles for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Home: reviewed web dispatch in the core runtime, plus a reader handoff in the
webtrigger adapter. API names are illustrative until the first slice lands.

## Problem Statement

An app developer wants some Commands to be callable only by Jira
administrators, or only by callers who meet another installation-level rule.
Today the only place to say so is the app's `authorize` callback. That
callback is runtime code, so a reviewer reading the OpenRPC contract can't see
that a Command is admin-only, and nothing stops a later edit to `authorize`
from quietly dropping the check.

Checking Jira's `ADMINISTER` permission also needs a Jira call made as the
caller, and the library gives `authorize` no way to make one. The consumer
fixture works around this by checking `ADMINISTER` inside its authenticator.
That makes "is an administrator" a precondition for every Command on the
endpoint, mixes admission with authorization, and can't express "this
Command, not that one." Workdown copied the pattern.

## Solution

A Command can declare **authorities** in its reviewed `x-forge-ahead`
metadata, for example `"authority": ["jira:administer"]`. An authority is a
named check over the trusted context that must pass before the handler runs.
The declaration is carried into generated web policy, so it is part of the
review surface. At runtime, every declared authority must allow the call, in
addition to `authorize` and `canActAsUser`, never instead of them.

The library ships one authority, `jira:administer`. It checks Jira's
`ADMINISTER` ("Administer Jira") global permission with a `mypermissions` read
made as the authenticated caller. Apps register their own authorities under
their own names. Names in the reserved `jira:` namespace are bound by the
library, so a runtime table can't redefine what a reviewer approved.

To make the caller-scoped read possible without exposing the credential, an
authenticator may return a **user reader** alongside the principal. The
webtrigger passes that reader to authorities on each call. The reader never
reaches the context factory or handlers. [User-mode execution](../forge/user-mode-execution.md)
can later reuse it for `asUser` handlers.

Everything is optional. A contract that declares no authorities, and an app
that registers none, see no change.

## User Stories

1. As an app developer, I want to declare in the contract that a Command
   needs a Jira administrator, so that the rule is visible where the Command
   is reviewed.
2. As an app developer, I want the library to perform the `ADMINISTER` check,
   so that I don't copy permission-reading code into every app.
3. As an app developer, I want admin-only and ordinary Commands on the same
   endpoint, so that I don't need a separate webtrigger per audience.
4. As an app developer, I want to register my own authorities for
   installation-dependent rules, so that the contract can name them too.
5. As an app developer, I want a Command to be able to declare several
   authorities that must all pass, so that I can combine rules without
   writing a composite.
6. As an app developer, I want authorities to add to `authorize` rather than
   replace it, so that deny-by-default still holds.
7. As an app developer, I want construction to fail when the contract names
   an app authority I haven't registered, so that a missing check is caught
   at startup.
8. As an app developer, I want generation to fail for a malformed, duplicate,
   empty, or unknown reserved authority name, so that typos never reach
   review.
9. As an app developer, I want generation to fail when an authority is
   declared on a Command that isn't web-reviewed, so that I don't believe an
   unreachable check protects something.
10. As an app developer, I want contracts without authorities to generate
    byte-identical artifacts, so that upgrading costs nothing.
11. As an app developer, I want my authenticator to be able to return a user
    reader, so that authorities can read Jira as the caller.
12. As an app developer, I want the reader kept out of my context factory and
    handlers, so that I can't accidentally hand caller credentials to
    business code.
13. As an app developer, I want `invoke` and `dispatch` to apply authorities
    the same way, so that tests through either entry match production.
14. As an app developer, I want an app authority to be able to use the user
    reader, so that my own caller-scoped checks don't need a second
    credential path.
15. As a security reviewer, I want authorities in generated policy checked
    against the contract at construction, so that runtime policy can't drop
    one.
16. As a security reviewer, I want `jira:` names bound by the library and
    refused in the app's registry, so that `jira:administer` always means the
    `ADMINISTER` check.
17. As a security reviewer, I want only an explicit `true` to allow, so that
    `undefined`, a thrown error, or a rejected promise never admits a call.
18. As a security reviewer, I want a missing reader, a failed read, or an
    unexpected Jira response to refuse the call as unavailable, so that
    outages fail closed.
19. As a security reviewer, I want authorities to run after selection and
    `authorize`, and before params validation, so that an unauthorized caller
    learns nothing from validation errors.
20. As a security reviewer, I want authorities skipped when `authorize` or
    `canActAsUser` has already refused, so that a refused caller doesn't
    trigger Jira reads.
21. As a security reviewer, I want the shipped authority's read to use a
    fixed, library-owned path through the reader, so that no caller input
    shapes the request.
22. As a security reviewer, I want authority names kept out of published
    discovery, so that the contract's authorization structure stays private.
23. As a developer caller, I want a denied admin-only Command to return the
    same `-32001 Not permitted` as any other refusal, so that clients handle
    one error.
24. As a developer caller, I want `rpc.discover` to behave as it does today,
    so that discovery doesn't cost a permission read per method.
25. As an operator, I want one `authorization` audit event per call whose
    reason covers authorities too, so that existing audit consumers keep
    working.
26. As an operator, I want an authority outage audited as `unavailable` and a
    confirmed refusal as `denied`, so that I can tell incidents from
    policy.
27. As a library maintainer, I want authorities to need no `@forge/api`
    import, so that the core stays Forge-free.
28. As a library maintainer, I want call paths to be required to run
    authorities on every path they add, so that no future path bypasses
    them.
29. As a Workdown maintainer, I want to move my `ADMINISTER` check out of my
    authenticator and into `jira:administer` declarations, so that only
    admin Commands require an admin.
30. As a remediation consumer, I want authority refusals to reach Remediation
    as the existing `forbidden` pre-handler failure, so that hints work
    unchanged.

## Implementation Decisions

### Contract and generated policy

- `x-forge-ahead` gains an optional `authority` key: a nonempty array of
  unique strings. Each name is either an app name (lowercase letters, digits,
  and hyphens, starting with a letter, optionally namespaced by one
  colon-separated prefix) or a reserved `jira:` name.
- Generation fails with the existing error vocabulary for an empty array, a
  duplicate, a non-string, a malformed name, an unknown `jira:` name (only
  `jira:administer` exists), or `authority` on a method that isn't
  web-reviewed.
- Generated web policy carries `authority` in declared order, only for
  methods that declare it. Contracts without authorities produce unchanged
  artifacts.
- The existing construction check, that runtime `webPolicy` matches the
  catalog's reviewed policy in every value, covers `authority`. A missing,
  extra, or reordered entry throws `config-invalid`.
- Published discovery keeps stripping `x-forge-ahead`, so authority names are
  never published.

### Runtime registration

- Web options gain `authorities`, a map from app authority name to a
  function that receives `{ method, context, reader }` and returns a boolean
  or a promise of one. `reader` is `undefined` when none was bound.
- Construction throws `config-invalid` when:
  - a reviewed method declares an app authority that isn't registered; or
  - the registry contains a `jira:` key.
- Registered authorities that no method declares are allowed and never run.
- `jira:administer` is built in and needs no registration.

### Order and outcome

- The web guard order becomes: selection → `authorize` → `canActAsUser` (for
  `asUser`) → each declared authority in declared order → one `authorization`
  audit event → params validation → handler.
- Authorities run only when everything before them allowed. They stop at the
  first one that doesn't allow.
- Only an explicit `true` allows. `false` refuses with `denied`. Anything
  else, a throw, or a rejection refuses with `unavailable`.
- The single `authorization` event carries the combined reason: `allowed`,
  `denied`, or `unavailable`. No new audit reason, phase, or field. Which
  gate refused is left to [command observation](observation.md).
- A refusal is the existing `forbidden` pre-handler failure with the same
  `reason`, reaching Remediation unchanged and returning `-32001 Not
  permitted`.
- `invoke` and `dispatch` share the guard, so both apply authorities.
  `createDispatcher` and `createExecutor` have no reviewed policy or
  authorization and are unaffected.
- `rpc.discover` never runs authorities, with or without
  `authorizeDiscovery`.
- The development test profile doesn't bypass authorities.

### User reader

- A user reader takes a library- or app-owned relative path, beginning with
  a single `/`, and an optional `AbortSignal`. It returns
  `{ status, body }`. It never accepts a URL. The binder joins the path to
  the trusted product base and refuses redirects.
- An authenticator's `authenticated` result may include `reader`. A present
  non-function `reader` makes the result `unavailable`, which matches the
  existing treatment of a malformed principal.
- The webtrigger passes the reader in an optional per-call object with a
  `reader` property after the audit session argument. `createWebDispatcher`
  `dispatch` and `invoke` accept the same shape. The admission pipeline carries
  the bound audit emitter and reader together. The reader never enters
  `Context`, the context factory, handlers, audit events, or responses.
- The reader is bound per request and never cached.
- Budgets and timeouts belong to whoever binds the reader. For the
  [Basic authenticator](../webtrigger/development-basic-admission.md), that's
  its `wrap`.

### Shipped `jira:administer`

- It reads `/rest/api/3/mypermissions?permissions=ADMINISTER` through the
  bound reader.
- `200` with `permissions.ADMINISTER.havePermission === true` allows, and
  `=== false` refuses with `denied`.
- It refuses with `unavailable` for:
  - no bound reader;
  - any other status, including `401` and `403`;
  - a missing or non-boolean `havePermission`;
  - a malformed body;
  - a throwing or rejecting reader.
- It checks the permission as the caller regardless of the Command's
  execution mode. An `asApp` Command can still require an administrator
  caller.
- No caching across requests. Each declaring call makes one read.

### Glossary

- Add **Authority** to the glossary: a named, contract-declared check over
  trusted context that a Command requires before its handler runs. *Avoid*:
  role, permission (for the check itself), guard.
- Add **User reader**: a caller-scoped product reader bound from verified
  credentials and used only by authorities, until user-mode execution widens
  it. *Avoid*: client, session.

## Testing Decisions

- Test external behavior only: generated files and generation errors, the
  JSON-RPC responses and `invoke` Results, audit events, Remediation inputs,
  and what a scripted reader received. Don't reach into the guard, the
  registry, or name parsing.
- Three existing seams, no new ones:
  - **Generator:** `generateContractFiles` for declaration, validation, and
    generated policy. Assert artifacts are unchanged for contracts without
    authorities. Prior art: the contract-generation, generator-files, and
    method-annotations suites.
  - **Web dispatcher:** `createWebDispatcher` `invoke` and `dispatch` for
    order, outcomes, registration errors, `jira:administer` classification,
    audit, and Remediation. Prior art: the web-invoke and
    async-authorization suites, and the remediation-and-criticality suite.
  - **Webtrigger:** the `createWebtrigger` handler for the reader handoff,
    covering authenticator-returned readers, malformed readers, and proof
    that the context factory and handlers never receive the reader. Prior
    art: the webtrigger suite.
- Order tests record each step to show that authorities run after
  `authorize` and `canActAsUser`, are skipped after a refusal, stop at the
  first refusal, and run before params validation. A Command with invalid
  params and a refusing authority returns `forbidden`, not
  `invalid-params`.
- Table tests cover authority return values (`true`, `false`, `undefined`, a
  non-boolean, a throw, and a rejection) and `mypermissions` responses
  (statuses, missing fields, non-boolean values, and malformed bodies).
- Construction failures are matched on `kind`, never message text, as in
  the configuration-errors suite.
- A discovery test shows that `rpc.discover` makes no reader call and
  publishes no authority name.
- The packed consumer fixtures confirm that the new option and result types
  resolve from ESM and CommonJS with declarations on the Node.js 22
  typecheck.

## Out of Scope

- New call paths: resolvers, Rovo Actions, and Automation actions. When
  [call paths](../forge/call-paths.md) ships, each adapter must bind its own
  reader and run authorities. That's a release requirement on call paths,
  not work here.
- Readers for `asUser` handlers, and `context.user.request`. That's
  [user-mode execution](../forge/user-mode-execution.md).
- Param-dependent checks, which stay in handlers.
- Shipped authorities beyond `jira:administer`, such as Confluence space
  admin, Jira project roles, or org admin.
- Filtering `rpc.discover` by authority.
- Caching permission reads, and identifying the refusing gate in audit
  events.
- Authorization in `createDispatcher` or `createExecutor`.

## Further Notes

- **Release order changes.** This spec ships first, on the existing web
  call path. Call paths must not ship before authorities run on every path it
  adds. User-mode execution builds on the user reader defined here.
  [Development Basic credential admission](../webtrigger/development-basic-admission.md)
  now depends only on this spec.
- **Naming.** `jira:administer` is named for the permission it checks. Jira
  administrators hold `ADMINISTER` even when they aren't site or org admins,
  so "site admin" would promise more than the check delivers.
- **Cost.** Each call to a declaring Command adds one Jira read. That's the
  same as the fixture's per-request read today, but now only for the
  Commands that need it.
- **Workdown migration.** Move the `ADMINISTER` check out of the
  authenticator. Return a reader from it instead. Declare `jira:administer`
  on admin Commands. Callers who aren't administrators then get
  `-32001 Not permitted` from admin Commands instead of HTTP 403 for the
  whole endpoint, and they can reach Commands that don't declare it.
- **Suggested slices**, each verifiable through the seams above:
  1. Declared app authorities end to end: the contract key, generation
     errors, generated policy and drift check, the registry, construction
     errors, guard order, outcomes, and audit. There's no reader yet, so
     `reader` is always `undefined`.
  2. The user reader handoff: an authenticator-returned reader goes through
     the webtrigger to authorities, a malformed reader becomes
     `unavailable`, and the reader is kept out of the context factory and
     handlers.
  3. The shipped `jira:administer` authority: its reserved name in
     generation and registration, and its `mypermissions` classification
     through a scripted reader.
  4. Docs: references, the glossary terms, the README release order, and
     the fixture and Workdown migration note.

## Open questions

- **Should authority drift be `contract-drift`?** Raised by the 2026-12-27
  code-quality review of v0.3.0..HEAD. This spec makes a missing, extra or
  reordered `authority` entry in runtime `webPolicy` throw `config-invalid`.
  Every other mismatch between supplied and reviewed artifacts throws
  `contract-drift` ([ADR 0004](../../docs/adr/0004-use-kind-and-return-comparison-drift.md)).
  The implementation needs a second scan over both policy tables to tell the
  two apart.
  - Keeping `config-invalid` treats an authority mismatch as unsafe setup,
    not stale generation. If kept, compare the authority projection first
    and the whole table second, rather than scanning their union after a
    failed whole-table comparison.
  - Switching to `contract-drift` removes the special case and the second
    scan. Callers that match the current kind would break.
  - Decide before 0.4.0, while the behavior is still unreleased.
