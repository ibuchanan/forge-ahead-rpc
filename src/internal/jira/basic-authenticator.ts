import type {
  AdmissionRequirement,
  AuthenticationResult,
} from "../authentication-result";
import { isPlainObject } from "../shapes";
import { productReader, type UserReader } from "../user-reader";

export type JiraBasicFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

const unauthorized = { kind: "unauthorized" as const };

function validBasicAuthorization(authorization: string): boolean {
  if (!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(authorization)) return false;
  const encoded = authorization.slice(6);
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.toString("base64") !== encoded) return false;
  const credentials = decoded.toString("utf8");
  return (
    Buffer.from(credentials, "utf8").equals(decoded) &&
    /^[^\s:@]+@[^\s:@]+\.[^\s:@]+:[^\r\n]+(?![\s\S])/.test(credentials)
  );
}

export type JiraBasicAuthenticatorOptions = {
  fetch?: JiraBasicFetch;
  wrap?: (fetch: JiraBasicFetch) => JiraBasicFetch;
};

export type JiraAuthenticationResult = AuthenticationResult<{
  accountId: string;
}>;

export type JiraBasicAuthenticationResult =
  | (Extract<JiraAuthenticationResult, { kind: "authenticated" }> & {
      reader: UserReader;
    })
  | Extract<JiraAuthenticationResult, { kind: "unauthorized" | "unavailable" }>;

export function jiraBasicAuthenticator({
  fetch = globalThis.fetch,
  wrap,
}: JiraBasicAuthenticatorOptions = {}) {
  const authenticate = async (
    authorization: string,
    { apiBase }: { apiBase: string },
  ): Promise<JiraBasicAuthenticationResult> => {
    if (!validBasicAuthorization(authorization)) return unauthorized;
    const unavailable = { kind: "unavailable" as const };
    try {
      const request = wrap ? wrap(fetch) : fetch;
      const reader = productReader((path, init) =>
        request(`${apiBase}${path}`, {
          ...init,
          headers: { Authorization: authorization, ...init.headers },
        }),
      );
      const { status, body: account } = await reader("/rest/api/3/myself");
      if (status === 401 || status === 403) return unauthorized;
      if (status !== 200) return unavailable;
      if (!isPlainObject(account)) return unavailable;
      const { accountId, accountType, active } = account;
      if (typeof accountId !== "string" || !accountId) return unavailable;
      if (accountType !== "atlassian" || active !== true) return unauthorized;
      return {
        kind: "authenticated" as const,
        principal: { accountId },
        reader,
      };
    } catch {
      return unavailable;
    }
  };
  return {
    name: "Jira Basic authentication",
    authenticate,
    requires: [
      "environment-gate",
      "command-authority",
    ] as const satisfies readonly AdmissionRequirement[],
  };
}
