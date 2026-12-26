import { expect, test } from "bun:test";
import Ajv from "ajv";
import * as fc from "fast-check";
import ts from "typescript";
// fallow-ignore-next-line boundary-violation -- Exercises the schema type emitter interface.
import { emitSchemaType } from "../src/internal/generator-schema";
import { generateContract } from "../src/generator";
import { publishedDocument } from "../src/index";
import type { OpenRpcSchema } from "./contract-types";

// fallow-ignore-next-line boundary-violation -- Exercises the schema profile interface.
import { catalogSchemas } from "../src/internal/schema-profile";

const validateSchema = catalogSchemas({});

type Json = Record<string, unknown>;

const limits = fc.tuple(fc.nat(12), fc.nat(12), fc.boolean(), fc.boolean()).map(
  ([a, b, withMin, withMax]): Json => ({
    ...(withMin ? { minLength: Math.min(a, b) } : {}),
    ...(withMax ? { maxLength: Math.max(a, b) } : {}),
  }),
);
const bounds = fc
  .tuple(
    fc.integer({ min: -50, max: 50 }),
    fc.integer({ min: -50, max: 50 }),
    fc.boolean(),
    fc.boolean(),
  )
  .map(
    ([a, b, withMin, withMax]): Json => ({
      ...(withMin ? { minimum: Math.min(a, b) } : {}),
      ...(withMax ? { maximum: Math.max(a, b) } : {}),
    }),
  );
/** A pattern whose instances are generated from its own alphabet. */
const patternAlphabet = ["a", "b"];
const bracketPattern = `^[${patternAlphabet.join("")}]*$`;
const literals = fc.uniqueArray(fc.string(), { minLength: 1, maxLength: 3 });

/** Author-written schemas in the supported subset, before normalization (type may be implied). */
const leaf: fc.Arbitrary<Json> = fc.oneof(
  limits.map((l) => ({ type: "string", ...l })),
  // Literals carry no length limits, which could contradict them.
  literals.map((enumeration) => ({ type: "string", enum: enumeration })),
  fc.string().map((value) => ({ const: value })),
  fc.boolean().map((value) => ({ const: value })),
  fc.constant({ const: null }),
  limits
    .map((l) => ({ maxLength: 12, ...l }))
    .map((l) => ({ type: "string", pattern: bracketPattern, ...l })),
  fc
    .tuple(fc.constantFrom("integer", "number"), fc.boolean(), bounds)
    .map(([kind, nullable, b]) => ({
      type: nullable ? [kind, "null"] : kind,
      ...b,
    })),
  fc.constant({ type: "null" }),
  fc.constant({ type: "boolean" }),
  fc.subarray([true, false], { minLength: 1 }).map((enumeration) => ({
    type: "boolean",
    enum: enumeration,
  })),
  fc
    .tuple(fc.constantFrom("string", "boolean"), fc.boolean(), limits)
    .map(([kind, nullFirst, l]) => ({
      type: nullFirst ? ["null", kind] : [kind, "null"],
      ...(kind === "string" ? l : {}),
    })),
);

const schema = fc.memo<Json>((depth) =>
  depth <= 1
    ? leaf
    : fc.oneof(
        { depthSize: "small" },
        leaf,
        objectSchema(depth),
        arraySchema(depth),
        unionSchema(depth),
      ),
);
/** Members discriminated by a unique const tag, so a value matches exactly one. */
function unionSchema(depth: number): fc.Arbitrary<Json> {
  return fc
    .uniqueArray(fc.string({ maxLength: 3 }), { minLength: 2, maxLength: 3 })
    .chain((tags) =>
      fc.tuple(...tags.map(() => objectSchema(depth))).map((members) => ({
        oneOf: members.map((member, index) => ({
          ...member,
          properties: {
            ...(member["properties"] as Json),
            "#kind": { const: tags[index] },
          },
          required: [...((member["required"] as string[]) ?? []), "#kind"],
        })),
      })),
    );
}
const itemLimits = fc.tuple(fc.nat(3), fc.nat(3), fc.boolean()).map(
  ([a, b, withMin]): Json => ({
    ...(withMin ? { minItems: Math.min(a, b) } : {}),
    maxItems: Math.max(a, b),
  }),
);
function arraySchema(depth: number): fc.Arbitrary<Json> {
  return fc
    .tuple(schema(depth - 1), itemLimits, fc.boolean())
    .map(([items, l, nullable]) => ({
      type: nullable ? ["array", "null"] : "array",
      items,
      ...l,
    }));
}
function objectSchema(depth: number): fc.Arbitrary<Json> {
  return fc
    .uniqueArray(
      fc.tuple(fc.string({ maxLength: 4 }), schema(depth - 1), fc.boolean()),
      { selector: ([key]) => key, maxLength: 4 },
    )
    .map((entries) => {
      const required = entries.filter(([, , req]) => req).map(([key]) => key);
      return {
        type: "object",
        properties: Object.fromEntries(entries.map(([key, s]) => [key, s])),
        ...(required.length ? { required } : {}),
        additionalProperties: false,
      };
    });
}
const authored = schema(3);

