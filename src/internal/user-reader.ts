/** Read an app-owned, single-slash relative product path as the caller. */
export type UserReader = (
  path: string,
  signal?: AbortSignal,
) => Promise<{ status: number; body: unknown }>;

/** Bind a UserReader to a caller's GET, refusing other paths and any redirect. */
export function productReader(
  get: (
    path: string,
    init: RequestInit & { headers: Record<string, string> },
  ) => Promise<Response>,
): UserReader {
  return async (path, signal) => {
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
      throw new TypeError("Expected a single-slash relative product path");
    const response = await get(path, {
      method: "GET",
      redirect: "error",
      headers: { Accept: "application/json" },
      ...(signal && { signal }),
    });
    if (response.redirected) throw new Error("Unexpected redirect");
    const body: unknown = await response.json().catch(() => undefined);
    return { status: response.status, body };
  };
}
