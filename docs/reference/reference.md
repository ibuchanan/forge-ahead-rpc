# In-memory command and JSON-RPC reference

<!-- markdownlint-disable MD013 -->
<!-- cspell:words mypermissions specversion unroutable webtrigger -->

## Package exports

| Entry point                  | Runtime exports                                                                                                                                                                                | Type exports                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forge-ahead-rpc`            | `checkDiscovery`, `createAuditSession`, `createDispatcher`, `createExecutor`, `createWebDispatcher`, `createTestProfileSelection`, `publishedDocument`, `resolveRpcProblem`, `rpcErrorCatalog` | `AuditEvent`, `AuditPhase`, `AuditPort`, `AuditReason`, `DiscoveryDifferences`, `DiscoveryMismatch`, `DispatchAudit`, `DispatcherOptions`, `ExecutionFailure`, `ExecutionMode`, `JsonRpcResponse`, `OpenRpcDocument`, `PreHandlerFailure`, `ReviewedPolicy`, `ReviewedPolicyTable`, `WebDispatcher`, `WebOptions` |
| `forge-ahead-rpc/webtrigger` | `createWebtrigger`                                                                                                                                                                             | `AuthenticationResult`, `WebtriggerOptions`, `WebtriggerRequest`, `WebtriggerResponse`                                                                                                                                                                                                                            |
| `forge-ahead-rpc/generator`  | `generateContract`, `generateContractFiles` (build-time only)                                                                                                                                  | None                                                                                                                                                                                                                                                                                                              |
| `forge-ahead-rpc/client`     | `createRpcClient`, `fetchTransport`, `webtriggerTransport`                                                                                                                                     | `RpcClientFailure`, `RpcError`, `RpcTransport`                                                                                                                                                                                                                                                                    |

The core entry point also exports [`createNotifier`](#outbound-notifications).
`forge-ahead-rpc/testing` exports `createRpcPeerFake`, `createRpcTestHarness`,
and `createRecordingSend`.

Only these entry-point exports are supported; other source modules and generated fixture helpers are internal. The Jira-admin authenticator lives in the consumer fixture, not the package.

## Configuration errors

The package root exports `RpcConfigurationError` and its `RpcConfigurationErrorKind` type.
Invalid setup throws this error synchronously, including invalid catalogs or
selections passed to `checkDiscovery`. Dispatcher construction also throws if
reviewed artifacts drift. Standalone `generateContractFiles` in check mode
returns artifact drift as an `Err` instead.
Use `instanceof RpcConfigurationError` and branch on `error.kind`:

- `catalog-invalid`: The OpenRPC or application error catalog is invalid.
  `error.issue` gives its location and reason as `{ where, reason }`.
- `contract-drift`: The supplied web policy, remediation actions, remediation
  descriptions, or checked generator artifacts differ from the catalog.
  `error.drift` is a read-only list of `RpcContractDriftEntry` values. Regenerate
  the contract.
- `config-invalid`: Audit configuration is unusable, a required audit publisher
  is missing, the notifier validator map does not match, a client endpoint is
  not HTTPS, the generator's options are invalid, or the generator cannot emit
  standalone ESM validators.
- `selection-invalid`: An installation selects a reviewed Command at a different
  execution mode.

A selection failure during dispatch still maps to `internal-error`. The testing
peer's `TypeError`s are outside this contract: they simulate transport failures
or report invalid use of the fake.

## Contract generation

`generateContract(document, source)` validates an OpenRPC document against the
[supported profile](openrpc-profile.md) and returns its artifacts keyed by file
name: `contract.ts`, `validators.js`, `validators.d.ts`, `web-policy.ts`, and
`remediation.ts`. Write each entry under its key in one directory so generated
imports resolve. `source` names the catalog in each file's "do not edit" heading.

`remediation.ts` exports `remediationActions` as a read-only map of declaring
Commands to their action names. When at least one Command declares remediation,
`contract.ts` exports `RemediationAction<M>`, the union of the action names for
Command `M`, or `never` if `M` declares none. With no declarations, the map is
empty and the other artifacts are unchanged.

`generateContractFiles({ mode, spec, out })` reads the catalog at `spec`,
generates it with `basename(spec)` as the source, and either writes every
artifact into `out` (`mode: "generate"`, creating the directory) or checks them
without writing (`mode: "check"`). Both modes return a synchronous
`Result<void, Extract<RpcConfigurationError, { kind: "contract-drift" }>>`.
A successful write or a matching check returns `Ok`. If any artifacts are
missing or differ, check mode returns an `Err` with `kind: "contract-drift"`
and a read-only `drift` list of `{ artifact, reason }` entries. `artifact` is
the output path and `reason` is `"missing"` or `"differs"`. The message names
each affected file and ends `run generate`. Reviewed artifacts checked at
runtime use their descriptive name (for example, `web policy`) instead of an
output path.

An invalid catalog or malformed external schema JSON throws `catalog-invalid`
in either mode, before checking or writing artifacts. For malformed JSON,
`issue.where` identifies the input file. Scripts must narrow raw mode arguments
to `"generate" | "check"` before calling the generator. Untyped callers passing
another mode still get `config-invalid` before file access. The generator uses
only Node.js 22 `node:fs` and `node:path` APIs and works from ESM and CommonJS
consumers.

`createExecutor(options)` returns `execute(method, params, trustedContext)`,
a promise of `@forge-ahead/errors` `Result` whose failure is an
`ExecutionFailure<Name>`, `{ kind, data? }`. Its `kind` is one of the
built-in error names (`parse-error`, `invalid-request`, `method-not-found`,
`invalid-params`, `internal-error`, `command-failed`, `forbidden`) or one of
the `errorCatalog` keys, which `createExecutor` infers as `Name`. Without a
catalog, `ExecutionFailure` has only the built-in names; a catalog typed as
`Record<string, …>` admits any string. The caller supplies trusted
context separately from untrusted params; request fields never become context.
`options` holds `handlers`, `inputValidators`, and `outputValidators`, all
keyed by wire method name. A method requires all three entries to be routable.
Handlers return a promise of a semantic `Result`. Unknown handler failures
become `command-failed`; explicit `invalid-params`, `forbidden`, and
`internal-error` keep those sanitized categories. `rpcErrorCatalog` is the
library-owned `@forge-ahead/errors` catalog of protocol and command defaults.
Pass an app-owned `errorCatalog` of named definitions (each with `code` and
`title`) to register failures or override built-in titles while keeping their
codes. Only registered names are returned by the executor; the dispatcher
projects each definition to public `{ code, message }`, never handler details.
App failures must have codes from -32099 through -32002 and titles of 1–120
printable ASCII characters. Invalid definitions fail at construction.
Unmapped failures never expose handler details. Handler exceptions and invalid
successful output become `internal-error`; rejected input becomes
`invalid-params`.

A handler fails with `err(name)`, `err({ name, data })`, or
`err(definition.create(detail))` using a `@forge-ahead/errors` problem catalog
built from the same definitions passed as `errorCatalog`. A created problem is
matched by its registered `code`, not its `type`; unknown codes and codes reserved
for the dispatcher become `command-failed`. None of the problem's members,
including `detail`, `instance`, and extensions, is published. Only the named
object form adds explicit public JSON `data` to the JSON-RPC error (and to
`invoke` failures). Handler inputs still use `name`; the library normalizes
it to `kind` in execution failures. The generated `HandlerMap<Context, Failure>`
constrains `Failure` to these supported forms.

`data.remediation` is reserved on every Command. A hint must be a plain object
with exactly `action` and `message`: the action must be declared for that
Command, and the message must be 1–500 UTF-16 code units with no control
characters (U+0000–U+001F and U+007F–U+009F). An invalid or undeclared hint is
removed without changing the error or the remaining `data`. An emptied object
stays `{}`. Audit events never include hints.

Pass the generated `remediationActions` map to `createExecutor` or
`createDispatcher`; without it, no Command has declared actions. The web
dispatcher and webtrigger use the catalog's `x-error-remediation` declarations
instead. If supplied, `remediationActions` and `remediationDescriptions` must
match the catalog. A description mismatch fails construction with
`reviewed remediation descriptions drift; regenerate contract`. Omitting
`remediationDescriptions` is valid.

All four entry points accept a synchronous `remediation(failure)` callback.
It runs only when a Command with declared actions fails input validation or
web authorization before its handler runs. The callback receives only
`{ method, kind, entry }` and, when `kind` is `forbidden`, `reason` (`denied` or
`unavailable`, as recorded in the authorization audit). `entry` is `execute`,
`invoke`, or `dispatch` (including the webtrigger). Authorization refusal
still takes precedence over input validation. Discovery, authentication,
transport errors, and handler results never invoke this callback.

Return `{ action, message }` or just `{ action }` to use the declared action
description. Standalone executor and dispatcher callers supply the
generated `remediationDescriptions` map alongside `remediationActions` when
using this default; the web entry points read descriptions from the catalog.
For a typed app callback, narrow `method` and check `action` against the generated
`RemediationAction<typeof method>`. Returning `undefined`, throwing, or
producing invalid advice leaves the original failure unchanged. Valid advice
is returned as `data: { remediation: { action, message } }` without changing the
failure kind, code, message, or request ID.

The remaining `data` must be a plain JSON value: null, booleans, strings,
finite numbers, arrays, and plain objects, with no cycles, functions, class
instances, or `undefined`. Invalid `data` fails the call as `internal-error`
without `data`. Reserved names, unregistered names, and thrown exceptions
never produce `data`; the library never copies exception or request content.
`createExecutor` failures carry the same public `data` alongside `kind`.

`createDispatcher(options)` returns `dispatch(request, trustedContext)`, a
promise of one JSON-RPC response. `request` may be a parsed value or a JSON
string. It supports a **single-call subset of JSON-RPC 2.0**, not full
conformance: a single object with exactly `jsonrpc: "2.0"`, nonempty string
`method`, named object `params`, and required string or finite-number `id`.
Empty params objects and empty string IDs are valid. Batches, notifications,
positional arrays, null/non-finite IDs, and extra envelope fields are rejected
before execution. No authentication, exposure policy, HTTP handling, or Forge
context is provided by this in-memory API.

| Condition                                 |             Code | Message          | Response ID                         |
| ----------------------------------------- | ---------------: | ---------------- | ----------------------------------- |
| Malformed JSON string                     |           -32700 | Parse error      | `null`                              |
| Invalid envelope or unsupported form      |           -32600 | Invalid request  | Valid supplied ID, otherwise `null` |
| Unknown or incompletely configured method |           -32601 | Method not found | Supplied ID                         |
| Invalid named params                      |           -32602 | Invalid params   | Supplied ID                         |
| Unmapped handler failure                  |           -32000 | Command failed   | Supplied ID                         |
| Explicit handler denial                   |           -32001 | Not permitted    | Supplied ID                         |
| Mapped application failure                | -32099 to -32002 | App-defined      | Supplied ID                         |
| Exception or invalid successful output    |           -32603 | Internal error   | Supplied ID                         |

Successful calls return `{ "jsonrpc": "2.0", "id": …, "result": … }`.
Error calls return `{ "jsonrpc": "2.0", "id": …, "error": { "code": …,
"message": … } }`. Error messages contain no handler or validator detail.
An output validation failure can occur **after a handler's side effect**;
the dispatcher neither rolls it back nor retries it. IDs correlate responses
only; they do not provide idempotency or replay protection.

## Projecting RPC failures to Problem Details

`resolveRpcProblem(nameOrCode, errorCatalog?, { detail, instance }?)` returns an
`@forge-ahead/errors` `DomainProblemDetails` value, or `undefined` if the name or
code is not registered. Pass the same `errorCatalog` used to configure the
executor or dispatcher. Use `failure.kind` for an executor or notifier failure,
or `failure.code` for a direct web `invoke` failure or a client failure whose
`kind` is `"rpc"`.

Built-in defaults come from `rpcErrorCatalog`. App entries supply their
registered title, code, and optional `type` and `status`. An omitted type uses
`urn:forge-ahead:rpc/<name>`; relative types are resolved under the same base.
Built-in title overrides use the registered code. Invalid catalog definitions
throw the same configuration error as dispatcher construction. Definitions are
validated and captured on first use of a catalog object. To change them, create
and pass a new catalog object.

```ts
import { resolveRpcProblem } from "forge-ahead-rpc";

