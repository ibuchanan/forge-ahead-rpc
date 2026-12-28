import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import type { AuditReasonFor, openAuditPort } from "./audit";
import type { JsonRpcResponse } from "./dispatch";
import {
  type CallPath,
  createCallTrace,
  type openObservation,
} from "./observation";
import type { UserReader } from "./user-reader";
import type { webDispatcher } from "./web";

type PostAdmissionResult =
  | { kind: "audit-unavailable" | "unavailable" }
  | { kind: "dispatched"; response: JsonRpcResponse };

/** Start one call's observation and run admitted requests with trusted inputs. */
export function createCallPipeline<
  Context,
  Installation,
  Principal,
  Path extends CallPath,
>(options: {
  context: (
    installation: Installation,
    principal: Principal,
    callPath: Path,
  ) => Context | null | undefined | Promise<Context | null | undefined>;
  dispatch: ReturnType<typeof webDispatcher<Context>>["dispatch"];
  auditPort:
    | ReturnType<typeof openAuditPort<Installation, Principal>>
    | undefined;
  observe: ReturnType<typeof openObservation>;
}) {
  return (callPath: Path) => {
    const observed = options.observe?.(callPath);
    const trace = observed?.trace ?? createCallTrace();

    async function openAudit(
      installation: Installation,
      principal: Principal | undefined,
      reason: AuditReasonFor<"authentication"> | undefined,
    ) {
      const session = fromThrowable(() =>
        options.auditPort?.createSession(
          installation,
          principal,
          observed?.correlationId,
        ),
      )();
      if (session.isOk() && reason !== undefined)
        await session.value?.emit("authentication", reason);
      return session;
    }

    return {
      trace,
      finish(httpStatus: number | undefined, response?: JsonRpcResponse) {
        observed?.finish(httpStatus, response);
      },
      async auditRejection(
        installation: Installation,
        reason: AuditReasonFor<"authentication">,
      ) {
        return (await openAudit(installation, undefined, reason)).isOk();
      },
      async dispatch(
        request: unknown,
        installation: Installation,
        principal: Principal,
        reader: UserReader | undefined,
        reason?: AuditReasonFor<"authentication">,
      ): Promise<PostAdmissionResult> {
        // Web authentication is audited even when building handler context fails.
        const webSession =
          callPath === "web"
            ? await openAudit(installation, principal, reason)
            : undefined;
        if (webSession?.isErr()) return { kind: "audit-unavailable" };

        const context = await fromAsyncThrowable(async () =>
          options.context(installation, principal, callPath),
        )();
        if (context.isErr() || context.value == null)
          return { kind: "unavailable" };
        const handlerContext = context.value;

        const session =
          webSession ?? (await openAudit(installation, principal, reason));
        if (session.isErr()) return { kind: "audit-unavailable" };
        const response = await fromAsyncThrowable(async () =>
          options.dispatch(request, handlerContext, session.value, {
            callPath,
            ...(reader ? { reader } : {}),
            ...(observed ? { trace } : {}),
          }),
        )();
        if (response.isErr() || response.value === undefined)
          return { kind: "unavailable" };
        return { kind: "dispatched", response: response.value };
      },
    };
  };
}
