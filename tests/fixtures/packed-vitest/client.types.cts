import type { ResultAsync } from "@forge-ahead/errors";
import type * as core from "forge-ahead-rpc";
import type * as clientTypes from "forge-ahead-rpc/client";
import type * as discovery from "forge-ahead-rpc/discovery";
import type * as forge from "forge-ahead-rpc/forge";
import type * as generator from "forge-ahead-rpc/generator";
import type * as testing from "forge-ahead-rpc/testing";
import type * as web from "forge-ahead-rpc/webtrigger";

// This fixture is checked both as .cts and as .mts against the packed package.
type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type Assert<T extends true> = T;
export type ForgeResolverChecks = [
  Assert<Equal<ReturnType<typeof forge.defineResolvers>, void>>,
  Assert<
    Equal<typeof forge.jiraSiteInstallation, typeof web.jiraSiteInstallation>
  >,
  Assert<
    Equal<
      Parameters<forge.ForgeResolverOptions<unknown, unknown>["context"]>[2],
      "resolver"
    >
  >,
  Assert<
    Equal<
      forge.ForgeResolverResponse,
      { result: unknown } | { error: core.ErrorMember }
    >
  >,
];
export type ReviewedCallPathChecks = [
  Assert<Equal<core.CallPath, "web" | "resolver" | "action">>,
  Assert<Equal<web.CallPath, core.CallPath>>,
  Assert<Equal<web.ReviewedPolicy["callPath"], readonly core.CallPath[]>>,
  Assert<
    Equal<
      NonNullable<
        Parameters<core.ReviewedDispatcher<unknown>["invoke"]>[4]
      >["callPath"],
      core.CallPath | undefined
    >
  >,
  Assert<
    Equal<
      NonNullable<
        Parameters<core.ReviewedDispatcher<unknown>["dispatch"]>[3]
      >["callPath"],
      core.CallPath | undefined
    >
  >,
  Assert<Equal<core.PreHandlerFailure["callPath"], core.CallPath | undefined>>,
];
export type NamedPublicTypes = [
  core.AuditEventFor<"outcome">,
  core.AuditLevel,
  core.AuditReasonFor<"outcome">,
  core.AuditReasonsByPhase,
  core.BuiltinErrorName,
  core.ErrorFailure,
  core.ErrorMember,
  core.JsonRpcId,
  core.JsonValue,
  core.NotificationEnvelope<Record<string, core.NotificationValidator>>,
  core.NotificationValidator,
  core.OpenRpcError,
  core.OpenRpcMethod,
  core.OpenRpcSchema,
  core.RemediationOptions,
  core.RpcCallOptions,
  core.RpcCatalogIssue,
  core.RpcClient,
  core.RpcClientFailure,
  core.RpcConfigurationErrorArgs,
  core.RpcConfigurationFailure,
  core.RpcError,
  core.RpcHandler<unknown>,
  core.RpcValidator,
  core.WireNotification,
  clientTypes.ErrorMember,
  clientTypes.RpcCallOptions,
  clientTypes.WebtriggerRequest,
  clientTypes.WebtriggerResponse,
  discovery.DiscoveryDifferences,
  discovery.DiscoveryMismatch,
  discovery.ExecutionMode,
  discovery.OpenRpcDocument,
  discovery.RpcClient,
  discovery.RpcClientFailure,
  typeof discovery.checkDiscovery,
  generator.ContractDrift,
  generator.FileValidatorOptions,
  generator.RpcCatalogIssue,
  generator.RpcConfigurationError,
  generator.RpcConfigurationErrorArgs,
  generator.RpcConfigurationErrorKind,
  generator.RpcConfigurationFailure,
  generator.RpcContractDriftEntry,
  generator.ValidatorOptions,
  testing.ErrorMember,
  testing.HarnessRequest,
  testing.ObservedRequest,
  testing.RpcCallOptions,
  testing.RpcClient,
  testing.RpcClientFailure,
  testing.RpcError,
  testing.RpcPeerFake,
  testing.WebtriggerRequest,
  testing.WebtriggerResponse,
  web.AuditEvent,
  web.AuditEventFor<"outcome">,
  web.AuditLevel,
  web.AuditPhase,
  web.AuditPort<unknown, unknown>,
  web.AuditReasonFor<"outcome">,
  web.AuditReasonsByPhase,
  web.Authority<unknown>,
  web.AuthorityDecision,
  web.AuthorityInput<unknown>,
  web.DispatcherOptions<unknown>,
  web.ErrorMember,
  web.ExecutionMode,
  web.JiraAuthenticationResult,
  web.JiraBasicFetch,
  web.JsonValue,
  web.OpenRpcDocument,
  web.OpenRpcError,
  web.OpenRpcMethod,
  web.OpenRpcSchema,
  web.PreHandlerFailure,
  web.RemediationOptions,
  web.ReviewedPolicy,
  web.ReviewedPolicyTable,
  web.RpcHandler<unknown>,
  web.RpcValidator,
  web.ReviewedOptions<unknown>,
  web.WebtriggerEnvironmentOptions,
];

import {
  type Authority,
  type AuthorityDecision,
  type AuthorityInput,
  checkDiscovery,
  type DispatchAudit,
  type ReviewedDispatcher,
  type ReviewedOptions,
  type UserReader,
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
  type WebtriggerAuthenticator,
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

export const jiraAuthenticator: WebtriggerAuthenticator<
  JiraSiteInstallation,
  { accountId: string }
> = jiraBasicAuthenticator();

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
    installation &&
    jiraBasicAuthenticator(options).authenticate(authorization, installation)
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

export const authorities: ReviewedOptions<NotesContext>["authorities"] = {
  "notes:write": canWriteNotes,
};

export function checkWebDispatcherInputs(
  dispatcher: ReviewedDispatcher<{ enabled: boolean }>,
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
