import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "@forge-ahead/errors";
import { type AuthenticationResult, createWebtrigger } from "../src/webtrigger";
import { generateContractFiles } from "../src/generator";
import {
  createDispatcher,
  createExecutor,
  createWebDispatcher,
  type PreHandlerFailure,
  type WebOptions,
} from "../src/index";

const method = "note.read";
const policy = { execution: "asUser", audit: "standard" } as const;
const names = ["notes:member", "enabled"] as const;
const catalog = (metadata: unknown) => ({
  openrpc: "1.3.2",
  info: { title: "Notes", version: "1" },
  methods: [
    {
      name: method,
      paramStructure: "by-name",
      params: [],
      result: { name: "value", schema: { type: "string" } },
      "x-forge-ahead": metadata,
      "x-error-remediation": {
        description: "Next steps",
        actions: { retry: "Try again" },
      },
    },
  ],
});
const declaration = { web: true, ...policy, authority: names };

function generate(metadata: unknown) {
  const out = mkdtempSync(join(tmpdir(), "rpc-authorities-"));
  try {
    const spec = join(out, "openrpc.json");
    writeFileSync(spec, JSON.stringify(catalog(metadata)));
    expect(generateContractFiles({ mode: "generate", spec, out }).isOk()).toBe(
      true,
    );
    return readFileSync(join(out, "web-policy.ts"), "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

test("generation carries authorities into reviewed web policy in declared order", () => {
  expect(generate(declaration)).toContain(
    `"authority": [\n      "notes:member",\n      "enabled"\n    ]`,
  );
  expect(generate({ web: true, ...policy })).not.toContain('"authority"');
});

const context = { accountId: "trusted-account" };
const call = (name = method) => ({
  jsonrpc: "2.0",
  id: 1,
  method: name,
  params: {},
});
const setup = (overrides: Partial<WebOptions<typeof context>> = {}) =>
  ({
    catalog: catalog(declaration),
    webPolicy: { [method]: { ...policy, authority: names } },
    handlers: { [method]: async () => ok("notes") },
    inputValidators: { [method]: () => true },
    outputValidators: { [method]: () => true },
    selection: () => ({ [method]: policy.execution }),
    authorize: () => true,
    canActAsUser: () => true,
    authorities: { "notes:member": () => true, enabled: () => true },
    ...overrides,
  }) satisfies WebOptions<typeof context>;

const recordAuthorization = (steps: string[]) => ({
  emit: async (phase: string, reason: string, name?: string) => {
    if (phase === "authorization") steps.push(`${name}:${reason}`);
    return true;
  },
});

test("reviewed dispatch and invoke hand off the per-call reader to authorities", async () => {
  const received: unknown[] = [];
  const reader = async () => ({ status: 200, body: { member: true } });
  const dispatcher = createWebDispatcher(
    setup({
      authorities: {
        "notes:member": (input) => {
          received.push(input.reader);
          return true;
        },
        enabled: () => true,
      },
    }),
  );
  const audit = recordAuthorization([]);

  await dispatcher.dispatch(call(), context, audit, reader);
  await dispatcher.invoke(method, {}, context, audit, reader);
  await dispatcher.dispatch(call(), context, audit);
  await dispatcher.invoke(method, {}, context, audit);

  expect(received).toEqual([reader, reader, undefined, undefined]);
});

const readerRequest = (accountId: string) => ({
  method: "POST",
  headers: { "Content-Type": ["application/json"], Authorization: [accountId] },
  body: JSON.stringify(call()),
});

const readerAudit = (observed: unknown[]) => ({
  source: "urn:test",
  identity: () => ({ installationId: "notes", environment: "development" }),
  publish: async (event: unknown) => {
    observed.push(event);
  },
  onFailure: () => {},
  timeoutMs: 100,
});

test("webtrigger hands off a fresh caller reader without leaking its identity", async () => {
  const observed: unknown[] = [];
  const reads: unknown[] = [];
  const signal = new AbortController().signal;
  const makeReader =
    (accountId: string) => async (path: string, received?: AbortSignal) => {
      reads.push([accountId, path, received]);
      return { status: 200, body: accountId };
    };
  const first = makeReader("first");
  const second = makeReader("second");
  const readers = new Map([
    ["first", first],
    ["second", second],
  ]);
  const handle = createWebtrigger({
    ...setup({
      authorities: {
        "notes:member": async ({ reader, context }) => {
          if (!reader || reader !== readers.get(context.accountId))
            return false;
          const response = await reader("/rest/api/3/myself", signal);
          return response.status === 200 && response.body === context.accountId;
        },
        enabled: () => true,
      },
      handlers: {
        [method]: async (_params, context) => {
          observed.push(context);
          return ok(context.accountId);
        },
      },
    }),
    installation: () => "notes",
    authenticate: async (accountId) => ({
      kind: "authenticated",
      principal: { accountId },
      reader: accountId === "first" ? first : second,
    }),
    context: (...args) => {
      observed.push(args);
      return args[1];
    },
    audit: readerAudit(observed),
  });

  const responses = await Promise.all([
    handle(readerRequest("first"), {}),
    handle(readerRequest("second"), {}),
  ]);
  const bodies = responses.map((response) => JSON.parse(response.body));
  expect(bodies).toEqual([
    { jsonrpc: "2.0", id: 1, result: "first" },
    { jsonrpc: "2.0", id: 1, result: "second" },
  ]);
  expect(reads).toEqual(
    expect.arrayContaining([
      ["first", "/rest/api/3/myself", signal],
      ["second", "/rest/api/3/myself", signal],
    ]),
  );
  expect(reads).toHaveLength(2);
  expect(observed).toHaveLength(10);
  const containsReader = (value: unknown): boolean =>
    value === first ||
    value === second ||
    (value !== null &&
      typeof value === "object" &&
      Object.values(value).some(containsReader));
  expect(containsReader([...observed, ...bodies])).toBe(false);
});

test.each([undefined, null, "not a function"])(
  "webtrigger treats a present non-function reader (%p) as unavailable",
  async (reader) => {
    const observed: unknown[] = [];
    const handle = createWebtrigger({
      ...setup({
        handlers: {
          [method]: async () => {
            observed.push("handler ran");
            return ok("notes");
          },
        },
      }),
      installation: () => "notes",
      authenticate: async () =>
        ({
          kind: "authenticated",
          principal: context,
          reader,
        }) as unknown as AuthenticationResult<typeof context>,
      context: (_installation, principal) => {
        observed.push("context ran");
        return principal;
      },
      audit: {
        ...readerAudit(observed),
        accountId: (principal) => principal.accountId,
      },
    });

    const response = await handle(readerRequest("test"), {});
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body)).toEqual({ error: "Request rejected" });
    expect(observed).toEqual([
      expect.objectContaining({
        type: "com.forge-ahead.rpc.authentication",
        data: expect.objectContaining({ reason: "unavailable" }),
      }),
    ]);
    expect(observed[0]).not.toHaveProperty("data.accountId");
  },
);

test("dispatch and invoke authorize in reviewed order before validation and execution", async () => {
  const steps: string[] = [];
  const dispatcher = createWebDispatcher(
    setup({
      selection: () => {
        steps.push("selection");
        return { [method]: "asUser" };
      },
      authorize: () => {
        steps.push("authorize");
        return true;
      },
      canActAsUser: () => {
        steps.push("canActAsUser");
        return true;
      },
      authorities: {
        enabled: () => {
          steps.push("enabled");
          return true;
        },
        "notes:member": async (input) => {
          expect(input).toEqual({ method, context, reader: undefined });
          expect(input.context).toBe(context);
          steps.push("notes:member");
          return true;
        },
        unused: () => {
          steps.push("unused");
          return true;
        },
      },
      inputValidators: {
        [method]: () => {
          steps.push("validate");
          return true;
        },
      },
      handlers: {
        [method]: async () => {
          steps.push("handle");
          return ok("notes");
        },
      },
    }),
  );
  const expected = [
    "selection",
    "authorize",
    "canActAsUser",
    "notes:member",
    "enabled",
    `${method}:allowed`,
    "validate",
    "handle",
  ];
  expect(
    await dispatcher.dispatch(call(), context, recordAuthorization(steps)),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: "notes" });
  expect(steps.splice(0)).toEqual(expected);
  const result = await dispatcher.invoke(
    method,
    {},
    context,
    recordAuthorization(steps),
  );
  expect(result.isOk() && result.value).toBe("notes");
  expect(steps).toEqual(expected);
});

