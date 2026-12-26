import { expect, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import { createDispatcher } from "../src/dispatcher";

const request = {
  jsonrpc: "2.0",
  id: 4,
  method: "example.read",
  params: {},
};

test("dispatcher validates before invoking and frames the result", async () => {
  const calls: unknown[] = [];
  const dispatch = createDispatcher({
    handlers: {
      "example.read": async (params: unknown, context: unknown) => {
        calls.push([params, context]);
        return ok("read");
      },
    },
    inputValidators: { "example.read": () => true },
    outputValidators: { "example.read": () => true },
  });
  expect(await dispatch({ ...request, extra: true }, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: { code: -32600, message: "Invalid request" },
  });
  expect(calls).toEqual([]);

  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    result: "read",
  });
  expect(calls).toEqual([[{}, {}]]);
});

test("dispatcher maps a named handler error to its wire member", async () => {
  const dispatch = createDispatcher({
    handlers: { example: async () => err("forbidden") },
    inputValidators: { example: () => true },
    outputValidators: { example: () => true },
    errorCatalog: { forbidden: { code: -32001, title: "Denied" } },
  });
  expect(await dispatch({ ...request, method: "example" }, {})).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: { code: -32001, message: "Denied" },
  });
});
