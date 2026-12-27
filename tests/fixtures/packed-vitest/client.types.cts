import type { ResultAsync } from "@forge-ahead/errors";
import { checkDiscovery, type UserReader } from "forge-ahead-rpc";
import {
  createRpcClient,
  type RpcClient,
  type RpcClientFailure,
} from "forge-ahead-rpc/client";
import { createRpcTestHarness } from "forge-ahead-rpc/testing";
import type { AuthenticationResult } from "forge-ahead-rpc/webtrigger";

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
    const bound: UserReader | undefined = reader;
    return (
      method === "notes.write" &&
      context.enabled &&
      (bound === undefined ||
        (await bound("/rest/api/3/myself")).status === 200)
    );
  },
};

export const authentication: AuthenticationResult<{ accountId: string }> = {
  kind: "authenticated",
  principal: { accountId: "verified" },
  reader: async () => ({ status: 200, body: null }),
};
