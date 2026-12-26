import { expect, test } from "bun:test";
// fallow-ignore-next-line boundary-violation -- Exercises the remediation interface.
import { createRemediation } from "../src/internal/remediation";

const method = "note.read";
const action = "retry";
const message = "Try again";
const declarations = {
  remediationActions: { [method]: [action] },
  remediationDescriptions: { [method]: { [action]: message } },
};
const failure = { method, name: "invalid-params", entry: "execute" } as const;

function unexpectedGetter(): never {
  throw new Error("must not read the getter");
}

const invalidHints = [
  [
    "action getter",
    {
      get action() {
        return unexpectedGetter();
      },
      message,
    },
  ],
  [
    "message getter",
    {
      action,
      get message() {
        return unexpectedGetter();
      },
    },
  ],
  [
    "non-enumerable action",
    Object.defineProperty({ action, message }, "action", { enumerable: false }),
  ],
  [
    "non-enumerable message",
    Object.defineProperty({ action, message }, "message", {
      enumerable: false,
    }),
  ],
  ["extra key", { action, message, extra: true }],
  ["extra symbol key", { action, message, [Symbol()]: true }],
  ["C0 control", { action, message: "Try\nagain" }],
  ["C1 control", { action, message: "Try\u0085again" }],
  ["empty message", { action, message: "" }],
  ["message over 500 UTF-16 code units", { action, message: "🚀".repeat(251) }],
  ["undeclared action", { action: "undeclared", message }],
] as const;

test.each(invalidHints)(
  "rejects a hint with %s on both sources",
  (_label, hint) => {
    const policy = createRemediation({
      ...declarations,
      remediation: () => hint,
    });
    expect(
      policy.handlerData(method, { remediation: hint, keep: true }),
    ).toEqual({ keep: true });
    expect(policy.preHandlerFailure(failure)).toEqual({
      name: "invalid-params",
    });
  },
);

test.each([
  [1, "x"],
  [500, "🚀".repeat(250)],
] as const)("accepts a message of %i UTF-16 code units", (_length, message) => {
  const hint = { action, message };
  const data = { remediation: hint };
  const policy = createRemediation({
    ...declarations,
    remediation: () => hint,
  });
  expect(policy.handlerData(method, data)).toEqual(data);
  expect(policy.preHandlerFailure(failure)).toEqual({
    name: "invalid-params",
    data,
  });
});

test("only pre-handler hints default the description, from an enumerable action", () => {
  const actionOnly = { action };
  const policy = createRemediation({
    ...declarations,
    remediation: () => actionOnly,
  });
  expect(policy.handlerData(method, { remediation: actionOnly })).toEqual({});
  expect(policy.preHandlerFailure(failure)).toEqual({
    name: "invalid-params",
    data: { remediation: { action, message } },
  });
  const hidden = Object.defineProperty({}, "action", {
    value: action,
  }) as typeof actionOnly;
  expect(
    createRemediation({
      ...declarations,
      remediation: () => hidden,
    }).preHandlerFailure(failure),
  ).toEqual({ name: "invalid-params" });
});

test("discovery never carries a hint, even with a declared action", () => {
  const discovery = "rpc.discover";
  const hint = { action, message };
  const policy = createRemediation({
    remediationActions: { [discovery]: [action] },
    remediation: () => hint,
  });
  expect(
    policy.handlerData(discovery, { remediation: hint, keep: true }),
  ).toEqual({ keep: true });
  expect(policy.preHandlerFailure({ ...failure, method: discovery })).toEqual({
    name: "invalid-params",
  });
});
