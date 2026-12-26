# How-to guide

## Handle a failed RPC call

Await the call, then use `isErr()` and narrow the failure by `kind`. For
example, an operator script can report an HTTP status separately from a
Command error:

```ts
const result = await rpc.call("document.get", { document: "issue/10042" });
if (result.isErr()) {
  const failure = result.error;
  if (failure.kind === "http") {
    console.error(`Endpoint returned HTTP ${failure.status}`);
  } else {
    console.error(failure.message);
  }
  process.exitCode = 1;
} else {
  console.log(result.value);
}
```

This works with `createRpcClient` and `createRpcTestHarness`. If you use a
contract-generated `Caller`, regenerate the contract so the type reflects
its Command-specific success value. See the [RPC client reference](../reference/reference.md#rpc-client)
for the failure kinds and fields.
