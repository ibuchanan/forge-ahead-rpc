import type rpc = require("forge-ahead-rpc");
import type webtrigger = require("forge-ahead-rpc/webtrigger");

export type CommonJsAuthenticationResult<Principal> =
  webtrigger.AuthenticationResult<Principal>;
export type CommonJsDispatcherOptions<Context> = rpc.DispatcherOptions<Context>;
export type CommonJsExecutionMode = rpc.ExecutionMode;
export type CommonJsJsonRpcResponse = rpc.JsonRpcResponse;
export type CommonJsPreHandlerFailure = rpc.PreHandlerFailure;
export type CommonJsResolveRpcProblem = typeof rpc.resolveRpcProblem;
export type CommonJsReviewedPolicy = rpc.ReviewedPolicy;
export type CommonJsReviewedPolicyTable = rpc.ReviewedPolicyTable;
export type CommonJsWebDispatcher<Context> = rpc.WebDispatcher<Context>;
