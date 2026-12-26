import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import { createDispatchFrame } from "../src/frame";
import { resolveErrors } from "../src/errors";

const errors = resolveErrors().builtin;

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
    error: errors["invalid-request"],
  });
  expect(routed).toEqual([]);

  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    result: "read",
  });
  expect(routed).toEqual([["example.read", {}, {}], false]);
});

test("dispatch frame frames a route error without changing its member", async () => {
  const denied = { code: -32001, message: "Denied" };
  const dispatch = createDispatchFrame(errors, async () => err(denied));
  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: denied,
  });
});
