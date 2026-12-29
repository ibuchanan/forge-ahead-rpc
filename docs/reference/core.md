# `forge-ahead-rpc` reference

<!-- markdownlint-disable MD013 -->
<!-- cspell:words mypermissions specversion unroutable webtrigger -->

The package root (`src/index.ts`) exports the in-memory runtime. Each section
below documents one module in `src/internal/`.

| Section                                               | Module                         |
| ----------------------------------------------------- | ------------------------------ |
| [Configuration errors](#configuration-errors)         | `configuration-error.ts`       |
| [Executor](#executor)                                 | `executor.ts`, `dispatcher.ts` |
| [Dispatcher](#dispatcher)                             | `dispatch.ts`, `dispatcher.ts` |
| [Remediation](#remediation)                           | `remediation.ts`               |
| [Error catalog](#error-catalog)                       | `errors.ts`                    |
| [Reviewed dispatcher](#reviewed-dispatcher)           | `reviewed-dispatch.ts`         |
| [Published discovery view](#published-discovery-view) | `reviewed-catalog.ts`          |
| [Deployed discovery check](#deployed-discovery-check) | `discovery-check.ts`           |
| [Audit](#audit)                                       | `audit.ts`                     |
| [Notifier](#notifier)                                 | `notifier.ts`                  |
| [Development test profile](#development-test-profile) | `test-profile.ts`              |

## Named signature types

The root also exports:

- `AuditEventFor`, `AuditReasonFor`, `AuditReasonsByPhase`, and `AuditLevel`
  for phase-specific events, reasons, and reviewed policy.
- `JsonRpcId`, `ErrorMember`, `ErrorFailure`, and `BuiltinErrorName` for
  JSON-RPC responses and execution failures.
- `RpcHandler`, `RpcValidator`, and `RemediationOptions` for dispatcher options.
- `OpenRpcMethod`, `OpenRpcSchema`, `OpenRpcError`, and `JsonValue` for OpenRPC
  documents.
- `RpcClient`, `RpcClientFailure`, `RpcCallOptions`, and `RpcError` for
  discovery checks. Use the client entry to construct a client.
- `RpcCatalogIssue`, `RpcConfigurationFailure`, and `RpcConfigurationErrorArgs`
  for configuration error payloads and constructor arguments.
- `WireNotification`, `NotificationValidator`, and
  `NotificationEnvelope<Validators, Name>` for typed notification delivery.
  Omit `Name` to name the union delivered to `send`.

## Configuration errors

The package root exports `RpcConfigurationError` and its `RpcConfigurationErrorKind` type.
Invalid setup throws this error synchronously, including invalid catalogs or
selections passed to `checkDiscovery`. Dispatcher construction also throws if
reviewed artifacts drift. Standalone `generateContractFiles` in check mode
returns artifact drift as an `Err` instead.
Use `instanceof RpcConfigurationError` and branch on `error.kind`:

- `catalog-invalid`: The OpenRPC or application error catalog is invalid.
  `error.issue` gives its location and reason as `{ where, reason }`.
- `contract-drift`: The supplied reviewed policy, remediation actions, remediation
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

## Executor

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
`internal-error` keep those sanitized categories. Pass an app-owned
[`errorCatalog`](#error-catalog) to register more failure names. Only
registered names are returned by the executor. Unmapped failures never expose
handler details. Handler exceptions and invalid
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

The remaining `data` must be a plain JSON value: null, booleans, strings,
finite numbers, arrays, and plain objects, with no cycles, functions, class
instances, or `undefined`. Invalid `data` fails the call as `internal-error`
without `data`. Reserved names, unregistered names, and thrown exceptions
never produce `data`; the library never copies exception or request content.
`createExecutor` failures carry the same public `data` alongside `kind`.

## Dispatcher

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

## Remediation

`data.remediation` is reserved on every Command. A hint must be a plain object
with exactly `action` and `message`: the action must be declared for that
Command, and the message must be 1–500 UTF-16 code units with no control
characters (U+0000–U+001F and U+007F–U+009F). An invalid or undeclared hint is
removed without changing the error or the remaining `data`. An emptied object
stays `{}`. A Command without declared actions never carries a hint, even from
its own handler. Non-object `data`, including `null` and arrays, is left
unchanged. The same hint reaches every entry point: the executor failure,
`invoke`'s failure, the `dispatch` JSON-RPC error, and the webtrigger body.
Audit events never include hints.

Pass the generated `remediationDescriptions` map to `createExecutor` or
`createDispatcher` to declare both action names and their default messages.
An explicit `remediationActions` map still works and takes precedence as the
allowlist. With neither map, no Command has declared actions. Reviewed entry
points use the catalog's `x-error-remediation` declarations instead. If
supplied to a reviewed entry point, either generated map must match the
catalog. A description mismatch fails construction with
`reviewed remediation descriptions drift; regenerate contract`. Omitting
`remediationDescriptions` is valid.

All four entry points accept a synchronous `remediation(failure)` callback.
It runs only when a Command with declared actions fails input validation or
reviewed authorization before its handler runs. The `PreHandlerFailure`
contains `{ method, kind, entry }` and, when `kind` is `forbidden`, `reason`
(`denied` or `unavailable`, as recorded in the authorization audit). `entry`
is `execute`, `invoke`, or `dispatch` (including the webtrigger). Reviewed
`invoke` and `dispatch` also supply the effective `callPath` (default `web`);
standalone `createExecutor` and `createDispatcher` leave it absent.
Authorization refusal still takes precedence over input validation, so a denied call gets the
`forbidden` advice even when its params are invalid. Discovery (including its
own params and `authorizeDiscovery` failures), authentication, transport
errors, malformed envelopes, unknown or unselected methods, internal errors,
and handler results never invoke this callback. It receives no params,
credentials, principal, context, or exception detail, and it cannot admit a
request or run a handler.

Return `{ action, message }` or just `{ action }` to use the declared action
description. Standalone executor and dispatcher callers supply the generated
`remediationDescriptions` map to use this default; reviewed entry points
read descriptions from the catalog.
For a typed app callback, narrow `method` and check `action` against the generated
`RemediationAction<typeof method>`. Returning `undefined`, throwing, or
producing invalid advice leaves the original failure unchanged. Valid advice
is returned as `data: { remediation: { action, message } }` without changing the
failure kind, code, message, or request ID.

## Error catalog

`rpcErrorCatalog` is the library-owned `@forge-ahead/errors` catalog of
protocol and command defaults. Pass an app-owned `errorCatalog` of named
definitions (each with `code` and `title`) to the executor, dispatcher, or web
dispatcher to register failures or override built-in titles while keeping their
codes. The dispatcher projects each definition to public `{ code, message }`,
never handler details. App failures must have codes from -32099 through -32002
and titles of 1–120 printable ASCII characters. Invalid definitions fail at
construction.

### Projecting RPC failures to Problem Details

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

## Reviewed dispatcher

`createReviewedDispatcher({ catalog, reviewedPolicy, handlers, inputValidators, outputValidators, selection, authorize })` returns `{ publicDocument, dispatch, invoke }`. Supply the authoritative OpenRPC document and the same complete handler/validator maps as `createDispatcher`. The generated `reviewedPolicy` is optional; pass it to check the artifact for drift at construction. Construction parses the catalog once, with the generator's checks and messages, and `rpc.discover` serves that parse. A `reviewedPolicy` that differs from the catalog's reviewed policy in any value fails at construction; it cannot widen the reviewed maximum. A `critical` method fails with `-32603 Internal error`, without running its handler, unless the caller passes an audit that acknowledges the attempt. The reviewed `audit` policy sets the minimum. Trusted installation policy may strengthen it through `critical(method, trustedContext)`, which makes a selected, authorized Command critical only when it returns exactly `true`. It cannot weaken a reviewed `critical` method, which is decided without calling it. If it throws, the call fails with `-32603 Internal error` without running the handler, and only the `outcome` event (`failed`) follows authorization. A non-function `critical` throws `config-invalid` at construction. There is no opt-out; review a method as `standard` if it does not need an attempt audit. `publicDocument` is the maximum web-eligible OpenRPC view (not current availability); its method set is limited to fully routable methods. `selection(trustedContext)` supplies a trusted per-installation name-to-`asApp`/`asUser` map. If absent, nothing is selected. A Command is callable only when it declares the call's path, is routable and selected, and its selected mode matches the reviewed mode. Selection may change between calls. `authorize(method, mode, trustedContext)` is app-owned and defaults to deny; it does not select a different execution mode. For `asUser`, supply `canActAsUser(trustedContext)` to check that Forge can act as the Jira-verified account in trusted context (for example, by checking the app's user impersonation capability for that account). Only an explicit `true` permits execution; absent, false, or throwing checks return `-32001 Not permitted` without falling back to `asApp`. `asApp` does not require a user-context check. The app must bind both this check and the handler's user capability to the same verified account ID; neither may use an ID from params. Authentication as an admin does not override the reviewed mode or app-owned policy.

`dispatch` expects authentication to have already completed. `rpc.discover` accepts empty named params and returns an OpenRPC view of the selected, routable Commands that declare `web`, even if `dispatch` is called with another path. Discovery is not an authorization grant. Unknown and unexposed methods both return `-32601 Method not found`; exposed methods denied by `authorize` return `-32001 Not permitted`. Both views omit non-web Commands, private extension metadata (including call paths), and unreferenced component schemas. Do not use this in-memory API as a webtrigger on its own: it provides no authentication, Forge user capability implementation, HTTP ingress, or audit publishing. These are separate integration prerequisites.

### Authorization

`authorize(method, mode, trustedContext)` may return a `boolean` or a
`Promise<boolean>`. The dispatcher awaits it once per request, and only
`true` allows. Without `authorize`, every web Command is denied.

- **Order:** selection, then `authorize`, then the optional `canActAsUser`
  callback and required reader for `asUser`, then declared authorities,
  then one authorization audit event, then params
  validation and the handler.
  Unselected methods never reach `authorize`.
- **Selection failures:** if the installation selection throws or specifies a
  mode that differs from the reviewed policy, `dispatch` and `invoke` record
  one `authorization` event with reason `unavailable` and the requested
  method, then return `-32603 Internal error`. Authorization checks,
  Remediation, the handler, and `attempt` and `outcome` events are skipped.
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
  with `-32001 Not permitted`. A failed selection still returns
  `-32603 Internal error`. The same rule applies to `invoke`, `dispatch`,
  and authorized discovery. Only a reviewed-critical method's attempt event
  gates execution.

#### Command authorities

Declare named checks in `x-forge-ahead.authority`, for example
`["notes:write", "enabled"]`, then regenerate `reviewedPolicy`. Supply each
app-owned check in the reviewed dispatcher's `authorities` map. Import
`Authority<Context>`, `AuthorityInput<Context>`, and `AuthorityDecision` from
`forge-ahead-rpc` to type these checks. An `Authority` receives an
`AuthorityInput` (`{ method, context, reader }`) and returns a boolean
`AuthorityDecision` or a promise of one. The `context` is trusted; `reader`
is a per-call `UserReader` or `undefined`. Checks run in declaration order only
after the previous authorization steps allow. Unused registered checks
never run.

A `UserReader` takes a library- or app-owned relative product path starting
with a single `/` and an optional `AbortSignal`. It returns a promise of
`{ status: number, body: unknown }`. It does not accept a URL. Bind it to
verified credentials and a trusted product base, and refuse redirects.
Pass `{ reader }` after the optional audit session, for example
`dispatch(request, trustedContext, audit, { reader })` or
`invoke(method, params, trustedContext, audit, { reader })`. Pass `undefined`
for the audit argument if there is no session. The input object is optional;
the dispatcher passes the reader to Command Authorities and `asUser`
handlers, never to `asApp` handlers, discovery, audit events, or responses.

Only an explicit `true` (including from a promise) allows the next step.
`false` stops the call as `denied`; any other result, throw, or rejection
stops it as `unavailable`. Both produce `-32001 Not permitted`, feed the
same `forbidden` failure and reason to [Remediation](#remediation), and
appear in the call's single authorization audit event.

The library supplies `jira:administer` without app registration. It checks
Jira's global `ADMINISTER` permission, not site or organization admin status.
For both `asApp` and `asUser` Commands it reads
`/rest/api/3/mypermissions?permissions=ADMINISTER` as the authenticated caller,
once per declaring call, without caching. Only HTTP 200 with an explicit
boolean `permissions.ADMINISTER.havePermission` yields an allow or deny;
a missing reader, failed read, or unexpected response is `unavailable`.

Construction throws `config-invalid` for a missing registered check or a
registry name starting with `jira:`. An authority declaration that is
missing, extra, or reordered in generated `reviewedPolicy` throws
`contract-drift`, like any other reviewed policy drift. The development
selection profile still requires authorization. The trusted in-memory
`createDispatcher` and `createExecutor` do not run authorities.

#### Authorizing discovery

By default, `rpc.discover` is open to every authenticated caller, never calls
`authorize`, and emits no audit event. Set `authorizeDiscovery: true` to run
discovery through `authorize("rpc.discover", "asApp", trustedContext)`. This
option is the `DiscoveryOptions` type, accepted by `createReviewedDispatcher`
and `createWebtrigger`; the Forge resolver and action paths have no discovery
and do not accept it.
Discovery makes no product call as the user, so `"asApp"` is passed and
`canActAsUser` is not consulted. Discovery neither runs authorities nor
publishes their names.

- **Audit:** one `authorization` event for `rpc.discover` with `allowed`,
  `denied`, or `unavailable`, through the same authorization step as
  `invoke`. If installation selection fails for a discovery request with
  empty params, `unavailable` is recorded before `authorize` can run and the
  response is `-32603 Internal error`. Open discovery returns the same error
  without an audit event. Discovery emits no `attempt` or `outcome` event.
  An unpublished event does not change the decision.
- **Denials and failures:** fail with `-32001 Not permitted`, including when
  no `authorize` is supplied. Authorization runs before the params check, so a
  denied caller never sees `-32602 Invalid params`.

### Invoking Commands without framing

`invoke(method, params, trustedContext, audit?, { reader, callPath }?)` runs one
reviewed Command and returns a `Result` instead of a JSON-RPC envelope: success
holds the validated result, and failure holds `{ kind, code, message, data? }`.
Match on `kind`, a built-in error name or a registered application error name.
`createReviewedDispatcher` infers the union from the keys of an inline
`errorCatalog`, or just the built-in names when no catalog is supplied.
Use `ReviewedInvokeFailure<ApplicationName>` to name the failure type explicitly.
A catalog already typed with arbitrary string keys keeps `kind: string`.
Only `invoke` includes `kind`; the wire error from
`dispatch(request, trustedContext, audit?, { reader, callPath }?)` remains
`{ code, message, data? }`. `dispatch` also validates the envelope and answers
`rpc.discover`.

Both accept `callPath: CallPath` (`"web" | "resolver" | "action"`) in the
optional per-call options after `audit`. The type is exported from the package
root and `forge-ahead-rpc/webtrigger`. Omit `callPath` to use `"web"`.
For example, `invoke(method, params, trustedContext, undefined, { callPath: "resolver" })`
can reach a resolver-only Command if the remaining checks allow it; omitting
`callPath` cannot. A trusted adapter or integration supplies the path, not
request data. The HTTP webtrigger always supplies `"web"`.

Both apply the same selection, `authorize`, `canActAsUser` check for `asUser`,
Authorities, validation, and audit events on every path. Supply a callable
reader bound to the verified caller for `asUser`; the dispatcher hands it to
the handler as `context.user.request`. A missing or non-function reader fails
with `forbidden`; `canActAsUser` can restrict admission further but cannot
replace the reader.

- **Undeclared path, unselected, internal, or unknown methods:** fail with
  `-32601 Method not found` and audit authorization as `unknown`. An undeclared
  path is refused before selection, `authorize`, or Authorities run; where
  observed, the gate is `binding`.
- **Denied methods:** fail with `-32001 Not permitted` before params are
  validated.
- **Critical methods** (reviewed or strengthened by `critical`): always fail
  with `-32603 Internal error` without running the handler unless `audit`
  acknowledges the attempt.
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
[Audit sessions](#audit-sessions))
or any `DispatchAudit` whose `emit` resolves `true` only on acknowledged
delivery. Dispatch treats a missing `audit`, a throw, a rejection, and any
result other than `true` as unpublished. Only the critical attempt fails
closed on that; authorization and outcome events are best-effort.

## Published discovery view

Methods move through four exposure states: **declared** in the catalog, **reviewed** with valid policy and at least one declared call path, **served** when reviewed and routable (handler plus input and output validators), and **selected** when the installation's trusted selection names a served method at its reviewed execution mode. Authorization is checked for each selected call. Discovery projects only the `web` path.

`publishedDocument(catalog, selection?)` returns the OpenRPC document projection without dispatching a request. It publishes the **reviewed maximum** (every reviewed web method), or—when given a selection—the selected subset. A selected reviewed method whose mode differs from its reviewed mode is a configuration error and throws rather than silently disappearing. `createReviewedDispatcher().publicDocument` publishes the **served maximum** (routable methods that declare `web`); `rpc.discover` publishes the dynamically selected subset of that served maximum. The distinction lets `checkDiscovery` report a reviewed but unroutable method as removed from the deployed endpoint.

- **Reviewed maximum:** omit `selection` to publish every reviewed web method in the catalog.
- **Per-installation view:** pass the same name-to-`asApp`/`asUser` map that `selection(trustedContext)` returns. Only reviewed methods selected at their reviewed mode are published, exactly as `rpc.discover` does.

The view keeps `summary`, `description`, declared `errors`, `x-retryable-errors`, by-name params, results, every supported schema keyword, and the component schemas those methods reference. It omits internal methods, `x-forge-ahead`, method `examples`, other extension or unpublished fields, and unreferenced component schemas. Malformed reviewed metadata, invalid error metadata, invalid or duplicate method names, and a method named `rpc.discover` throw instead of publishing, with the same messages as the generator. The function does not know which methods have handlers; `publicDocument` additionally drops reviewed methods that are not fully routable.

## Deployed discovery check

Deploy and CI scripts can import `checkDiscovery` from the standalone
[`forge-ahead-rpc/discovery`](discovery.md) entry. The root export is unchanged.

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

## Audit

An `AuditPort` has `source` (stable CloudEvents source URI),
`identity(trustedInstallation)` returning `{ installationId, environment }`,
optional `accountId(verifiedPrincipal)`, `publish(event): Promise<void>`,
`onFailure(phase)`, and a positive finite `timeoutMs`. The app must provide a publisher whose resolved promise means
acknowledged delivery; a Forge log line is not an acknowledgement or durable
retention. This library does not implement persistence, retries, or sampling.

Events use CloudEvents 1.0 fields `specversion`, generated UUID `id`,
`source`, `type`, `time`, and `data`. The stable types are
`com.forge-ahead.rpc.authentication`, `.authorization`, `.attempt`, and
`.outcome`. Every event from one [audit session](#audit-sessions) shares one
generated `data.correlationId`. Data includes trusted installation/environment,
verified account ID when configured, a reviewed method name where applicable,
and a safe `reason` category tied to the CloudEvents phase:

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
error without executing it. The timeout bounds the wait for acknowledgement;
it does not cancel publication. A missing acknowledgement does not mean the
sink did not receive the event, and a late acknowledgement does not run the
blocked Command.

An outcome publication failure calls `onFailure` but does not turn a
successful write into a retryable error. No rollback, automatic retry, audit
completeness, or durable retention is claimed. In-memory dispatcher tests can
run without a publisher; this does not verify deployed audit security.

### Audit sessions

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
import { createAuditSession, createReviewedDispatcher } from "forge-ahead-rpc";

const web = createReviewedDispatcher(options);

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

## Notifier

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

Use [`createRecordingSend`](testing.md#recording-notification-delivery) to
inspect deliveries in tests.

## Development test profile

`createTestProfileSelection(reviewedPolicy, productionSelection)` returns a trusted selection callback for `createReviewedDispatcher` or `createWebtrigger`. Pass the generated `reviewedPolicy` and an app-owned `productionSelection(trustedContext)` callback. The compile-time build gate alone controls the profile: a development build selects all reviewed web-eligible methods using their declared execution modes; internal-only methods remain unavailable over HTTP. A production build uses only `productionSelection`, regardless of request or installation settings. Neither profile bypasses authentication, `authorize`, `canActAsUser`, or audit requirements.

The published `forge-ahead-rpc` package always uses `productionSelection`.
There is no package export or runtime setting that enables the development
profile. From a source checkout, `bun run build` creates the production
bundle and `bun run build:development` creates the separate, unpackaged
`dist-development/` bundle with the gate compiled on. Install the latter **only in a separate Forge development installation**; never deploy it as a production artifact. Keep the production bundle and installation distinct from the development test profile. `bun run check` builds both before testing. `bun run test:profiles` verifies their exposure differs using existing builds. In-memory `createDispatcher` tests should supply an explicit trusted test principal and exercise every catalog method, including internal-only ones; they do not establish deployed authentication or authorization. A development webtrigger must still use a current Jira-admin authenticator on every request, including discovery, and retain app-owned policy and Forge execution-context checks. No deployment or real Jira verification is claimed by these local tests.
