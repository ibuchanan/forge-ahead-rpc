import { RpcConfigurationError } from "./configuration-error";
import {
  isReservedJiraAuthority as isReserved,
  jiraAuthorities,
} from "./jira/authority";
import { fail } from "./shapes";
import type { UserReader } from "./user-reader";

/** Inputs to an app Authority for the selected Command. */
export type AuthorityInput<Context> = {
  method: string;
  context: Context;
  /** The caller-scoped reader, or undefined if none was bound. */
  reader: UserReader | undefined;
};

/** An app Authority's decision: true allows, false denies. */
export type AuthorityDecision = boolean;

type AuthorityCheck<Context, Decision> = (
  input: AuthorityInput<Context>,
) => Decision | Promise<Decision>;

/** A synchronous or asynchronous app check registered in WebOptions.authorities. */
export type Authority<Context> = AuthorityCheck<Context, AuthorityDecision>;

const builtInAuthorities = new Map<
  string,
  AuthorityCheck<unknown, AuthorityDecision | undefined>
>(jiraAuthorities);

export function parseAuthorityNames(value: unknown, where: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    new Set(value).size !== value.length ||
    Array.from(value).some(
      (name) =>
        typeof name !== "string" ||
        !/^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?$/.test(name) ||
        (isReserved(name) && !builtInAuthorities.has(name)),
    )
  )
    fail(where, "expected unique known or app authority names");
  return [...value];
}

export function requiredAuthorityNames(
  policies: Iterable<{ authority?: readonly string[] }>,
): ReadonlySet<string> {
  return new Set([...policies].flatMap(({ authority }) => authority ?? []));
}

export function resolveAuthorities<Context>(
  required: Iterable<string>,
  registered?: Readonly<Record<string, Authority<Context>>>,
) {
  const authorities = new Map<
    string,
    AuthorityCheck<Context, AuthorityDecision | undefined>
  >(Object.entries(registered ?? {}));
  for (const name of authorities.keys()) {
    if (isReserved(name))
      throw new RpcConfigurationError(
        "config-invalid",
        `Reserved app authority: ${name}`,
      );
  }
  for (const [name, check] of builtInAuthorities) authorities.set(name, check);
  for (const name of required) {
    if (typeof authorities.get(name) !== "function")
      throw new RpcConfigurationError(
        "config-invalid",
        `Missing app authority: ${name}`,
      );
  }
  return async (
    names: readonly string[],
    input: AuthorityInput<Context>,
  ): Promise<"allowed" | "denied" | "unavailable"> => {
    try {
      for (const name of names) {
        const decision = await authorities.get(name)?.({ ...input });
        if (decision !== true)
          return decision === false ? "denied" : "unavailable";
      }
      return "allowed";
    } catch {
      return "unavailable";
    }
  };
}
