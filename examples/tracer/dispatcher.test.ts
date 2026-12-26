import { expect, test } from "bun:test";
import { createDispatcher } from "forge-ahead-rpc";
import type { RemediationAction } from "./generated/contract";
import {
  remediationActions,
  remediationDescriptions,
} from "./generated/remediation";
import { inputValidators, outputValidators } from "./generated/validators";
import { errorCatalog, handlers } from "./handlers";

const dispatch = createDispatcher({
  handlers,
  errorCatalog,
  inputValidators,
  outputValidators,
});

test("plain dispatch can advise callers when input is rejected", async () => {
  const dispatchWithRemediation = createDispatcher({
    handlers,
    errorCatalog,
    inputValidators,
    outputValidators,
    remediationActions,
    remediationDescriptions,
    remediation: ({ method, name, entry }) => {
      if (
        method === "greeting.hello" &&
        name === "invalid-params" &&
        entry === "dispatch"
      ) {
        return {
          action: "correct_input" satisfies RemediationAction<typeof method>,
        };
      }
      return undefined;
    },
  });
  expect(
    await dispatchWithRemediation(
      { jsonrpc: "2.0", id: 3, method: "greeting.hello", params: {} },
      { prefix: "Hello" },
    ),
  ).toEqual({
    jsonrpc: "2.0",
    id: 3,
    error: {
      code: -32602,
      message: "Invalid params",
      data: {
        remediation: {
          action: "correct_input",
          message: "Provide a name as a string and retry.",
        },
      },
    },
  });
});

test("the greeting handler reports a catalog problem for a blank name", async () => {
  expect(
    await dispatch(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "greeting.hello",
        params: { name: " " },
      },
      { prefix: "Hello" },
    ),
  ).toEqual({
    jsonrpc: "2.0",
    id: 4,
    error: { code: -32042, message: "Greeting name required" },
  });
});

test("handwritten handlers consume generated validators", async () => {
  expect(
    await dispatch(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "greeting.hello",
        params: { name: "Ada" },
      },
      { prefix: "Hello" },
    ),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: { message: "Hello, Ada!" } });
  expect(
    await dispatch(
      { jsonrpc: "2.0", id: 2, method: "greeting.hello", params: { name: 42 } },
      { prefix: "Hello" },
    ),
  ).toEqual({
    jsonrpc: "2.0",
    id: 2,
    error: { code: -32602, message: "Invalid params" },
  });
});
