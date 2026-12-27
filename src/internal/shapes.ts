import { RpcConfigurationError } from "./configuration-error";

/** Copy a fixed set of own members whose values are defined, in key-list order. */
export function copyDefined<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
  copy: Partial<{ [P in K]: (value: T[P]) => T[P] }> = {},
): Pick<T, K> {
  const result: Partial<Pick<T, K>> = {};
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined)
      Object.assign(result, { [key]: copy[key]?.(value) ?? value });
  }
  return result as Pick<T, K>;
}

const identifier = /^[A-Za-z_$][\w$]*$/;
export const isIdentifier = (name: unknown): name is string =>
  typeof name === "string" && identifier.test(name);

/** Read an own table entry without falling back to the prototype. */
export function ownValue<T>(
  table: Readonly<Record<string, T>> | null | undefined,
  key: string,
): T | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Untrusted input guard: a non-null, non-array object. */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Require an ordinary or null-prototype record. */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Throw a located issue in the catalog or schema being validated. */
export function fail(where: string, reason: string): never {
  throw new RpcConfigurationError("catalog-invalid", `${where}: ${reason}`, {
    where,
    reason,
  });
}

/** Require an object at an untrusted-input boundary. */
export function object(value: unknown, where: string): Record<string, unknown> {
  return isPlainObject(value) ? value : fail(where, "expected object");
}

/** Require a list at an untrusted-input boundary. */
export function list(value: unknown, where: string): unknown[] {
  return Array.isArray(value) ? value : fail(where, "expected array");
}

/** Validate an annotation string using the profile's code-point limit. */
export function boundedString(
  where: string,
  field: string,
  value: unknown,
  limit: number,
): string {
  if (typeof value !== "string") fail(where, `${field} must be a string`);
  if (Array.from(value).length > limit)
    fail(where, `${field} exceeds ${limit} characters`);
  return value;
}

/** JSON-RPC request IDs are strings or finite numbers. */
export function isRequestId(value: unknown): value is string | number {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** Plain JSON only: no cycles, functions, class instances, or non-finite numbers. */
export function isJsonValue(
  value: unknown,
  ancestors = new Set<object>(),
): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || ancestors.has(value)) return false;
  if (!Array.isArray(value) && !isPlainRecord(value)) return false;
  ancestors.add(value);
  const values = Array.isArray(value)
    ? Array.from(value)
    : Object.values(value);
  const valid = values.every((item) => isJsonValue(item, ancestors));
  ancestors.delete(value);
  return valid;
}

/** JSON with object keys sorted, so equal values serialize identically. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlainObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
