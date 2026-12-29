import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createRpcClient } from "../src/client-entry";
import {
  checkDiscovery,
  createReviewedDispatcher,
  type OpenRpcDocument,
  publishedDocument,
} from "../src/index";

// Catalogs arrive as parsed JSON, which carries unpublished fields the type omits.
const catalog = {
  openrpc: "1.3.2",
  info: { title: "Published view", version: "2", "x-owner": "private" },
  components: {
    schemas: {
      Key: { type: "string", pattern: "^[A-Z]+-[0-9]+$", maxLength: 32 },
      Unused: { type: "string" },
    },
  },
  methods: [
    {
      name: "issue.read",
      summary: "Read an issue",
      paramStructure: "by-name",
      params: [
        {
          name: "key",
          required: true,
          schema: { $ref: "#/components/schemas/Key" },
        },
      ],
      result: {
        name: "labels",
        schema: { type: "array", items: { type: "string" }, maxItems: 10 },
      },
      errors: [{ code: -32004, message: "Issue unavailable" }],
      "x-retryable-errors": [-32004],
      examples: [
        {
          name: "read",
          params: [{ name: "key", value: "WD-1" }],
          result: { name: "labels", value: [] },
        },
      ],
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asUser",
        audit: "standard",
      },
    },
    {
      name: "issue.count",
      paramStructure: "by-name",
      params: [],
      result: {
        name: "count",
        schema: { type: "integer", minimum: 0, maximum: 100 },
      },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    {
      name: "internal.only",
      paramStructure: "by-name",
      params: [],
      result: {
        name: "value",
        schema: { $ref: "#/components/schemas/Unused" },
      },
    },
  ],
} as OpenRpcDocument;

const options = {
  catalog,
  reviewedPolicy: {
    "issue.read": {
      callPath: ["web"] as const,
      execution: "asUser" as const,
      audit: "standard" as const,
    },
    "issue.count": {
      callPath: ["web"] as const,
      execution: "asApp" as const,
      audit: "standard" as const,
    },
  },
  handlers: {
    "issue.read": async () => ok([]),
    "issue.count": async () => ok(0),
    "internal.only": async () => ok("secret"),
  },
  inputValidators: {
    "issue.read": () => true,
    "issue.count": () => true,
    "internal.only": () => true,
  },
  outputValidators: {
    "issue.read": () => true,
    "issue.count": () => true,
    "internal.only": () => true,
  },
};
const discover = { jsonrpc: "2.0", id: 1, method: "rpc.discover", params: {} };

test("the reviewed maximum is the published catalog minus unpublished fields", async () => {
  const expected = {
    openrpc: "1.3.2",
    info: { title: "Published view", version: "2" },
    components: {
      schemas: {
        Key: { type: "string", pattern: "^[A-Z]+-[0-9]+$", maxLength: 32 },
      },
    },
    methods: [
      {
        name: "issue.read",
        summary: "Read an issue",
        paramStructure: "by-name",
        params: [
          {
            name: "key",
            required: true,
            schema: { $ref: "#/components/schemas/Key" },
          },
        ],
        result: {
          name: "labels",
          schema: { type: "array", items: { type: "string" }, maxItems: 10 },
        },
        errors: [{ code: -32004, message: "Issue unavailable" }],
        "x-retryable-errors": [-32004],
      },
      {
        name: "issue.count",
        paramStructure: "by-name",
        params: [],
        result: {
          name: "count",
          schema: { type: "integer", minimum: 0, maximum: 100 },
        },
      },
    ],
  };
  expect(publishedDocument(catalog)).toEqual(expected);
  const publishedMethod = publishedDocument(catalog).methods[0];
  expect(publishedMethod && Object.keys(publishedMethod)).toEqual([
    "name",
    "summary",
    "errors",
    "x-retryable-errors",
    "paramStructure",
    "params",
    "result",
  ]);
  const web = createReviewedDispatcher({
    ...options,
    selection: () => ({ "issue.read": "asUser", "issue.count": "asApp" }),
  });
  expect(web.publicDocument).toEqual(expected);
  expect(await web.dispatch(discover, {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: expected,
  });
});

test("an installation selection publishes what rpc.discover serves for it", async () => {
  const selection = {
    "issue.count": "asApp",
    "internal.only": "asApp",
  } as const;
  const view = publishedDocument(catalog, selection);
  expect(view.methods.map((method) => method.name)).toEqual(["issue.count"]);
  expect(view).not.toHaveProperty("components");
  const web = createReviewedDispatcher({
    ...options,
    selection: () => selection,
  });
  expect(await web.dispatch(discover, {})).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: view,
  });
  const client = createRpcClient(async (body) => ({
    status: 200,
    body: JSON.stringify(await web.dispatch(JSON.parse(body), {})),
  }));
  const result = await checkDiscovery(client, catalog, selection);
  if (result.isErr()) throw result.error;
  expect(result.value.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
});

test("published discovery rejects a reviewed method selected at the wrong mode", () => {
  expect(() => publishedDocument(catalog, { "issue.read": "asApp" })).toThrow(
    /mode/i,
  );
});

test("malformed reviewed metadata fails closed instead of publishing", () => {
  const malformed = {
    ...catalog,
    methods: [
      { ...catalog.methods[1], "x-forge-ahead": { callPath: ["web"] } },
    ],
  } as OpenRpcDocument;
  expect(() => publishedDocument(malformed)).toThrow(/issue\.count/);
});
