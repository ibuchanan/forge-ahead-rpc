import { expect, spyOn, test } from "bun:test";
import { err, ok } from "@forge-ahead/errors";
import {
  createDispatcher,
  createExecutor,
  rpcErrorCatalog,
} from "../src/index";

// A plain error shaped like a JSON-RPC exception: a public-looking code, message, and data.
const rpcShapedError = (message: string, code: number, data: unknown) =>
  Object.assign(new Error(message), { code, data });

// Fresh recorder and dispatcher per test: no shared mutable state.
const fixture = () => {
  const writes: string[] = [];
  const dispatch = createDispatcher({
    handlers: {
      "record.write": async ({ value }: { value: string }) => {
        writes.push(value);
        if (value === "denied") return err("private reason");
        if (value === "throw") throw new Error("private exception");
        return ok(value === "invalid-output" ? 42 : value);
      },
    },
    inputValidators: {
      "record.write": (value: unknown) =>
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === 1 &&
        typeof (value as { value?: unknown }).value === "string",
    },
    outputValidators: {
      "record.write": (value: unknown) => typeof value === "string",
    },
  });
  return { writes, dispatch };
};
const call = (value: string, id: string | number = 1) => ({
  jsonrpc: "2.0",
  method: "record.write",
  params: { value },
  id,
});
const failure = (
  code: number,
  message: string,
  id: string | number | null = null,
) => ({ jsonrpc: "2.0" as const, id, error: { code, message } });

test("malformed JSON is a parse error and does not execute", async () => {
  const { writes, dispatch } = fixture();
  expect(await dispatch('{"jsonrpc":', {})).toEqual(
    failure(-32700, "Parse error"),
  );
  expect(writes).toEqual([]);
});

test.each([
  ["an empty batch", [], null],
  ["a batch with a call", [call("batch")], null],
  ["an unknown extra member", { ...call("extra"), extra: true }, 1],
  ["a null id", { ...call("null"), id: null }, null],
  ["array params", { ...call("array"), params: [] }, 1],
  ["a NaN id", { ...call("nan"), id: Number.NaN }, null],
  ["an infinite id", { ...call("infinity"), id: Infinity }, null],
  [
    "a notification without an id",
    { jsonrpc: "2.0", method: "record.write", params: { value: "n" } },
    null,
  ],
])(
  "%s is an invalid request echoing id %p and does not execute",
  async (_label, request, id) => {
    const { writes, dispatch } = fixture();
    expect(await dispatch(request, {})).toEqual(
      failure(-32600, "Invalid request", id),
    );
    expect(writes).toEqual([]);
  },
);

test("unknown methods, invalid params, expected errors and exceptions are safe", async () => {
  const { writes, dispatch } = fixture();
  expect(
    await dispatch({ ...call("x", "missing"), method: "missing" }, {}),
  ).toEqual(failure(-32601, "Method not found", "missing"));
  expect(await dispatch({ ...call("x", 2), params: { value: 2 } }, {})).toEqual(
    failure(-32602, "Invalid params", 2),
  );
  expect(writes).toEqual([]);
  expect(await dispatch(call("denied", 3), {})).toEqual(
    failure(-32000, "Command failed", 3),
  );
  expect(await dispatch(call("throw", 4), {})).toEqual(
    failure(-32603, "Internal error", 4),
  );
  expect(writes).toEqual(["denied", "throw"]);
});

test("unexpected dispatch failures use the catalog internal error and emit a failed outcome silently", async () => {
  const events: unknown[] = [];
  const app = createDispatcher({
    handlers: { read: async () => ok("unused") },
    inputValidators: { read: () => true },
    outputValidators: { read: () => true },
    critical: () => {
      throw new Error("private dispatch exception");
    },
    errorCatalog: {
      "internal-error": { code: -32603, title: "Service unavailable" },
    },
  });
  expect(
    await app(
      { jsonrpc: "2.0", id: "failed", method: "read", params: {} },
      {},
      {
        emit: async (...event) => {
          events.push(event);
          return true;
        },
      },
    ),
  ).toEqual(failure(-32603, "Service unavailable", "failed"));
  expect(events).toEqual([["outcome", "failed", "read"]]);
});

