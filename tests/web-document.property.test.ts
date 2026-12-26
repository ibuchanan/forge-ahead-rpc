import { expect, test } from "bun:test";
import * as fc from "fast-check";
import type { OpenRpcDocument } from "../src/index";
// fallow-ignore-next-line boundary-violation -- Exercises the reviewed catalog interface.
import { reviewedCatalog } from "../src/internal/reviewed-catalog";
// fallow-ignore-next-line boundary-violation -- Exercises the schema profile interface.
import { keywordRule } from "../src/internal/schema-profile";
import type { OpenRpcSchema } from "./contract-types";

/** Planted in private extensions and schema examples; never published. */
const secret = "PRIVATE-MARKER";
const componentNames = ["A", "B", "C"];
const methodNames = ["m.one", "m.two", "m.three", "m.four"];
const refPrefix = "#/components/schemas/";

const leaf = fc.constantFrom<OpenRpcSchema>(
  { type: "string", examples: [secret] },
  { type: "boolean" },
  { const: "ready", type: "string", maxLength: 8 },
  { type: ["string", "null"] },
);

function schema(depth: number, targets: string[]): fc.Arbitrary<OpenRpcSchema> {
  if (!depth) return leaf;
  return fc.oneof(
    leaf,
    ...targets.map((name) => fc.constant({ $ref: `${refPrefix}${name}` })),
    fc
      .dictionary(fc.string({ maxLength: 3 }), schema(depth - 1, targets), {
        maxKeys: 3,
      })
      .map((properties) => ({
        type: "object",
        additionalProperties: false,
        properties,
      })),
  );
}

const method = (name: string) =>
  fc
    .record({
      review: fc.constantFrom("asApp", "asUser", undefined),
      params: fc.uniqueArray(
        fc.record({
          name: fc.constantFrom("a", "b", "c"),
          required: fc.boolean(),
          schema: schema(2, componentNames),
        }),
        { selector: (param) => param.name, maxLength: 3 },
      ),
      result: schema(2, componentNames),
      codes: fc.uniqueArray(fc.integer({ min: -32099, max: -32000 }), {
        maxLength: 3,
      }),
    })
    .map(({ review, params, result, codes }) => ({
      name,
      paramStructure: "by-name",
      params,
      result: { name: "result", schema: result },
      ...(codes.length
        ? {
            errors: codes.map((code) => ({
              code,
              message: `error ${code}`,
              data: { note: "kept" },
            })),
            "x-retryable-errors": codes.slice(0, 1),
          }
        : {}),
      ...(review === undefined
        ? {}
        : {
            "x-forge-ahead": {
              web: true,
              execution: review,
              audit: "standard",
            },
          }),
      "x-secret": secret,
    }));

const catalog = fc.subarray(methodNames, { minLength: 1 }).chain((names) =>
  fc
    .record({
      // References only point to earlier components, so generated catalogs are acyclic.
      schemas: fc.tuple(
        ...componentNames.map((_, index) =>
          schema(2, componentNames.slice(0, index)),
        ),
      ),
      methods: fc.tuple(...names.map(method)),
    })
    .map(
      ({ schemas, methods }): OpenRpcDocument =>
        ({
          openrpc: "1.3.2",
          info: { title: "Catalog", version: "1.0.0", "x-secret": secret },
          components: {
            schemas: Object.fromEntries(
              componentNames.map((name, index) => [name, schemas[index]]),
            ),
          },
          methods,
        }) as OpenRpcDocument,
    ),
);

const names = fc
  .subarray([...methodNames, "not.in.catalog"])
  .map((items) => new Set(items));
