import {
  type ExecutionMode,
  type ReviewedPolicyTable,
  reaches,
} from "./catalog";

declare const __RPC_DEV_PROFILE__: boolean;

/**
 * The published package always uses `productionSelection`; it has no runtime opt-in.
 * Only the separate development build from a source checkout selects all reviewed web methods.
 */
export function createTestProfileSelection<Context>(
  reviewedPolicy: ReviewedPolicyTable,
  productionSelection: (context: Context) => Record<string, ExecutionMode>,
): (context: Context) => Record<string, ExecutionMode> {
  return typeof __RPC_DEV_PROFILE__ !== "undefined" && __RPC_DEV_PROFILE__
    ? () =>
        Object.fromEntries(
          Object.entries(reviewedPolicy)
            .filter(([, policy]) => reaches(policy, "web"))
            .map(([name, policy]) => [name, policy.execution]),
        )
    : productionSelection;
}