const problem = resolveRpcProblem(-32602, undefined, {
  detail: "Enter a board name.",
  instance: "/requests/42",
});
```

If `detail` is omitted, it defaults to the registered title. The resolver never
copies failure `data` or a peer's message into Problem Details.

## Outbound notifications

`createNotifier` uses the authoritative OpenRPC catalog and its generated
`notificationValidators`. Construction throws unless the map has exactly one
callable validator for each `x-notifications` declaration and no extra entries.
The generated validators supply the notification names and payload types.

```ts
import { createNotifier } from "forge-ahead-rpc";
import { notificationValidators } from "./generated/validators.js";

const notify = createNotifier({
  catalog,
  validators: notificationValidators,
  send,
});
const result = await notify("publication.published", {
  title: "Release notes",
});
```

`notify` validates `{ jsonrpc: "2.0", method, params }` before calling `send`
once. The envelope has no `id`. The result is `ok` with the value returned or
resolved by `send`. An unknown name returns `err({ kind: "method-not-found" })`;
invalid payloads return `err({ kind: "invalid-params" })`. Neither calls `send`.
A throw or rejection from `send` returns `err({ kind: "send-failed", cause })`,
where `cause` is the original thrown or rejected value. Instead of catching a
rejected `notify` call for delivery failures, check `result.isErr()` and narrow
`result.error.kind`. `NotificationFailure` is exported from `forge-ahead-rpc`.
The app owns delivery, retry, and deduplication policies; the notifier does not
queue or retry. Inbound dispatch still rejects envelopes without an `id`.

For tests, `createRecordingSend()` from `forge-ahead-rpc/testing` returns
`{ send, envelopes }`. Pass `send` to `createNotifier` and read `envelopes` to
inspect deliveries in order. The recording callback returns `undefined`.

## Web-scoped in-memory dispatch

`createWebDispatcher({ catalog, webPolicy, handlers, inputValidators, outputValidators, selection, authorize })` returns `{ publicDocument, dispatch, invoke }`. Supply the authoritative OpenRPC document, generated `webPolicy` from that document, and the same complete handler/validator maps as `createDispatcher`. Construction parses the catalog once, with the generator's checks and messages, and `rpc.discover` serves that parse. A `webPolicy` that differs from the catalog's reviewed policy in any value fails at construction; it cannot widen the reviewed maximum. Criticality comes only from the reviewed `audit` policy: a `critical` method fails with `-32603 Internal error`, without running its handler, unless the caller passes an audit that acknowledges the attempt. There is no opt-out; review a method as `standard` if it does not need an attempt audit. `WebOptions` does not accept the `critical` callback that `createDispatcher` takes. `publicDocument` is the maximum web-eligible OpenRPC view (not current availability); its method set is limited to fully routable methods. `selection(trustedContext)` supplies a trusted per-installation name-to-`asApp`/`asUser` map. If absent, nothing is selected. A name is exposed only when it is web-eligible, routable, selected, and its selected mode matches the reviewed mode. Selection may change between calls. `authorize(method, mode, trustedContext)` is app-owned and defaults to deny; it does not select a different execution mode. For `asUser`, supply `canActAsUser(trustedContext)` to check that Forge can act as the Jira-verified account in trusted context (for example, by checking the app's user impersonation capability for that account). Only an explicit `true` permits execution; absent, false, or throwing checks return `-32001 Not permitted` without falling back to `asApp`. `asApp` does not require a user-context check. The app must bind both this check and the handler's user capability to the same verified account ID; neither may use an ID from params. Authentication as an admin does not override the reviewed mode or app-owned policy.

`dispatch` expects authentication to have already completed. `rpc.discover` accepts empty named params and returns an OpenRPC view of the current selected methods; discovery is not an authorization grant. Unknown and unexposed methods both return `-32601 Method not found`; exposed methods denied by `authorize` return `-32001 Not permitted`. Both views omit internal methods, private extension metadata, and unreferenced component schemas. Do not use this in-memory API as a webtrigger on its own: it provides no authentication, Forge user capability implementation, HTTP ingress, or audit publishing. These are separate integration prerequisites.

### Authorization

`authorize(method, mode, trustedContext)` may return a `boolean` or a
`Promise<boolean>`. The dispatcher awaits it once per request, and only
`true` allows. Without `authorize`, every web Command is denied.

- **Order:** selection, then `authorize`, then `canActAsUser` for `asUser`,
  then the authorization audit event, then params validation and the handler.
  Unselected methods never reach `authorize`.
- **Denials:** a result other than `true` fails with `-32001 Not permitted`
  and is audited as `denied`. The message is the resolved `forbidden` title,
  so an app `errorCatalog` that overrides it changes every denial.
- **Hook failures:** if `authorize` or `canActAsUser` throws or rejects, the
  call fails with `-32001 Not permitted` and is audited as `unavailable`, so
  operators can tell a failed lookup from a policy decision. The exception
  content is never returned or audited.
- **Unpublished authorization audit:** if the `authorization` event cannot be
  published (`emit` throws, rejects, or resolves anything but `true`), the
  decision stands. An allowed call continues and a denied call still fails
  with `-32001 Not permitted`. The same rule applies to `invoke`, `dispatch`,
  and authorized discovery. Only a reviewed-critical method's attempt event
  gates execution.

#### Authorizing discovery

By default, `rpc.discover` is open to every authenticated caller, never calls
`authorize`, and emits no audit event. Set `authorizeDiscovery: true` to run
discovery through `authorize("rpc.discover", "asApp", trustedContext)`.
Discovery makes no product call as the user, so `"asApp"` is passed and
`canActAsUser` is not consulted.

- **Audit:** one `authorization` event for `rpc.discover` with `allowed`,
  `denied`, or `unavailable`, through the same authorization step as
  `invoke`. Discovery emits no `attempt` or `outcome` event. An unpublished
  event does not change the decision.
- **Denials and failures:** fail with `-32001 Not permitted`, including when
  no `authorize` is supplied. Authorization runs before the params check, so a
  denied caller never sees `-32602 Invalid params`.

### Invoking web Commands without framing

`invoke(method, params, trustedContext, audit?)` runs one web Command for a
Forge resolver, Rovo action, or Automation action. It returns a
`Result` instead of a JSON-RPC envelope: success holds the validated result,
and failure holds `{ kind, code, message, data? }`. Match on `kind`, a built-in
error name or a registered application error name. Only `invoke` includes
`kind`; the `dispatch` wire error remains `{ code, message, data? }`. Both
apply the same selection, `authorize`, `canActAsUser` check for `asUser`,
validation, and audit events. `dispatch` also validates the envelope and
answers `rpc.discover`.

- **Unselected, internal, or unknown methods:** fail with `-32601 Method not
  found` and audit authorization as `unknown`.
- **Denied methods:** fail with `-32001 Not permitted` before params are
  validated.
- **Reviewed-critical methods:** always fail with `-32603 Internal error`
  without running the handler unless `audit` acknowledges the attempt.
- **Discovery:** `rpc.discover` cannot be invoked and fails as `method-not-found`.
  Discovery stays a `dispatch` concern. Use `publishedDocument` for the view.

`invoke` trusts its context the same way `dispatch` does. Authentication and
Forge-context checks stay with the caller. Before invoking, the caller must
confirm the invocation belongs to the expected installation, site, and
environment. It must derive the account ID from the Forge invocation context,
never from params or a payload, and confirm it matches the account the context
claims. It must also decide whether a missing account (for example an
app-initiated Automation run) is acceptable for the method. The caller then
builds the trusted handler context from those values only. For an audit
session outside the webtrigger, use `createAuditSession` (see
[Audit sessions outside the webtrigger](#audit-sessions-outside-the-webtrigger))
or any `DispatchAudit` whose `emit` resolves `true` only on acknowledged
delivery. Dispatch treats a missing `audit`, a throw, a rejection, and any
result other than `true` as unpublished. Only the critical attempt fails
closed on that; authorization and outcome events are best-effort.

### Published discovery view

Methods move through four exposure states: **declared** in the catalog, **reviewed** with valid web review metadata, **served** when reviewed and routable (handler plus input and output validators), and **selected** when the installation's trusted selection names a served method at its reviewed execution mode. Authorization is checked for each selected call.

`publishedDocument(catalog, selection?)` returns the OpenRPC document projection without dispatching a request. It publishes the **reviewed maximum** (every reviewed web method), or—when given a selection—the selected subset. A selected reviewed method whose mode differs from its reviewed mode is a configuration error and throws rather than silently disappearing. `createWebDispatcher().publicDocument` publishes the **served maximum** (reviewed methods that are routable); `rpc.discover` publishes the dynamically selected subset of that served maximum. The distinction lets `checkDiscovery` report a reviewed but unroutable method as removed from the deployed endpoint.

- **Reviewed maximum:** omit `selection` to publish every reviewed web method in the catalog.
- **Per-installation view:** pass the same name-to-`asApp`/`asUser` map that `selection(trustedContext)` returns. Only reviewed methods selected at their reviewed mode are published, exactly as `rpc.discover` does.

The view keeps `summary`, `description`, declared `errors`, `x-retryable-errors`, by-name params, results, every supported schema keyword, and the component schemas those methods reference. It omits internal methods, `x-forge-ahead`, method `examples`, other extension or unpublished fields, and unreferenced component schemas. Malformed reviewed metadata, invalid error metadata, invalid or duplicate method names, and a method named `rpc.discover` throw instead of publishing, with the same messages as the generator. The function does not know which methods have handlers; `publicDocument` additionally drops reviewed methods that are not fully routable.

### Deployed discovery check

`checkDiscovery(client, catalog, selection?)` calls `rpc.discover` through a Result-returning client, such as one from `createRpcClient` in `forge-ahead-rpc/client`. It compares the result with `publishedDocument(catalog, selection)`. Pass the installation's `selection` map when the deployment serves a per-installation view; omit it for the reviewed maximum.

The return type is `ResultAsync<{ digest: string }, DiscoveryMismatch | RpcClientFailure>`. Await it and use `isOk()` or `isErr()` to narrow the result, then branch on `result.error.kind` for failures. An invalid local catalog or selection throws `RpcConfigurationError` synchronously, before sending a request. Unexpected exceptions are not converted to Result errors.

- **Match:** the success value is `{ digest }`, where `digest` is `sha256:` plus the hex SHA-256 of the expected view serialized with sorted object keys. Key order does not change it; record it with deployed runs.
- **Mismatch:** the error value is a `DiscoveryMismatch`: `kind: "discovery-mismatch"`, the same `digest`, and `differences`:
  - `added`: method names the endpoint serves that the view lacks.
  - `removed`: expected method names the endpoint does not serve.
  - `changed`: `{ method, parts }` for methods both serve, where `parts` names the differing method members (for example `result` or `params`).
  - `document`: differing top-level members other than `methods` (for example `components` or `info`), plus `methods` when the list is missing, malformed, or has duplicate names.
- **No echo:** the mismatch message and differences carry names only, never response values. Method order is ignored; every other array is compared in order.
- **Client failures:** HTTP, RPC, invalid-response, and transport failures pass through unchanged as `RpcClientFailure` error values.

## Development test profile

`createTestProfileSelection(webPolicy, productionSelection)` returns a trusted selection callback for `createWebDispatcher` or `createWebtrigger`. Pass the generated `webPolicy` and an app-owned `productionSelection(trustedContext)` callback. The compile-time build gate alone controls the profile: a development build selects all reviewed web-eligible methods using their declared execution modes; internal-only methods remain unavailable over HTTP. A production build uses only `productionSelection`, regardless of request or installation settings. Neither profile bypasses authentication, `authorize`, `canActAsUser`, or audit requirements.

The default `bun run build` creates a production bundle with the gate compiled off. `bun run build:development` creates a separate `dist-development/` bundle with the gate compiled on. Install the latter **only in a separate Forge development installation**; never deploy it as a production artifact. Keep the production bundle and installation distinct from the development test profile. `bun run check` builds both before testing. `bun run test:profiles` verifies their exposure differs using existing builds. In-memory `createDispatcher` tests should supply an explicit trusted test principal and exercise every catalog method, including internal-only ones; they do not establish deployed authentication or authorization. A development webtrigger must still use a current Jira-admin authenticator on every request, including discovery, and retain app-owned policy and Forge execution-context checks. No deployment or real Jira verification is claimed by these local tests.

## CloudEvents audit for web ingress

`createWebtrigger` accepts an optional `audit` port with `source` (stable
CloudEvents source URI), `identity(trustedInstallation)` returning
`{ installationId, environment }`, optional `accountId(verifiedPrincipal)`,
`publish(event): Promise<void>`, `onFailure(phase)`, and a positive finite
`timeoutMs`. A reviewed `critical` web method requires this port at adapter
construction. The app must provide a publisher whose resolved promise means
acknowledged delivery; a Forge log line is not an acknowledgement or durable
retention. This library does not implement persistence, retries, or sampling.

Events use CloudEvents 1.0 fields `specversion`, generated UUID `id`,
`source`, `type`, `time`, and `data`. The stable types are
`com.forge-ahead.rpc.authentication`, `.authorization`, `.attempt`, and
`.outcome`. The webtrigger creates one audit session per request, so every
event from that request, from authentication through authorization, attempt,
and outcome, shares one generated `data.correlationId`, and separate requests
get separate IDs. A rejected request (401, 403, or 503) emits only its
authentication event. Data includes
trusted installation/environment, verified account ID when configured, a
reviewed method name where applicable, and a safe `reason` category tied to
the CloudEvents phase:

| Phase            | Allowed reasons                                                    |
| ---------------- | ------------------------------------------------------------------ |
| `authentication` | `authenticated`, `invalid-credentials`, `not-admin`, `unavailable` |
| `authorization`  | `allowed`, `denied`, `unavailable`, `unknown`                      |
| `attempt`        | `started`                                                          |
| `outcome`        | `succeeded`, `failed`                                              |

Raw requests, credentials, email, params, headers, unverified claims, and
exception details are not copied to events or the operator callback. The
app's identity and account-ID extractors must return only trusted, safe IDs.

Authentication and authorization decisions are published best-effort;
a publication failure calls `onFailure` without changing the 401/403/503
or denial. Critical attempts must receive acknowledgement before the handler
starts; publication rejection or timeout returns a sanitized JSON-RPC internal
error without executing it, even if delivery may have occurred. An outcome
publication failure calls `onFailure` but does not turn a successful write
into a retryable error. No rollback, automatic retry, audit completeness,
or durable retention is claimed. In-memory dispatcher tests can run without
a publisher; this does not verify deployed audit security.

The webtrigger classifies each request's authentication into exactly one
outcome, and one table decides its status, authentication audit reason, and
whether `onFailure("authentication")` is called directly:

| Outcome                                                        | Status | Authentication event            | `onFailure`        |
| -------------------------------------------------------------- | ------ | ------------------------------- | ------------------ |
| Installation lookup throws or returns nothing, no credential   | 401    | none (no installation identity) | called             |
| Installation lookup throws or returns nothing, credential sent | 503    | none (no installation identity) | called             |
| No credential                                                  | 401    | `invalid-credentials`           | on publish failure |
| Credential rejected                                            | 401    | `invalid-credentials`           | on publish failure |
| Not an administrator                                           | 403    | `not-admin`                     | on publish failure |
| Authenticator unavailable, throws, or returns an unknown kind  | 503    | `unavailable`                   | on publish failure |
| `authenticated` without an object principal                    | 503    | `unavailable`, no account ID    | on publish failure |
| Authenticated                                                  | 200    | `authenticated`                 | on publish failure |

When a configured port's `identity` throws, no session opens and no event is
emitted. `onFailure("authentication")` is called, a rejected request keeps the
status above, and an authenticated request is rejected with 503 before
dispatch. An `onFailure` callback that throws never changes a status.

### Audit sessions outside the webtrigger

`createAuditSession(port, trustedInstallation, verifiedPrincipal?)` returns the
`DispatchAudit` that the webtrigger creates for each request. Use it when a
Forge resolver, Rovo action, or Automation action calls `dispatch` or `invoke`
directly. The `port` is the same `AuditPort` that `createWebtrigger` accepts.

- **Validation:** an unusable port throws `invalid audit configuration` when
  the session is created, as it does at webtrigger construction.
- **Capture:** the session copies the port, so later changes to it do not
  affect that session.
- **Correlation:** every event from one session shares a generated
  `data.correlationId`. Create one `createAuditSession` per call to get the
  webtrigger's per-request guarantee; reusing a session across calls joins
  their events under one ID.
- **Events:** the session emits the same CloudEvent shape, acknowledgement
  timeout, and `onFailure` behavior as the webtrigger. It does not emit the
  authentication event, because the caller owns authentication.

Pass installation and principal values that the caller has already verified
from the Forge invocation context. `accountId(verifiedPrincipal)` is called
only when a principal is given.

```ts
import { createAuditSession, createWebDispatcher } from "forge-ahead-rpc";

