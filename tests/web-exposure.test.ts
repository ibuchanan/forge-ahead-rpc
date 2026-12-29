import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import { createReviewedDispatcher, publishedDocument } from "../src/index";
// fallow-ignore-next-line boundary-violation -- Exercises the catalog parser interface.
import { parseCatalog } from "../src/internal/catalog";

const ref = "#/components/schemas/Public";
const document = {
  openrpc: "1.3.2",
  info: { title: "Commands", version: "1.0.0", "x-secret": "hidden" },
  components: {
    schemas: {
      Public: { type: "string" },
      Internal: { type: "string" },
    },
  },
  methods: [
    {
      name: "public.one",
      paramStructure: "by-name",
      params: [{ name: "text", required: true, schema: { $ref: ref } }],
      result: { name: "value", schema: { $ref: ref } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asUser",
        audit: "critical",
      },
    },
    {
      name: "public.two",
      paramStructure: "by-name",
      params: [],
      result: { name: "value", schema: { type: "boolean" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    {
      name: "private.one",
      paramStructure: "by-name",
      params: [],
      result: {
        name: "value",
        schema: { $ref: "#/components/schemas/Internal" },
      },
    },
  ],
};

const options = {
  catalog: document,
  reviewedPolicy: {
    "public.one": {
      callPath: ["web"] as const,
      execution: "asUser" as const,
      audit: "critical" as const,
    },
    "public.two": {
      callPath: ["web"] as const,
      execution: "asApp" as const,
      audit: "standard" as const,
    },
  },
  handlers: {
    "public.one": async () => ok("done"),
    "public.two": async () => ok(true),
    "private.one": async () => ok("secret"),
  },
  inputValidators: {
    "public.one": () => true,
    "public.two": () => true,
    "private.one": () => true,
  },
  outputValidators: {
    "public.one": () => true,
    "public.two": () => true,
    "private.one": () => true,
  },
};
const request = (method: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method,
  params: {},
});

test("reviewed metadata changes the checked-in generated policy", () => {
  const before = generateContract(document, "fixture.json")[
    "reviewed-policy.ts"
  ];
  const changed = {
    ...document,
    methods: [
      {
        ...document.methods[0],
        "x-forge-ahead": { execution: "asUser", audit: "critical" },
      },
      ...document.methods.slice(1),
    ],
  };
  expect(
    generateContract(changed, "fixture.json")["reviewed-policy.ts"],
  ).not.toEqual(before);
  expect(before).toContain('"public.one"');
  expect(before).not.toContain('"private.one"');
});

test("generation rejects invalid reviewed web metadata", () => {
  expect(() => generateContract(document, "fixture.json")).not.toThrow();
  for (const metadata of [
    { callPath: ["web"] },
    { callPath: ["web"], execution: undefined, audit: "standard" },
    { callPath: ["web"], execution: "asApp", audit: undefined },
    { web: "true", execution: "asApp", audit: "standard" },
    { callPath: ["web"], execution: "asAdmin", audit: "standard" },
    { callPath: ["web"], execution: "asUser", audit: "low" },
    { callPath: ["web"], execution: "asUser", audit: "critical", extra: true },
  ]) {
    expect(() =>
      generateContract(
        {
          ...document,
          methods: [
            { ...document.methods[0], "x-forge-ahead": metadata },
            ...document.methods.slice(1),
          ],
        },
        "fixture.json",
      ),
    ).toThrow(/x-forge-ahead/);
  }
});

test("web views derive from one document and omit private material", async () => {
  const web = createReviewedDispatcher({
    ...options,
    selection: () => ({ "public.one": "asUser" as const }),
  });
  expect(
    (web.publicDocument["methods"] as { name: string }[]).map(
      (method: { name: string }) => method.name,
    ),
  ).toEqual(["public.one", "public.two"]);
  expect(
    (web.publicDocument["components"] as { schemas: unknown }).schemas,
  ).toEqual({
    Public: { type: "string" },
  });
  expect(JSON.stringify(web.publicDocument)).not.toMatch(
    /private|Internal|hidden|x-forge-ahead/,
  );
  const found = await web.dispatch(request("rpc.discover"), {});
  expect(found).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    result: { methods: [{ name: "public.one" }] },
  });
  expect(JSON.stringify(found)).not.toMatch(
    /public.two|private|Internal|hidden|x-forge-ahead/,
  );
});

