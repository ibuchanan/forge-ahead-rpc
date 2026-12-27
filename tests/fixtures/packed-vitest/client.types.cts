import type { ResultAsync } from "@forge-ahead/errors";
import {
  type Authority,
  type AuthorityDecision,
  type AuthorityInput,
  checkDiscovery,
  type DispatchAudit,
  type UserReader,
  type WebDispatcher,
  type WebOptions,
} from "forge-ahead-rpc";
import {
  createRpcClient,
  type RpcClient,
  type RpcClientFailure,
} from "forge-ahead-rpc/client";
import { createRpcTestHarness } from "forge-ahead-rpc/testing";
import {
  type AuthenticationResult,
  type JiraBasicAuthenticationResult,
  type JiraBasicAuthenticatorOptions,
  type JiraSiteInstallation,
  jiraBasicAuthenticator,
  jiraSiteInstallation,
  type WebtriggerOptions,
} from "forge-ahead-rpc/webtrigger";

export const jiraAuthenticate: WebtriggerOptions<
  unknown,
  unknown,
  JiraSiteInstallation,
  { accountId: string }
>["authenticate"] = jiraBasicAuthenticator();

type JiraFailure = Extract<
  AuthenticationResult<{ accountId: string }>,
  { kind: "unauthorized" | "unavailable" }
>;

export function jiraFailure(
  result: Exclude<JiraBasicAuthenticationResult, { kind: "authenticated" }>,
): JiraFailure {
  return result;
}

export function checkJiraAdmissionTypes(
  context: unknown,
  authorization: string,
  options: JiraBasicAuthenticatorOptions,
): Promise<JiraBasicAuthenticationResult> | undefined {
  const installation: JiraSiteInstallation | undefined =
    jiraSiteInstallation(context);
  return (
    installation && jiraBasicAuthenticator(options)(authorization, installation)
  );
}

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

type NotesContext = { enabled: boolean };

const canWriteNotes: Authority<NotesContext> = async ({
  method,
  context,
  reader,
}: AuthorityInput<NotesContext>): Promise<AuthorityDecision> => {
  const bound: UserReader | undefined = reader;
  return (
    method === "notes.write" &&
    context.enabled &&
    (bound === undefined || (await bound("/rest/api/3/myself")).status === 200)
  );
};

export const authorities: WebOptions<NotesContext>["authorities"] = {
  "notes:write": canWriteNotes,
};

export function checkWebDispatcherInputs(
  dispatcher: WebDispatcher<{ enabled: boolean }>,
  audit: DispatchAudit,
  reader: UserReader,
) {
  const context = { enabled: true };
  const request = { jsonrpc: "2.0", id: 1, method: "notes.write", params: {} };
  // @ts-expect-error Pass the reader in an object, not as a positional function.
  dispatcher.dispatch(request, context, audit, reader);
  // @ts-expect-error Pass the reader in an object, not as a positional function.
  dispatcher.invoke("notes.write", {}, context, audit, reader);
  return [
    dispatcher.dispatch(request, context, audit, { reader }),
    dispatcher.invoke("notes.write", {}, context, audit, { reader }),
  ];
}

export const authentication: AuthenticationResult<{ accountId: string }> = {
  kind: "authenticated",
  principal: { accountId: "verified" },
  reader: async () => ({ status: 200, body: null }),
};