const web = createWebDispatcher(options);

// Forge resolver: call a Command without JSON-RPC framing.
const audit = createAuditSession(auditPort, installation, principal);
const outcome = await web.invoke("note.write", { text }, context, audit);

// Or dispatch a JSON-RPC request with a fresh session.
const response = await web.dispatch(
  request,
  context,
  createAuditSession(auditPort, installation, principal),
);
```

## Forge dynamic webtrigger adapter

Import `createWebtrigger` from `forge-ahead-rpc/webtrigger` (the opt-in
`./webtrigger` package subpath). Supply the same web dispatcher options plus
`installation(forgeContext)` (trusted installation identity),
`authenticate(authorization, installation)` (a fresh verification returning
`{ kind: "authenticated", principal }`, `{ kind: "unauthorized" }`,
`{ kind: "forbidden" }`, or `{ kind: "unavailable" }`), and
`context(installation, principal)` (the trusted handler context). Supply
`selection` explicitly; no selection or missing configuration fails closed.
For **internal-use installations only**, the [consumer fixture's Jira-admin
authenticator](../../examples/tracer/jira-admin-authenticator.ts)
provides a replaceable `createJiraAdminAuthenticator(requestJira)` example;
it is **not exported by this package**. `requestJira(url,
authorization)` is an app-supplied HTTPS Jira transport returning `{ status,
body }`; it must send the Authorization header only to the supplied URL and
must not log or retain it. The trusted installation supplies `jiraSiteUrl`
(an HTTPS site origin), not a request field. On **every** request (including
`rpc.discover`) it calls `/rest/api/3/myself` to verify Basic email/API-token
credentials and obtain Jira's account ID, then calls
`/rest/api/3/mypermissions?permissions=ADMINISTER` using the same credentials.
Only a positive `havePermission: true` permits dispatch; the principal contains
only Jira's verified `accountId`. The app's context factory must pass only that
account ID and trusted installation identity to handlers, not credentials,
email, or raw Jira responses. There is no identity or permission cache.
Malformed Basic and rejected credentials yield generic 401; confirmed
`havePermission: false` yields 403; malformed Jira responses, outages, and
missing trusted site yield sanitized 503. Query parameters and credential-named
fields in JSON-RPC params are rejected with HTTP 400 before authentication.
The app must use HTTPS and configure Forge egress for its trusted Jira site.
Customer-distributed apps and integrations admitting non-admin SaaS callers
must supply and security-review an alternative authenticator; this library
does not issue, store, or rotate credentials.
The adapter does not provide Forge user impersonation: the app must supply
and configure its authenticator, Jira transport, and trusted installation
binding. A webtrigger URL is not an authentication mechanism. Forge's dynamic webtrigger
must pass its request and invocation context to the returned handler; no
manifest or deployment is generated here.

An absent invocation context returns sanitized 503 before installation lookup,
authentication, or dispatch. The installation resolver still owns the
interpretation of a present trusted context.

Ingress checks run in this order: absent context (503), POST only (405), well-formed array-valued
headers and no duplicate `Content-Type` or `Authorization` values even across
header casing (400), `application/json` optionally followed by
`; charset=utf-8` (415), string body (400), at most 65,536 UTF-8 body bytes
(413), no query parameters or credential-named JSON-RPC params (400),
nonempty authorization header (401), trusted configuration and installation
(503), then authentication (401 invalid, 403 denied, 503 unavailable or
exception). A successful authentication is required before
`rpc.discover` or any RPC call. HTTP rejections return
`Content-Type: application/json; charset=utf-8` and a generic JSON
`{"error":"Request rejected"}` body, never a JSON-RPC response or raw
exception. Accepted requests, including JSON-RPC parse, method and validation
errors, return HTTP 200 with the same content type and the JSON-RPC response
body. Response headers use Forge's array-valued format. No retry or rollback
is implied by a 503 after an uncertain operation. The app must ensure its
custom authenticator meets the security requirements of its deployment;
this adapter alone does not claim deployed security validation.

## RPC client

Import from `forge-ahead-rpc/client` to call a Command by name from a test or an
operator script. `createRpcClient(transport)` returns `call(method, params?,
{ id? })`. Omitted params become `{}`. IDs count up from 1 unless the caller
supplies one. `call` returns `ResultAsync<unknown, RpcClientFailure>`. Await
it to get a Result. A successful reply carries the decoded `result` (including
`null`) in `.value`. A successful reply must have HTTP status 200,
`jsonrpc: "2.0"`, the request's ID, and a `result` member without an `error`
member. A generated `Caller` uses the same contract with the Command's
specific result type instead of `unknown`.

Choose a transport:

- **`webtriggerTransport(handle, context, headers?)`:** posts to an in-process
  webtrigger handler with fixed trusted context. Header values may be strings
  or Forge's array-valued form. The handler still performs ingress,
  authentication, and dispatch.
- **`fetchTransport({ endpoint, headers?, timeoutMs?, fetch? })`:** posts to a
  deployed endpoint. The endpoint must be an HTTPS URL, or construction throws
  `RPC endpoint must be an HTTPS URL`. Redirects are refused, and each call is
  aborted after `timeoutMs` (default 10000). `fetch` defaults to the global.

Both send `Content-Type: application/json` unless `headers` overrides it
(`webtriggerTransport` recognizes the override in any letter case). Keep
credentials out of source; read them from the environment in scripts.

```ts
import { createRpcClient, fetchTransport } from "forge-ahead-rpc/client";