test("thrown errors shaped like JSON-RPC exceptions cannot supply public codes, messages, or data", async () => {
  const app = createDispatcher({
    handlers: {},
    inputValidators: {},
    outputValidators: {},
    critical: () => {
      throw rpcShapedError("private policy exception", -32042, {
        secret: "private data",
      });
    },
  });
  expect(
    await app({ jsonrpc: "2.0", id: 1, method: "read", params: {} }, {}),
  ).toEqual(failure(-32603, "Internal error", 1));
});

test("dispatch audits critical success, expected failure, thrown failure, and refused attempts", async () => {
  const events: unknown[] = [];
  const executed: string[] = [];
  const app = createDispatcher({
    handlers: {
      write: async ({ value }: { value: string }) => {
        executed.push(value);
        if (value === "denied") return err("forbidden");
        if (value === "throw") throw new Error("private handler exception");
        return ok(value);
      },
    },
    inputValidators: { write: () => true },
    outputValidators: { write: () => true },
    critical: () => true,
  });
  for (const [value, expected] of [
    ["saved", { jsonrpc: "2.0", id: 0, result: "saved" }],
    ["denied", failure(-32001, "Not permitted", 0)],
    ["throw", failure(-32603, "Internal error", 0)],
    ["blocked", failure(-32603, "Internal error", 0)],
  ] as const) {
    events.length = 0;
    expect(
      await app(
        { jsonrpc: "2.0", id: 0, method: "write", params: { value } },
        {},
        {
          emit: async (...event) => {
            events.push(event);
            return value !== "blocked";
          },
        },
      ),
    ).toEqual(expected);
    expect(events).toEqual([
      ["attempt", "started", "write"],
      ["outcome", value === "saved" ? "succeeded" : "failed", "write"],
    ]);
  }
  expect(
    await app(
      { jsonrpc: "2.0", id: 0, method: "write", params: { value: "no-audit" } },
      {},
    ),
  ).toEqual(failure(-32603, "Internal error", 0));
  expect(executed).toEqual(["saved", "denied", "throw"]);
});

test("a throwing outcome audit cannot undo a completed core dispatch", async () => {
  const executed: string[] = [];
  const app = createDispatcher({
    handlers: {
      write: async () => {
        executed.push("write");
        return ok("saved");
      },
    },
    inputValidators: { write: () => true },
    outputValidators: { write: () => true },
    critical: () => true,
  });
  const events: unknown[] = [];
  expect(
    await app(
      { jsonrpc: "2.0", id: 0, method: "write", params: {} },
      {},
      {
        emit: async (...event) => {
          events.push(event);
          if (event[0] === "outcome") throw new Error("lost outcome");
          return true;
        },
      },
    ),
  ).toEqual({ jsonrpc: "2.0", id: 0, result: "saved" });
  expect(executed).toEqual(["write"]);
  expect(events).toEqual([
    ["attempt", "started", "write"],
    ["outcome", "succeeded", "write"],
  ]);
});

