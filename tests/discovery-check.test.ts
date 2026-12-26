import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createRpcClient, webtriggerTransport } from "../src/client-entry";
import {
  checkDiscovery,
  type DiscoveryMismatch,
  type OpenRpcDocument,
} from "../src/index";
import { createWebtrigger } from "../src/webtrigger";

type Method = OpenRpcDocument["methods"][number];
type Context = { installation: string };

const reviewed = (execution: "asApp" | "asUser") => ({
  "x-forge-ahead": { web: true, execution, audit: "standard" },
});

const issueRead = {
  name: "issue.read",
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
    schema: {
      type: "array",
      items: { type: "string" },
      maxItems: 10,
    },
  },
  ...reviewed("asUser"),
} as Method;
const issueCount = {
  name: "issue.count",
  paramStructure: "by-name",
  params: [],
  result: { name: "count", schema: { type: "integer", minimum: 0 } },
  ...reviewed("asApp"),
} as Method;
const issueWatch = {
  name: "issue.watch",
  paramStructure: "by-name",
  params: [],
  result: { name: "watching", schema: { type: "boolean" } },
  ...reviewed("asApp"),
} as Method;

const document = (methods: Method[]) =>
  ({
    openrpc: "1.3.2",
    info: { title: "Discovery check", version: "1" },
    components: { schemas: { Key: { type: "string", maxLength: 32 } } },
    methods,
  }) as OpenRpcDocument;

const catalog = document([issueRead, issueCount]);

/** A client for an endpoint deployed from `deployedCatalog`, serving its reviewed maximum. */
function deployed(deployedCatalog: OpenRpcDocument) {
  const methods = deployedCatalog.methods;
  const each = <T>(value: T) =>
    Object.fromEntries(methods.map((method) => [method.name, value]));
  const policy = Object.fromEntries(
    methods.map((method) => [
      method.name,
      (method as unknown as ReturnType<typeof reviewed>)["x-forge-ahead"],
    ]),
  );
  const handle = createWebtrigger({
    catalog: deployedCatalog,
    webPolicy: Object.fromEntries(
      Object.entries(policy).map(([name, { execution }]) => [
        name,
        { execution, audit: "standard" as const },
      ]),
    ),
    handlers: each(async () => ok(null)),
    inputValidators: each(() => true),
    outputValidators: each(() => true),
    selection: () =>
      Object.fromEntries(
        Object.entries(policy).map(([name, { execution }]) => [
          name,
          execution,
        ]),
      ),
    authorize: () => true,
    installation: (context: Context) => context.installation,
    authenticate: async () => ({
      kind: "authenticated",
      principal: { accountId: "preflight" },
    }),
    context: (installation) => ({ installation }),
  });
  return createRpcClient(
    webtriggerTransport(
      handle,
      { installation: "test-site" },
      { Authorization: "Bearer synthetic-preflight" },
    ),
  );
}

test("discovery check rejects a selected method at the wrong reviewed mode", async () => {
  await expect(
    checkDiscovery(deployed(catalog), catalog, { "issue.read": "asApp" }),
  ).rejects.toThrow(/mode/i);
});

