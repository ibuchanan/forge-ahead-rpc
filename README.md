# forge-ahead-rpc

<!-- markdownlint-disable MD013 -->
<!-- cspell:words webtrigger -->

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

The [consumer fixture](examples/tracer/DEVELOPMENT.md) shows the complete spec-edit, regeneration, drift-check, handler, dispatcher-test, and endpoint review workflow. Runtime exports are `forge-ahead-rpc` (`createDispatcher`, `createExecutor`, `createWebDispatcher`, `createTestProfileSelection`, `rpcErrorCatalog`), `forge-ahead-rpc/webtrigger` (`createWebtrigger`), and `forge-ahead-rpc/generator` (`generateContract`, build-time only). Public types are listed in the [API reference](docs/reference/reference.md#package-exports). The internal-use-only Jira admin authenticator is [consumer fixture code](examples/tracer/jira-admin-authenticator.ts), not a package export. The generator is build-time tooling and must not be imported by deployed handlers.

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
  expect(await rpc.call("greeting.hello", { name: "Ada" })).toBe("Hello Ada");
});
```

Use your handler's actual authentication setup with test dependencies; the helper does not bypass ingress. Omitted params become `{}`. `call` returns the decoded result (including `null`) and rejects with `kind: "http"`, `"rpc"`, or `"invalid-response"` when the response fails. HTTP and RPC errors also expose `status` and `code`, respectively. Vitest is only needed by the test suite, not by the helper.

For wire-level tests, use `rpc.request({ body })` to send a raw body and get the handler's original status, headers, and body. The helper defaults to POST and the shared headers. Supplying `headers` replaces that entire set; use `headers: undefined` to send none. Pass `{ context: undefined }` as the second argument to test missing invocation context. The same raw body can be passed directly to `createDispatcher` when HTTP and authentication are not part of the test.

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

## Contributions

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright (c) Atlassian US., Inc. Licensed under [Apache 2.0](LICENSE).
