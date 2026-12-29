// Generated from openrpc.json; do not edit.
import type { DomainProblemDetails, Result, ResultAsync } from "@forge-ahead/errors";
import type { RpcClientFailure } from "forge-ahead-rpc/client";
import type { UserHandlerContext } from "forge-ahead-rpc/webtrigger";

export interface Commands {
  "document.get": { params: { "connection": string; "document": string }; result: { "status": "retained"; "updateSequenceNumber": number; "loopback": boolean; "workdown": string } | { "status": "missing" } };
  "document.history": { params: { "document": string; "limit"?: number }; result: Array<{ "updateSequenceNumber": number; "author": string; "summary": string | null }> };
  "document.put": { params: { "document": string; "updateSequenceNumber": number; "workdown": string }; result: { "status": "applied"; "updateSequenceNumber": number } | { "status": "conflict"; "current": number } };
  "document.reindex": { params: Record<string, never>; result: number };
}
export type HandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {
  [M in keyof Commands]: (params: Commands[M]["params"], context: Context) => Promise<Result<Commands[M]["result"], Failure>>;
};
type UserCommands = "document.history" | "document.put";
export type ReviewedHandlerMap<Context, Failure extends string | { name: string; data?: unknown } | DomainProblemDetails> = {
  [M in keyof Commands]: (params: Commands[M]["params"], context: M extends UserCommands ? UserHandlerContext<Context> : Context) => Promise<Result<Commands[M]["result"], Failure>>;
};
export type Caller = <M extends keyof Commands>(method: M, params: Commands[M]["params"]) => ResultAsync<Commands[M]["result"], RpcClientFailure>;
