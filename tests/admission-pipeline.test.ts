import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import { createDispatcher, createReviewedDispatcher } from "../src/index";

test("dispatch never exposes Remediation for a registered discovery handler", async () => {
  const method = "rpc.discover";
  const hint = { action: "retry", message: "Try again" };
  const dispatch = createDispatcher({
    handlers: {
      [method]: async () =>
        err({
          name: "command-failed",
          data: { remediation: hint, keep: true },
        }),
    },
    inputValidators: {
      [method]: (params) => Object.keys(params as object).length === 0,
    },
    outputValidators: { [method]: () => true },
    remediationActions: { [method]: [hint.action] },
    remediation: () => hint,
  });
  const envelope = { jsonrpc: "2.0", id: 1, method };

  expect(await dispatch({ ...envelope, params: {} }, {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32000, message: "Command failed", data: { keep: true } },
  });
  expect(await dispatch({ ...envelope, params: { extra: true } }, {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32602, message: "Invalid params" },
  });
});
const request = { jsonrpc: "2.0", id: 1, method: "write", params: {} };

function command() {
  const steps: string[] = [];
  return {
    steps,
    options: {
      handlers: {
        write: async () => {
          steps.push("handler");
          return ok("saved");
        },
      },
      inputValidators: { write: () => true },
      outputValidators: { write: () => true },
      critical: () => true,
    },
    audit: {
      async emit(phase: string, reason: string, method?: string) {
        steps.push(`${phase}:${reason}:${method}`);
        return true;
      },
    },
  };
}

test("dispatch without a guard audits the critical attempt before execution", async () => {
  const { options, steps, audit } = command();
  const dispatch = createDispatcher(options);

  expect(await dispatch(request, {}, audit)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: "saved",
  });
  expect(steps).toEqual([
    "attempt:started:write",
    "handler",
    "outcome:succeeded:write",
  ]);
});

test.each(["denied", "allowed"] as const)(
  "dispatch honors a guard that reports %s before attempting a critical Command",
  async (reason) => {
    const { options, steps, audit } = command();
    const { dispatch } = createReviewedDispatcher({
      ...options,
      catalog: {
        openrpc: "1.3.2",
        info: { title: "Admission", version: "1" },
        methods: [
          {
            name: "write",
            paramStructure: "by-name",
            params: [],
            result: { name: "result", schema: { type: "string" } },
            "x-forge-ahead": {
              callPath: ["web"],
              execution: "asApp",
              audit: "critical",
            },
          },
        ],
      },
      reviewedPolicy: {
        write: { callPath: ["web"], execution: "asApp", audit: "critical" },
      },
      selection: () => ({ write: "asApp" }),
      authorize: async () => reason === "allowed",
    });

    expect(await dispatch(request, {}, audit)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      ...(reason === "denied"
        ? { error: { code: -32001, message: "Not permitted" } }
        : { result: "saved" }),
    });
    expect(steps).toEqual(
      reason === "denied"
        ? ["authorization:denied:write"]
        : [
            "authorization:allowed:write",
            "attempt:started:write",
            "handler",
            "outcome:succeeded:write",
          ],
    );
  },
);
