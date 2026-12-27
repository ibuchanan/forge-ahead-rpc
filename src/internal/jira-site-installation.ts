const jiraSiteAri =
  /^ari:cloud:jira::site\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;

/** Resolve a Jira site only from the trusted Forge invocation context. */
export function jiraSiteInstallation(context: unknown) {
  if (
    typeof context !== "object" ||
    context === null ||
    !("installContext" in context)
  )
    return undefined;
  const { installContext } = context;
  if (typeof installContext !== "string") return undefined;
  const cloudId = jiraSiteAri.exec(installContext)?.[1];
  if (cloudId === undefined) return undefined;
  return { cloudId, apiBase: `https://api.atlassian.com/ex/jira/${cloudId}` };
}
