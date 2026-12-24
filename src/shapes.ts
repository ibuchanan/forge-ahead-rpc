/** A JSON-RPC 2.0 error member, as returned on the wire and reported to callers. */
export type ErrorMember = { code: number; message: string; data?: unknown };

/** Untrusted input guard: a non-null, non-array object. */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
