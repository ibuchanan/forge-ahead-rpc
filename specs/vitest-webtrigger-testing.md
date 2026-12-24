# Add Vitest-friendly JSON-RPC webtrigger test helpers

<!-- cspell:words supplychain Vitest webtrigger -->

## Problem Statement

Forge app developers testing JSON-RPC over a dynamic webtrigger have to keep
rebuilding request fixtures, separating HTTP failures from RPC failures, and
mocking the remote side of outbound calls. This plumbing adds lines and hides
what each test is trying to prove. In `explore-supplychain-graph`, the
Development loopback makes it useful to exercise Commands that will eventually
run across installations. Local tests need a similarly quick feedback loop
without deploying to Forge, using real credentials, or mutating a site.

A general JSON-RPC runner is not the answer: the library has an intentional
single-call inbound subset and a Forge-specific HTTP contract. A peer service
consumed by a Forge app may support more of JSON-RPC 2.0 than this library
accepts inbound.

## Solution

Provide opt-in helpers for ordinary Node.js Vitest suites. After shared setup,
a successful inbound test should need one call with the method and params,
then its domain assertion. An outbound test should declare what the peer does
without building a `Response` or wiring an abort listener. Local loopback
should use the same outbound fake, with a webtrigger fixture in place of a
scripted reply. Keep raw request and response controls available for tests
whose subject is the wire contract.

Use the actual dynamic webtrigger handler by default, with the dispatcher,
executor, or Command handler for narrower tests. A deployed Development
loopback remains a separate app-owned test. Success means fewer lines of test
plumbing even after counting shared setup, not just moving that plumbing into
another app-owned wrapper.

## User Stories

1. As a Forge app developer, I want to run the helpers with my existing Vitest
   setup, so that I do not have to adopt another runner.
2. As a Forge app developer, I want to invoke my actual dynamic webtrigger
   handler with Forge-shaped input, so that I can test ingress and the response
   contract without deploying.
3. As a Forge app developer, I want to invoke the dispatcher without HTTP
   framing, so that I can isolate RPC routing and envelope behavior.
4. As a Command author, I want to test my handler or the executor with explicit
   params and trusted context, so that I can isolate semantic outcomes from RPC
   framing.
5. As a Command author, I want to send named params with optional fields present
   or omitted, so that I can verify the generated validator and handler agree.
6. As a Command author, I want to assert that a schema-allowed `null` result is
   a success, so that it is not mistaken for a missing response.
7. As a Forge app developer, I want to send raw malformed JSON without a helper
   correcting it, so that I can verify parse errors and their response IDs.
8. As a Forge app developer, I want to send positional arrays and envelopes
   without `params`, so that I can verify the inbound subset is not silently
   broadened.
9. As a Forge app developer, I want to send an otherwise valid call without an
   ID, so that I can verify inbound notification rejection without executing a
   Command.
10. As a Forge app developer, I want to send empty and mixed batches, so that I
    can verify neither executes any inbound Commands.
11. As a Forge app developer, I want to distinguish invalid requests, unknown
    methods, invalid params, and internal errors, so that I can assert the
    documented codes and IDs.
12. As a Forge app developer, I want to assert sanitized application errors, so
    that internal exception details or handler-supplied data never become the
    public contract.
13. As a Forge app developer, I want HTTP status, headers, and body to remain
    observable, so that I can distinguish ingress rejection from an HTTP 200
    carrying an RPC error.
14. As a Forge app developer, I want to provide trusted invocation context
    separately from wire input, so that my tests exercise the installation
    boundary rather than bypass it.
15. As a Forge app developer, I want tests for authentication before dispatch
    and parse-error reporting, so that the harness preserves the real ingress
    behavior.
16. As a Forge app developer, I want to test discovery and method exposure
    through the real webtrigger, so that local fixtures do not accidentally
    grant access.
17. As a Forge app developer, I want to inject an outbound transport fake per
    test, so that ordinary tests neither contact external services nor patch
    unrelated fetch calls.
18. As an RPC consumer developer, I want to inspect the outbound method,
    headers, body, and ID, so that I can verify what the client actually sends.
19. As an RPC consumer developer, I want to script a peer that accepts named,
    positional, or omitted params, so that I can test client interoperability
    independently of Forge ingress restrictions.
20. As an RPC consumer developer, I want to model a notification with no
    JSON-RPC response object, so that my client does not require an RPC body for
    that exchange.
21. As an RPC consumer developer, I want to script mixed batch responses and the
    empty-batch error from an external peer, so that I can exercise a
    batch-capable client.
22. As an RPC consumer developer, I want to script a result of `null` or an
    application error with optional `data`, so that I can exercise behavior
    valid for a peer but not necessarily emitted by this adapter.
23. As an RPC consumer developer, I want to script non-200 responses and
    non-JSON bodies, so that I can verify my client distinguishes transport and
    decoding failures from JSON-RPC errors.
