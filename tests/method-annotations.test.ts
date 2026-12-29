import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "../src/generator";
import {
  createReviewedDispatcher,
  type OpenRpcDocument,
  publishedDocument,
} from "../src/index";

const catalog = (annotations: { summary?: unknown; description?: unknown }) =>
  ({
    openrpc: "1.3.2",
    info: { title: "Method annotations", version: "1" },
    methods: [
      {
        name: "sample.run",
        paramStructure: "by-name",
        params: [],
        result: { name: "result", schema: { type: "boolean" } },
        "x-forge-ahead": {
          callPath: ["web"],
          execution: "asApp",
          audit: "standard",
        },
        ...annotations,
      },
    ],
  }) as OpenRpcDocument;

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

test.each([
  ["summary must be a string", { summary: 7 }],
  ["description must be a string", { description: null }],
  ["summary exceeds 200 characters", { summary: "🔑".repeat(201) }],
  ["description exceeds 2000 characters", { description: "🔑".repeat(2001) }],
] as const)("rejects invalid method metadata: %s", (reason, annotations) => {
  const invalid = catalog(annotations);
  const message = `sample.run: ${reason}`;
  expect(() => generateContract(invalid, "fixture.json")).toThrow(message);
  expect(() => dispatcher(invalid)).toThrow(message);
});

test("method annotations at the code-point limits are published without changing generated artifacts", async () => {
  const annotations = {
    summary: "🔑".repeat(200),
    description: "🔑".repeat(2000),
  };
  const documented = catalog(annotations);
  const bare = catalog({});
  expect(generateContract(documented, "fixture.json")).toEqual(
    generateContract(bare, "fixture.json"),
  );
  const expected = publishedDocument(bare);
  expect(expected.methods[0]).not.toHaveProperty("summary");
  expect(expected.methods[0]).not.toHaveProperty("description");
  const published = {
    ...expected,
    methods: expected.methods.map((method) => ({ ...method, ...annotations })),
  };
  expect(publishedDocument(documented)).toEqual(published);
  const web = dispatcher(documented);
  expect(web.publicDocument).toEqual(published);
  expect(
    await web.dispatch(
      { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} },
      {},
    ),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: published });
});
