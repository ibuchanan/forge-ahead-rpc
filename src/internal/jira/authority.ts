import { isPlainRecord, ownValue } from "../shapes";
import type { UserReader } from "../user-reader";

export const isReservedJiraAuthority = (name: string) =>
  name.startsWith("jira:");

async function checkJiraAdminister({
  reader,
}: {
  reader: UserReader | undefined;
}) {
  const response = await reader?.(
    "/rest/api/3/mypermissions?permissions=ADMINISTER",
  );
  if (response?.status !== 200 || !isPlainRecord(response.body)) return;
  const permissions = ownValue(response.body, "permissions");
  if (!isPlainRecord(permissions)) return;
  const administer = ownValue(permissions, "ADMINISTER");
  if (!isPlainRecord(administer)) return;
  const decision = ownValue(administer, "havePermission");
  return typeof decision === "boolean" ? decision : undefined;
}

export const jiraAuthorities = [
  ["jira:administer", checkJiraAdminister],
] as const;
