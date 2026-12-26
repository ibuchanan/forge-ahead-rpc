import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import { createDispatchFrame } from "../src/frame";
import { resolveErrors } from "../src/errors";

const errors = resolveErrors();

const request = {
  jsonrpc: "2.0",
  id: 4,
  method: "example.read",
  params: {},
};

test("dispatch frame validates first, routes once, and frames the result", async () => {
  const routed: unknown[] = [];
  const dispatch = createDispatchFrame(errors, async (...args) => {
    routed.push(args.slice(0, 3));
    const [, , , emit] = args;
    routed.push(await emit("outcome", "succeeded", "example.read"));
    return ok("read");
  });

  expect(await dispatch({ ...request, extra: true }, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: errors.builtin["invalid-request"],
  });
  expect(routed).toEqual([]);

  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    result: "read",
  });
  expect(routed).toEqual([["example.read", {}, {}], false]);
});

test("dispatch frame maps a named route error to its wire member", async () => {
  const deniedErrors = resolveErrors({
    forbidden: { code: -32001, title: "Denied" },
  });
  const dispatch = createDispatchFrame(deniedErrors, async () =>
    err({ name: "forbidden" }),
  );
  const denied = deniedErrors.member("forbidden");
  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: denied,
  });
});
