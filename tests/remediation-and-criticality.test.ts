import { expect, mock, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import {
  createDispatcher,
  createExecutor,
  createReviewedDispatcher,
} from "forge-ahead-rpc";
import { createWebtrigger } from "forge-ahead-rpc/webtrigger";

const method = "account.rename";
const description = "Enter a name";
const actions = { correct_input: description };
const request = (name: string, params = {}) => ({
  jsonrpc: "2.0",
  id: 7,
  method: name,
  params,
});
const invalidParams = { code: -32602, message: "Invalid params" };

const command = (name: string, audit: "standard" | "critical") => ({
  name,
  paramStructure: "by-name",
  params: [],
  result: { name: "result", schema: { type: "string" } },
  "x-forge-ahead": { callPath: ["web"], execution: "asApp", audit },
  "x-error-remediation": { description: "Next steps", actions },
});
const catalog = (...methods: ReturnType<typeof command>[]) => ({
  openrpc: "1.3.2",
  info: { title: "Account Commands", version: "1" },
  methods,
});

test("standalone execution can declare remediation with just the description map", async () => {
  const execute = createExecutor({
    handlers: { [method]: async () => ok("saved") },
    inputValidators: { [method]: () => false },
    outputValidators: { [method]: () => true },
    remediationDescriptions: { [method]: actions },
    remediation: () => ({ action: "correct_input" }),
  });
  expect(await execute(method, {}, {})).toEqual(
    err({
      kind: "invalid-params",
      data: { remediation: { action: "correct_input", message: description } },
    }),
  );
});

test.each([
  {
    scenario: "defaults a declared action to its description",
    advise: () => ({ action: "correct_input" }),
    details: {
      data: {
        remediation: { action: "correct_input", message: "Enter a name" },
      },
    },
  },
  {
    scenario: "drops an undeclared action",
    advise: () => ({ action: "undeclared" }),
    details: {},
  },
  {
    scenario: "preserves the original failure when advice throws",
    advise: () => {
      throw new Error("private");
    },
    details: {},
  },
])("core dispatch and execution: $scenario", async ({ advise, details }) => {
  const handler = mock(async () => ok("saved"));
  const remediation =
    mock<NonNullable<Parameters<typeof createDispatcher>[0]["remediation"]>>(
      advise,
    );
  const options = {
    handlers: { [method]: handler },
    inputValidators: { [method]: () => false },
    outputValidators: { [method]: () => true },
    remediationActions: { [method]: ["correct_input"] },
    remediationDescriptions: { [method]: actions },
    remediation,
  };

  expect(await createDispatcher(options)(request(method), {})).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { ...invalidParams, ...details },
  });
  expect(await createExecutor(options)(method, {}, {})).toEqual(
    err({ kind: "invalid-params", ...details }),
  );
  expect(remediation.mock.calls).toEqual([
    [{ method, kind: "invalid-params", entry: "dispatch" }],
    [{ method, kind: "invalid-params", entry: "execute" }],
  ]);
  expect(handler).not.toHaveBeenCalled();
});

test("webtrigger uses the reviewed criticality snapshot after policy validation", () => {
  const policy = {
    callPath: ["web"],
    execution: "asApp",
    audit: "critical",
  } as const;
  let reads = 0;
  expect(() =>
    createWebtrigger({
      catalog: catalog(command(method, "critical")),
      reviewedPolicy: {
        get [method]() {
          return reads++ === 0
            ? policy
            : { ...policy, audit: "standard" as const };
        },
      },
      handlers: {},
      inputValidators: {},
      outputValidators: {},
      installation: () => ({}),
      authenticate: async () => ({ kind: "authenticated", principal: {} }),
      context: () => ({}),
    }),
  ).toThrow("critical web methods require an audit publisher");
});

