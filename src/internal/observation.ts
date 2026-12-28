import { randomUUID } from "node:crypto";
import type { CallPath, ExecutionMode } from "./catalog";
import { configInvalid } from "./configuration-error";
import type { JsonRpcResponse } from "./dispatch";
import { type BuiltinErrorName, isBuiltinErrorName } from "./errors";

export type { CallPath } from "./catalog";

/** Where the library stopped a call before its handler ran. */
export type ObservationGate =
  | "environment"
  | "installation"
  | "identity"
  | "binding"
  | "input"
  | "authority";

/** `refused` is the caller's to fix; `failed` is the app's or platform's. */
export type ObservationOutcome = "succeeded" | "refused" | "failed";

export type CommandStarted = {
  phase: "started";
  callPath: CallPath;
  correlationId: string;
};

export type CommandFinished = {
  phase: "finished";
  callPath: CallPath;
  correlationId: string;
  outcome: ObservationOutcome;
  durationMs: number;
  httpStatus?: number;
  /** JSON-RPC error code, when the response is a JSON-RPC error. */
  code?: number;
  gate?: ObservationGate;
  /** Present only for a selected Command or `rpc.discover`, never a caller-supplied name. */
  method?: string;
  mode?: ExecutionMode;
};

/** Never carries params, results, credentials, principal, messages, or exception detail. */
export type CommandObservation = CommandStarted | CommandFinished;

/** Synchronous and fire-and-forget: a throw or rejection is ignored. */
export type CommandObserver = (event: Readonly<CommandObservation>) => void;

export type ObservationOptions = {
  observers: readonly CommandObserver[];
  /** Application error names to report as `refused` rather than `failed`. */
  refused?: readonly string[];
};

type CallState =
  | { kind: "unbound" }
  | { kind: "discovery"; method: "rpc.discover" }
  | {
      kind: "command";
      method: string;
      mode: ExecutionMode;
      execution: "not-entered" | "entered";
    };

/** Facts the dispatcher and adapter record about one call, read only when it finishes. */
export type CallTrace = {
  state: CallState;
  gate?: ObservationGate;
  /** The failure kind of a JSON-RPC error response. */
  failure?: string;
  /** An operator-visible failure rather than a caller refusal. */
  fault?: boolean;
};

export const createCallTrace = (): CallTrace => ({
  state: { kind: "unbound" },
});

const refusedBuiltins: ReadonlySet<string> = new Set<BuiltinErrorName>([
  "parse-error",
  "invalid-request",
  "method-not-found",
  "invalid-params",
  "forbidden",
]);

const gateByFailure: ReadonlyMap<string, ObservationGate> = new Map([
  ["parse-error", "input"],
  ["invalid-request", "input"],
  ["invalid-params", "input"],
  ["method-not-found", "binding"],
  ["forbidden", "authority"],
]);

/** An HTTP rejection is refused when it is a 4xx the caller caused. */
const httpOutcome = (trace: CallTrace, httpStatus: number | undefined) =>
  !trace.fault &&
  httpStatus !== undefined &&
  httpStatus >= 400 &&
  httpStatus < 500
    ? "refused"
    : "failed";

/** Classify a finished call from what its trace recorded. */
function settle(
  trace: CallTrace,
  refusedNames: ReadonlySet<string>,
  httpStatus: number | undefined,
  response?: JsonRpcResponse,
): Omit<
  CommandFinished,
  "phase" | "callPath" | "correlationId" | "durationMs"
> {
  const { state } = trace;
  const error = response && "error" in response ? response.error : undefined;
  // A failure kind the library raised before entering execution names its gate.
  const enteredExecution =
    state.kind === "command" && state.execution === "entered";
  const preHandler = error && !enteredExecution ? trace.failure : undefined;
  const gate =
    trace.gate ?? (preHandler ? gateByFailure.get(preHandler) : undefined);
  let outcome: ObservationOutcome = "succeeded";
  if (!response) outcome = httpOutcome(trace, httpStatus);
  else if (error)
    outcome = refusedNames.has(trace.failure ?? "") ? "refused" : "failed";
  return {
    outcome,
    ...(httpStatus !== undefined && { httpStatus }),
    ...(error && { code: error.code }),
    ...(gate && { gate }),
    ...(state.kind !== "unbound" && { method: state.method }),
    ...(state.kind === "command" && { mode: state.mode }),
  };
}

export type ObservedCall = {
  correlationId: string;
  trace: CallTrace;
  finish(httpStatus: number | undefined, response?: JsonRpcResponse): void;
};

/** Validate observers once; returns `undefined` when observation is not configured. */
export function openObservation(
  options: ObservationOptions | undefined,
  applicationErrors: readonly string[],
): ((callPath: CallPath) => ObservedCall) | undefined {
  if (options === undefined) return undefined;
  const { observers, refused = [] } = options ?? {};
  if (
    !Array.isArray(observers) ||
    observers.some((observer) => typeof observer !== "function") ||
    !Array.isArray(refused) ||
    refused.some(
      (name) =>
        typeof name !== "string" ||
        isBuiltinErrorName(name) ||
        !applicationErrors.includes(name),
    )
  )
    throw configInvalid("invalid observation configuration");
  const notify = [...observers];
  const refusedNames = new Set<string>([...refusedBuiltins, ...refused]);

  const publish = (event: CommandObservation) => {
    const frozen = Object.freeze(event);
    for (const observer of notify) {
      try {
        const returned: unknown = observer(frozen);
        if (returned instanceof Promise) returned.catch(() => {});
      } catch {
        /* Observation never changes an outcome. */
      }
    }
  };

  return (callPath) => {
    const correlationId = randomUUID();
    const startedAt = performance.now();
    const trace = createCallTrace();
    publish({ phase: "started", callPath, correlationId });
    return {
      correlationId,
      trace,
      finish(httpStatus, response) {
        publish({
          phase: "finished",
          callPath,
          correlationId,
          ...settle(trace, refusedNames, httpStatus, response),
          durationMs: Math.max(0, performance.now() - startedAt),
        });
      },
    };
  };
}