/** A JSON value that satisfies a normalized (reference-free) schema. */
function instanceOf(normalized: OpenRpcSchema): fc.Arbitrary<unknown> {
  if (normalized.oneOf) return fc.oneof(...normalized.oneOf.map(instanceOf));
  const types = Array.isArray(normalized.type)
    ? normalized.type
    : [normalized.type];
  const kind = types.find((type) => type !== "null") ?? "null";
  const value = baseValueOf(normalized, kind);
  return types.includes("null") && kind !== "null"
    ? fc.oneof(value, fc.constant(null))
    : value;
}

function baseValueOf(
  normalized: OpenRpcSchema,
  kind: string,
): fc.Arbitrary<unknown> {
  if ("const" in normalized) return fc.constant(normalized.const);
  if (normalized.enum) return fc.constantFrom(...normalized.enum);
  return (valuesByKind[kind] ?? (() => fc.constant(null)))(normalized);
}

const valuesByKind: Record<
  string,
  (normalized: OpenRpcSchema) => fc.Arbitrary<unknown>
> = {
  string: (normalized) => stringOf(normalized),
  integer: (normalized) => numberOf(normalized, "integer"),
  number: (normalized) => numberOf(normalized, "number"),
  boolean: () => fc.boolean(),
  object: (normalized) => objectOf(normalized),
  array: (normalized) =>
    fc.array(instanceOf(normalized.items ?? {}), {
      minLength: normalized.minItems ?? 0,
      maxLength: normalized.maxItems ?? 0,
    }),
};

function numberOf(
  normalized: OpenRpcSchema,
  kind: "integer" | "number",
): fc.Arbitrary<number> {
  const range = {
    ...(normalized.minimum === undefined ? {} : { min: normalized.minimum }),
    ...(normalized.maximum === undefined ? {} : { max: normalized.maximum }),
  };
  return kind === "integer"
    ? fc.integer(range)
    : fc.double({ noNaN: true, noDefaultInfinity: true, ...range });
}

function stringOf(normalized: OpenRpcSchema): fc.Arbitrary<string> {
  const { minLength, maxLength, pattern } = normalized;
  return fc.string({
    ...(pattern === undefined
      ? {}
      : { unit: fc.constantFrom(...patternAlphabet) }),
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
  });
}

function objectOf(normalized: OpenRpcSchema): fc.Arbitrary<unknown> {
  const entries = Object.entries(normalized.properties ?? {}).map(
    ([key, child]) =>
      (normalized.required?.includes(key)
        ? instanceOf(child)
        : fc.option(instanceOf(child), { nil: undefined })
      ).map((item) => [key, item] as const),
  );
  return fc
    .tuple(...entries)
    .map((pairs) =>
      Object.fromEntries(pairs.filter(([, item]) => item !== undefined)),
    );
}

const normalize = (value: unknown) => validateSchema(value, "schema");
const ajv = new Ajv({ strict: false });

