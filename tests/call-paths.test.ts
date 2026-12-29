import { expect, mock, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import { createReviewedDispatcher, type PreHandlerFailure } from "../src/index";
import { type CommandObservation, createWebtrigger } from "../src/webtrigger";

const policy = { execution: "asApp", audit: "standard" } as const;
const reviewedPolicy = {
  "note.read": { ...policy, callPath: ["web", "action"] },
  "note.write": {
    ...policy,
    callPath: ["resolver"],
    authority: ["enabled"],
    response: { store: false },
  },
} as const;
const catalog = {
  openrpc: "1.3.2",
  info: { title: "Notes", version: "1" },
  methods: Object.entries(reviewedPolicy).map(([name, review]) => ({
    name,
    paramStructure: "by-name" as const,
    params: [],
    result: { name: "text", schema: { type: "string" } },
    "x-forge-ahead": review,
    "x-error-remediation": {
      description: "Next steps",
      actions: { correct_input: "Correct the input" },
    },
  })),
};

function fixture() {
  const selection = mock(
    () => ({ "note.read": "asApp", "note.write": "asApp" }) as const,
  );
  const authorize = mock(() => true);
  const authority = mock(() => true);
  const remediation = mock((_failure: PreHandlerFailure) => ({
    action: "correct_input",
  }));
  return {
    catalog,
    reviewedPolicy,
    selection,
    authorize,
    remediation,
    authority,
    authorities: { enabled: authority },
    handlers: {
      "note.read": async () => ok("read"),
      "note.write": async () => ok("written"),
    },
    inputValidators: { "note.read": () => true, "note.write": () => false },
    outputValidators: { "note.read": () => true, "note.write": () => true },
  };
}

const rpc = (method: string) => ({ jsonrpc: "2.0", id: 1, method, params: {} });

test("reviewed calls refuse undeclared paths before selection or authorization", async () => {
  const options = fixture();
  const web = createReviewedDispatcher({
    ...options,
    inputValidators: { ...options.inputValidators, "note.write": () => true },
  });
  const omitted = await web.invoke("note.write", {}, {});
  expect(omitted.isErr() && omitted.error.kind).toBe("method-not-found");
  expect(options.selection).not.toHaveBeenCalled();
  expect(options.authorize).not.toHaveBeenCalled();
  expect(options.authority).not.toHaveBeenCalled();
  const accepted = await web.invoke("note.write", {}, {}, undefined, {
    callPath: "resolver",
  });
  expect(accepted.isOk() && accepted.value).toBe("written");
  expect(options.authority).toHaveBeenCalledTimes(1);
  expect(
    await web.dispatch(rpc("note.read"), {}, undefined, { callPath: "action" }),
  ).toEqual({ jsonrpc: "2.0", id: 1, result: "read" });
});

test("HTTP refuses resolver-only Commands at binding and discovers only web Commands", async () => {
  const options = fixture();
  const observed: CommandObservation[] = [];
  const trigger = createWebtrigger({
    ...options,
    installation: (value: string) => value,
    authenticate: async () => ({
      kind: "authenticated",
      principal: { accountId: "caller" },
    }),
    context: () => ({}),
    observe: {
      observers: [
        (event) => {
          observed.push(event);
        },
      ],
    },
  });
  const post = (method: string) =>
    trigger(
      {
        method: "POST",
        headers: {
          "Content-Type": ["application/json"],
          Authorization: ["Bearer test"],
        },
        body: JSON.stringify(rpc(method)),
      },
      "installation",
    );
  const refused = await post("note.write");
  expect(JSON.parse(refused.body)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32601, message: "Method not found" },
  });
  expect(observed.at(-1)).toMatchObject({
    phase: "finished",
    callPath: "web",
    gate: "binding",
  });
  expect(options.selection).not.toHaveBeenCalled();
  expect(options.authorize).not.toHaveBeenCalled();
  expect(options.authority).not.toHaveBeenCalled();
  const publicDocument = createReviewedDispatcher(options).publicDocument;
  expect(publicDocument.methods.map(({ name }) => name)).toEqual(["note.read"]);
  expect(publicDocument.methods[0]).not.toHaveProperty("x-forge-ahead");
  expect(JSON.parse((await post("rpc.discover")).body)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: publicDocument,
  });
});

test("reordered generated call paths fail construction as contract drift", () => {
  const options = fixture();
  expect(() =>
    createReviewedDispatcher({
      ...options,
      reviewedPolicy: {
        ...reviewedPolicy,
        "note.read": {
          ...reviewedPolicy["note.read"],
          callPath: ["action", "web"],
        },
      },
    }),
  ).toThrow(expect.objectContaining({ kind: "contract-drift" }));
});

test("pre-handler Remediation receives the reviewed call path alongside the entry", async () => {
  const options = fixture();
  const web = createReviewedDispatcher(options);
  const result = await web.invoke("note.write", {}, {}, undefined, {
    callPath: "resolver",
  });
  expect(result.isErr() && result.error.kind).toBe("invalid-params");
  expect(options.remediation).toHaveBeenCalledWith({
    method: "note.write",
    kind: "invalid-params",
    entry: "invoke",
    callPath: "resolver",
  });
});
