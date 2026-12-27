# `forge-ahead-rpc/client` reference

`src/client-entry.ts` exports the Result-returning JSON-RPC client and its
transports.

`RpcCallOptions` names the options for `client.call`. The client entry also
exports `ErrorMember` (the same shape as `RpcError`), `WebtriggerRequest`, and
`WebtriggerResponse` for the wire and in-process transport signatures.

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
`data` are only available on `error`. The [test harness](testing.md#inbound-test-harness)
`call` is this client's `call` over `webtriggerTransport`. See
[ADR 0002](../adr/0002-ship-the-rpc-client-from-its-own-entry-point.md).