24. As an RPC consumer developer, I want to script aborts, timeouts, and
    connection failures, so that I can verify resilience without opening a
    socket or relying on wall-clock delays.
25. As a Forge app developer, I want to route an outbound call to a local
    fixture with a separately configured destination installation context, so
    that I can exercise source-to-destination framing and handoff without a
    deployment.
26. As a Forge app developer, I want unknown fake endpoints to fail closed, so
    that a missing fixture cannot silently contact a real webtrigger.
27. As a library maintainer, I want to exercise the shipped helpers from a
    packed consumer on Node.js 22, so that the tests cover the same entry points
    app developers import.
28. As a Forge app maintainer, I want local tests clearly distinguished from
    deployed checks, so that I do not mistake synthetic installation boundaries
    for evidence of deployed behavior.
29. As a Forge app developer, I want one method call to return the decoded
    result, so that a success test only states the action and what to assert.
30. As a Forge app developer, I want common request defaults set once, so that
    I do not repeat HTTP framing, credentials, or request IDs in each test.
31. As a Forge app developer, I want a failed convenience call to identify the
    failure layer, so that I can diagnose a failing test without dumping the
    request or parsing the response myself.
32. As an RPC consumer developer, I want to declare a peer result or failure
    in one operation, so that I do not recreate transport mechanics in tests.
33. As a Forge app developer, I want to switch from a scripted peer to a local
    destination with the same fake, so that loopback does not require another
    test harness.

## Implementation Decisions

- Add an opt-in testing package subpath with ESM, CommonJS, and TypeScript
  declarations at the existing Node.js 22 baseline. Keep the helpers
  compatible with normal Vitest imports and assertions without requiring
  Vitest globals, a plugin, custom matchers, or a Vitest runtime dependency.
  Do not import test helpers into production entry points or generated code.
- Bind the real webtrigger handler, caller-supplied trusted invocation
  context, and optional synthetic request defaults once in shared setup.
  The success-oriented `call` operation takes a method and optional named
  params, defaults omitted params to an empty object, supplies a deterministic
  valid ID when not overridden, builds and serializes the HTTP request, and
  decodes the response. It returns the result directly, preserving `null`.
  These are helper defaults, not new wire behavior. Tests do not have to
  repeat HTTP framing, status checks, ID checks, or JSON decoding on success.
- Fail `call` with distinct error categories that tests can assert: HTTP
  rejection, JSON-RPC error, and invalid or uncorrelated response. Expose HTTP
  status or RPC code where applicable; keep default diagnostics concise and omit
  credentials, request params, and untrusted body text. The helper does not
  retry or invent successful results. `call` runs on the shared RPC client and
  its in-process webtrigger transport, so its failures carry the client's
  error text rather than test-specific wording.
- Provide a lower-level `request` operation that forwards a Forge-shaped
  request and returns the original handler response, including status,
  array-valued headers, and raw body. Allow tests to omit or override request
  defaults and context explicitly, including for tests with no context or no
  authentication. Preserve malformed bodies and negative inputs without
  correcting them. This is an escape hatch on the same handler, not a second
  HTTP or JSON-RPC implementation.
- Reuse the same envelope fixtures with `createDispatcher` or the already
  authenticated `createWebDispatcher` where HTTP is irrelevant. For direct
  Command tests, use the app handler or `createExecutor` with explicit
  params and trusted context; do not introduce a new handler runner.
- Keep the existing inbound single-call subset: `params` must be a named
  object (it may be empty; its fields can be optional per schema), and `id`
  must be a string or finite number. Missing `params`, positional arrays,
  notifications, empty batches, and mixed batches are invalid requests
  (`-32600`), not alternate success modes. IDs follow the documented
  correlation rules; no valid ID means `null` in an invalid-request response.
- Preserve the wire and security contract in ADR 0001. Authenticated calls
  return HTTP 200 for RPC errors, including parse (`-32700`), method not found
  (`-32601`), invalid params (`-32602`), and internal error (`-32603`).
  Pre-dispatch HTTP rejections retain their generic JSON body and content
  type. The harness must not substitute for authentication, exposure,
  authorization, or audit; tests can configure app-provided dependencies
  explicitly. Inbound application errors continue to use the catalog's
  sanitized code and message without `data`.
- Use one instance-scoped fetch-compatible fake for outbound HTTP tests.
  Inject it at the app's fetch seam; where an app imports Forge fetch
  directly, delegate to it through an app-owned Vitest module mock. Let
  the suite assert on observed requests. Unmatched endpoints fail without
  falling back to real network, and instances do not share requests or
  scripted responses. Fixtures use synthetic credentials only.
