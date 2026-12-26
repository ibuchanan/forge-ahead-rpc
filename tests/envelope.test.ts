import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createDispatcher } from "../src/dispatcher";

const dispatch = createDispatcher({
  handlers: { example: async (params: Record<string, unknown>) => ok(params) },
  inputValidators: { example: () => true },
  outputValidators: { example: () => true },
});
const request = {
  jsonrpc: "2.0" as const,
  method: "example",
  params: {},
  id: 1,
};

const invalid = (
  code: number,
  message: string,
  id: string | number | null,
) => ({
  jsonrpc: "2.0" as const,
  id,
  error: { code, message },
});

test("dispatch accepts an object envelope and returns its handler result", async () => {
  expect(await dispatch(request, {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
});

test("dispatch accepts a JSON-text envelope unchanged", async () => {
  expect(await dispatch(JSON.stringify(request), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: {},
  });
});

test("malformed JSON returns a parse error with null id", async () => {
  expect(await dispatch("{", {})).toEqual(invalid(-32700, "Parse error", null));
});

test("invalid envelopes retain only valid ids in their responses", async () => {
  for (const [value, id] of [
    [[], null],
    [{ ...request, extra: true }, 1],
    [{ ...request, jsonrpc: "1.0" }, 1],
    [{ ...request, method: "" }, 1],
    [{ jsonrpc: "2.0", method: "example", params: {} }, null],
    [{ ...request, id: null }, null],
    [{ ...request, id: Number.NaN }, null],
    [{ ...request, params: [] }, 1],
    [{ method: "example", params: {}, id: 1 }, 1],
  ] as const) {
    expect(await dispatch(value, {})).toEqual(
      invalid(-32600, "Invalid request", id),
    );
  }
});