test.each([
  ["empty", { ...declaration, authority: [] }],
  ["duplicate", { ...declaration, authority: ["enabled", "enabled"] }],
  ["non-string", { ...declaration, authority: [42] }],
  ["malformed", { ...declaration, authority: ["notes:member:extra"] }],
  ["reserved", { ...declaration, authority: ["jira:administer"] }],
  ["internal", { ...declaration, web: false }],
])("generation rejects %s declarations", (_label, metadata) => {
  expect(() => generate(metadata)).toThrow(
    expect.objectContaining({ kind: "catalog-invalid" }),
  );
});

test.each([
  ["missing", policy],
  ["extra", { ...policy, authority: [...names, "extra"] }],
  ["reordered", { ...policy, authority: [...names].reverse() }],
])(
  "construction rejects a %s authority in generated policy",
  (_label, entry) => {
    expect(() =>
      createWebDispatcher(setup({ webPolicy: { [method]: entry } })),
    ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
  },
);

test("construction requires all declared app authorities and rejects reserved keys", () => {
  expect(() =>
    createWebDispatcher(setup({ authorities: { enabled: () => true } })),
  ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
  expect(() =>
    createWebDispatcher(
      setup({
        authorities: { ...setup().authorities, "jira:administer": () => true },
      }),
    ),
  ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
});

type Check = NonNullable<WebOptions<typeof context>["authorities"]>[string];
const forbidden = { code: -32001, message: "Not permitted" };
const outcomes = [
  { scenario: "explicit true", check: () => true, reason: "allowed" },
  { scenario: "false", check: async () => false, reason: "denied" },
  { scenario: "undefined", check: () => undefined, reason: "unavailable" },
  { scenario: "truthy non-boolean", check: () => "yes", reason: "unavailable" },
  {
    scenario: "throw",
    check: () => {
      throw new Error("private");
    },
    reason: "unavailable",
  },
  {
    scenario: "rejection",
    check: () => Promise.reject(new Error("private")),
    reason: "unavailable",
  },
] as const;

test.each(outcomes)(
  "classifies $scenario and shares the pre-handler failure with remediation",
  async ({ check, reason }) => {
    const steps: string[] = [];
    const failures: PreHandlerFailure[] = [];
    const dispatcher = createWebDispatcher(
      setup({
        authorities: {
          "notes:member": check as Check,
          enabled: () => {
            steps.push("second");
            return true;
          },
        },
        inputValidators: {
          [method]: () => {
            steps.push("validate");
            return reason === "allowed";
          },
        },
        remediation: (failure) => {
          failures.push(failure);
          return undefined;
        },
      }),
    );
    const audit = recordAuthorization(steps);
    const dispatched = await dispatcher.dispatch(call(), context, audit);
    const invoked = await dispatcher.invoke(method, {}, context, audit);
    if (reason === "allowed") {
      expect(dispatched).toEqual({ jsonrpc: "2.0", id: 1, result: "notes" });
      expect(invoked.isOk() && invoked.value).toBe("notes");
      expect(steps).toEqual([
        "second",
        `${method}:allowed`,
        "validate",
        "second",
        `${method}:allowed`,
        "validate",
      ]);
      expect(failures).toEqual([]);
    } else {
      expect(dispatched).toEqual({ jsonrpc: "2.0", id: 1, error: forbidden });
      expect(invoked.isErr() && invoked.error).toEqual({
        ...forbidden,
        kind: "forbidden",
      });
      expect(steps).toEqual([`${method}:${reason}`, `${method}:${reason}`]);
      expect(failures).toEqual([
        { method, entry: "dispatch", kind: "forbidden", reason },
        { method, entry: "invoke", kind: "forbidden", reason },
      ]);
    }
  },
);

test.each(["authorize", "canActAsUser"] as const)(
  "authorities are skipped when %s refuses",
  async (gate) => {
    let calls = 0;
    const dispatcher = createWebDispatcher(
      setup({
        [gate]: () => false,
        authorities: {
          "notes:member": () => {
            calls++;
            return true;
          },
          enabled: () => true,
        },
      }),
    );
    expect(await dispatcher.dispatch(call(), context)).toMatchObject({
      error: forbidden,
    });
    expect(calls).toBe(0);
  },
);

test.each([false, true])(
  "discovery (authorizeDiscovery=%s) never runs or exposes authorities",
  async (authorizeDiscovery) => {
    let calls = 0;
    const dispatcher = createWebDispatcher(
      setup({
        authorizeDiscovery,
        authorities: {
          "notes:member": () => {
            calls++;
            return false;
          },
          enabled: () => false,
        },
      }),
    );
    const response = await dispatcher.dispatch(call("rpc.discover"), context);
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: dispatcher.publicDocument,
    });
    expect(dispatcher.publicDocument.methods.map(({ name }) => name)).toEqual([
      method,
    ]);
    for (const name of names)
      expect(JSON.stringify(response)).not.toContain(name);
    expect(calls).toBe(0);
  },
);

test("trusted in-memory dispatch and execution remain independent of web authorities", async () => {
  let calls = 0;
  const options = setup({
    authorities: {
      "notes:member": () => {
        calls++;
        return false;
      },
      enabled: () => false,
    },
  });
  expect(await createDispatcher(options)(call(), context)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: "notes",
  });
  const outcome = await createExecutor(options)(method, {}, context);
  expect(outcome.isOk() && outcome.value).toBe("notes");
  expect(calls).toBe(0);
});
