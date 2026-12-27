import { expect, test } from "bun:test";
import { createProblemCatalog, err, ok } from "@forge-ahead/errors";
import { createExecutor } from "../src/index";

const options = {
  handlers: {
    "account.rename": async (
      { name }: { name: string },
      context: { prefix: string },
    ) =>
      name === "blocked" ? err("not allowed") : ok(`${context.prefix}${name}`),
  },
  inputValidators: {
    "account.rename": (value: unknown) =>
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      typeof (value as { name?: unknown }).name === "string",
  },
  outputValidators: {
    "account.rename": (value: unknown) => typeof value === "string",
  },
};

test("executor reports a created catalog problem by its registered code", async () => {
  const errorCatalog = {
    "account-missing": { title: "Account missing", code: -32042 },
  };
  const definition = createProblemCatalog("urn:accounts", errorCatalog).get(
    "account-missing",
  );
  if (!definition) throw new Error("Missing test problem definition");
  const problem = definition.create("Private account details", {
    instance: "/private/account",
  });
  const execute = createExecutor({
    ...options,
    errorCatalog,
    handlers: {
      "account.rename": async () => err(problem),
    },
  });
  expect(
    await execute("account.rename", { name: "Ada" }, { prefix: "Hello " }),
  ).toEqual(err({ kind: "account-missing" }));
});

test("executor returns semantic outcomes with trusted context separate from input", async () => {
  const execute = createExecutor(options);
  expect(
    await execute("account.rename", { name: "Ada" }, { prefix: "Hello " }),
  ).toEqual(ok("Hello Ada"));
  expect(
    await execute("account.rename", { name: "blocked" }, { prefix: "Hello " }),
  ).toEqual(err({ kind: "command-failed" }));
  expect(
    await execute("unknown", { name: "Ada" }, { prefix: "Hello " }),
  ).toEqual(err({ kind: "method-not-found" }));
  expect(
    await execute("account.rename", { name: 3 }, { prefix: "Hello " }),
  ).toEqual(err({ kind: "invalid-params" }));
});

test("executor runs a critical Command without requiring an audit acknowledgment", async () => {
  const execute = createExecutor({ ...options, critical: () => true });

  expect(
    await execute("account.rename", { name: "Ada" }, { prefix: "Hello " }),
  ).toEqual(ok("Hello Ada"));
});

test("an undeclared handler hint is stripped without changing the failure", async () => {
  const data = Object.freeze({ remediation: "Reconnect", detail: "Offline" });
  const execute = createExecutor({
    ...options,
    handlers: {
      "account.rename": async () => err({ name: "command-failed", data }),
    },
  });
  expect(
    await execute("account.rename", { name: "Ada" }, { prefix: "" }),
  ).toEqual(err({ kind: "command-failed", data: { detail: "Offline" } }));
});

test("executor remedies rejected params without running the handler", async () => {
  const calls: unknown[] = [];
  const execute = createExecutor({
    ...options,
    handlers: {
      "account.rename": async () => {
        throw new Error("must not run");
      },
    },
    remediationActions: { "account.rename": ["correct_input"] } as const,
    remediation: (failure) => {
      calls.push(failure);
      return { action: "correct_input", message: "Enter a name" };
    },
  });
  expect(
    await execute("account.rename", { name: 3 }, { prefix: "private" }),
  ).toEqual(
    err({
      kind: "invalid-params",
      data: {
        remediation: { action: "correct_input", message: "Enter a name" },
      },
    }),
  );
  expect(calls).toEqual([
    { method: "account.rename", kind: "invalid-params", entry: "execute" },
  ]);
});

test("invalid advice cannot replace an executor failure", async () => {
  for (const remediation of [
    () => undefined,
    () => {
      throw new Error("private");
    },
    () => ({ action: "undeclared", message: "Unexpected" }),
    () => ({ action: "correct_input", message: "Invalid\nmessage" }),
    () => ({ action: "correct_input", extra: "private" }),
    () => ({ action: "correct_input" }),
    () => ({
      action: "correct_input",
      get message() {
        throw new Error("private");
      },
    }),
  ]) {
    const execute = createExecutor({
      ...options,
      remediationActions: { "account.rename": ["correct_input"] } as const,
      remediation,
    });
    expect(
      await execute("account.rename", { name: 3 }, { prefix: "private" }),
    ).toEqual(err({ kind: "invalid-params" }));
  }
});

test("executor routes the commands configured at construction", async () => {
  type Handler = (typeof options.handlers)["account.rename"];
  const handlers: Record<string, Handler> = { ...options.handlers };
  const inputValidators: Record<string, (value: unknown) => boolean> = {
    ...options.inputValidators,
  };
  const outputValidators: Record<string, (value: unknown) => boolean> = {
    ...options.outputValidators,
  };
  const execute = createExecutor({
    handlers,
    inputValidators,
    outputValidators,
  });
  handlers["account.rename"] = async () => ok("replaced");
  handlers["account.added"] = async () => ok("added");
  inputValidators["account.added"] = () => true;
  outputValidators["account.added"] = () => true;
  expect(
    await execute("account.rename", { name: "Ada" }, { prefix: "Hello " }),
  ).toEqual(ok("Hello Ada"));
  expect(await execute("account.added", {}, { prefix: "" })).toEqual(
    err({ kind: "method-not-found" }),
  );
});
