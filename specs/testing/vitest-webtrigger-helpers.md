# Add Vitest-friendly JSON-RPC webtrigger test helpers

<!-- cspell:words supplychain Vitest webtrigger -->

Status: shipped in 0.1.0; the harness and peer fake were trimmed in 0.2.0.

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

## Shipped behavior

[Testing helpers](../../docs/reference/testing.md) specifies
`createRpcTestHarness`, `createRpcPeerFake`, and `createRecordingSend`. The
[README](../../README.md#test-a-webtrigger-with-vitest) walks through them.

## Implementation Decisions

- Ship the helpers from an opt-in testing subpath at the Node.js 22 baseline,
  with ESM, CommonJS, and declarations. Require no Vitest globals, plugin,
  custom matchers, or runtime dependency, and never import them from
  production entry points or generated code.
- Build `call` on the shared RPC client and its in-process webtrigger
  transport, so its failures carry the client's error text. Its defaults are
  helper conveniences, not new wire behavior, and it never retries or invents
  successful results.
- Keep `request` as an escape hatch on the same handler, not a second HTTP or
  JSON-RPC implementation. It never corrects malformed or negative input.
- Keep the inbound single-call subset and the ADR 0001 wire and security
  contract. The harness does not substitute for authentication, exposure,
  authorization, or audit. For tests where HTTP is irrelevant, reuse the
  dispatcher, executor, or handler rather than adding a handler runner.
- Use one instance-scoped, fetch-compatible fake for outbound tests. Where an
  app imports Forge fetch directly, delegate to it through an app-owned module
  mock. Unmatched endpoints never fall back to the network, and fixtures use
  synthetic credentials only.
- Peer scripts may model behavior this adapter never emits inbound, such as
  positional params, notification replies, and batches, without a second
  JSON-RPC server or client.
- The app and test runner own timers and retry policy. Model a disconnect as
  a rejected fetch, not a socket reset.
- Local loopback composes the outbound fake with an inbound webtrigger. Each
  endpoint supplies its own trusted context, independent of URL, headers, and
  params. The Development profile gate and the app's `development-loopback`
  semantics are unchanged.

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

The [RPC reference](../../docs/reference/reference.md) and
[ADR 0001](../../docs/adr/0001-keep-json-rpc-webtrigger-transport-local.md)
are authoritative for inbound and helper behavior. The supply-chain app's separate
Vitest deployed suites check real Development loopback behavior and can
retain documents or publish data. The local example should require neither
Forge secrets nor a deployed site.
