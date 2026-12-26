import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
// fallow-ignore-next-line boundary-violation -- Exercises the admission pipeline interface.
import { admissionPipeline } from "../src/internal/dispatch";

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
  const { dispatch } = admissionPipeline(options, () => ({}));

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
    const { dispatch } = admissionPipeline(options, () => ({
      async guard(method, _context, emit) {
        await emit("authorization", reason, method);
        return reason === "denied" ? { name: "forbidden", reason } : undefined;
      },
    }));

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
