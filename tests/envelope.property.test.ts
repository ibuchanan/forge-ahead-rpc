import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { validateEnvelope } from "../src/envelope";

const errors = new Map([
  ["parse-error", { code: -32700, message: "Parse error" }],
  ["invalid-request", { code: -32600, message: "Invalid request" }],
]);
const invalidRequest = {
  code: -32600,
  message: "Invalid request",
};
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
  method: fc.string({ minLength: 1 }),
  params: fc.dictionary(fc.string(), fc.jsonValue()),
  id: validId,
});
// Object.fromEntries defines own properties, so "__proto__" stays an ordinary key.
const withEntry = (
  value: Record<string, unknown>,
  key: string,
  entry: unknown,
) => Object.fromEntries([...Object.entries(value), [key, entry]]);
const without = (value: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

test("any input yields exactly one of a well-formed request or a JSON-RPC error response", () => {
  fc.assert(
    fc.property(fc.oneof(fc.anything(), fc.string(), fc.json()), (input) => {
      const result = validateEnvelope(input, errors);
      expect("request" in result).not.toBe("response" in result);
      if ("request" in result) {
        const { request } = result;
        expect(request.jsonrpc).toBe("2.0");
        expect(request.method).not.toBe("");
        expect(isObjectLike(request.params)).toBe(true);
        expect(isValidId(request.id)).toBe(true);
        expect(
          Object.keys(request).every((k) => envelopeKeys.includes(k)),
        ).toBe(true);
      } else {
        expect(result.response.jsonrpc).toBe("2.0");
        expect("error" in result.response).toBe(true);
        expect(
          result.response.id === null || isValidId(result.response.id),
        ).toBe(true);
      }
    }),
  );
});

test("a valid envelope is accepted unchanged, as an object or as JSON text", () => {
  fc.assert(
    fc.property(validRequest, (request) => {
      expect(validateEnvelope(request, errors)).toEqual({ request });
      // JSON text cannot carry -0, so compare against what JSON actually round-trips.
      expect(validateEnvelope(JSON.stringify(request), errors)).toEqual({
        request: JSON.parse(JSON.stringify(request)),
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

test("one defect in an otherwise valid envelope is an invalid request that keeps the caller's valid id", () => {
  fc.assert(
    fc.property(
      validRequest,
      fc.oneof(...defects.map(([, defect]) => defect)),
      (request, defect) => {
        expect(validateEnvelope(defect(request), errors)).toEqual({
          response: {
            jsonrpc: "2.0",
            id: request.id,
            error: invalidRequest,
          },
        });
      },
    ),
  );
});

test("an unusable id is reported as a null id, never echoed", () => {
  const unusableId = fc.oneof(
    fc.constant(undefined),
    fc.anything().filter((value) => !isValidId(value)),
    fc.constantFrom(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
  );
  fc.assert(
    fc.property(validRequest, unusableId, (request, id) => {
      expect(validateEnvelope({ ...request, id }, errors)).toEqual({
        response: { jsonrpc: "2.0", id: null, error: invalidRequest },
      });
      expect(validateEnvelope(without(request, "id"), errors)).toEqual({
        response: { jsonrpc: "2.0", id: null, error: invalidRequest },
      });
    }),
  );
});
