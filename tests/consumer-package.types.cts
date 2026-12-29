import type rpc = require("forge-ahead-rpc");
import type client = require("forge-ahead-rpc/client");
import type forge = require("forge-ahead-rpc/forge");
import type webtrigger = require("forge-ahead-rpc/webtrigger");

type CallResult = Awaited<
  ReturnType<ReturnType<typeof client.createRpcClient>["call"]>
>;
export type CommonJsClientFailure = Extract<
  CallResult,
  { error: unknown }
>["error"];

export type CommonJsCreateAction = typeof forge.createAction;
export type CommonJsForgeActionOptions = forge.ForgeActionOptions<
  object,
  object
>;

export type CommonJsAuthenticationResult<Principal> =
  webtrigger.AuthenticationResult<Principal>;
export type CommonJsAuthority<Context> = rpc.Authority<Context>;
export type CommonJsAuthorityDecision = rpc.AuthorityDecision;
export type CommonJsAuthorityInput<Context> = rpc.AuthorityInput<Context>;
export type CommonJsDispatcherOptions<Context> = rpc.DispatcherOptions<Context>;
export type CommonJsExecutionMode = rpc.ExecutionMode;
export type CommonJsRpcConfigurationError = rpc.RpcConfigurationError;
export type CommonJsRpcContractDriftEntry = rpc.RpcContractDriftEntry;
export type CommonJsJsonRpcResponse = rpc.JsonRpcResponse;
export type CommonJsNotificationFailure = rpc.NotificationFailure;
export type CommonJsPreHandlerFailure = rpc.PreHandlerFailure;
export type CommonJsResolveRpcProblem = typeof rpc.resolveRpcProblem;
export type CommonJsReviewedPolicy = rpc.ReviewedPolicy;
export type CommonJsReviewedPolicyTable = rpc.ReviewedPolicyTable;
export type CommonJsWebDispatcher<Context> = rpc.ReviewedDispatcher<Context>;
