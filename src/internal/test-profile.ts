import type { ExecutionMode, ReviewedPolicyTable } from "./catalog";

declare const __RPC_DEV_PROFILE__: boolean;

/**
 * The published package always uses `productionSelection`; it has no runtime opt-in.
 * Only the separate development build from a source checkout selects all reviewed web methods.
 */
export function createTestProfileSelection<Context>(
  webPolicy: ReviewedPolicyTable,
  productionSelection: (context: Context) => Record<string, ExecutionMode>,
): (context: Context) => Record<string, ExecutionMode> {
  return typeof __RPC_DEV_PROFILE__ !== "undefined" && __RPC_DEV_PROFILE__
    ? () =>
        Object.fromEntries(
          Object.entries(webPolicy)
            .filter(([, policy]) => policy.callPath.includes("web"))
            .map(([name, policy]) => [name, policy.execution]),
        )
    : productionSelection;
}