test.each([
  { audit: "standard", routable: true, needsPublisher: false, attempts: [] },
  {
    audit: "critical",
    routable: true,
    needsPublisher: true,
    attempts: [method],
  },
  { audit: "standard", routable: false, needsPublisher: false, attempts: [] },
  { audit: "critical", routable: false, needsPublisher: true, attempts: [] },
] as const)(
  "reviewed $audit Command (routable: $routable): publisher requirement and attempt audit",
  async ({ audit, routable, needsPublisher, attempts }) => {
    const options = {
      catalog: catalog(command(method, audit)),
      reviewedPolicy: {
        [method]: {
          callPath: ["web"] as const,
          execution: "asApp" as const,
          audit,
        },
      },
      handlers: routable ? { [method]: async () => ok("saved") } : {},
      inputValidators: { [method]: () => true },
      outputValidators: { [method]: () => true },
      selection: () => ({ [method]: "asApp" as const }),
      authorize: () => true,
    };
    const withoutPublisher = () =>
      createWebtrigger({
        ...options,
        installation: () => ({}),
        authenticate: async () => ({ kind: "authenticated", principal: {} }),
        context: () => ({}),
      });
    if (needsPublisher)
      expect(withoutPublisher).toThrow(
        "critical web methods require an audit publisher",
      );
    else expect(withoutPublisher).not.toThrow();

    const observedAttempts: (string | undefined)[] = [];
    // A standard Command must stay standard even alongside a critical Command.
    const other = "account.read";
    const otherAudit = audit === "standard" ? "critical" : "standard";
    const web = createReviewedDispatcher({
      ...options,
      catalog: catalog(command(method, audit), command(other, otherAudit)),
      reviewedPolicy: {
        ...options.reviewedPolicy,
        [other]: { callPath: ["web"], execution: "asApp", audit: otherAudit },
      },
      handlers: { ...options.handlers, [other]: async () => ok("found") },
      inputValidators: { ...options.inputValidators, [other]: () => true },
      outputValidators: { ...options.outputValidators, [other]: () => true },
      selection: () => ({ ...options.selection(), [other]: "asApp" }),
    });
    const response = await web.dispatch(
      request(method),
      {},
      {
        emit: async (phase, _reason, name) => {
          if (phase === "attempt") observedAttempts.push(name);
          return true;
        },
      },
    );
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 7,
      ...(routable
        ? { result: "saved" }
        : { error: { code: -32601, message: "Method not found" } }),
    });
    // Publisher requirements cover the entire policy, but only routable calls can attempt execution.
    expect(observedAttempts).toEqual([...attempts]);
  },
);

test("neither dispatcher asks for or emits a remediation hint on discovery errors", async () => {
  const discovery = "rpc.discover";
  const remediation = mock(() => ({
    action: "correct_input",
    message: "Enter a name",
  }));
  const handlers = { [method]: async () => ok("saved") };
  const inputValidators = { [method]: () => false };
  const outputValidators = { [method]: () => true };
  const core = createDispatcher({
    // Core has no built-in discovery route; deliberately configure a failing Command.
    handlers: { [discovery]: handlers[method] },
    inputValidators: { [discovery]: inputValidators[method] },
    outputValidators: { [discovery]: outputValidators[method] },
    remediationActions: { [discovery]: ["correct_input"] },
    remediation,
  });
  const coreWithHandlerHint = createDispatcher({
    handlers: {
      [discovery]: async () =>
        err({
          name: "command-failed",
          data: {
            remediation: { action: "correct_input", message: description },
            keep: true,
          },
        }),
    },
    inputValidators: { [discovery]: () => true },
    outputValidators: { [discovery]: () => true },
    remediationActions: { [discovery]: ["correct_input"] },
  });
  const web = createReviewedDispatcher({
    catalog: catalog(command(method, "standard")),
    reviewedPolicy: {
      [method]: { callPath: ["web"], execution: "asApp", audit: "standard" },
    },
    handlers,
    inputValidators,
    outputValidators,
    selection: () => ({ [method]: "asApp" as const }),
    authorize: (name) => name !== discovery,
    authorizeDiscovery: true,
    remediation,
  });

  // Prove the configured callback really emits a valid hint for an application Command.
  expect(await web.dispatch(request(method), {})).toMatchObject({
    error: {
      data: {
        remediation: { action: "correct_input", message: "Enter a name" },
      },
    },
  });
  remediation.mockClear();
  expect(await core(request(discovery), {})).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: invalidParams,
  });
  expect(await coreWithHandlerHint(request(discovery), {})).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32000, message: "Command failed", data: { keep: true } },
  });
  expect(await web.dispatch(request(discovery), {})).toEqual({
    jsonrpc: "2.0",
    id: 7,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(remediation).not.toHaveBeenCalled();
});
