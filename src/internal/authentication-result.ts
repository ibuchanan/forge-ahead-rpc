import type { UserReader } from "./user-reader";

/** The result of verifying credentials for a webtrigger installation. */
export type AuthenticationResult<Principal> =
  | { kind: "authenticated"; principal: Principal; reader?: UserReader }
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "unavailable" };
