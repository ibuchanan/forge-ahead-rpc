import type { ResultAsync } from "@forge-ahead/errors";
import { checkDiscovery } from "forge-ahead-rpc";
import {
  createRpcClient,
  type RpcClient,
  type RpcClientFailure,
} from "forge-ahead-rpc/client";
import { createRpcTestHarness } from "forge-ahead-rpc/testing";

export function checkClientTypes(
  handle: Parameters<typeof createRpcTestHarness>[0],
  transport: Parameters<typeof createRpcClient>[0],
  catalog: Parameters<typeof checkDiscovery>[1],
) {
  const harness = createRpcTestHarness(handle, {});
  const client: RpcClient = createRpcClient(transport);
  const harnessResult: ResultAsync<unknown, RpcClientFailure> =
    harness.call("rpc.discover");
  const clientResult: ResultAsync<unknown, RpcClientFailure> =
    client.call("rpc.discover");
  return [harnessResult, clientResult, checkDiscovery(harness, catalog)];
}

export const authorities: NonNullable<
  import("forge-ahead-rpc").WebOptions<{ enabled: boolean }>["authorities"]
> = {
  "notes:write": async ({ method, context, reader }) => {
    const unbound: undefined = reader;
    return method === "notes.write" && context.enabled && unbound === undefined;
  },
};