test("dispatch failures are silent and never expose unexpected error text", async () => {
  const app = createDispatcher({
    handlers: {
      write: async () => ok("saved"),
      fail: async () => {
        throw new Error("private handler exception");
      },
    },
    inputValidators: { write: () => true, fail: () => true },
    outputValidators: { write: () => true, fail: () => true },
    critical: (method) => method === "write",
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  const audit = {
    emit: async () => {
      throw new Error("private audit exception");
    },
  };
  try {
    for (const method of ["write", "fail"])
      expect(
        await app(
          { jsonrpc: "2.0", id: "silent", method, params: {} },
          {},
          audit,
        ),
      ).toEqual(failure(-32603, "Internal error", "silent"));
    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    log.mockRestore();
    error.mockRestore();
  }
});

test("library routing preserves null results and custom method-not-found titles", async () => {
  const app = createDispatcher({
    handlers: { "read.null": async () => ok(null) },
    inputValidators: { "read.null": () => true },
    outputValidators: { "read.null": (value) => value === null },
    errorCatalog: {
      "method-not-found": { code: -32601, title: "Not available" },
    },
  });
  expect(
    await app({ jsonrpc: "2.0", method: "read.null", params: {}, id: 0 }, {}),
  ).toEqual({ jsonrpc: "2.0", id: 0, result: null });
  expect(
    await app({ jsonrpc: "2.0", method: "not-found", params: {}, id: 0 }, {}),
  ).toEqual(failure(-32601, "Not available", 0));
});

test("a declared application failure keeps its sanitized code while undeclared failures stay generic", async () => {
  const app = createDispatcher({
    handlers: {
      preview: async ({ text }: { text: string }) =>
        text === "missing" ? err("not-configured") : err("private detail"),
    },
    inputValidators: {
      preview: (value: unknown) =>
        !!value &&
        typeof value === "object" &&
        typeof (value as { text?: unknown }).text === "string",
    },
    outputValidators: {
      preview: (value: unknown) => typeof value === "string",
    },
    errorCatalog: {
      "not-configured": { code: -32002, title: "Not configured" },
    },
  });
  const request = (text: string) => ({
    jsonrpc: "2.0",
    id: 7,
    method: "preview",
    params: { text },
  });
  expect(await app(request("missing"), {})).toEqual(
    failure(-32002, "Not configured", 7),
  );
  expect(await app(request("other"), {})).toEqual(
    failure(-32000, "Command failed", 7),
  );
});

test("explicit handler denial and validation failures retain sanitized built-in responses", async () => {
  const app = createDispatcher({
    handlers: {
      command: async ({ reason }: { reason: string }) =>
        err(reason === "denied" ? "forbidden" : "invalid-params"),
    },
    inputValidators: {
      command: (value: unknown) => !!value && typeof value === "object",
    },
    outputValidators: { command: () => true },
  });
  const request = (reason: string) => ({
    jsonrpc: "2.0",
    id: 6,
    method: "command",
    params: { reason },
  });
  expect(await app(request("denied"), {})).toEqual(
    failure(-32001, "Not permitted", 6),
  );
  expect(await app(request("bad"), {})).toEqual(
    failure(-32602, "Invalid params", 6),
  );
});

test("explicit internal failure stays internal rather than becoming a retryable command failure", async () => {
  const app = createDispatcher({
    handlers: { command: async () => err("internal-error") },
    inputValidators: { command: () => true },
    outputValidators: { command: () => true },
  });
  expect(
    await app({ jsonrpc: "2.0", id: 1, method: "command", params: {} }, {}),
  ).toEqual(failure(-32603, "Internal error", 1));
});

test("rejects invalid catalog definitions at construction", () => {
  const options = { handlers: {}, inputValidators: {}, outputValidators: {} };
  for (const definition of [
    { bad: { code: -32601, title: "Bad" } },
    { bad: { code: -32002, title: "secret\nvalue" } },
    { "invalid-params": { code: -32002, title: "Oops" } },
    { bad: { code: -32000, title: "Bad" } },
    { bad: { code: -32001, title: "Bad" } },
    {
      bad: { code: -32002, title: "Bad" },
      other: { code: -32002, title: "Other" },
    },
  ]) {
    expect(() =>
      createExecutor({ ...options, errorCatalog: definition }),
    ).toThrow();
    expect(() =>
      createDispatcher({ ...options, errorCatalog: definition }),
    ).toThrow();
  }
});

test("default catalog and app-owned catalog project safe JSON-RPC errors", async () => {
  expect(rpcErrorCatalog.get("invalid-params")?.code).toBe(-32602);
  expect(rpcErrorCatalog.get("forbidden")?.title).toBe("Not permitted");
  const catalog = {
    "invalid-params": { title: "Bad arguments", code: -32602 },
    "not-configured": { title: "Not configured", code: -32002 },
  };
  const options = {
    handlers: {
      preview: async ({ text }: { text: string }) =>
        err(text === "missing" ? "not-configured" : "private detail"),
    },
    inputValidators: {
      preview: (value: unknown) =>
        !!value &&
        typeof value === "object" &&
        typeof (value as { text?: unknown }).text === "string",
    },
    outputValidators: { preview: () => true },
    errorCatalog: catalog,
  };
  const execute = createExecutor(options);
  expect(
    (await execute("preview", { text: "missing" }, {}))._unsafeUnwrapErr(),
  ).toEqual({ name: "not-configured" });
  const app = createDispatcher(options);
  const request = (text: unknown) => ({
    jsonrpc: "2.0",
    id: 8,
    method: "preview",
    params: { text },
  });
  expect(await app(request("missing"), {})).toEqual(
    failure(-32002, "Not configured", 8),
  );
  expect(await app(request("other"), {})).toEqual(
    failure(-32000, "Command failed", 8),
  );
  expect(await app(request(2), {})).toEqual(
    failure(-32602, "Bad arguments", 8),
  );
  expect(await app("{", {})).toEqual(failure(-32700, "Parse error"));
});

test("handlers cannot claim dispatcher-owned protocol failures", async () => {
  const app = createDispatcher({
    handlers: { preview: async ({ name }: { name: string }) => err(name) },
    inputValidators: { preview: () => true },
    outputValidators: { preview: () => true },
  });
  for (const name of ["parse-error", "invalid-request", "method-not-found"])
    expect(
      await app(
        { jsonrpc: "2.0", id: 1, method: "preview", params: { name } },
        {},
      ),
    ).toEqual(failure(-32000, "Command failed", 1));
});

test("rejects unsafe catalog overrides and malformed application entries", () => {
  const base = {
    handlers: { preview: async () => err("bad") },
    inputValidators: { preview: () => true },
    outputValidators: { preview: () => true },
  };
  for (const entry of [
    { title: "Wrong code", code: -32002 },
    { title: "secret\nvalue", code: -32602 },
  ]) {
    const errorCatalog = { "invalid-params": entry };
    expect(() => createDispatcher({ ...base, errorCatalog })).toThrow();
  }
  const invalidCode = { bad: { title: "Bad", code: -32601 } };
  expect(() =>
    createExecutor({ ...base, errorCatalog: invalidCode }),
  ).toThrow();
  expect(() =>
    createDispatcher({ ...base, errorCatalog: invalidCode }),
  ).toThrow();
  const errorCatalog = { bad: { title: "Unsafe\nmessage", code: -32002 } };
  expect(() => createDispatcher({ ...base, errorCatalog })).toThrow();
});

test("catalog-only mapping rejects reserved handler names and unknown failures", async () => {
  const catalog = {
    "parse-error": { title: "Parse again", code: -32700 },
    "invalid-params": { title: "Bad arguments", code: -32602 },
    "not-configured": { title: "Not configured", code: -32002 },
  };
  const options = {
    handlers: {
      preview: async ({ reason }: { reason: string }) => err(reason),
    },
    inputValidators: { preview: () => true },
    outputValidators: { preview: () => true },
    errorCatalog: catalog,
  };
  const execute = createExecutor(options);
  const app = createDispatcher(options);
  for (const [name, reported, expected] of [
    ["not-configured", "not-configured", failure(-32002, "Not configured", 1)],
    ["invalid-params", "invalid-params", failure(-32602, "Bad arguments", 1)],
    ["parse-error", "command-failed", failure(-32000, "Command failed", 1)],
    ["unknown", "command-failed", failure(-32000, "Command failed", 1)],
  ] as const) {
    const outcome = await execute("preview", { reason: name }, {});
    expect(outcome._unsafeUnwrapErr()).toEqual({ name: reported });
    expect(
      await app(
        { jsonrpc: "2.0", id: 1, method: "preview", params: { reason: name } },
        {},
      ),
    ).toEqual(expected);
  }
});

test("invalid output after a write reports internal failure without repeating the write", async () => {
  const { writes, dispatch } = fixture();
  expect(await dispatch(call("invalid-output", 5), {})).toEqual(
    failure(-32603, "Internal error", 5),
  );
  expect(writes).toEqual(["invalid-output"]);
});

const dataApp = (data: () => unknown, remediationActions = {}) =>
  createDispatcher({
    remediationActions,
    handlers: {
      export: async ({ name }: { name: string }) => err({ name, data: data() }),
    },
    inputValidators: { export: () => true },
    outputValidators: { export: () => true },
    errorCatalog: {
      "export-blocked": { title: "Export blocked", code: -32003 },
    },
  });
const exportCall = (name: string) => ({
  jsonrpc: "2.0",
  id: 3,
  method: "export",
  params: { name },
});

test("a handler failure carries a declared hint unchanged at the UTF-16 limit", async () => {
  const data = {
    remediation: { action: "reconnect", message: "🔌".repeat(250) },
    steps: [1, 2.5, true, null],
  };
  const dispatch = dataApp(() => data, { export: ["reconnect"] } as const);
  expect(await dispatch(exportCall("export-blocked"), {})).toEqual({
    jsonrpc: "2.0",
    id: 3,
    error: { code: -32003, message: "Export blocked", data },
  });
});

test.each(
  [null, [1, { remediation: "Nested" }], "Offline", 42, false].map(
    (data) => [data] as const,
  ),
)("non-object handler data is unchanged: %j", async (data) => {
  expect(await dataApp(() => data)(exportCall("export-blocked"), {})).toEqual({
    jsonrpc: "2.0",
    id: 3,
    error: { code: -32003, message: "Export blocked", data },
  });
});

test.each([
  ["a different action", { action: "retry", message: "Try again" }],
  [
    "an extra member",
    { action: "reconnect", message: "Try again", extra: true },
  ],
  ["a missing message", { action: "reconnect" }],
  ["an empty message", { action: "reconnect", message: "" }],
  [
    "more than 500 UTF-16 code units",
    { action: "reconnect", message: "🔌".repeat(251) },
  ],
  ["a newline", { action: "reconnect", message: "Try\nagain" }],
  ["a C1 control", { action: "reconnect", message: "Try\u009fagain" }],
  ["a non-JSON hint", () => "Try again"],
  [
    "a non-plain hint",
    Object.create({ action: "reconnect", message: "Try again" }) as unknown,
  ],
])(
  "a handler hint with %s is omitted without replacing the failure",
  async (_label, remediation) => {
    const dispatch = dataApp(() => ({ remediation, attempts: 2 }), {
      export: ["reconnect"],
      other: ["retry"],
    });
    expect(await dispatch(exportCall("export-blocked"), {})).toEqual({
      jsonrpc: "2.0",
      id: 3,
      error: { code: -32003, message: "Export blocked", data: { attempts: 2 } },
    });
  },
);

test("stripping the only data member leaves an empty object", async () => {
  const data = { remediation: { action: "retry", message: "Try again" } };
  expect(await dataApp(() => data)(exportCall("export-blocked"), {})).toEqual({
    jsonrpc: "2.0",
    id: 3,
    error: { code: -32003, message: "Export blocked", data: {} },
  });
});

test.each([
  [
    "a cyclic value",
    () => {
      const cycle: Record<string, unknown> = {};
      cycle["self"] = cycle;
      return cycle;
    },
  ],
  ["a function", () => ({ retry: () => "secret" })],
  ["NaN", () => Number.NaN],
  ["an infinite number", () => [Number.POSITIVE_INFINITY]],
  ["a class instance", () => new Date(0)],
  ["undefined", () => undefined],
])(
  "handler data that is %s fails as an internal error without data",
  async (_label, data) => {
    expect(await dataApp(data)(exportCall("export-blocked"), {})).toEqual(
      failure(-32603, "Internal error", 3),
    );
  },
);

test("reserved names, unknown names, and exceptions never produce data", async () => {
  const data = { remediation: "private" };
  for (const name of [
    "parse-error",
    "invalid-request",
    "method-not-found",
    "unknown",
  ])
    expect(await dataApp(() => data)(exportCall(name), {})).toEqual(
      failure(-32000, "Command failed", 3),
    );
  const thrown = dataApp(() => {
    throw rpcShapedError("private", -32003, data);
  });
  expect(await thrown(exportCall("export-blocked"), {})).toEqual(
    failure(-32603, "Internal error", 3),
  );
});

test("createExecutor reports the failure name with its data", async () => {
  const execute = createExecutor({
    handlers: { export: async () => err({ name: "export-blocked", data: 1 }) },
    inputValidators: { export: () => true },
    outputValidators: { export: () => true },
    errorCatalog: {
      "export-blocked": { title: "Export blocked", code: -32003 },
    },
  });
  expect((await execute("export", {}, {}))._unsafeUnwrapErr()).toEqual({
    name: "export-blocked",
    data: 1,
  });
});
