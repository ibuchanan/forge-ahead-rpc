import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { webDocument } from "../src/exposure";
import {
  type OpenRpcDocument,
  type OpenRpcSchema,
  schemaKeywords,
} from "../src/openrpc";

/** Planted in every private extension; it must never reach a public view. */
const secret = "PRIVATE-MARKER";
const componentNames = ["A", "B", "C"];
const methodNames = ["m.one", "m.two", "m.three", "m.four"];
const refPrefix = "#/components/schemas/";

const leaf = fc.oneof(
  fc.constant({ type: "string", "x-secret": secret }),
  fc.constant({ type: "boolean", "x-secret": secret }),
  fc.constant({ const: "ready", type: "string", maxLength: 8 }),
  fc.constant({ type: ["string", "null"], enum: ["a"] }),
);
const reference = fc
  .constantFrom(...componentNames)
  .map((name) => ({ $ref: `${refPrefix}${name}`, "x-secret": secret }));
const schema = fc.memo<OpenRpcSchema>((depth) =>
  depth <= 1
    ? fc.oneof(leaf, reference)
    : fc.oneof(
        { depthSize: "small" },
        leaf,
        reference,
        fc
          .uniqueArray(
            fc.tuple(fc.string({ maxLength: 3 }), schema(depth - 1)),
            {
              selector: ([key]) => key,
              maxLength: 3,
            },
          )
          .map(([...entries]) => ({
            type: "object",
            properties: Object.fromEntries(entries),
            "x-secret": secret,
          })),
      ),
) as unknown as (depth: number) => fc.Arbitrary<OpenRpcSchema>;

const method = (name: string) =>
  fc
    .record({
      summary: fc.option(fc.string(), { nil: undefined }),
      params: fc.array(
        fc.record({
          name: fc.string({ minLength: 1, maxLength: 3 }),
          required: fc.option(fc.boolean(), { nil: undefined }),
          schema: schema(3),
        }),
        { maxLength: 3 },
      ),
      result: fc.record({ name: fc.constant("result"), schema: schema(3) }),
      codes: fc.uniqueArray(fc.integer({ min: -32099, max: -32000 }), {
        maxLength: 3,
      }),
      retryable: fc.nat(),
    })
    .map(({ summary, params, result, codes, retryable }) => ({
      name,
      ...(summary === undefined ? {} : { summary }),
      paramStructure: "by-name",
      params: params.map(({ required, ...param }) => ({
        ...param,
        ...(required === undefined ? {} : { required }),
      })),
      result,
      ...(codes.length
        ? {
            errors: codes.map((code) => ({
              code,
              message: `error ${code}`,
              data: { note: "kept" },
            })),
            "x-retryable-errors": codes.slice(
              0,
              retryable % (codes.length + 1),
            ),
          }
        : {}),
      "x-forge-ahead": { web: true, execution: "asApp", audit: "standard" },
      "x-secret": secret,
    }));

const catalog = fc
  .record({
    schemas: fc.tuple(schema(3), schema(3), schema(3)),
    names: fc.subarray(methodNames),
  })
  .chain(({ schemas, names }) =>
    fc.tuple(...names.map(method)).map(
      (methods): OpenRpcDocument =>
        ({
          openrpc: "1.3.2",
          info: { title: "Catalog", version: "1.0.0", "x-secret": secret },
          components: {
            schemas: Object.fromEntries(
              componentNames.map((name, index) => [name, schemas[index]]),
            ),
          },
          methods,
        }) as unknown as OpenRpcDocument,
    ),
  );
const selection = fc
  .subarray([...methodNames, "not.in.catalog"])
  .map((names) => new Set(names));

function* schemaTree(root: OpenRpcSchema): Generator<OpenRpcSchema> {
  yield root;
  for (const child of Object.values(root.properties ?? {}))
    yield* schemaTree(child);
}
function schemasOf(view: OpenRpcDocument): OpenRpcSchema[] {
  return [
    ...view.methods.flatMap((m) => [
      ...m.params.map((p) => p.schema),
      m.result.schema,
    ]),
    ...Object.values(view.components?.schemas ?? {}),
  ].flatMap((root) => [...schemaTree(root)]);
}
const refKeys = (schemas: OpenRpcSchema[]) =>
  schemas.flatMap((s) =>
    s.$ref === undefined ? [] : [s.$ref.slice(refPrefix.length)],
  );

test("a public view contains exactly the requested methods that exist, in catalog order", () => {
  fc.assert(
    fc.property(catalog, selection, (document, names) => {
      const view = webDocument(document, names);
      expect(view.methods.map((m) => m.name)).toEqual(
        document.methods.map((m) => m.name).filter((name) => names.has(name)),
      );
    }),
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
    fc.property(catalog, selection, (document, names) => {
      const view = webDocument(document, names);
      expect(JSON.stringify(view)).not.toContain(secret);
      for (const key of Object.keys(view))
        expect(["openrpc", "info", "methods", "components"]).toContain(key);
      expect(Object.keys(view.info).sort()).toEqual(["title", "version"]);
      for (const m of view.methods)
        for (const key of Object.keys(m))
          expect(allowedMethodKeys).toContain(key);
      for (const s of schemasOf(view))
        for (const key of Object.keys(s))
          expect(schemaKeywords as readonly string[]).toContain(key);
    }),
  );
});

test("a public view is closed under references and carries no unreferenced component", () => {
  fc.assert(
    fc.property(catalog, selection, (document, names) => {
      const view = webDocument(document, names);
      const components = view.components?.schemas ?? {};
      const direct = new Set(
        refKeys(
          view.methods
            .flatMap((m) => [...m.params.map((p) => p.schema), m.result.schema])
            .flatMap((root) => [...schemaTree(root)]),
        ),
      );
      const reachable = new Set<string>();
      const pending = [...direct];
      for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
        if (reachable.has(key)) continue;
        reachable.add(key);
        const target = components[key];
        expect(target).toBeDefined();
        pending.push(...refKeys([...schemaTree(target as OpenRpcSchema)]));
      }
      expect(new Set(Object.keys(components))).toEqual(reachable);
    }),
  );
});

test("projecting a public view again with its own methods changes nothing and the catalog is never mutated", () => {
  fc.assert(
    fc.property(catalog, selection, (document, names) => {
      const before = structuredClone(document);
      const view = webDocument(document, names);
      expect(document).toEqual(before);
      expect(
        webDocument(view, new Set(view.methods.map((m) => m.name))),
      ).toEqual(view);
    }),
  );
});

test("each referenced component schema is copied once", () => {
  let reads = 0;
  const label = Object.defineProperty({}, "type", {
    enumerable: true,
    get: () => {
      reads += 1;
      return "string";
    },
  }) as OpenRpcSchema;
  const ref = { $ref: `${refPrefix}Label` };
  const document: OpenRpcDocument = {
    openrpc: "1.3.2",
    info: { title: "Once", version: "1" },
    components: { schemas: { Label: label } },
    methods: [
      {
        name: "m.one",
        params: [{ name: "label", schema: ref }],
        result: { name: "result", schema: ref },
      },
    ],
  };
  const view = webDocument(document, new Set(["m.one"]));
  expect(view.components?.schemas).toEqual({ Label: { type: "string" } });
  expect(reads).toBe(1);
});
