import { catalogInvalid } from "./configuration-error";
import { isPlainObject } from "./shapes";

/** Throw a located issue in the catalog or schema being validated. */
export function fail(where: string, reason: string): never {
  throw catalogInvalid({ where, reason });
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
