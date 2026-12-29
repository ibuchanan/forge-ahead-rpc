import { fromAsyncThrowable, fromThrowable } from "@forge-ahead/errors";
import { type AuditPort, type AuditReasonFor, openAuditPort } from "./audit";
import { configInvalid } from "./configuration-error";
import type { JsonRpcResponse } from "./dispatch";
import {
  type CallPath,
  createCallTrace,
  type ObservationGate,
  type ObservationOptions,
  openObservation,
} from "./observation";
import { type ReviewedCatalog, reviewedCatalog } from "./reviewed-catalog";
import {
  type DiscoveryOptions,
  type ReviewedOptions,
  reviewedDispatcher,
} from "./reviewed-dispatch";
import type { UserReader } from "./user-reader";

type PostAdmissionResult =
  { kind: "unavailable" } | { kind: "dispatched"; response: JsonRpcResponse };

/** What an entry point supplies to open one call path. */
export type CallPathOptions<
  Context,
  Installation,
  Principal,
  Path extends CallPath,
> = ReviewedOptions<Context> &
  DiscoveryOptions & {
    context: (
      installation: Installation,
      principal: Principal,
      callPath: Path,
    ) => Context | null | undefined | Promise<Context | null | undefined>;
    audit?: AuditPort<Installation, Principal> | undefined;
    observe?: ObservationOptions | undefined;
  };

/** One started call: its observation, failure reporting, and post-admission dispatch. */
export type StartedCall<Installation, Principal> = {
  /** Record where the library stopped the call and, for JSON-RPC errors, why. */
  stopped(stop: { gate?: ObservationGate | undefined; failure?: string }): void;
  /** An operator-visible admission failure the audit port must hear about. */
  reportFailure(): void;
  finish(httpStatus: number | undefined, response?: JsonRpcResponse): void;
  /** Audit a failed authentication; an unavailable audit is reported. */
  auditRejection(
    installation: Installation,
    reason: AuditReasonFor<"authentication">,
  ): Promise<void>;
  /** Build trusted context, open audit, and dispatch an admitted request. */
  dispatch(
    request: unknown,
    installation: Installation,
    principal: Principal,
    reader: UserReader | undefined,
    reason?: AuditReasonFor<"authentication">,
  ): Promise<PostAdmissionResult>;
};

/**
 * Open one call path: the reviewed contract, its dispatcher, audit, and
 * observation. `only` narrows the path to a single Command an entry point
 * serves, which must be reviewed for it.
 */
export function openCallPath<
  Context,
  Installation,
  Principal,
  Path extends CallPath,
>(
  callPath: Path,
  options: CallPathOptions<Context, Installation, Principal, Path>,
  only?: string,
): {
  reviewed: ReturnType<ReviewedCatalog["on"]>;
  /** The Commands this entry point serves. */
  methods: readonly string[];
  start: () => StartedCall<Installation, Principal>;
} {
  const view = reviewedCatalog(options.catalog, options);
  const { dispatch } = reviewedDispatcher(options, view);
  const reviewed = view.on(callPath);
  if (only !== undefined && !reviewed.methods.includes(only))
    throw configInvalid(
      `Command is not reviewed for the ${callPath} call path`,
    );
  const methods = only === undefined ? reviewed.methods : [only];
  const auditPort = options.audit && openAuditPort(options.audit);
  if ((methods.some(view.critical) || options.critical) && !auditPort)
    throw configInvalid(
      `critical ${callPath} methods require an audit publisher`,
    );
  const observe = openObservation(
    options.observe,
    Object.keys(options.errorCatalog ?? {}),
  );

  const start = (): StartedCall<Installation, Principal> => {
    const observed = observe?.(callPath);
    const trace = observed?.trace ?? createCallTrace();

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
      stopped({ gate, failure }) {
        if (gate) trace.gate = gate;
        if (failure) trace.failure = failure;
      },
      reportFailure,
      finish(httpStatus, response) {
        observed?.finish(httpStatus, response);
      },
      async auditRejection(installation, reason) {
        await openAudit(installation, undefined, reason);
      },
      async dispatch(request, installation, principal, reader, reason) {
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
          dispatch(request, handlerContext, session.value, {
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
  return { reviewed, methods, start };
}