test("runtime document cannot widen the generated maximum", () => {
  const drifted = {
    ...document,
    methods: document.methods.map((method) =>
      method.name === "private.one"
        ? {
            ...method,
            "x-forge-ahead": {
              callPath: ["web"],
              execution: "asApp",
              audit: "standard",
            },
          }
        : method,
    ),
  };
  expect(() =>
    createReviewedDispatcher({ ...options, catalog: drifted }),
  ).toThrow(/drift/);
});

test("a reviewed policy that differs from the generated one in any field is drift", () => {
  const widened = {
    ...options.reviewedPolicy,
    "public.two": {
      ...options.reviewedPolicy["public.two"],
      audit: "critical",
    },
  } as const;
  const extended = {
    ...options.reviewedPolicy,
    "public.two": { ...options.reviewedPolicy["public.two"], extra: false },
  };
  for (const reviewedPolicy of [widened, extended])
    expect(() =>
      createReviewedDispatcher({ ...options, reviewedPolicy }),
    ).toThrow("reviewed policy drift; regenerate contract");
});

test("discovery follows changing trusted selection and excludes unroutable methods", async () => {
  let selected: Record<string, "asApp" | "asUser"> = {
    "public.one": "asUser",
    "public.two": "asApp",
  };
  let reads = 0;
  const web = createReviewedDispatcher({
    ...options,
    handlers: { "public.one": options.handlers["public.one"] },
    selection: () => {
      reads++;
      return selected;
    },
    authorize: () => true,
  });
  expect(await web.dispatch(request("rpc.discover"), {})).toMatchObject({
    result: { methods: [{ name: "public.one" }] },
  });
  expect(reads).toBe(1);
  selected = {};
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32601, message: "Method not found" },
  });
  expect(await web.dispatch(request("rpc.discover"), {})).toMatchObject({
    result: { methods: [] },
  });
});

test("discovery serves the catalog parsed at construction without re-validating it", async () => {
  const catalog = structuredClone(document);
  const web = createReviewedDispatcher({
    ...options,
    catalog,
    selection: () => ({ "public.one": "asUser", "public.two": "asApp" }),
  });
  // Corrupt reviewed metadata after construction; only a re-parse would see it.
  Object.assign(catalog.methods[1] ?? {}, { "x-forge-ahead": { web: 1 } });
  expect(await web.dispatch(request("rpc.discover"), {})).toMatchObject({
    result: { methods: [{ name: "public.one" }, { name: "public.two" }] },
  });
});

test("reserved discovery name cannot become an application method", () => {
  expect(() =>
    createReviewedDispatcher({
      ...options,
      catalog: {
        ...document,
        methods: document.methods
          .slice(0, 1)
          .map((method) => ({ ...method, name: "rpc.discover" })),
      },
    }),
  ).toThrow(/reserved/);
  expect(() =>
    generateContract(
      {
        ...document,
        methods: [{ ...document.methods[0], name: "rpc.discover" }],
      },
      "fixture.json",
    ),
  ).toThrow(/reserved/);
});

test("generation and the runtime reject a malformed catalog with the same message", () => {
  const [first, second] = document.methods;
  const malformed: [unknown[], string][] = [
    [
      [{ ...first, name: "rpc.discover" }],
      "methods[0]: reserved method name rpc.discover",
    ],
    [
      [first, { ...second, name: first?.name }],
      "methods[1]: invalid or duplicate method name public.one",
    ],
    [[{ ...first, name: 7 }], "methods[0]: invalid or duplicate method name 7"],
    [[7], "methods[0]: expected object"],
    [
      [{ ...first, errors: {} }],
      "public.one.errors: invalid inline error metadata",
    ],
    [
      [{ ...first, "x-forge-ahead": { callPath: ["web"] } }],
      "public.one.x-forge-ahead: invalid reviewed metadata",
    ],
    [[{ ...first, params: undefined }], "methods[0].params: expected array"],
    [
      [
        {
          ...first,
          result: { name: "value", schema: { type: "string", format: "date" } },
        },
      ],
      "methods[0].result.schema: unsupported keyword format",
    ],
    [
      [
        {
          ...first,
          params: [
            {
              ...(first?.params[0] ?? {}),
              schema: { $ref: "https://example.com/schema" },
            },
          ],
        },
      ],
      "methods[0].params.properties.text: unresolved or external reference https://example.com/schema",
    ],
  ];
  for (const [methods, message] of malformed) {
    const catalog = { ...document, methods } as typeof document;
    expect(() => generateContract(catalog, "fixture.json")).toThrow(message);
    expect(() => publishedDocument(catalog)).toThrow(message);
    expect(() => createReviewedDispatcher({ ...options, catalog })).toThrow(
      message,
    );
  }
});

