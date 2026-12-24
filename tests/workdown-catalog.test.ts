// A consumer-style check that a catalog shaped like the Workdown app's
// generates, validates, and is discovered correctly through the built package.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { ok } from "@forge-ahead/errors";
import { generateContract } from "forge-ahead-rpc/generator";
import {
  inputValidators,
  outputValidators,
} from "./fixtures/workdown/generated/validators";
import { webPolicy } from "./fixtures/workdown/generated/web-policy";

type Example = {
  params: { name: string; value: unknown }[];
  result: { value: unknown };
};
type Method = { name: keyof typeof inputValidators; examples?: Example[] };

const root = "tests/fixtures/workdown";
const catalog = JSON.parse(readFileSync(join(root, "openrpc.json"), "utf8"));
const methods: Method[] = catalog.methods;

test("the built generator reproduces the committed Workdown artifacts", () => {
  const artifacts = generateContract(catalog, "openrpc.json");
  const committed = (file: string) =>
    readFileSync(join(root, "generated", file), "utf8");
  expect({
    contract: committed("contract.ts"),
    validators: committed("validators.js"),
    declarations: committed("validators.d.ts"),
    policy: committed("web-policy.ts"),
  }).toEqual(artifacts);
});

test("generated validators accept every catalog example", () => {
  const examples = methods.flatMap((method) =>
    (method.examples ?? []).map((example) => ({
      method: method.name,
      example,
    })),
  );
  expect(examples.map(({ method }) => method)).toEqual([
    "document.get",
    "document.get",
    "document.history",
    "document.put",
    "document.put",
  ]);
  for (const { method, example } of examples) {
    const params = Object.fromEntries(
      example.params.map(({ name, value }) => [name, value]),
    );
    expect([method, inputValidators[method](params)]).toEqual([method, true]);
    expect([method, outputValidators[method](example.result.value)]).toEqual([
      method,
      true,
    ]);
  }
});

const retained = {
  status: "retained",
  updateSequenceNumber: 12,
  loopback: false,
  workdown: "# Retained Workdown",
};
const revision = {
  updateSequenceNumber: 12,
  author: "557058:0f1e2d3c",
  summary: null,
};

test("generated validators reject out-of-bounds Workdown variants", () => {
  const get = { connection: "incoming-peer", document: "issue/10042" };
  const rejected: [boolean, string][] = [
    [
      inputValidators["document.get"]({ ...get, connection: "Incoming" }),
      "connection pattern",
    ],
    [
      inputValidators["document.get"]({ ...get, connection: "a".repeat(64) }),
      "connection maxLength",
    ],
    [
      inputValidators["document.get"]({ ...get, document: "issue/abc" }),
      "document pattern",
    ],
    [
      inputValidators["document.get"]({
        ...get,
        document: `issue/${"1".repeat(27)}`,
      }),
      "document maxLength",
    ],
    [
      outputValidators["document.get"]({
        ...retained,
        updateSequenceNumber: -1,
      }),
      "oneOf member minimum",
    ],
    [
      outputValidators["document.get"]({
        ...retained,
        updateSequenceNumber: 2 ** 53,
      }),
      "oneOf member maximum",
    ],
    [
      outputValidators["document.get"]({
        ...retained,
        updateSequenceNumber: 1.5,
      }),
      "oneOf member integer",
    ],
    [
      outputValidators["document.get"]({ status: "missing", workdown: "" }),
      "oneOf member closed",
    ],
    [
      inputValidators["document.history"]({ document: "issue/1", limit: 0 }),
      "limit minimum",
    ],
    [
      inputValidators["document.history"]({ document: "issue/1", limit: 21 }),
      "limit maximum",
    ],
    [
      outputValidators["document.history"](Array(21).fill(revision)),
      "maxItems",
    ],
    [
      outputValidators["document.history"]([
        { ...revision, author: "NOT HEX" },
      ]),
      "$ref item pattern",
    ],
    [
      outputValidators["document.history"]([
        { ...revision, updateSequenceNumber: -1 },
      ]),
      "$ref item minimum",
    ],
    [
      inputValidators["document.put"]({
        document: "issue/1",
        updateSequenceNumber: -1,
        workdown: "",
      }),
      "param $ref minimum",
    ],
    [
      outputValidators["document.put"]({ status: "conflict", current: -1 }),
      "inline oneOf minimum",
    ],
  ];
  expect(rejected.filter(([valid]) => valid).map(([, why]) => why)).toEqual([]);
});

const require = createRequire(import.meta.url);
const builds = {
  esm: () => import("forge-ahead-rpc"),
  cjs: async () =>
    require("forge-ahead-rpc") as typeof import("forge-ahead-rpc"),
};

for (const [format, load] of Object.entries(builds)) {
  test(`${format} discovery serves the published Workdown view`, async () => {
    const { createWebDispatcher, publishedDocument } = await load();
    const selection = Object.fromEntries(
      Object.entries(webPolicy).map(([name, { execution }]) => [
        name,
        execution,
      ]),
    );
    const web = createWebDispatcher({
      catalog,
      webPolicy,
      handlers: {
        "document.get": async () => ok({ status: "missing" }),
        "document.history": async () => ok([]),
        "document.put": async () => ok({ status: "conflict", current: 0 }),
        "document.reindex": async () => ok(0),
      },
      inputValidators,
      outputValidators,
      selection: () => selection,
    });
    const discover = {
      jsonrpc: "2.0",
      id: 1,
      method: "rpc.discover",
      params: {},
    };
    const view = publishedDocument(catalog, selection);
    expect(await web.dispatch(discover, {})).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: view,
    });
    expect(publishedDocument(catalog)).toEqual(view);
    // Independent of the library: the catalog minus private metadata,
    // examples, and the method that is not reviewed for the web.
    const published = catalog.methods
      .filter((method: Record<string, unknown>) => method["x-forge-ahead"])
      .map(
        ({
          examples: _examples,
          "x-forge-ahead": _policy,
          ...method
        }: Record<string, unknown>) => method,
      );
    expect(view).toEqual({ ...catalog, methods: published });
  });
}
