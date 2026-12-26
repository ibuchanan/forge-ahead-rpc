import { expect, test } from "bun:test";
import * as fc from "fast-check";
import type { WebtriggerRequest } from "../src/webtrigger";
// fallow-ignore-next-line boundary-violation -- Exercises the request validation interface.
import { validateWebtriggerRequest } from "../src/internal/webtrigger-request";

const bodyLimit = 65_536;
const rejections = [400, 405, 413, 415];

const base = (overrides: Record<string, unknown> = {}) =>
  ({
    method: "POST",
    headers: { "Content-Type": ["application/json"] },
    body: '{"jsonrpc":"2.0","id":7,"method":"rpc.discover","params":{}}',
    ...overrides,
  }) as WebtriggerRequest;
const envelope = (params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "m", params });

/** Randomly change the case of each letter, deterministically for a given mask. */
const recase = (text: string, mask: boolean[]): string =>
  [...text]
    .map((char, index) =>
      mask[index % mask.length] ? char.toUpperCase() : char.toLowerCase(),
    )
    .join("");
const casing = fc.array(fc.boolean(), { minLength: 1, maxLength: 32 });

// Independent of the implementation's regex: names are compared after dropping separators.
const credentialNames = new Set([
  "authorization",
  "password",
  "apitoken",
  "token",
  "secret",
  "credentials",
  "apikey",
]);
const isCredentialName = (key: string) =>
  credentialNames.has(key.toLowerCase().replace(/[-_]/g, ""));
const credentialKey = fc
  .tuple(
    fc.constantFrom(
      "authorization",
      "password",
      "api-token",
      "api_token",
      "apitoken",
      "token",
      "secret",
      "credentials",
      "api-key",
      "api_key",
      "apikey",
    ),
    casing,
  )
  .map(([name, mask]) => recase(name, mask));
const harmlessKey = fc.string().filter((key) => !isCredentialName(key));

/** Nest a credential entry under zero or more object or array wrappers. */
const paramsWithCredential = fc
  .tuple(
    credentialKey,
    fc.jsonValue({ maxDepth: 1 }).filter((value) => value !== undefined),
    fc.array(fc.oneof(fc.constant(null), harmlessKey), { maxLength: 5 }),
  )
  .map(([key, value, wrappers]) =>
    wrappers.reduce<unknown>(
      (inner, wrapper) => (wrapper === null ? [inner] : { [wrapper]: inner }),
      { [key]: value },
    ),
  );

test("arbitrary request-like input never throws and only ever fails closed with a defined status", () => {
  const unknownValue = fc.anything();
  const requestLike = fc.record(
    {
      method: fc.oneof(fc.constant("POST"), fc.string()),
      headers: fc.oneof(
        fc.dictionary(
          fc.string(),
          fc.oneof(fc.array(fc.string()), fc.array(unknownValue), unknownValue),
        ),
        unknownValue,
      ),
      body: fc.oneof(fc.string(), fc.json(), unknownValue),
      queryParameters: unknownValue,
    },
    { requiredKeys: [] },
  );
  fc.assert(
    fc.property(requestLike, (input) => {
      const result = validateWebtriggerRequest(input as WebtriggerRequest);
      if (result.isErr()) expect(rejections).toContain(result.error);
      else expect(typeof result.value.body).toBe("string");
    }),
  );
});

test("header names and the media type are matched case-insensitively", () => {
  fc.assert(
    fc.property(
      casing,
      casing,
      casing,
      fc.string(),
      fc.constantFrom("", " ", "  "),
      (typeMask, authMask, valueMask, authorization, space) => {
        const request = base({
          headers: {
            [recase("content-type", typeMask)]: [
              `${recase("application/json", valueMask)}${space};${space}${recase("charset=utf-8", valueMask)}`,
            ],
            [recase("authorization", authMask)]: [authorization],
          },
        });
        expect(validateWebtriggerRequest(request)._unsafeUnwrap()).toEqual({
          authorization,
          body: request.body as string,
        });
      },
    ),
  );
});

test("repeating Content-Type or Authorization is rejected however the names are cased", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("content-type", "authorization"),
      casing,
      casing,
      fc.boolean(),
      (name, firstMask, secondMask, splitAcrossKeys) => {
        const value =
          name === "content-type" ? "application/json" : "Basic secret";
        const first = recase(name, firstMask);
        const second = recase(name, secondMask);
        const headers =
          splitAcrossKeys && first !== second
            ? { [first]: [value], [second]: [value] }
            : { [first]: [value, value] };
        const other =
          name === "content-type"
            ? {}
            : { "Content-Type": ["application/json"] };
        expect(
          validateWebtriggerRequest(
            base({ headers: { ...other, ...headers } }),
          )._unsafeUnwrapErr(),
        ).toBe(400);
      },
    ),
  );
});

test("a credential key anywhere inside params is rejected, in any case and at any depth", () => {
  fc.assert(
    fc.property(paramsWithCredential, (params) => {
      expect(
        validateWebtriggerRequest(
          base({ body: envelope(params) }),
        )._unsafeUnwrapErr(),
      ).toBe(400);
    }),
  );
});

test("params without credential keys are accepted untouched", () => {
  const params = fc.object({
    key: harmlessKey,
    maxDepth: 3,
    values: [fc.string(), fc.integer(), fc.boolean(), fc.constant(null)],
  });
  fc.assert(
    fc.property(params, (value) => {
      const body = envelope(value);
      expect(validateWebtriggerRequest(base({ body }))._unsafeUnwrap()).toEqual(
        {
          authorization: undefined,
          body,
        },
      );
    }),
  );
});

test("the body limit is exactly 65,536 UTF-8 bytes, whatever mix of character widths fills it", () => {
  // Each entry is a character and its UTF-8 width; the filler is padded with ASCII.
  const widths = fc.constantFrom(["a", 1], ["é", 2], ["€", 3], ["😀", 4]);
  fc.assert(
    fc.property(
      widths,
      fc.integer({ min: bodyLimit - 6, max: bodyLimit + 6 }),
      ([char, width], target) => {
        const filler = target - 2; // the surrounding JSON quotes
        const body = `"${char.repeat(Math.floor(filler / width))}${"a".repeat(filler % width)}"`;
        const bytes = new TextEncoder().encode(body).length;
        expect(bytes).toBe(target);
        const result = validateWebtriggerRequest(base({ body }));
        if (bytes > bodyLimit) expect(result._unsafeUnwrapErr()).toBe(413);
        else
          expect(result._unsafeUnwrap()).toEqual({
            authorization: undefined,
            body,
          });
      },
    ),
  );
});