const scenario = fc
  .tuple(catalog, names, names)
  .map(([document, routable, requested]) => {
    const reviewed = document.methods.flatMap(
      ({ name, "x-forge-ahead": metadata }) => {
        const mode = (metadata as { execution?: unknown } | undefined)
          ?.execution;
        return mode === "asApp" || mode === "asUser"
          ? [[name, mode] as const]
          : [];
      },
    );
    const selection = Object.fromEntries(
      reviewed.filter(([name]) => requested.has(name)),
    );
    if (requested.has("not.in.catalog")) selection["not.in.catalog"] = "asApp";
    return { document, routable, requested, reviewed, selection };
  });

function* schemaTree(root: OpenRpcSchema): Generator<OpenRpcSchema> {
  yield root;
  for (const child of Object.values(root.properties ?? {}))
    yield* schemaTree(child);
}

function methodSchemas(view: OpenRpcDocument) {
  return view.methods
    .flatMap((m) => [...m.params.map((p) => p.schema), m.result.schema])
    .flatMap((root) => [...schemaTree(root)]);
}

const refKeys = (schemas: OpenRpcSchema[]) =>
  schemas.flatMap((s) => (s.$ref ? [s.$ref.slice(refPrefix.length)] : []));

test("served and selected projections preserve catalog order", () => {
  fc.assert(
    fc.property(
      scenario,
      ({ document, routable, requested, reviewed, selection }) => {
        const served = reviewedCatalog(document).serve((name) =>
          routable.has(name),
        );
        const expected = reviewed
          .map(([name]) => name)
          .filter((name) => routable.has(name));
        expect(served.publish().methods.map((m) => m.name)).toEqual(expected);
        expect(served.publish(selection).methods.map((m) => m.name)).toEqual(
          expected.filter((name) => requested.has(name)),
        );
      },
    ),
  );
});

test("a public view exposes no private metadata and only known schema keywords", () => {
  const allowedMethodKeys = new Set([
    "name",
    "summary",
    "description",
    "errors",
    "x-retryable-errors",
    "paramStructure",
    "params",
    "result",
  ]);
  fc.assert(
    fc.property(scenario, ({ document, routable, selection }) => {
      const view = reviewedCatalog(document)
        .serve((name) => routable.has(name))
        .publish(selection);
      expect(JSON.stringify(view)).not.toContain(secret);
      for (const key of Object.keys(view))
        expect(["openrpc", "info", "methods", "components"]).toContain(key);
      expect(Object.keys(view.info).sort()).toEqual(["title", "version"]);
      for (const m of view.methods)
        for (const key of Object.keys(m))
          expect(allowedMethodKeys).toContain(key);
      const components = Object.values(view.components?.schemas ?? {});
      for (const s of [
        ...methodSchemas(view),
        ...components.flatMap((root) => [...schemaTree(root)]),
      ])
        for (const key of Object.keys(s))
          expect(keywordRule(key)).toBeDefined();
    }),
  );
});

test("a public view is closed under references and carries no unreferenced component", () => {
  fc.assert(
    fc.property(scenario, ({ document, routable, selection }) => {
      const view = reviewedCatalog(document)
        .serve((name) => routable.has(name))
        .publish(selection);
      const components = view.components?.schemas ?? {};
      const reachable = new Set<string>();
      const pending = refKeys(methodSchemas(view));
      for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
        if (reachable.has(key)) continue;
        reachable.add(key);
        const target = components[key];
        if (!target) throw new Error(`Missing component ${key}`);
        pending.push(...refKeys([...schemaTree(target)]));
      }
      expect(new Set(Object.keys(components))).toEqual(reachable);
    }),
  );
});

test("publication neither mutates the catalog nor shares mutable output with later publications", () => {
  fc.assert(
    fc.property(scenario, ({ document, routable, selection }) => {
      const before = structuredClone(document);
      const served = reviewedCatalog(document).serve((name) =>
        routable.has(name),
      );
      const view = served.publish(selection);
      const expected = structuredClone(view);
      view.methods.length = 0;
      view.info.title = secret;
      expect(served.publish(selection)).toEqual(expected);
      expect(document).toEqual(before);
    }),
  );
});
