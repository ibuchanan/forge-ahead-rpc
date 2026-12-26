import { expect, test } from "bun:test";
import { err } from "@forge-ahead/errors";
import { createRpcClient } from "../src/client-entry";
import {
  createDispatcher,
  createExecutor,
  resolveRpcProblem,
} from "../src/index";

test("projects a built-in RPC failure name to Problem Details", () => {
  expect(resolveRpcProblem("method-not-found")).toMatchObject({
    type: "urn:forge-ahead:rpc/method-not-found",
    title: "Method not found",
    code: -32601,
  });
});

test("the executor name and client code identify the same app problem", async () => {
  const errorCatalog = {
    "board-missing": {
      type: "https://example.test/problems/board-missing",
      title: "Board missing",
      code: -32010,
    },
  };
  const options = {
    errorCatalog,
    handlers: {
      "board.read": async () =>
        err({ name: "board-missing", data: { detail: "not for projection" } }),
    },
    inputValidators: { "board.read": () => true },
    outputValidators: { "board.read": () => true },
  };
  const dispatch = createDispatcher(options);
  const client = createRpcClient(async (body) => ({
    status: 200,
    body: JSON.stringify(await dispatch(JSON.parse(body), {})),
  }));
  const execution = await createExecutor(options)("board.read", {}, {});
  if (execution.isOk()) throw new Error("Expected execution failure");
  const remote: unknown = await client
    .call("board.read", {})
    .catch((error: unknown) => error);
  if (
    !remote ||
    typeof remote !== "object" ||
    !("kind" in remote) ||
    remote.kind !== "rpc" ||
    !("code" in remote) ||
    typeof remote.code !== "number"
  )
    throw new Error("Expected client RPC failure");

  const expected = {
    ...errorCatalog["board-missing"],
    detail: "Board missing",
  };
  expect(resolveRpcProblem(execution.error.name, errorCatalog)).toMatchObject(
    expected,
  );
  expect(resolveRpcProblem(remote.code, errorCatalog)).toMatchObject(expected);
});

test("honors a built-in title override and explicit occurrence fields", () => {
  const catalog = { forbidden: { title: "Board access denied", code: -32001 } };
  const occurrence = {
    detail: "Ask the board owner for access.",
    instance: "/requests/42",
  };
  const expected = {
    type: "urn:forge-ahead:rpc/forbidden",
    title: "Board access denied",
    code: -32001,
    ...occurrence,
  };
  expect(resolveRpcProblem("forbidden", catalog, occurrence)).toMatchObject(
    expected,
  );
  expect(resolveRpcProblem(-32001, catalog, occurrence)).toMatchObject(
    expected,
  );
});

test("unknown names and codes return undefined", () => {
  expect(resolveRpcProblem("not-registered")).toBeUndefined();
  expect(resolveRpcProblem("toString")).toBeUndefined();
  expect(resolveRpcProblem("urn:forge-ahead:rpc/forbidden")).toBeUndefined();
  expect(resolveRpcProblem(-32042)).toBeUndefined();
});