test("component schemas named __proto__ remain ordinary published properties", () => {
  const ref = "#/components/schemas/__proto__";
  const sourceSchema = { type: "string" };
  const catalog = {
    openrpc: "1.3.2",
    info: { title: "Special schema key", version: "1.0.0" },
    components: {
      schemas: Object.fromEntries([["__proto__", sourceSchema]]),
    },
    methods: [
      {
        name: "public.one",
        paramStructure: "by-name",
        params: [{ name: "text", required: true, schema: { $ref: ref } }],
        result: { name: "value", schema: { $ref: ref } },
        "x-forge-ahead": {
          callPath: ["web"],
          execution: "asApp",
          audit: "standard",
        },
      },
    ],
  };
  const parsed = parseCatalog(catalog);
  const parsedSchemas = parsed.document.components?.schemas ?? {};
  const parsedSchema = Object.getOwnPropertyDescriptor(
    parsedSchemas,
    "__proto__",
  )?.value;
  expect(Object.hasOwn(parsedSchemas, "__proto__")).toBe(true);
  expect(parsedSchema).toEqual(sourceSchema);
  expect(parsedSchema).not.toBe(sourceSchema);
  const published = publishedDocument(catalog);
  const publishedSchemas = published.components?.schemas ?? {};
  const publishedSchema = Object.getOwnPropertyDescriptor(
    publishedSchemas,
    "__proto__",
  )?.value;
  expect(Object.hasOwn(publishedSchemas, "__proto__")).toBe(true);
  expect(publishedSchema).toEqual(sourceSchema);
  expect(publishedSchema).not.toBe(sourceSchema);
  expect(generateContract(catalog, "fixture.json")["contract.ts"]).toContain(
    '"public.one"',
  );
});

test("non-web review metadata validates supplied policy fields without exposing the method", () => {
  const [method] = document.methods;
  const catalog = {
    ...document,
    methods: [
      {
        ...method,
        "x-forge-ahead": { execution: "asApp", audit: "critical" },
      },
    ],
  } as typeof document;
  expect([...parseCatalog(catalog).reviewed]).toEqual([]);

  for (const metadata of [
    { execution: "asAdmin", audit: "standard" },
    { execution: "asApp", audit: "low" },
  ]) {
    const invalid = {
      ...catalog,
      methods: [{ ...method, "x-forge-ahead": metadata }],
    } as typeof document;
    expect(() => parseCatalog(invalid)).toThrow(
      "public.one.x-forge-ahead: invalid reviewed metadata",
    );
  }
});

test("generation and runtime reject malformed reviewed policy with the same message", () => {
  const [method] = document.methods;
  for (const metadata of [
    null,
    [],
    { extra: true },
    { web: 1 },
    { callPath: ["web"] },
    { callPath: ["web"], execution: "asAdmin", audit: "standard" },
    { callPath: ["web"], execution: "asApp", audit: "low" },
    { callPath: ["web"], execution: "asUser", audit: "critical", extra: false },
  ]) {
    const catalog = {
      ...document,
      methods: [{ ...method, "x-forge-ahead": metadata }],
    } as typeof document;
    const message = "public.one.x-forge-ahead: invalid reviewed metadata";
    expect(() => generateContract(catalog, "fixture.json")).toThrow(message);
    expect(() => createReviewedDispatcher({ ...options, catalog })).toThrow(
      message,
    );
  }
});