const rpc = createRpcClient(
  fetchTransport({
    endpoint: process.env.RPC_ENDPOINT ?? "",
    headers: { Authorization: `Bearer ${process.env.RPC_TOKEN}` },
  }),
);
const result = await rpc.call("document.get", { document: "issue/10042" });
if (result.isErr()) {
  const failure = result.error;
  if (failure.kind === "rpc") console.error(`RPC error ${failure.code}`);
  else console.error(failure.message);
} else {
  console.log(result.value);
}
```

Call failures are Result errors, not Promise rejections. An
`RpcClientFailure` has a `kind` that says what failed:

| `kind`             | Meaning                                             | Extra fields                              |
| ------------------ | --------------------------------------------------- | ----------------------------------------- |
| `http`             | The reply was not HTTP 200                          | `status`                                  |
| `rpc`              | The Command or dispatcher returned a JSON-RPC error | `code`, `error: { code, message, data? }` |
| `invalid-response` | The body was not a valid, correlated JSON-RPC reply | None                                      |
| `transport`        | The transport threw or rejected                     | `cause`                                   |

The error text never quotes the response body. An RPC error's `message` and
`data` are only available on `error`. The test harness `call` from
`forge-ahead-rpc/testing` is this client's `call` over `webtriggerTransport`,
so its IDs count up from 1 per harness unless the caller supplies one, and its
failures have the same kinds, fields, and text as the client's. See
[ADR 0002](../adr/0002-ship-the-rpc-client-from-its-own-entry-point.md).
