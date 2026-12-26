/** Default a JSON Content-Type unless the caller supplied one in any letter case. */
export function jsonContentType(
  headers: Record<string, string[]>,
): Record<string, string[]> {
  return Object.keys(headers).some(
    (name) => name.toLowerCase() === "content-type",
  )
    ? headers
    : { "Content-Type": ["application/json"], ...headers };
}