test("runtime catalog parsing and generation accept the same supported schemas", () => {
  fc.assert(
    fc.property(authored, (schema) => {
      const catalog = {
        openrpc: "1.3.2",
        info: { title: "Schema parity", version: "1" },
        methods: [
          {
            name: "schema.check",
            paramStructure: "by-name",
            params: [],
            result: { name: "value", schema },
          },
        ],
      };
      expect(() => generateContract(catalog, "fixture.json")).not.toThrow();
      expect(() => publishedDocument(catalog)).not.toThrow();
    }),
  );
});

test("normalizing an already normalized schema changes nothing", () => {
  fc.assert(
    fc.property(authored, (input) => {
      const once = normalize(input);
      expect(normalize(once)).toEqual(once);
    }),
  );
});

test("normalization preserves meaning: instances of the normalized schema satisfy the authored schema", () => {
  fc.assert(
    fc.property(
      authored.chain((input) =>
        instanceOf(normalize(input)).map((instance) => ({ input, instance })),
      ),
      ({ input, instance }) => {
        const validate = ajv.compile(input);
        expect(validate(instance)).toBe(true);
      },
    ),
  );
});

test("emitted TypeScript is always a syntactically valid type", () => {
  fc.assert(
    fc.property(authored, (input) => {
      const emitted = emitSchemaType(normalize(input));
      const { diagnostics } = ts.transpileModule(`type T = ${emitted};`, {
        reportDiagnostics: true,
      });
      expect(diagnostics?.map((d) => d.messageText) ?? []).toEqual([]);
    }),
  );
});

test("an unsupported keyword anywhere is rejected with the location of the offending schema", () => {
  const keyword = fc.constantFrom(
    "exclusiveMinimum",
    "format",
    "anyOf",
    "default",
    "$comment",
  );
  fc.assert(
    fc.property(authored, keyword, (input, extra) => {
      expect(() => normalize({ ...input, [extra]: true })).toThrow(
        `schema: unsupported keyword ${extra}`,
      );
    }),
  );
  const nested = fc
    .tuple(objectSchema(2), keyword, fc.nat())
    .filter(([parent]) => Object.keys(parent["properties"] as Json).length > 0);
  fc.assert(
    fc.property(nested, ([parent, extra, pick]) => {
      const properties = parent["properties"] as Record<string, Json>;
      const keys = Object.keys(properties);
      const key = keys[pick % keys.length] as string;
      const broken = {
        ...parent,
        properties: {
          ...properties,
          [key]: { ...properties[key], [extra]: 1 },
        },
      };
      expect(() => normalize(broken)).toThrow(
        `schema.properties.${key}: unsupported keyword ${extra}`,
      );
    }),
  );
});

test("an object that allows additional properties is rejected", () => {
  fc.assert(
    fc.property(
      objectSchema(2),
      fc.constantFrom(true, undefined, "false", 0),
      (object, additional) => {
        const { additionalProperties: _removed, ...rest } = object;
        const input =
          additional === undefined
            ? rest
            : { ...rest, additionalProperties: additional };
        expect(() => normalize(input)).toThrow("schema: object requires");
      },
    ),
  );
});

test("numeric bounds out of order are rejected", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("integer", "number"),
      fc.integer(),
      fc.integer({ min: 1 }),
      (kind, maximum, gap) => {
        expect(() =>
          normalize({ type: kind, minimum: maximum + gap, maximum }),
        ).toThrow("schema: minimum exceeds maximum");
      },
    ),
  );
});

test("a pattern without maxLength is rejected whatever its other limits", () => {
  fc.assert(
    fc.property(limits, (l) => {
      const { maxLength: _removed, ...rest } = l;
      expect(() =>
        normalize({ type: "string", pattern: bracketPattern, ...rest }),
      ).toThrow("schema: pattern requires maxLength");
    }),
  );
});

test("item limits out of order or without maxItems are rejected", () => {
  fc.assert(
    fc.property(
      fc.nat(100),
      fc.integer({ min: 1, max: 100 }),
      (maxItems, gap) => {
        const items = { type: "string" };
        expect(() =>
          normalize({
            type: "array",
            items,
            minItems: maxItems + gap,
            maxItems,
          }),
        ).toThrow("schema: minItems exceeds maxItems");
        expect(() =>
          normalize({ type: "array", items, minItems: maxItems }),
        ).toThrow("schema: array requires maxItems");
      },
    ),
  );
});
