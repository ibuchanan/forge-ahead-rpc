import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createReviewedDispatcher } from "../src/index";

const document = {
  openrpc: "1.3.2",
  info: { title: "Commands", version: "1.0.0" },
  methods: [
    {
      name: "note.write",
      paramStructure: "by-name",
      params: [{ name: "text", required: true, schema: { type: "string" } }],
      result: { name: "saved", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
    },
    {
      name: "note.read",
      paramStructure: "by-name",
      params: [],
      result: { name: "text", schema: { type: "string" } },
      "x-forge-ahead": {
        callPath: ["web"],
        execution: "asUser",
        audit: "standard",
      },
    },
  ],
};

const isEmpty = (value: unknown) =>
  !!value && typeof value === "object" && Object.keys(value).length === 0;

const web = (overrides: Record<string, unknown> = {}) =>
  createReviewedDispatcher({
    catalog: document,
    reviewedPolicy: {
      "note.write": {
        callPath: ["web"],
        execution: "asApp",
        audit: "standard",
      },
      "note.read": {
        callPath: ["web"],
        execution: "asUser",
        audit: "standard",
      },
    },
    handlers: {
      "note.write": async ({ text }: { text: string }) => ok(`saved ${text}`),
      "note.read": async () => ok("hello"),
    },
    inputValidators: {
      "note.write": (value: unknown) =>
        !!value &&
        typeof value === "object" &&
        typeof (value as { text?: unknown }).text === "string",
      "note.read": isEmpty,
    },
    outputValidators: {
      "note.write": (value: unknown) => typeof value === "string",
      "note.read": (value: unknown) => typeof value === "string",
    },
    selection: () => ({ "note.write": "asApp", "note.read": "asUser" }),
    authorize: () => true,
    canActAsUser: () => true,
    ...overrides,
  });

/** Records the audit trail a webtrigger session would publish. */
const recorder = () => {
  const events: string[] = [];
  return {
    events,
    audit: {
      emit: async (phase: string, reason: string, method?: string) => {
        events.push([phase, reason, method].filter(Boolean).join(":"));
        return true;
      },
    },
  };
};

const forbidden = { code: -32001, message: "Not permitted" };
const outcomeOf = async (
  invoked: Promise<{ isOk(): boolean; value?: unknown; error?: unknown }>,
) => {
  const outcome = await invoked;
  return outcome.isOk() ? { value: outcome.value } : { error: outcome.error };
};

test("an asynchronous authorize that resolves true allows the Command", async () => {
  const { events, audit } = recorder();
  const dispatcher = web({ authorize: async () => true });
  expect(
    await outcomeOf(dispatcher.invoke("note.write", { text: "x" }, {}, audit)),
  ).toEqual({ value: "saved x" });
  expect(events).toEqual([
    "authorization:allowed:note.write",
    "outcome:succeeded:note.write",
  ]);
});

test("an asynchronous authorize that resolves anything but true denies", async () => {
  for (const resolved of [false, "yes", 1, undefined]) {
    const { events, audit } = recorder();
    const dispatcher = web({ authorize: async () => resolved });
    expect(
      await outcomeOf(
        dispatcher.invoke("note.write", { text: "x" }, {}, audit),
      ),
    ).toEqual({ error: { kind: "forbidden", ...forbidden } });
    expect(events).toEqual(["authorization:denied:note.write"]);
  }
});

test("a failing authorization hook denies and is audited as unavailable", async () => {
  const secret = new Error("private Jira failure");
  for (const [method, params, overrides] of [
    [
      "note.write",
      { text: "x" },
      { authorize: async () => Promise.reject(secret) },
    ],
    [
      "note.write",
      { text: "x" },
      {
        authorize: () => {
          throw secret;
        },
      },
    ],
    ["note.read", {}, { canActAsUser: async () => Promise.reject(secret) }],
    [
      "note.read",
      {},
      {
        canActAsUser: () => {
          throw secret;
        },
      },
    ],
  ] as const) {
    const { events, audit } = recorder();
    const outcome = await outcomeOf(
      web(overrides).invoke(method, params, {}, audit),
    );
    expect(outcome).toEqual({ error: { kind: "forbidden", ...forbidden } });
    expect(JSON.stringify(outcome)).not.toContain("private");
    expect(events).toEqual([`authorization:unavailable:${method}`]);
  }
});

test("authorize is awaited once, before canActAsUser, audit, validation, and the handler", async () => {
  const steps: string[] = [];
  const dispatcher = web({
    authorize: async (method: string, mode: string) => {
      steps.push(`authorize:${method}:${mode}`);
      await Promise.resolve();
      steps.push("authorize:settled");
      return true;
    },
    canActAsUser: async () => {
      steps.push("canActAsUser");
      return true;
    },
    inputValidators: {
      "note.write": () => true,
      "note.read": (value: unknown) => {
        steps.push("validate");
        return isEmpty(value);
      },
    },
    handlers: {
      "note.write": async () => ok("saved"),
      "note.read": async () => {
        steps.push("handler");
        return ok("hello");
      },
    },
  });
  const audit = {
    emit: async (phase: string, reason: string) => {
      steps.push(`${phase}:${reason}`);
      return true;
    },
  };
  expect(
    await outcomeOf(
      dispatcher.invoke("note.read", {}, {}, audit, {
        reader: async () => ({ status: 200, body: null }),
      }),
    ),
  ).toEqual({ value: "hello" });
  expect(steps).toEqual([
    "authorize:note.read:asUser",
    "authorize:settled",
    "canActAsUser",
    "authorization:allowed",
    "validate",
    "handler",
    "outcome:succeeded",
  ]);
});

test("an unselected method is not found without consulting authorize", async () => {
  let calls = 0;
  const outcome = await outcomeOf(
    web({
      selection: () => ({}),
      authorize: async () => {
        calls += 1;
        return true;
      },
    }).invoke("note.write", { text: "x" }, {}),
  );
  expect(outcome).toEqual({
    error: {
      kind: "method-not-found",
      code: -32601,
      message: "Method not found",
    },
  });
  expect(calls).toBe(0);
});

const discover = (params: unknown = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "rpc.discover",
  params,
});
const methodsOf = (response: unknown) =>
  (
    (response as { result?: { methods: { name: string }[] } }).result
      ?.methods ?? []
  ).map(({ name }) => name);

