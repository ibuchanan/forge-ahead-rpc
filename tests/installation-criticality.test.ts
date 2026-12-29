import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createReviewedDispatcher, type OpenRpcDocument } from "../src/index";
import {
  type AuditEvent,
  createWebtrigger,
  type WebtriggerRequest,
} from "../src/webtrigger";

type Context = { installationId: string; accountId: string };

const methods = ["write.critical", "write.standard", "write.other"] as const;
const catalog: OpenRpcDocument = {
  openrpc: "1.3.2",
  info: { title: "Installation criticality", version: "1" },
  methods: methods.map((name) => ({
    name,
    paramStructure: "by-name",
    "x-forge-ahead": {
      callPath: ["web"],
      execution: "asApp",
      audit: name === "write.critical" ? "critical" : "standard",
    },
    params: [],
    result: { name: "result", schema: { type: "string" } },
  })),
};
const reviewedPolicy = Object.fromEntries(
  methods.map((name) => [
    name,
    {
      callPath: ["web"] as const,
      execution: "asApp" as const,
      audit:
        name === "write.critical"
          ? ("critical" as const)
          : ("standard" as const),
    },
  ]),
);
const selectAll = () =>
  Object.fromEntries(methods.map((name) => [name, "asApp" as const]));

function fixture() {
  const ran: string[] = [];
  const handlers = Object.fromEntries(
    methods.map((name) => [
      name,
      async () => {
        ran.push(name);
        return ok("saved");
      },
    ]),
  );
  const accept = Object.fromEntries(methods.map((name) => [name, () => true]));
  return {
    ran,
    options: {
      catalog,
      reviewedPolicy,
      handlers,
      inputValidators: accept,
      outputValidators: accept,
      selection: selectAll,
      authorize: () => true,
    },
  };
}

const forgeContext = { installation: { id: "install-1" } };
const request = (method: string): WebtriggerRequest => ({
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Bearer verified"],
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
});

function webtrigger(
  critical: ((method: string) => unknown) | undefined,
  { acknowledge = true }: { acknowledge?: boolean } = {},
) {
  const { ran, options } = fixture();
  const events: [string, string, string?][] = [];
  const seen: [string, Context][] = [];
  const handler = createWebtrigger({
    ...options,
    ...(critical === undefined
      ? {}
      : {
          critical: (method: string, context: Context) => {
            seen.push([method, context]);
            return critical(method) as boolean;
          },
        }),
    installation: (context: typeof forgeContext) => context.installation,
    authenticate: async () => ({
      kind: "authenticated" as const,
      principal: { accountId: "verified-account" },
    }),
    context: (installation, principal): Context => ({
      installationId: installation.id,
      accountId: principal.accountId,
    }),
    audit: {
      source: "urn:test",
      identity: (installation) => ({
        installationId: installation.id,
        environment: "test",
      }),
      publish: async (event: AuditEvent) => {
        const { type, data } = event;
        const phase = type.slice(type.lastIndexOf(".") + 1);
        events.push(
          data.method
            ? [phase, data.reason, data.method]
            : [phase, data.reason],
        );
        if (!acknowledge && phase === "attempt")
          throw new Error("private publish failure");
      },
      onFailure: () => {},
      timeoutMs: 100,
    },
  });
  return {
    ran,
    events,
    seen,
    call: async (method: string) => {
      const response = await handler(request(method), forgeContext);
      return { status: response.statusCode, body: JSON.parse(response.body) };
    },
  };
}

const internalError = {
  jsonrpc: "2.0" as const,
  id: 1,
  error: { code: -32603, message: "Internal error" },
};

test("installation policy makes a reviewed-standard Command critical", async () => {
  const web = webtrigger((method) => method === "write.standard");
  const response = await web.call("write.standard");
  expect(response).toEqual({
    status: 200,
    body: { jsonrpc: "2.0", id: 1, result: "saved" },
  });
  expect(web.events).toEqual([
    ["authentication", "authenticated"],
    ["authorization", "allowed", "write.standard"],
    ["attempt", "started", "write.standard"],
    ["outcome", "succeeded", "write.standard"],
  ]);
  expect(web.seen).toEqual([
    [
      "write.standard",
      { installationId: "install-1", accountId: "verified-account" },
    ],
  ]);
});

