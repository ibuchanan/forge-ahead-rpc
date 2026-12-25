import { fail, isJsonValue, isPlainObject } from "./shapes";

/** Validate author-declared public errors, independently of the executable catalog. */
export function validateErrorMetadata(method: {
  name?: unknown;
  errors?: unknown;
  "x-retryable-errors"?: unknown;
}): void {
  if (Object.hasOwn(method, "errors") && !Array.isArray(method.errors))
    fail(`${String(method.name)}.errors`, "invalid inline error metadata");
  const codes = new Set<number>();
  for (const entry of (method.errors ?? []) as unknown[]) {
    const error = isPlainObject(entry)
      ? entry
      : fail(`${String(method.name)}.errors`, "invalid inline error metadata");
    if (
      "$ref" in error ||
      !Number.isInteger(error["code"]) ||
      typeof error["message"] !== "string" ||
      codes.has(error["code"] as number) ||
      (Object.hasOwn(error, "data") && !isJsonValue(error["data"]))
    )
      fail(`${String(method.name)}.errors`, "invalid inline error metadata");
    codes.add(error["code"] as number);
  }
  if (Object.hasOwn(method, "x-retryable-errors")) {
    const retry = method["x-retryable-errors"];
    if (
      !Array.isArray(retry) ||
      new Set(retry).size !== retry.length ||
      Array.from(retry).some(
        (code) => !Number.isInteger(code) || !codes.has(code),
      )
    )
      fail(
        `${String(method.name)}.x-retryable-errors`,
        "expected unique declared integer error codes",
      );
  }
}