- Let a test declare a peer result, RPC error, empty reply, non-200 response,
  non-JSON body, disconnect, or pending-until-abort behavior in one operation.
  Standard single-call result and error replies use the outgoing request ID
  automatically; allow deliberate mismatches through the raw response option.
  Keep status, headers, raw body, and arbitrary response fixtures available
  for wire-level tests, including malformed replies and mixed batches.
- Use that same fake to route to a registered local webtrigger instead of
  returning a script. Adapt the incoming fetch request to the Forge handler
  and map its response back to HTTP semantics. Peer scripts may model
  omitted or positional params, notification responses with no RPC body,
  mixed batch responses, a single invalid-request response for an empty
  batch, or application errors with `data`. Do not implement a second
  JSON-RPC server or client just to generate fixtures.
- For a timeout scenario, allow a scripted request to remain pending until
  the caller's `AbortSignal` cancels it; let the app and Vitest own timers
  and retry policy. Model a disconnect as a rejected fetch, not a socket
  reset. Keep HTTP failures and invalid response bodies distinct from
  transport rejection.
- Local loopback composes the outbound fake and the inbound webtrigger
  fixture. Each registered endpoint supplies its own trusted invocation
  context independently of URL fields, headers, and RPC params. Use a
  synthetic source and destination setup in the example. Do not change
  the Development profile gate or the app's `development-loopback`
  connection semantics.

## Testing Decisions

- Assert externally visible behavior: handler outcomes, RPC response IDs
  and error shapes, Forge status/headers/body, outgoing requests, client
  outcomes, and whether an operation ran. Do not assert helper internals,
  private library calls, or the mechanics of the test fake.
- Use the webtrigger handler as the default inbound integration seam. Use
  the dispatcher or executor only when HTTP is irrelevant or to isolate a
  boundary-specific failure. Prefer table-driven cases over repeating every
  protocol behavior at each seam.
- At the outbound fetch seam, run a simple real consumer path against both
  scripted responses and a local webtrigger target. Include distinct source
  and destination context, abort, transport rejection, non-200, a non-JSON
  body with HTTP 200, no RPC body for a peer notification, unmatched endpoint
  failure, and isolation between fake instances. Do not use global network
  interception or a real socket for these tests.
- Reuse the project's dispatcher failure, envelope, webtrigger ingress, audit,
  and packed-consumer tests as prior art. Use the supply-chain app's command
  contract and peer-publication suites as consumer examples of the boundaries
  to preserve; keep their app-specific mocks and deployment setup out of
  this package.
- Add a small Node.js 22 Vitest suite that imports the packed testing entry
  point and composes an outbound call with a local webtrigger. Verify ESM,
  CommonJS, and declarations through existing package checks. Keep the
  library's existing Bun suite; no runner migration is needed.

### Acceptance: show less consumer test code

- Use representative scenarios from `explore-supplychain-graph`: a successful
  inbound Command, an outbound peer result or failure, and a local loopback
  handoff. Compare equivalent before-and-after Vitest examples. If there is
  no equivalent local loopback test, first write a baseline using the existing
  public APIs and app test seams; do not compare a local fixture to a deployed
  suite with different assertions or side effects.
- Report lines of code for test bodies and shared test setup separately,
  excluding blank lines and comments. Use the same formatting and the same
  three scenarios before and after. Count imports, fixtures, mocks, and any
  added or changed app adapters needed for the scenarios. Count shared
  definitions once per set and exclude the reusable library's implementation.
- Acceptance requires fewer combined lines and less RPC/HTTP plumbing in
  each representative test body, with the same meaningful assertions and
  failure coverage. The successful inbound test should read as one call and
  its domain assertion after setup; the outbound test should state peer
  behavior without constructing a response by hand. Loopback should reuse
  that fake without bespoke HTTP translation or another runner.
- Demonstrate a meaningful failure from each convenience path: inbound
  diagnostics distinguish HTTP from JSON-RPC failures, and outbound failure
  assertions still identify what happened at the peer boundary. A shorter
  test that hides a failed operation or just moves boilerplate into a new
  app-specific wrapper does not meet the goal.

## Out of Scope

- General JSON-RPC test runners or transports other than HTTP/webtrigger.
- Changing the production inbound protocol, adding a production RPC client,
  or implementing full JSON-RPC conformance in the test fake.
- Global fetch patching, a listening mock server, real network fault injection,
  or deployment orchestration in the initial release.
- Emulating Forge, deployment and egress policy, real credentials or audit
  delivery, or proving cross-installation delivery or authorization in Forge.
- Moving the supply-chain app's Exchange, Peer Connection, or Development
  loopback behavior into the library.

## Further Notes

The existing [RPC reference](../docs/reference/reference.md) and
[ADR 0001](../docs/adr/0001-keep-json-rpc-webtrigger-transport-local.md)
remain authoritative for inbound behavior. The supply-chain app's separate
Vitest deployed suites check real Development loopback behavior and can
retain documents or publish data. The local example should require neither
Forge secrets nor a deployed site.