test("selected asUser method requires a bound reader by default", async () => {
  let calls = 0;
  const web = createReviewedDispatcher({
    ...options,
    handlers: {
      ...options.handlers,
      "public.one": async () => {
        calls++;
        return ok("done");
      },
    },
    selection: () => ({ "public.one": "asUser", "public.two": "asApp" }),
    authorize: () => true,
  });
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(await web.dispatch(request("public.two"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: true,
  });
  expect(calls).toBe(0);
});

test("app-owned policy can deny a method for one installation but allow another", async () => {
  const web = createReviewedDispatcher({
    ...options,
    selection: () => ({ "public.two": "asApp" }),
    authorize: (_name, _mode, context: { installation: string }) =>
      context.installation === "enabled",
  });
  expect(
    await web.dispatch(request("public.two"), { installation: "disabled" }),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(
    await web.dispatch(request("public.two"), { installation: "enabled" }),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: true,
  });
});

test("Forge user-context failure denies without exposing the exception", async () => {
  let calls = 0;
  const web = createReviewedDispatcher({
    ...options,
    handlers: {
      ...options.handlers,
      "public.one": async () => {
        calls++;
        return ok("done");
      },
    },
    selection: () => ({ "public.one": "asUser" }),
    authorize: () => true,
    canActAsUser: async () => {
      throw new Error("private Forge detail");
    },
  });
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(calls).toBe(0);
});

test("selected, authorized method executes through the existing validators", async () => {
  let mode: string | undefined;
  const web = createReviewedDispatcher({
    ...options,
    selection: () => ({ "public.one": "asUser" }),
    canActAsUser: () => true,
    authorize: (_method, chosen) => {
      mode = chosen;
      return true;
    },
  });
  const acknowledged = { emit: async () => true };
  expect(
    await web.dispatch(request("public.one"), {}, acknowledged, {
      reader: async () => ({ status: 200, body: null }),
    }),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: "done",
  });
  expect(mode).toBe("asUser");
  expect(
    await web.dispatch({ ...request("rpc.discover"), params: [] }, {}),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32600, message: "Invalid request" },
  });
  expect(
    await web.dispatch(
      { ...request("rpc.discover"), params: { extra: true } },
      {},
    ),
  ).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32602, message: "Invalid params" },
  });
});

test("policy callback failures do not execute or leak exceptions", async () => {
  const web = createReviewedDispatcher({
    ...options,
    selection: () => ({ "public.one": "asUser" }),
    authorize: () => {
      throw new Error("private policy detail");
    },
  });
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  const unselectable = createReviewedDispatcher({
    ...options,
    selection: () => {
      throw new Error("private selection detail");
    },
  });
  expect(await unselectable.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });
});

test("wrong-mode selection fails web calls and discovery with an internal error", async () => {
  const wrongMode = { "public.one": "asApp" as const };
  const web = createReviewedDispatcher({
    ...options,
    selection: () => wrongMode,
  });

  expect(await web.invoke("public.one", {}, {})).toMatchObject({
    error: { code: -32603, message: "Internal error" },
  });
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });
  expect(await web.dispatch(request("rpc.discover"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32603, message: "Internal error" },
  });
});

test("publishedDocument rejects wrong-mode selections but ignores unknown methods", () => {
  expect(() => publishedDocument(document, { "public.one": "asApp" })).toThrow(
    /mode/i,
  );
  expect(
    publishedDocument(document, {
      invented: "asApp",
      "private.one": "asApp",
    }).methods,
  ).toEqual([]);
});

test("selection narrows exposure and authorization without affecting internal dispatch", async () => {
  let calls = 0;
  const web = createReviewedDispatcher({
    ...options,
    handlers: {
      ...options.handlers,
      "public.one": async () => {
        calls++;
        return ok("done");
      },
    },
    selection: () => ({
      "public.one": "asUser" as const,
      "private.one": "asApp" as const,
      invented: "asApp" as const,
    }),
    authorize: () => false,
  });
  expect(await web.dispatch(request("private.one"), {})).toEqual(
    await web.dispatch(request("invented"), {}),
  );
  expect(await web.dispatch(request("public.two"), {})).toEqual(
    await web.dispatch(request("invented"), {}),
  );
  expect(await web.dispatch(request("public.one"), {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(calls).toBe(0);
  expect(
    await createReviewedDispatcher({ ...options }).dispatch(
      request("rpc.discover"),
      {},
    ),
  ).toMatchObject({ result: { methods: [] } });
});
