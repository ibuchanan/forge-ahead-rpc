import type { AuthorizationOutcome } from "./audit";
import type { CallPath } from "./catalog";
import type { ErrorFailure } from "./errors";
import { isPlainRecord, ownValue } from "./shapes";

/** A Command rejection passed to the remediation callback before the handler runs. */
export type PreHandlerFailure = {
  method: string;
  entry: "execute" | "dispatch" | "invoke";
  /** The effective path, added by reviewed dispatch; absent for the standalone core. */
  callPath?: CallPath;
} & (
  | { kind: "invalid-params"; reason?: never }
  | { kind: "forbidden"; reason: Exclude<AuthorizationOutcome, "allowed"> }
);

export type RemediationOptions = {
  /** Optional explicit action allowlist; otherwise use the description map's keys. */
  remediationActions?: Readonly<Record<string, readonly string[]>>;
  /** Declared descriptions by Command and action, for hints that omit a message. */
  remediationDescriptions?: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  /** App-owned advice for a Command rejected before its handler runs. */
  remediation?: (
    failure: PreHandlerFailure,
  ) => { action: string; message?: string } | undefined;
};

function enumerableValue(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor?.enumerable ? descriptor.value : undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the hint contract excludes C0 and C1 controls.
const controlCharacter = /[\x00-\x1f\x7f-\x9f]/;

function readHint(
  candidate: unknown,
  actions: readonly string[],
  descriptions?: Readonly<Record<string, string>>,
) {
  if (!isPlainRecord(candidate)) return undefined;
  const keyCount = Reflect.ownKeys(candidate).length;
  const action = enumerableValue(candidate, "action");
  if (typeof action !== "string" || !actions.includes(action)) return undefined;
  const message =
    keyCount === 1
      ? ownValue(descriptions, action)
      : keyCount === 2
        ? enumerableValue(candidate, "message")
        : undefined;
  if (
    typeof message === "string" &&
    message.length >= 1 &&
    message.length <= 500 &&
    !controlCharacter.test(message)
  )
    return { action, message };
  return undefined;
}

/** Apply a Command's declared Remediation to both sources of error data. */
export function createRemediation(
  options: RemediationOptions,
  allowsHints?: (method: string) => boolean,
) {
  const actionsFor = (method: string) =>
    allowsHints?.(method) === false
      ? []
      : options.remediationActions === undefined
        ? Object.keys(ownValue(options.remediationDescriptions, method) ?? {})
        : (ownValue(options.remediationActions, method) ?? []);

  function handlerData(method: string, data: unknown): unknown {
    if (!isPlainRecord(data)) return data;
    const hint = Object.getOwnPropertyDescriptor(data, "remediation");
    if (!hint) return data;
    const actions = actionsFor(method);
    if (hint.enumerable && actions.length && readHint(hint.value, actions))
      return data;
    return Object.fromEntries(
      Object.keys(data)
        .filter((key) => key !== "remediation")
        .map((key) => [key, data[key]]),
    );
  }

  function preHandlerFailure(
    failure: PreHandlerFailure,
  ): ErrorFailure<PreHandlerFailure["kind"]> {
    const { method, kind } = failure;
    const actions = actionsFor(method);
    if (actions.length) {
      try {
        const candidate = options.remediation?.(failure);
        const hint = readHint(
          candidate,
          actions,
          ownValue(options.remediationDescriptions, method),
        );
        if (hint) return { kind, data: { remediation: hint } };
      } catch {
        // Advice is optional; preserve the original failure.
      }
    }
    return { kind };
  }

  return { handlerData, preHandlerFailure };
}