test("by default discovery stays open, unaudited, and never consults authorize", async () => {
  const { events, audit } = recorder();
  let calls = 0;
  const response = await web({
    authorize: () => {
      calls += 1;
      return false;
    },
  }).dispatch(discover(), {}, audit);
  expect(methodsOf(response)).toEqual(["note.write", "note.read"]);
  expect(calls).toBe(0);
  expect(events).toEqual([]);
});

test("opted-in discovery is authorized as rpc.discover asApp and audited", async () => {
  const { events, audit } = recorder();
  const seen: unknown[] = [];
  const response = await web({
    authorizeDiscovery: true,
    authorize: async (method: string, mode: string, context: unknown) => {
      seen.push([method, mode, context]);
      return true;
    },
    canActAsUser: () => {
      throw new Error("discovery must not act as the user");
    },
  }).dispatch(discover(), { admin: true }, audit);
  expect(methodsOf(response)).toEqual(["note.write", "note.read"]);
  expect(seen).toEqual([["rpc.discover", "asApp", { admin: true }]]);
  expect(events).toEqual(["authorization:allowed:rpc.discover"]);
});

test("opted-in discovery denials are forbidden and audited, even before params checks", async () => {
  const secret = new Error("private");
  for (const [overrides, reason] of [
    [{ authorize: async () => false }, "denied"],
    [{ authorize: undefined }, "denied"],
    [{ authorize: async () => Promise.reject(secret) }, "unavailable"],
    [
      {
        authorize: () => {
          throw secret;
        },
      },
      "unavailable",
    ],
  ] as const)
    for (const params of [{}, { unexpected: 1 }]) {
      const { events, audit } = recorder();
      const response = await web({
        authorizeDiscovery: true,
        ...overrides,
      }).dispatch(discover(params), {}, audit);
      expect(response).toEqual({ jsonrpc: "2.0", id: 1, error: forbidden });
      expect(events).toEqual([`authorization:${reason}:rpc.discover`]);
    }
});

for (const [how, fail] of Object.entries({
  throws: () => {
    throw new Error("private audit failure");
  },
  rejects: async () => Promise.reject(new Error("private audit failure")),
  "is not acknowledged": async () => false,
}))
  test(`an authorization audit that ${how} lets the discovery decision stand`, async () => {
    const audit = { emit: fail };
    const allowed = await web({ authorizeDiscovery: true }).dispatch(
      discover(),
      {},
      audit,
    );
    expect(methodsOf(allowed)).toEqual(["note.write", "note.read"]);
    const denied = await web({
      authorizeDiscovery: true,
      authorize: async () => false,
    }).dispatch(discover(), {}, audit);
    expect(denied).toEqual({ jsonrpc: "2.0", id: 1, error: forbidden });
  });

test("opted-in, authorized discovery still rejects params", async () => {
  const response = await web({ authorizeDiscovery: true }).dispatch(
    discover({ unexpected: 1 }),
    {},
  );
  expect(response).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32602, message: "Invalid params" },
  });
});
