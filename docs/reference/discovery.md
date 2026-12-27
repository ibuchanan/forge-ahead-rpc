# Discovery check

Use `forge-ahead-rpc/discovery` in deploy and CI scripts to check that an
endpoint serves the expected OpenRPC view before making calls with side effects.
The entry point supports ESM and CommonJS and does not load the dispatcher,
webtrigger admission, audit, notifier, or Ajv. The root entry still exports the
same `checkDiscovery` function.

```ts
import { checkDiscovery } from "forge-ahead-rpc/discovery";

const result = await checkDiscovery(client, catalog, selection);
if (result.isErr()) throw result.error;
```

Pass a client from [`forge-ahead-rpc/client`](client.md) and the reviewed
catalog. Pass `selection` for a per-installation view, or omit it to check the
reviewed maximum. See the [deployed discovery check](core.md#deployed-discovery-check)
for digest, mismatch, and failure semantics.

The subpath also exports `DiscoveryDifferences`, `DiscoveryMismatch`,
`ExecutionMode`, `OpenRpcDocument`, `RpcClient`, and `RpcClientFailure`.
