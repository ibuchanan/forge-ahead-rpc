import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { ok } from "@forge-ahead/errors";
import { createDispatcher } from "../src/dispatcher";

const dispatch = createDispatcher({
  handlers: { example: async (params: Record<string, unknown>) => ok(params) },
  inputValidators: { example: () => true },
  outputValidators: { example: () => true },
});
const outcome = (input: unknown) => dispatch(input, {});
const invalidRequest = { code: -32600, message: "Invalid request" };
const envelopeKeys = ["jsonrpc", "method", "params", "id"];

const validId = fc.oneof(
  fc.string(),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
);
const isObjectLike = (value: unknown): boolean =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isValidId = (value: unknown): boolean =>
  typeof value === "string" ||
  (typeof value === "number" && Number.isFinite(value));
const validRequest = fc.record({
  jsonrpc: fc.constant("2.0"),
  method: fc.constant("example"),
  params: fc.dictionary(fc.string(), fc.jsonValue()),
  id: validId,
});
const withEntry = (
  value: Record<string, unknown>,
  key: string,
  entry: unknown,
) => Object.fromEntries([...Object.entries(value), [key, entry]]);
const without = (value: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

test("any input yields a valid request result or JSON-RPC error response", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.anything(), fc.string(), fc.json()),
      async (input) => {
        const response = await outcome(input);
        expect(response.jsonrpc).toBe("2.0");
        if ("result" in response) {
          expect(isObjectLike(response.result)).toBe(true);
          expect(isValidId(response.id)).toBe(true);
        } else {
          expect(response.error).toHaveProperty("code");
          expect(response.id === null || isValidId(response.id)).toBe(true);
        }
      },
    ),
  );
});

test("a valid envelope is accepted as an object or JSON text", async () => {
  await fc.assert(
    fc.asyncProperty(validRequest, async (request) => {
      expect(await outcome(request)).toEqual({
        jsonrpc: "2.0",
        id: request.id,
        result: request.params,
      });
      const json = JSON.stringify(request);
      const decoded = JSON.parse(json);
      expect(await outcome(json)).toEqual({
        jsonrpc: "2.0",
        id: decoded.id,
        result: decoded.params,
      });
    }),
  );
});

const defects: [
  string,
  fc.Arbitrary<(request: Record<string, unknown>) => unknown>,
][] = [
  [
    "unknown member",
    fc
      .tuple(
        fc.string().filter((key) => !envelopeKeys.includes(key)),
        fc.jsonValue(),
      )
      .map(
        ([key, value]) =>
          (request) =>
            withEntry(request, key, value),
      ),
  ],
  [
    "wrong jsonrpc version",
    fc
      .anything()
      .filter((value) => value !== "2.0")
      .map((value) => (request) => ({ ...request, jsonrpc: value })),
  ],
  ["missing jsonrpc", fc.constant((request) => without(request, "jsonrpc"))],
  [
    "empty or non-string method",
    fc
      .oneof(
        fc.constant(""),
        fc.anything().filter((value) => typeof value !== "string"),
      )
      .map((value) => (request) => ({ ...request, method: value })),
  ],
  ["missing method", fc.constant((request) => without(request, "method"))],
  [
    "params that are not an object",
    fc
      .anything()
      .filter((value) => !isObjectLike(value))
      .map((value) => (request) => ({ ...request, params: value })),
  ],
  ["missing params", fc.constant((request) => without(request, "params"))],
];

test("one defect in an otherwise valid envelope is invalid and keeps its valid id", async () => {
  await fc.assert(
    fc.asyncProperty(
      validRequest,
      fc.oneof(...defects.map(([, defect]) => defect)),
      async (request, defect) => {
        const response = await outcome(defect(request));
        expect(response).toEqual({
          jsonrpc: "2.0",
          id: request.id,
          error: invalidRequest,
        });
      },
    ),
  );
});

test("an unusable id is reported as null, never echoed", async () => {
  const unusableId = fc.oneof(
    fc.constant(undefined),
    fc.anything().filter((value) => !isValidId(value)),
    fc.constantFrom(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
  );
  await fc.assert(
    fc.asyncProperty(validRequest, unusableId, async (request, id) => {
      expect(await outcome({ ...request, id })).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: invalidRequest,
      });
      expect(await outcome(without(request, "id"))).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: invalidRequest,
      });
    }),
  );
});
