# `forge-ahead-rpc/testing` reference

<!-- cspell:words webtrigger -->

`src/testing.ts` exports test helpers.

`forge-ahead-rpc/testing` works with ordinary Node.js test runners, including
Vitest, without globals, plugins, or custom matchers. Do not import it from
deployed code. These helpers run in-process; they are not evidence of
deployed Forge authentication, egress, or cross-installation delivery.

The testing entry exports `HarnessRequest`, `RpcPeerFake`, and
`ObservedRequest`, together with `ErrorMember`, `WebtriggerRequest`,
`WebtriggerResponse`, `RpcClient`, `RpcClientFailure`, `RpcCallOptions`, and
`RpcError` used by the helpers.

## Inbound test harness

`createRpcTestHarness(handle, context, defaults?)` binds a webtrigger handler,
such as the one `createWebtrigger` returns, to a trusted invocation context and
optional default `headers` (Forge's array-valued form). It does not replace
ingress, authentication, exposure, authorization, or audit: every request goes
through `handle`.

- **`call(method, params?, { id? })`:** the [RPC client](client.md) `call`
  over `webtriggerTransport(handle, context, defaults.headers)`. Its IDs count
  up from 1 per harness unless the caller supplies one, and its failures have
  the same kinds, fields, and text as the client's.
- **`request(input, invocation?)`:** forwards a Forge-shaped request and returns
  the handler's raw response (`statusCode`, array-valued `headers`, `body`).
  `method` defaults to `POST`. If `input` omits `headers`, the default headers
  are sent, with `Content-Type: application/json` added unless they set a
  content type in any letter case. Supplying `headers`, even `undefined`,
  replaces them. The body is passed through unchanged, so malformed JSON,
  positional params, missing IDs, and batches reach the handler as written.
  Pass `{ context: undefined }` or another context as `invocation` to override
  the bound context.

```ts
import { createRpcTestHarness } from "forge-ahead-rpc/testing";

const rpc = createRpcTestHarness(handler, forgeContext, {
  headers: { Authorization: ["Basic …"] },
});
const result = await rpc.call("note.read", { id: "n-1" });
const rejected = await rpc.request({ body: "{" });
```

## Outbound peer fake

`createRpcPeerFake()` returns an instance-scoped, fetch-compatible fake for
code that calls another JSON-RPC peer over HTTP. Inject its `fetch` at the app's
fetch seam, for example as `fetchTransport({ endpoint, fetch: peer.fetch })`.
It never patches global `fetch` or opens a socket.

Each scripting method takes an endpoint URL and replaces any earlier script for
subsequent fetches. An in-flight fetch keeps the script it already selected.
Endpoints match by normalized URL, including the query string:

| Method                                  | The peer replies with                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `result(endpoint, result)`              | HTTP 200 `{ jsonrpc: "2.0", id, result }`, using the request's ID                                                      |
| `error(endpoint, error)`                | HTTP 200 `{ jsonrpc: "2.0", id, error }`, using the request's ID                                                       |
| `raw(endpoint, { body?, ...init })`     | Exactly the given `ResponseInit` fields and body (default `null`), for non-200, non-JSON, batch, or mismatched replies |
| `pendingUntilAbort(endpoint)`           | Nothing; the call rejects with the signal's reason when the caller's `AbortSignal` aborts                              |
| `disconnect(endpoint)`                  | A rejected fetch (`TypeError: RPC peer disconnected`)                                                                  |
| `webtrigger(endpoint, handle, context)` | The local webtrigger handler's response to the request, called with this endpoint's own trusted context                |

- **Unscripted endpoints:** fetch rejects with `TypeError: No RPC peer scripted
  for this endpoint` and nothing is recorded.
- **Aborts:** a request whose signal is already aborted rejects before it is
  recorded. `pendingUntilAbort` rejects with the signal's reason. The fake does
  not emulate network cancellation: aborting after a delegated webtrigger
  handler starts does not cancel it or discard its eventual response.
- **`result` and `error`:** require a single JSON request body with a string or
  finite-number `id`; otherwise the fetch rejects with a `TypeError`.
- **`webtrigger`:** converts the fetch request to a Forge request (array-valued
  headers, query parameters, and the body when present) and the handler's
  response back to a fetch `Response`. Use it for local loopback; the
  destination's context comes only from this call, never from the URL,
  headers, or params.
- **`requests`:** a copy of the observed requests in order, each with `url`,
  `method`, `headers`, and the text `body`.

```ts
import { createRpcClient, fetchTransport } from "forge-ahead-rpc/client";
import { createRpcPeerFake } from "forge-ahead-rpc/testing";

const peer = createRpcPeerFake();
peer.result("https://peer.example/rpc", { accepted: true });
const rpc = createRpcClient(
  fetchTransport({ endpoint: "https://peer.example/rpc", fetch: peer.fetch }),
);
await rpc.call("document.accept", { document: "issue/10042" });
const [sent] = peer.requests;
```

## Recording notification delivery

`createRecordingSend()` returns `{ send, envelopes }`. Pass `send` to
[`createNotifier`](core.md#notifier) and read `envelopes` to inspect
deliveries in order. The recording callback returns `undefined`.