test("a deployment serving the catalog's published view passes with a stable digest", async () => {
  const first = await checkDiscovery(deployed(catalog), catalog);
  const reordered = {
    methods: catalog.methods,
    components: catalog.components,
    info: { version: "1", title: "Discovery check" },
    openrpc: "1.3.2",
  } as OpenRpcDocument;
  const second = await checkDiscovery(deployed(catalog), reordered);
  expect(first.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(second.digest).toBe(first.digest);
});

test("the digest is sha256 over the canonical expected view", async () => {
  // Known-good value for this file's catalog; changes only if the published view or its canonical form does.
  const { digest } = await checkDiscovery(deployed(catalog), catalog);
  expect(digest).toBe(
    "sha256:3fa864b1be114ccfe6dc793cb5d3bf01cb041b18379a9b0462d75944a99c7edb",
  );
});

/** Run the check and return the mismatch it rejects with. */
async function mismatch(deployedCatalog: OpenRpcDocument) {
  const failure = await checkDiscovery(deployed(deployedCatalog), catalog).then(
    () => expect.unreachable("deployment should not match the catalog"),
    (error: unknown) => error as DiscoveryMismatch,
  );
  const { digest } = await checkDiscovery(deployed(catalog), catalog);
  expect(failure).toBeInstanceOf(Error);
  expect(failure.kind).toBe("discovery-mismatch");
  expect(failure.digest).toBe(digest);
  return failure;
}

test("a deployment serving an extra method fails, naming it as added", async () => {
  const failure = await mismatch(document([issueRead, issueCount, issueWatch]));
  expect(failure.differences).toEqual({
    added: ["issue.watch"],
    removed: [],
    changed: [],
    document: [],
  });
  expect(failure.message).toBe(
    "Deployed discovery does not match the catalog: added issue.watch",
  );
});

test("a deployment missing an expected method fails, naming it as removed", async () => {
  const failure = await mismatch(document([issueRead]));
  expect(failure.differences).toEqual({
    added: [],
    removed: ["issue.count"],
    changed: [],
    document: [],
  });
  expect(failure.message).toBe(
    "Deployed discovery does not match the catalog: removed issue.count",
  );
});

test("a deployment serving a changed schema fails, naming the method and part", async () => {
  const widened = {
    ...issueCount,
    result: { name: "count", schema: { type: "integer", maximum: 9999 } },
  } as Method;
  const failure = await mismatch(document([issueRead, widened]));
  expect(failure.differences).toEqual({
    added: [],
    removed: [],
    changed: [{ method: "issue.count", parts: ["result"] }],
    document: [],
  });
  expect(failure.message).toBe(
    "Deployed discovery does not match the catalog: changed issue.count (result)",
  );
  expect(`${failure.message} ${JSON.stringify(failure)}`).not.toMatch(
    /9999|maximum/,
  );
});

test("a deployment serving a changed shared schema fails, naming the document part", async () => {
  const deployedCatalog = {
    ...document([issueRead, issueCount]),
    components: { schemas: { Key: { type: "string", maxLength: 4096 } } },
  } as OpenRpcDocument;
  const failure = await mismatch(deployedCatalog);
  expect(failure.differences).toEqual({
    added: [],
    removed: [],
    changed: [],
    document: ["components"],
  });
  expect(failure.message).toBe(
    "Deployed discovery does not match the catalog: changed document (components)",
  );
});

test("a discovery result without a method list fails without quoting it", async () => {
  const echoing = createRpcClient(async (body) => ({
    status: 200,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: JSON.parse(body).id,
      result: { openrpc: "1.3.2", secret: "token" },
    }),
  }));
  const failure = await checkDiscovery(echoing, catalog).then(
    () => expect.unreachable("a malformed result should not match"),
    (error: unknown) => error as DiscoveryMismatch,
  );
  expect(failure.differences).toEqual({
    added: [],
    removed: ["issue.read", "issue.count"],
    changed: [],
    document: ["components", "info", "secret", "methods"],
  });
  expect(`${failure.message} ${JSON.stringify(failure)}`).not.toMatch(/token/);
});

test("a deployment that drops or changes a schema annotation fails, naming the part", async () => {
  const annotatedCount = {
    ...issueCount,
    result: {
      name: "count",
      schema: { ...issueCount.result.schema, title: "Open issue count" },
    },
  } as Method;
  const annotated = {
    ...document([issueRead, annotatedCount]),
    components: {
      schemas: {
        Key: { type: "string", maxLength: 32, description: "Jira issue key" },
      },
    },
  } as OpenRpcDocument;
  const failure = (deployedCatalog: OpenRpcDocument) =>
    checkDiscovery(deployed(deployedCatalog), annotated).then(
      () => expect.unreachable("deployment should not match the catalog"),
      (error: unknown) => (error as DiscoveryMismatch).differences,
    );
  await expect(
    checkDiscovery(deployed(annotated), annotated),
  ).resolves.toHaveProperty("digest");
  expect(
    await failure({ ...annotated, methods: [issueRead, issueCount] }),
  ).toEqual({
    added: [],
    removed: [],
    changed: [{ method: "issue.count", parts: ["result"] }],
    document: [],
  });
  expect(
    await failure({
      ...annotated,
      components: {
        schemas: {
          Key: { type: "string", maxLength: 32, description: "Any key" },
        },
      },
    }),
  ).toEqual({ added: [], removed: [], changed: [], document: ["components"] });
});

test("a deployment that drops or changes a param description fails, naming the method's params", async () => {
  const describedRead = (description?: string) =>
    ({
      ...issueRead,
      params: issueRead.params.map((param) => ({
        ...param,
        ...(description === undefined ? {} : { description }),
      })),
    }) as Method;
  const described = document([describedRead("Jira issue key"), issueCount]);
  const failure = (deployedCatalog: OpenRpcDocument) =>
    checkDiscovery(deployed(deployedCatalog), described).then(
      () => expect.unreachable("deployment should not match the catalog"),
      (error: unknown) => (error as DiscoveryMismatch).differences,
    );
  await expect(
    checkDiscovery(deployed(described), described),
  ).resolves.toHaveProperty("digest");
  const paramsChanged = {
    added: [],
    removed: [],
    changed: [{ method: "issue.read", parts: ["params"] }],
    document: [],
  };
  expect(await failure(document([describedRead(), issueCount]))).toEqual(
    paramsChanged,
  );
  expect(
    await failure(document([describedRead("Any key"), issueCount])),
  ).toEqual(paramsChanged);
});
