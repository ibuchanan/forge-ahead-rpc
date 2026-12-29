import { isPlainRecord, ownValue } from "../shapes";
import type { UserReader } from "../user-reader";

/** What Jira's `myself` resource says about the caller a reader is bound to. */
export type JiraMyself =
  /** Jira refused the caller's credentials (401 or 403). */
  | { kind: "rejected" }
  /** Jira did not answer with an account. */
  | { kind: "unavailable" }
  /** Jira answered 200 without an object carrying a nonempty account ID. */
  | { kind: "malformed" }
  /** `eligible` means an active Atlassian (human) account. */
  | { kind: "account"; accountId: string; eligible: boolean };

/** Read the caller's Jira account; a reader failure propagates to the caller. */
export async function readJiraMyself(reader: UserReader): Promise<JiraMyself> {
  const { status, body } = await reader("/rest/api/3/myself");
  if (status === 401 || status === 403) return { kind: "rejected" };
  if (status !== 200) return { kind: "unavailable" };
  if (!isPlainRecord(body)) return { kind: "malformed" };
  const accountId = ownValue(body, "accountId");
  if (typeof accountId !== "string" || !accountId) return { kind: "malformed" };
  return {
    kind: "account",
    accountId,
    eligible:
      ownValue(body, "accountType") === "atlassian" &&
      ownValue(body, "active") === true,
  };
}
