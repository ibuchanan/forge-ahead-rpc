/** Read an app-owned, single-slash relative product path as the caller. */
export type UserReader = (
  path: string,
  signal?: AbortSignal,
) => Promise<{ status: number; body: unknown }>;
