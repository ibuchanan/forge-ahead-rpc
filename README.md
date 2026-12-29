# forge-ahead-rpc

<!-- markdownlint-disable MD013 -->
<!-- cspell:words supplychain webtrigger Workdown -->

[![Atlassian license](https://img.shields.io/badge/license-Apache%202.0-blue.svg?style=flat-square)](LICENSE) [![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](CONTRIBUTING.md)

A spec-driven JSON-RPC dispatcher for Forge apps. Generate typed handlers and standalone validators from a bounded OpenRPC contract, then wire trusted app context to the runtime dispatcher. The optional webtrigger adapter requires app-owned authentication, authorization, and audit publishing; this package does not make an endpoint secure by itself.

## Try it locally

Use Node.js 22 and install the repository dependencies. This package is not published; no registry installation is available yet.

```sh
bun run build
bun run examples/tracer/generate.ts check
bun run typecheck
bun test examples/tracer/dispatcher.test.ts
```

The [consumer fixture](examples/tracer/DEVELOPMENT.md) shows the complete spec-edit, regeneration, drift-check, handler, dispatcher-test, and endpoint review workflow. The [API reference](docs/reference/reference.md#package-exports) lists all runtime and type exports. The generator is build-time tooling and must not be imported by deployed handlers.

The `forge-ahead-rpc/webtrigger` entry exports `createWebtrigger`, `jiraBasicAuthenticator`, and `jiraSiteInstallation`. Use an app-supplied authenticator by default. Jira apps can opt in to [Basic admission with a required environment gate](docs/reference/webtrigger.md#jira-basic-admission-optional) for development, never production. Other apps can use the gate with their own authenticator.

See the [OpenRPC profile](docs/reference/openrpc-profile.md) and [development guide](DEVELOPMENT.md). Local tests do not establish deployed Forge security or production readiness.

## Test a webtrigger with Vitest

<!-- cspell:words Vitest -->

Use the opt-in `forge-ahead-rpc/testing` entry point to exercise the real webtrigger handler in Node.js without deploying. Bind your app's test context and synthetic headers once, then call a Command by method name:

```ts
import { createRpcTestHarness } from "forge-ahead-rpc/testing";
import { expect, test } from "vitest";

const rpc = createRpcTestHarness(webtrigger, testContext, {
  headers: { Authorization: ["Bearer synthetic-fixture"] },
});

test("greets the caller", async () => {
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toMatchObject({
    value: "Hello Ada",
  });
});
```

Use your handler's actual authentication setup with test dependencies; the helper does not bypass ingress. Omitted params become `{}`. Request IDs count up from 1 per harness unless you pass `{ id }`. `call` returns a `ResultAsync`. After awaiting it, read the decoded result (including `null`) from `.value` on success, or narrow `.error` by `kind` on failure. See the [RPC client reference](docs/reference/client.md) for the failure kinds and fields. Vitest is only needed by the test suite, not by the helper.

For wire-level tests, use `rpc.request({ body })` to send a raw body and get the handler's original status, headers, and body. The helper defaults to POST and the shared headers. Supplying `headers` replaces that entire set; use `headers: undefined` to send none. Pass `{ context: undefined }` as the second argument to test missing invocation context. The same raw body can be passed directly to `createDispatcher` when HTTP and authentication are not part of the test.

### Call a deployed endpoint

Operator scripts and deployed suites use the same client as the harness, from `forge-ahead-rpc/client`, without importing test code. `fetchTransport` accepts only HTTPS endpoints, refuses redirects, and times out (10 seconds by default). Network failures and timeouts reject with `kind: "transport"`. See the [RPC client reference](docs/reference/client.md).

```ts
import { createRpcClient, fetchTransport } from "forge-ahead-rpc/client";

const rpc = createRpcClient(
  fetchTransport({ endpoint, headers: { Authorization: `Bearer ${token}` } }),
);
```

Before a deployed suite has side effects, `checkDiscovery` from `forge-ahead-rpc/discovery` confirms the endpoint serves the catalog's published view. A mismatch returns a typed error with the added, removed, and changed method names, never response content. The success value's `digest` identifies the expected view in run records.

```ts
import { checkDiscovery } from "forge-ahead-rpc/discovery";

const result = await checkDiscovery(rpc, catalog);
if (result.isErr()) {
  console.error(result.error.kind, result.error.message);
  process.exitCode = 1;
} else {
  console.log(result.value.digest);
}
```

### Script an outbound peer

Inject `peer.fetch` at your app's fetch seam. The fake matches the exact URL (after URL normalization), reuses the script until you replace it, and never falls back to the network:

```ts
import { createRpcPeerFake } from "forge-ahead-rpc/testing";

const endpoint = "https://peer.example.test/rpc";
const peer = createRpcPeerFake();
peer.result(endpoint, "Hello Ada");
const client = createAppClient({ endpoint, fetch: peer.fetch });

expect(await client.greet("Ada")).toBe("Hello Ada");
```

Use `peer.error(endpoint, { code, message })` for a JSON-RPC error or `peer.disconnect(endpoint)` for a rejected fetch. RPC replies copy the outgoing request ID. When the request itself matters, `peer.requests` exposes the URL, method, headers, and raw body of calls to scripted endpoints. Keep credentials synthetic.

For timeout tests, use `peer.pendingUntilAbort(endpoint)` and pass the caller's `AbortSignal` to fetch. The fake rejects with the abort reason; the client owns the deadline and retry policy. Use `peer.raw(endpoint, { status, headers, body })` to script exact HTTP fields, such as an HTTP 204 with no body (`{ status: 204 }`), a non-JSON body, an explicit batch reply, or a mismatched request ID. `peer.error` accepts optional JSON-RPC `data`. These fixtures represent external peers; they do not enable notifications or batches on the inbound webtrigger.

### Migrate Workdown development admission

Replace the copied authenticator and `jiraSiteUrl` binding with these options
on `createWebtrigger` (keep the app's selection, context, and audit wiring):

```ts
import { getAppContext } from "@forge/api";
import { jiraBasicAuthenticator, jiraSiteInstallation } from "forge-ahead-rpc/webtrigger";

const developmentAdmission = {
  installation: jiraSiteInstallation,
  authenticate: jiraBasicAuthenticator(),
  environment: { read: () => getAppContext().environmentType },
};
```

Pass the trusted Forge invocation context to the handler. Installation now
comes from `installContext`, so use the resolved `cloudId` for site identity
and declare `api.atlassian.com` as a backend fetch domain instead of the
old site origin for this route. Keep an app-supplied authenticator for
production.

Add `"authority": ["jira:administer"]` to each admin Command in the OpenRPC
contract, declare an appropriate Authority on every other web Command, and
regenerate `reviewedPolicy`. Basic admission returns HTTP 401 for inactive and
non-`atlassian` accounts. An admitted non-admin gets JSON-RPC `-32001 Not
permitted` from admin Commands instead of an endpoint-wide HTTP 403.
`rpc.discover` still authenticates but does not check `ADMINISTER`.

### Route a peer to a local webtrigger

Use `peer.webtrigger(endpoint, destinationHandler, destinationContext)` instead of scripting a reply. This uses the same injected `peer.fetch`. The destination context comes from fixture setup, not from the source request. The real destination handler still performs ingress, authentication, and dispatch. This tests an in-process handoff, not deployed Forge delivery.

The packed Vitest examples model retained Workdown reads from `explore-supplychain-graph` without importing the app or using a deployed site. Both versions use the same local Command, client, and assertions on the retained document or the peer error. The baseline uses the existing webtrigger and an injected fetch adapter. The rewrite uses the harness and peer fake.

| Lines of code (excluding blanks and comments) | Before | After |
| --- | ---: | ---: |
| Inbound read test | 19 | 3 |
| Outbound peer error test | 15 | 8 |
| Local handoff test | 25 | 5 |
| Setup, imports, and shared fixtures | 105 | 108 |
| **Total** | **164** | **124** |

Both versions use the same formatter and count the fixture Command and client once per version. Test declarations are included; reusable library code is not. The packed inbound suite separately verifies that HTTP and RPC failures remain distinguishable.

## Contributions

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright (c) Atlassian US., Inc. Licensed under [Apache 2.0](LICENSE).
