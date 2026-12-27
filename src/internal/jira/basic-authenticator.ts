import { admissionRequirements } from "../admission-requirements";
import type { AuthenticationResult } from "../authentication-result";
import { isPlainObject } from "../shapes";
import type { UserReader } from "../user-reader";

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
      const get = async (path: string, signal?: AbortSignal) => {
        if (!path.startsWith("/") || path.startsWith("//"))
          throw new TypeError("Expected a single-slash relative product path");
        const response = await request(`${apiBase}${path}`, {
          method: "GET",
          headers: { Authorization: authorization, Accept: "application/json" },
          redirect: "error",
          ...(signal && { signal }),
        });
        if (response.redirected) throw new Error("Unexpected redirect");
        return response;
      };
      const response = await get("/rest/api/3/myself");
      if (response.status === 401 || response.status === 403)
        return unauthorized;
      if (response.status !== 200) return unavailable;
      const account: unknown = await response.json();
      if (!isPlainObject(account)) return unavailable;
      const { accountId, accountType, active } = account;
      if (typeof accountId !== "string" || !accountId) return unavailable;
      if (accountType !== "atlassian" || active !== true) return unauthorized;
      const reader: UserReader = async (path, signal) => {
        const result = await get(path, signal);
        const body: unknown = await result.json();
        return { status: result.status, body };
      };
      return {
        kind: "authenticated" as const,
        principal: { accountId },
        reader,
      };
    } catch {
      return unavailable;
    }
  };
  admissionRequirements.set(authenticate, {
    environmentGate: "Jira Basic authentication requires an environment gate",
    commandAuthority:
      "Jira Basic authentication requires an authority on every web Command",
  });
  return authenticate;
}