test("a strengthened Command fails closed when its attempt is not acknowledged", async () => {
  const web = webtrigger((method) => method === "write.standard", {
    acknowledge: false,
  });
  expect(await web.call("write.standard")).toEqual({
    status: 200,
    body: internalError,
  });
  expect(web.ran).toEqual([]);
  expect(web.events.slice(-2)).toEqual([
    ["attempt", "started", "write.standard"],
    ["outcome", "failed", "write.standard"],
  ]);
});

test("Commands the installation does not strengthen keep their reviewed level", async () => {
  const web = webtrigger((method) => method === "write.standard", {
    acknowledge: false,
  });
  expect((await web.call("write.other")).body.result).toBe("saved");
  expect(web.ran).toEqual(["write.other"]);
  expect(web.events.map(([phase]) => phase)).not.toContain("attempt");
});

test("installation policy cannot weaken a reviewed-critical Command", async () => {
  const web = webtrigger(() => false, { acknowledge: false });
  expect((await web.call("write.critical")).body).toEqual(internalError);
  expect(web.ran).toEqual([]);
  // The reviewed level decides first, so the callback is not consulted.
  expect(web.seen).toEqual([]);
});

test.each([
  ["a truthy number", 1],
  ["a string", "critical"],
  ["an object", {}],
  ["undefined", undefined],
])("only an explicit true strengthens, not %s", async (_label, value) => {
  const web = webtrigger(() => value, { acknowledge: false });
  expect((await web.call("write.standard")).body.result).toBe("saved");
  expect(web.ran).toEqual(["write.standard"]);
});

test("a throwing installation policy fails the call closed without leaking", async () => {
  const web = webtrigger(() => {
    throw new Error("private criticality failure");
  });
  const response = await web.call("write.standard");
  expect(response).toEqual({ status: 200, body: internalError });
  expect(web.ran).toEqual([]);
  expect(web.events).toEqual([
    ["authentication", "authenticated"],
    ["authorization", "allowed", "write.standard"],
    ["outcome", "failed", "write.standard"],
  ]);
  expect(JSON.stringify(response)).not.toContain("private");
});

test("installation policy is consulted only for admitted Commands", async () => {
  const web = webtrigger(() => true);
  await web.call("write.unknown");
  await web.call("rpc.discover");
  expect(web.seen).toEqual([]);
});

test("an installation criticality policy requires an audit publisher", () => {
  const { options } = fixture();
  const standardOnly = {
    ...options,
    catalog: { ...catalog, methods: catalog.methods.slice(1) },
    reviewedPolicy: Object.fromEntries(
      Object.entries(reviewedPolicy).filter(
        ([name]) => name !== "write.critical",
      ),
    ),
    installation: () => ({}),
    authenticate: async () => ({ kind: "unauthorized" as const }),
    context: () => ({}),
  };
  expect(() => createWebtrigger(standardOnly)).not.toThrow();
  expect(() =>
    createWebtrigger({ ...standardOnly, critical: () => false }),
  ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
});

test.each([
  ["a boolean", true],
  ["an object", {}],
  ["null", null],
])("a critical option that is %s is invalid configuration", (_label, value) => {
  const { options } = fixture();
  expect(() =>
    createReviewedDispatcher({ ...options, critical: value as never }),
  ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
});

test("the in-memory reviewed dispatcher fails a strengthened Command closed without an audit", async () => {
  const { ran, options } = fixture();
  const critical = (method: string, context: { strict: boolean }) =>
    context.strict && method === "write.standard";
  const web = createReviewedDispatcher({ ...options, critical });
  const call = { jsonrpc: "2.0", id: 1, method: "write.standard", params: {} };

  expect(await web.dispatch(call, { strict: true })).toEqual(internalError);
  const invoked = await web.invoke("write.standard", {}, { strict: true });
  expect(invoked.isErr() && invoked.error.kind).toBe("internal-error");
  expect(ran).toEqual([]);

  expect(await web.dispatch(call, { strict: false })).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: "saved",
  });
  const acknowledged = { emit: async () => true };
  const audited = await web.invoke(
    "write.standard",
    {},
    { strict: true },
    acknowledged,
  );
  expect(audited.isOk() && audited.value).toBe("saved");
  expect(ran).toEqual(["write.standard", "write.standard"]);
});
