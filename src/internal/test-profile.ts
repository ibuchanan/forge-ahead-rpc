import type { ExecutionMode, ReviewedPolicyTable } from "./catalog";

declare const __RPC_DEV_PROFILE__: boolean;

/** Select all reviewed web methods only when enabled by the development build. */
export function createTestProfileSelection<Context>(
  webPolicy: ReviewedPolicyTable,
  productionSelection: (context: Context) => Record<string, ExecutionMode>,
): (context: Context) => Record<string, ExecutionMode> {
  return typeof __RPC_DEV_PROFILE__ !== "undefined" && __RPC_DEV_PROFILE__
    ? () =>
        Object.fromEntries(
          Object.entries(webPolicy).map(([name, policy]) => [
            name,
            policy.execution,
          ]),
        )
    : productionSelection;
}
