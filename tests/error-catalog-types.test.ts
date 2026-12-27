import { expect, test } from "bun:test";
// fallow-ignore-next-line boundary-violation -- Exercises the error resolution interface.
import { resolveErrors } from "../src/internal/errors";

const errors = resolveErrors({
  "custom-error": { title: "Custom error", code: -32002 },
});

test("resolved catalog narrows names and only looks up mapped errors", () => {
  const reported = errors.reportable("custom-error");
  if (reported !== undefined) {
    const allowed:
      | "custom-error"
      | "command-failed"
      | "forbidden"
      | "invalid-params"
      | "internal-error" = reported;
    expect(errors.member(allowed).message).toBeTruthy();
  }

  expect(() => {
    // @ts-expect-error names absent from the resolved catalog are not members
    errors.member("not-configured");
  }).toThrow("Unregistered RPC error");
  expect(errors.member("custom-error")).toEqual({
    code: -32002,
    message: "Custom error",
  });
});

test("resolved catalog safely supports special object property names", () => {
  const errors = resolveErrors({
    ["__proto__"]: { title: "Prototype-shaped name", code: -32002 },
  });
  expect(errors.reportable("__proto__")).toBe("__proto__");
  expect(errors.member("__proto__")).toEqual({
    code: -32002,
    message: "Prototype-shaped name",
  });
});
