import { isPlainObject } from "./shapes";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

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

const basicAuthenticators = new WeakSet<object>();

export const isJiraBasicAuthenticator = (authenticate: object) =>
  basicAuthenticators.has(authenticate);

export function jiraBasicAuthenticator({
  fetch = globalThis.fetch,
  wrap,
}: {
  fetch?: Fetch;
  wrap?: (fetch: Fetch) => Fetch;
} = {}) {
  const authenticate = async (
    authorization: string,
    { apiBase }: { apiBase: string },
  ) => {
    if (!validBasicAuthorization(authorization)) return unauthorized;
    const unavailable = { kind: "unavailable" as const };
    try {
      const request = wrap ? wrap(fetch) : fetch;
      const response = await request(`${apiBase}/rest/api/3/myself`, {
        method: "GET",
        headers: { Authorization: authorization, Accept: "application/json" },
        redirect: "error",
      });
      if (response.redirected) return unavailable;
      if (response.status === 401 || response.status === 403)
        return unauthorized;
      if (response.status !== 200) return unavailable;
      const account: unknown = await response.json();
      if (!isPlainObject(account)) return unavailable;
      const { accountId, accountType, active } = account;
      if (typeof accountId !== "string" || !accountId) return unavailable;
      if (accountType !== "atlassian" || active !== true) return unauthorized;
      return { kind: "authenticated" as const, principal: { accountId } };
    } catch {
      return unavailable;
    }
  };
  basicAuthenticators.add(authenticate);
  return authenticate;
}
