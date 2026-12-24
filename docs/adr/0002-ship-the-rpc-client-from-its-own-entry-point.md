# 0002: Ship the RPC client from its own entry point

<!-- cspell:words webtrigger -->

- Status: Accepted
- Date: 2026-12-24

## Context

The test harness and the Workdown app's deployed client both build requests,
correlate IDs, and decode envelopes. Workdown's operator script imported test
code to get a client. The v1 specification scopes out a CLI client, meaning an
executable with argument parsing, credential handling, and output formatting.

## Decision

Ship `createRpcClient` and its two transports, `webtriggerTransport` and
`fetchTransport`, from a new `forge-ahead-rpc/client` subpath rather than
`forge-ahead-rpc/testing`. The harness in `./testing` depends on the client, not
the reverse. The package still ships no executable: callers supply endpoints
and credentials, and the client neither stores credentials nor retries.

## Consequences

- Scripts and deployed suites import a client without pulling in test fakes.
- The client depends only on the global `fetch` available in Node.js 22, not on
  the webtrigger, dispatcher, or Ajv.
- The CLI client remains out of scope. Revisit if apps duplicate argument
  parsing or credential loading around this client.

See the [RPC client reference](../reference/reference.md#rpc-client).
