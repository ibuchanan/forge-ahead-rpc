import type { UserReader } from "./user-reader";

/** The result of verifying credentials for a webtrigger installation. */
export type AuthenticationResult<Principal> =
  | { kind: "authenticated"; principal: Principal; reader?: UserReader }
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "unavailable" };

/** A construction-time safeguard that an authenticator can't run without. */
export type AdmissionRequirement = "environment-gate" | "command-authority";

/**
 * An authenticator that carries the safeguards it requires. Wrapping it means
 * rebuilding this object, so its requirements can't be dropped by accident.
 */
export type WebtriggerAuthenticator<Installation, Principal> = {
  /** Names the authenticator in construction diagnostics. */
  name: string;
  authenticate: (
    authorization: string,
    installation: Installation,
  ) => Promise<AuthenticationResult<Principal>>;
  requires: readonly AdmissionRequirement[];
};
