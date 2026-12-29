import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import { type AuditPort, type AuditReasonFor, openAuditPort } from "./audit";
import { configInvalid } from "./configuration-error";
import type { JsonRpcResponse } from "./dispatch";
import {
  type CallPath,
  createCallTrace,
  type ObservationOptions,
  openObservation,
} from "./observation";
import type { UserReader } from "./user-reader";
import type { WebOptions, webDispatcher } from "./web";

type PostAdmissionResult =
  { kind: "unavailable" } | { kind: "dispatched"; response: JsonRpcResponse };

/**
 * Open one call path's audit and observation, then start each call with
 * a trace and run admitted requests with trusted inputs.
 */
export function createCallPipeline<
  Context,
  Installation,
  Principal,
  Path extends CallPath,
>(
  callPath: Path,
  options: Pick<WebOptions<Context>, "critical" | "errorCatalog"> & {
    context: (
      installation: Installation,
      principal: Principal,
      callPath: Path,
    ) => Context | null | undefined | Promise<Context | null | undefined>;
    audit?: AuditPort<Installation, Principal> | undefined;
    observe?: ObservationOptions | undefined;
  },
  reviewed: {
    dispatch: ReturnType<typeof webDispatcher<Context>>["dispatch"];
    /** The Commands this entry point serves. */
    methods: readonly string[];
    critical: (method: string) => boolean;
  },
) {
  const auditPort = options.audit && openAuditPort(options.audit);
  if (
    (reviewed.methods.some(reviewed.critical) || options.critical) &&
    !auditPort
  )
    throw configInvalid(
      `critical ${callPath} methods require an audit publisher`,
    );
  const observe = openObservation(
    options.observe,
    Object.keys(options.errorCatalog ?? {}),
  );

  return () => {
    const observed = observe?.(callPath);
    const trace = observed?.trace ?? createCallTrace();

    /** An operator-visible admission failure the audit port must hear about. */
    const reportFailure = () => {
      trace.fault = true;
      auditPort?.reportFailure("authentication");
    };

    async function openAudit(
      installation: Installation,
      principal: Principal | undefined,
      reason: AuditReasonFor<"authentication"> | undefined,
    ) {
      const session = fromThrowable(() =>
        auditPort?.createSession(
          installation,
          principal,
          observed?.correlationId,
        ),
      )();
      if (session.isOk() && reason !== undefined)
        await session.value?.emit("authentication", reason);
      if (session.isErr()) reportFailure();
      return session;
    }

    return {
      trace,
      reportFailure,
      finish(httpStatus: number | undefined, response?: JsonRpcResponse) {
        observed?.finish(httpStatus, response);
      },
      /** Audit a failed authentication; an unavailable audit is reported. */
      async auditRejection(
        installation: Installation,
        reason: AuditReasonFor<"authentication">,
      ) {
        await openAudit(installation, undefined, reason);
      },
      async dispatch(
        request: unknown,
        installation: Installation,
        principal: Principal,
        reader: UserReader | undefined,
        reason?: AuditReasonFor<"authentication">,
      ): Promise<PostAdmissionResult> {
        // A recorded authentication is audited even when building handler context fails.
        const early =
          reason === undefined
            ? undefined
            : await openAudit(installation, principal, reason);
        if (early?.isErr()) return { kind: "unavailable" };

        const context = await fromAsyncThrowable(async () =>
          options.context(installation, principal, callPath),
        )();
        if (context.isErr() || context.value == null)
          return { kind: "unavailable" };
        const handlerContext = context.value;

        const session =
          early ?? (await openAudit(installation, principal, undefined));
        if (session.isErr()) return { kind: "unavailable" };
        const response = await fromAsyncThrowable(async () =>
          reviewed.dispatch(request, handlerContext, session.value, {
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

/** One started call: its trace, failure reporting, and post-admission dispatch. */
export type CallPipelineCall<Installation, Principal> = ReturnType<
  ReturnType<
    typeof createCallPipeline<unknown, Installation, Principal, CallPath>
  >
>;
