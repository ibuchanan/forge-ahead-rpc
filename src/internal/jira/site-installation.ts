import { isPlainObject, ownValue } from "../shapes";

const jiraSiteAri =
  /^ari:cloud:jira::site\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

export type JiraSiteInstallation = { cloudId: string; apiBase: string };

/** Resolve a Jira site only from the trusted Forge invocation context. */
export function jiraSiteInstallation(
  context: unknown,
): JiraSiteInstallation | undefined {
  const installContext = isPlainObject(context)
    ? ownValue(context, "installContext")
    : undefined;
  if (typeof installContext !== "string") return undefined;
  const cloudId = jiraSiteAri.exec(installContext)?.[1];
  if (cloudId === undefined) return undefined;
  return { cloudId, apiBase: `https://api.atlassian.com/ex/jira/${cloudId}` };
}
