// Generated from openrpc.json; do not edit.
import type { DomainProblemDetails, Result, ResultAsync } from "@forge-ahead/errors";
import type { RpcClientFailure } from "forge-ahead-rpc/client";
import type { UserHandlerContext } from "forge-ahead-rpc/webtrigger";

export interface Commands {
  "greeting.hello": { params: { "name": string }; result: { "message": string } };
  "greeting.ping": { params: Record<string, never>; result: boolean };
}
export type HandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {
  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;
};
type UserCommands = "greeting.hello";
export type ReviewedHandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {
  [M in keyof Commands]: (params: Commands[M]["params"], context: M extends UserCommands ? UserHandlerContext<Context> : Context) => Promise<Result<Commands[M]["result"], Failure>>;
};
export type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => ResultAsync<Commands[M]["result"], RpcClientFailure>;

import type { remediationActions } from "./remediation";
export type RemediationAction<M extends keyof Commands> = M extends keyof typeof remediationActions ? (typeof remediationActions)[M][number] : never;
