import { fromThrowable } from "@forge-ahead/errors";
import { configInvalid } from "./configuration-error";

export type WebtriggerEnvironmentOptions = {
  allow?: readonly ("DEVELOPMENT" | "STAGING")[];
  read: () => string;
};

export function createEnvironmentGate(
  environment?: WebtriggerEnvironmentOptions,
) {
  if (!environment) return undefined;

  const { allow = ["DEVELOPMENT"] } = environment;
  const allowed = Array.isArray(allow) ? new Set<string>(allow) : undefined;
  if (
    !allowed ||
    allowed.size === 0 ||
    allowed.size !== allow.length ||
    [...allowed].some((name) => name !== "DEVELOPMENT" && name !== "STAGING")
  )
    throw configInvalid("invalid environment allowlist");

  return (): "admitted" | "refused" | "unreadable" => {
    const current = fromThrowable(() => environment.read())().unwrapOr(
      undefined,
    );
    if (typeof current !== "string") return "unreadable";
    return allowed.has(current) ? "admitted" : "refused";
  };
}
