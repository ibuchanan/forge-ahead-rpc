# `forge-ahead-rpc/webtrigger` reference

<!-- markdownlint-disable MD013 -->
<!-- cspell:words mypermissions webtrigger -->

`src/webtrigger.ts` exports the Forge dynamic webtrigger adapter. It composes
the [web dispatcher](core.md#web-dispatcher) with HTTP ingress and
authentication.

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

### User reader

An authenticator may optionally return `{ kind: "authenticated", principal,
reader }`. Bind the [`UserReader`](core.md#command-authorities) to the
verified caller for that request. The adapter passes the reader only to
Command authorities such as [`jira:administer`](core.md#command-authorities);
it is not cached and does not enter the context factory, handlers, audit
events, or responses. Omit the `reader` property when there is no reader.
A present non-function value yields HTTP 503 and the `unavailable`
authentication audit reason, just like a malformed principal.

### Environment gate

To restrict a webtrigger to non-production environments, pass
`environment: { read, allow? }` to `createWebtrigger`. Supply a synchronous
`read()` returning the Forge environment type, for example
`() => getAppContext().environmentType` from your app. The gate works with
any installation resolver and authenticator and does not import the Forge API.
Without the option, admission is unchanged.

`allow` defaults to `["DEVELOPMENT"]`. It must be a nonempty list of
`DEVELOPMENT` and/or `STAGING` without duplicates. `PRODUCTION`, any other
value, duplicates, and an empty list throw `RpcConfigurationError` with
`kind: "config-invalid"` at construction. The comparison is case-sensitive.
A value outside the allowlist, a non-string value, or a throwing `read()`
returns the fixed HTTP 403 before reading the request or invocation context.

An absent invocation context returns sanitized 503 before installation lookup,
authentication, or dispatch. The installation resolver still owns the
interpretation of a present trusted context.

Admission checks run in this order: environment gate when configured (403),
absent context (503), POST only (405), well-formed array-valued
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

## Audit

`createWebtrigger` accepts an optional [`audit` port](core.md#audit). A
reviewed `critical` web method requires this port at adapter construction.

The webtrigger creates at most one audit session per request, so every event from that
request, from authentication through authorization, attempt, and outcome,
shares one generated `data.correlationId`, and separate requests get separate
IDs. If a request is rejected after opening an audit session, it emits only
its authentication event. Environment refusals never open an audit session.

The following outcomes determine the HTTP status, authentication audit reason,
and whether `onFailure("authentication")` is called directly:

| Outcome                                                        | Status | Authentication event            | `onFailure`        |
| -------------------------------------------------------------- | ------ | ------------------------------- | ------------------ |
| Readable environment outside `allow`                           | 403    | none                            | not called         |
| Environment reader throws or returns a non-string              | 403    | none                            | called             |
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
