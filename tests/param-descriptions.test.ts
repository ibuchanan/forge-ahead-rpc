import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import {
  createReviewedDispatcher,
  type OpenRpcDocument,
  publishedDocument,
} from "../src/index";

type Param = OpenRpcDocument["methods"][number]["params"][number];

const catalog = (params: Param[]) =>
  ({
    openrpc: "1.3.2",
    info: { title: "Param descriptions", version: "1" },
    methods: [
      {
        name: "sample.run",
        paramStructure: "by-name",
        params,
        result: { name: "result", schema: { type: "boolean" } },
        "x-forge-ahead": {
          callPath: ["web"],
          execution: "asApp",
          audit: "standard",
        },
      },
    ],
  }) as OpenRpcDocument;

const described = catalog([
  {
    name: "key",
    required: true,
    description: "Jira issue key, such as PROJ-123",
    schema: { type: "string", maxLength: 32 },
  },
  { name: "limit", schema: { type: "integer", minimum: 1 } },
]);

const dispatcher = (document: OpenRpcDocument) =>
  createReviewedDispatcher({
    catalog: document,
    reviewedPolicy: {
      "sample.run": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    handlers: { "sample.run": async () => ok(true) },
    inputValidators: { "sample.run": () => true },
    outputValidators: { "sample.run": () => true },
    selection: () => ({ "sample.run": "asApp" }),
  });

const withKeyDescription = (description: unknown) =>
  catalog([
    {
      name: "key",
      description,
      schema: { type: "string" },
    } as Param,
  ]);

test("an invalid param description fails generation and reviewed dispatcher construction, naming the method and param", () => {
  const cases = [
    [7, "sample.run.params.key: description must be a string"],
    [null, "sample.run.params.key: description must be a string"],
    [
      "a".repeat(2001),
      "sample.run.params.key: description exceeds 2000 characters",
    ],
  ] as const;
  for (const [description, message] of cases) {
    const invalid = withKeyDescription(description);
    expect(() => generateContract(invalid, "fixture.json")).toThrow(message);
    expect(() => dispatcher(invalid)).toThrow(message);
  }
});

test("the param description limit counts code points", () => {
  // Each emoji is one code point but two UTF-16 units, so length would double-count it.
  const within = withKeyDescription("🔑".repeat(2000));
  expect(() => generateContract(within, "fixture.json")).not.toThrow();
  expect(() => dispatcher(within)).not.toThrow();
});

test("param descriptions do not change the generated contract, validators or reviewed policy", () => {
  const twin = catalog([
    { name: "key", required: true, schema: { type: "string", maxLength: 32 } },
    { name: "limit", schema: { type: "integer", minimum: 1 } },
  ]);
  expect(generateContract(described, "fixture.json")).toEqual(
    generateContract(twin, "fixture.json"),
  );
});

test("publicDocument and selected rpc.discover keep param descriptions and omit absent ones", async () => {
  const published = publishedDocument(described);
  expect(published.methods[0]?.params).toEqual([
    {
      name: "key",
      required: true,
      description: "Jira issue key, such as PROJ-123",
      schema: { type: "string", maxLength: 32 },
    },
    { name: "limit", schema: { type: "integer", minimum: 1 } },
  ]);
  const web = dispatcher(described);
  expect(web.publicDocument).toEqual(published);
  expect(
    await web.dispatch(
      { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} },
      {},
    ),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: published });
});
