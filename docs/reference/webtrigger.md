# `forge-ahead-rpc/webtrigger` reference

<!-- markdownlint-disable MD013 -->
<!-- cspell:words mypermissions webtrigger -->

`src/webtrigger.ts` exports the Forge dynamic webtrigger adapter. It composes
the [reviewed dispatcher](core.md#reviewed-dispatcher) with HTTP ingress and
authentication.

The adapter exports `WebtriggerEnvironmentOptions`, `JiraBasicFetch`, and
`JiraAuthenticationResult`. It also re-exports types used in its options:

- `ObservationOptions`, `CommandObserver`, `CommandObservation`,
  `CommandStarted`, `CommandFinished`, `CallPath`, `ObservationGate`, and
  `ObservationOutcome` (also exported from `forge-ahead-rpc`).
- `AuditPort`, `AuditEvent`, `AuditEventFor`, `AuditPhase`, `AuditReasonFor`,
  and `AuditReasonsByPhase`.
- `ReviewedOptions`, `DispatcherOptions`, `RpcHandler`, `RpcValidator`,
  `RemediationOptions`, and `PreHandlerFailure`.
- `Authority`, `AuthorityInput`, `AuthorityDecision`, `ExecutionMode`,
  `AuditLevel`, `ReviewedPolicy`, and `ReviewedPolicyTable`.
- `OpenRpcDocument`, `OpenRpcMethod`, `OpenRpcSchema`, `OpenRpcError`,
  `ErrorMember`, and `JsonValue`.

## Forge dynamic webtrigger adapter

Import `createWebtrigger` from `forge-ahead-rpc/webtrigger` (the opt-in
`./webtrigger` package subpath). Supply the same `ReviewedOptions` and
`DiscoveryOptions` as the reviewed dispatcher, plus
`installation(forgeContext)` (trusted installation identity),
`authenticate(authorization, installation)` (a fresh verification returning
`{ kind: "authenticated", principal }`, `{ kind: "unauthorized" }`,
`{ kind: "forbidden" }`, or `{ kind: "unavailable" }`), and
`context(installation, principal, callPath)` (the trusted base context).
The context factory may be asynchronous. If it throws, rejects, or returns
`null` or `undefined`, the request fails with HTTP 503 before dispatch.
This adapter always passes `callPath: "web"` to both the context factory and
reviewed dispatch. A Command must include `web` in its
[`callPath` declaration](openrpc-profile.md) to be reachable over HTTP. Commands without that path return
`-32601 Method not found` before selection, authorization, or Authorities run.
`rpc.discover` lists only selected, routable Commands that declare `web` and
never publishes call paths. Supply `selection` explicitly; no selection or
missing configuration fails closed.
An app-supplied authenticator is the primary route. The app owns the
security review and trusted installation binding. The adapter does not
provide Forge user impersonation or issue, store, or rotate credentials.
A webtrigger URL is not an authentication mechanism. Forge's dynamic
webtrigger must pass its request and invocation context to the returned
handler; no manifest or deployment is generated here.

### Jira Basic admission (optional)

For Jira app development, import `jiraBasicAuthenticator` and
`jiraSiteInstallation` from `forge-ahead-rpc/webtrigger`. Pass
`installation: jiraSiteInstallation`, `authenticate: jiraBasicAuthenticator()`,
and an [environment gate](#environment-gate) to `createWebtrigger`. This is
the only supported configuration for the library's Basic route: it defaults
to `DEVELOPMENT`, admits `STAGING` only by explicit opt-in, and never admits
`PRODUCTION`.

`jiraSiteInstallation(context)` accepts a Jira site ARI of the form
`ari:cloud:jira::site/{cloudId}` in Forge's trusted `installContext`. It
returns `JiraSiteInstallation` (`{ cloudId, apiBase }`), with `apiBase` set to
`https://api.atlassian.com/ex/jira/{cloudId}`, or `undefined` if the context
is missing or unsupported. Do not populate `installContext` from the HTTP
request. The app must declare `api.atlassian.com` as a backend fetch domain
in its Forge manifest.

On every admitted HTTP request, including `rpc.discover`, the Basic
authenticator verifies a canonical UTF-8 Basic email/API-token header with
one `GET {apiBase}/rest/api/3/myself`, forwarding the original header and
refusing redirects. `JiraBasicAuthenticatorOptions` accepts `fetch` (defaults
to global `fetch`) and `wrap(fetch)` for app-owned timeouts, budgets, or retry
classification. No timeout or cache is built in.

| Condition                                                                                                    | `JiraBasicAuthenticationResult.kind`                          | HTTP             |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ---------------- |
| Malformed Basic header (no Jira call)                                                                        | `unauthorized`                                                | 401              |
| Jira responds 401 or 403                                                                                     | `unauthorized`                                                | 401              |
| Jira responds 200 with a valid `accountId`, but `active` is not `true` or `accountType` is not `atlassian`   | `unauthorized`                                                | 401              |
| Jira responds 200 with a nonempty `accountId`, `accountType: "atlassian"`, and `active: true`                | `authenticated` (principal `{ accountId }` and a user reader) | Continues to RPC |
| Other status, redirect, missing `accountId`, malformed or non-JSON body, or a fetch, abort, or wrapper error | `unavailable`                                                 | 503              |

Basic admission never returns `forbidden` or checks Jira permissions itself.
Declare an Authority such as `jira:administer` on the Commands that require
it; that Authority checks permissions using the caller-scoped reader. An
admitted caller denied by a Command Authority gets JSON-RPC `-32001 Not
permitted` over HTTP 200, not an HTTP 403 at admission.

`createWebtrigger` throws `RpcConfigurationError` with `kind: "config-invalid"`
if the Basic authenticator has no `environment` option, or if any Command in
the reviewed policy lacks `x-forge-ahead.authority` (even if not selected).

`jiraBasicAuthenticator()` returns a `WebtriggerAuthenticator`
(`{ name, authenticate, requires }`), not a bare function. `requires` carries
those two construction requirements (`environment-gate` and
`command-authority`). To wrap the authenticator, build a new object that
keeps `requires`. Passing a function that calls the object fails closed with
HTTP 503. An app authenticator can declare the same requirements by passing
its own `WebtriggerAuthenticator`. A bare function declares none. To customize
only the Basic authenticator's fetch, use the `wrap` option.

### User reader

An authenticator may optionally return `{ kind: "authenticated", principal,
reader }`. Bind the [`UserReader`](core.md#command-authorities) to the
verified caller for that request. The adapter passes `{ reader }` to the
reviewed dispatcher. The dispatcher supplies it to Command Authorities and,
after admission, adds `context.user.request` to a shallow copy of the base
context for `asUser` handlers only. Use a plain base context object and leave
`user` to the dispatcher. It does not hand the reader to `asApp` handlers,
`rpc.discover`, the context factory, or audit publishers, and does not cache
it or include it in responses.

`jiraBasicAuthenticator()` binds this reader automatically. An `asUser`
handler can call `await context.user.request("/rest/api/3/myself")`; it
gets the Jira status and body, not the credential. Use the generated
`ReviewedHandlerMap` to type handlers by execution mode. `asUser` calls without
a bound reader fail with `-32001 Not permitted`, even if `canActAsUser`
returns `true`. If supplied, `canActAsUser` is an additional check that must
return `true`. Omit the `reader` property from the authentication result
when there is no reader. A present non-function value yields HTTP 503 and
the `unavailable` authentication audit reason, just like a malformed principal.

See [Read Jira as the verified caller](../how-to/how-to.md#read-jira-as-the-verified-caller)
for a Basic admission example.

### Environment gate

To restrict a webtrigger to non-production environments, pass
`environment: { read, allow? }` to `createWebtrigger`. Supply a synchronous
`read()` returning the Forge environment type, for example
`() => getAppContext().environmentType` from your app. The gate works with
any installation resolver and authenticator, including a Confluence app's
own authenticator, and does not import the Forge API.
Without the option, admission is unchanged.

`allow` defaults to `["DEVELOPMENT"]`. It must be a nonempty list of
`DEVELOPMENT` and/or `STAGING` without duplicates. `PRODUCTION`, any other
value, duplicates, and an empty list throw `RpcConfigurationError` with
`kind: "config-invalid"` at construction. The comparison is case-sensitive.
A value outside the allowlist, a non-string value, or a throwing `read()`
returns the fixed HTTP 403 before reading the request or invocation context.

An omitted (`undefined`) invocation context returns sanitized HTTP 503 before
HTTP ingress, without an authentication event or `onFailure` call. An explicit
`null` passes that check, but if HTTP ingress succeeds it is treated as a missing
installation: HTTP 401 without a credential or 503 with one, and
`onFailure("authentication")` is called. The installation resolver is not called
in either case; it still owns the interpretation of a present trusted context.

Admission checks run in this order: environment gate when configured (403),
absent context (503), POST only (405), well-formed array-valued
headers and no duplicate `Content-Type` or `Authorization` values even across
header casing (400), `application/json` optionally followed by
`; charset=utf-8` (415), string body (400), at most 65,536 UTF-8 body bytes
(413), no query parameters or credential-named JSON-RPC params (400),
then trusted installation lookup (503 if lookup fails with credentials,
401 otherwise). Authentication then requires a nonempty authorization
header (401) and checks the credential (401 invalid, 403 denied by an
app-supplied authenticator, 503 unavailable or exception). After successful
authentication, the adapter constructs the trusted handler context (503 if
unavailable) before dispatching `rpc.discover` or an application Command. HTTP rejections return
`Content-Type: application/json; charset=utf-8` and a generic JSON
`{"error":"Request rejected"}` body, never a JSON-RPC response or raw
exception. Accepted requests, including JSON-RPC parse, method and validation
errors, return HTTP 200 with the same content type and the JSON-RPC response
body. Response headers use Forge's array-valued format. No retry or rollback
is implied by a 503 after an uncertain operation. The app must ensure its
custom authenticator meets the security requirements of its deployment;
this adapter alone does not claim deployed security validation.

### Non-storable responses

Declare `x-forge-ahead.response: { "store": false }` on a reviewed
Command and regenerate the reviewed policy. Once HTTP ingress reads that Command
name, `createWebtrigger` adds `Cache-Control: ["no-store"]` to every response,
including authentication and validation failures. It does not read a body
that an earlier gate would skip. If the body cannot be parsed or the Command
has no declaration, the response does not get this header. The declaration is not part of
`rpc.discover`.

In-process `invoke()` has no HTTP response headers. UI Kit can use it
normally. Contract generation now rejects a non-storable Command that
declares the `action` call path. This rule was previously enforced in app
review because Rovo and Automation can retain or forward the response. App
review still needs to catch custom action wiring that calls `invoke()`
through another path. This declaration does not change audit or app storage.

## Audit

`createWebtrigger` accepts an optional [`audit` port](core.md#audit). A
reviewed `critical` web method, or a `critical` installation callback (see
[Reviewed dispatcher](core.md#reviewed-dispatcher)), requires this port at adapter
construction. Supply the callback even when it returns `false` for every
method today; construction checks for the callback, not its answers.

The webtrigger creates at most one audit session per request, so every event from that
request, from authentication through authorization, attempt, and outcome,
shares one generated `data.correlationId`, and separate requests get separate
IDs. If a request is rejected before dispatch after opening an audit session,
it emits only its authentication event. Environment refusals never open an
audit session.

If installation selection fails after authentication, an `authenticated`
event is followed by one `authorization` event with reason `unavailable`
and the requested method, under the same correlation ID. No `attempt` or
`outcome` follows. The response is HTTP 200 with `-32603 Internal error`,
even if publishing the authorization event fails. For `rpc.discover`, the
selection failure is audited only when `authorizeDiscovery` is enabled.

The following outcomes determine the HTTP status, authentication audit reason,
and whether `onFailure("authentication")` is called directly:

| Outcome                                                        | Status                | Authentication event                     | `onFailure`        |
| -------------------------------------------------------------- | --------------------- | ---------------------------------------- | ------------------ |
| Readable environment outside `allow`                           | 403                   | none                                     | not called         |
| Environment reader throws or returns a non-string              | 403                   | none                                     | called             |
| Forge invocation context omitted                               | 503                   | none                                     | not called         |
| HTTP ingress rejected                                          | 400, 405, 413, or 415 | none                                     | not called         |
| Explicit `null` Forge context, no credential                   | 401                   | none (no installation identity)          | called             |
| Explicit `null` Forge context, credential sent                 | 503                   | none (no installation identity)          | called             |
| Installation lookup throws or returns nothing, no credential   | 401                   | none (no installation identity)          | called             |
| Installation lookup throws or returns nothing, credential sent | 503                   | none (no installation identity)          | called             |
| No credential                                                  | 401                   | `invalid-credentials`                    | on publish failure |
| Credential rejected                                            | 401                   | `invalid-credentials`                    | on publish failure |
| Not an administrator                                           | 403                   | `not-admin`                              | on publish failure |
| Authenticator unavailable, throws, or returns an unknown kind  | 503                   | `unavailable`                            | on publish failure |
| `authenticated` without an object principal                    | 503                   | `unavailable`, no account ID             | on publish failure |
| Audit session fails after rejected authentication              | 401, 403, or 503      | none                                     | called             |
| Audit session fails after successful authentication            | 503                   | none                                     | called             |
| Authentication event cannot be published for a rejected caller | 401, 403, or 503      | attempted with the authentication reason | called             |
| Handler context unavailable or dispatch fails outside JSON-RPC | 503                   | `authenticated`                          | on publish failure |
| Authenticated and dispatch returns a JSON-RPC response         | 200                   | `authenticated`                          | on publish failure |

When a configured port's `identity` throws, no session opens and no event is
emitted. `onFailure("authentication")` is called, a rejected request keeps the
status above, and an authenticated request is rejected with 503 before
dispatch. An `onFailure` callback that throws never changes a status.

## Observation

Pass `observe: { observers, refused? }` to `createWebtrigger` for call
telemetry, such as metrics or traces. Observation is not audit. It does not
replace the [audit port](#audit), is never acknowledged, and never gates a
call. Without the option, nothing changes.

Each request produces exactly two events, passed to every observer in order:

- **`started`:** `{ phase, callPath, correlationId }`, sent when the handler
  is entered, before the environment gate. Gated-off requests are observed
  too.
- **`finished`:** `{ phase, callPath, correlationId, outcome, httpStatus?,
  durationMs, code?, gate?, method?, mode? }`, sent before the response is
  returned or, if JSON-RPC response serialization throws, before the invocation
  rejects. In the latter case no HTTP response can be returned. The event is
  `failed` and omits `httpStatus`, `code`, and `gate`. It includes neither the
  result nor exception details. The original serialization error still rejects
  the invocation, and the Command's already-settled audit outcome is unchanged.

`callPath` is `"web"`. `correlationId` is generated per request. When an audit
session opens for that request, its events carry the same
`data.correlationId`. `durationMs` is the elapsed milliseconds as a
non-negative number. `code` is the JSON-RPC error code of an HTTP 200 error
response. `method` and `mode` are present only once a selected Command, or
`rpc.discover`, has been bound. A method name the caller sent that is unknown
or unselected is never reported.

`outcome` is `succeeded`, `refused` (the caller should change something), or
`failed` (the app, platform, or configuration should). `gate` names the
admission step that stopped the call. It is absent once the handler has run,
and for failures outside admission.

| Stopped by                                                            | `httpStatus`       | `gate`         | `outcome`             |
| --------------------------------------------------------------------- | ------------------ | -------------- | --------------------- |
| Environment outside `allow`                                           | 403                | `environment`  | `refused`             |
| Environment unreadable                                                | 403                | `environment`  | `failed`              |
| Forge invocation context omitted                                      | 503                | `installation` | `failed`              |
| HTTP ingress                                                          | 400, 405, 413, 415 | `input`        | `refused`             |
| Installation missing or lookup failed                                 | 401 or 503         | `installation` | `failed`              |
| Authentication rejected or denied                                     | 401 or 403         | `identity`     | `refused`             |
| Authentication unavailable, or audit session failed after a rejection | 401, 403, or 503   | `identity`     | `failed`              |
| Audit session failed after authentication, or context unavailable     | 503                | none           | `failed`              |
| JSON-RPC parse error, invalid request, or invalid params              | 200                | `input`        | `refused`             |
| Method unknown, unselected, or not declared for `web`                 | 200                | `binding`      | `refused`             |
| Installation selection failed for a Command or authorized discovery   | 200                | `binding`      | `failed`              |
| Installation selection failed for default discovery                   | 200                | none           | `failed`              |
| `authorize`, `canActAsUser`, or an Authority denied or unavailable    | 200                | `authority`    | `refused`             |
| Handler, output validation, or critical attempt audit                 | 200                | none           | by error name (below) |
| Success                                                               | 200                | none           | `succeeded`           |

Discovery still goes through web admission and never runs a Command handler.
If installation selection throws for `rpc.discover` with empty params, both
policies return the same `-32603 Internal error` and report a `failed`
observation with `method: "rpc.discover"` and no `mode`. Only with
`authorizeDiscovery: true` does the observation include `gate: "binding"`
and the adapter attempt an `authorization` audit event with reason
`unavailable`. The default policy omits the gate and does not attempt an
authorization audit event; the authentication audit is unchanged.

Built-in `parse-error`, `invalid-request`, `method-not-found`,
`invalid-params`, and `forbidden` errors are `refused`, including when a
handler reports them. Every other error is `failed`, unless its application
error name is listed in `refused`. `refused` accepts only names from the
webtrigger's `errorCatalog` that are not built-in names. An invalid
`observe` value, a non-function observer, or an unlisted `refused` name throws
`RpcConfigurationError` with `kind: "config-invalid"` at construction.

Events never carry params, results, credentials, the principal or account ID,
error messages, or exception detail. Each event is frozen, and observers are
called synchronously and not awaited. A throwing observer, or one whose
returned promise rejects, is ignored. Later observers still run, and the
response, status, and audit events are unchanged.
