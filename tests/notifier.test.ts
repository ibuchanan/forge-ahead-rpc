import { expect, test } from "bun:test";
import { createNotifier } from "../src/index";
import { createRecordingSend } from "../src/testing";

test("recording send captures validated envelopes in send order", async () => {
  const { send, envelopes } = createRecordingSend();
  const notify = createNotifier({ catalog, validators, send });
  await notify(name, { title: "First" });
  await notify(name, { title: "Second" });
  expect(envelopes).toEqual([
    { jsonrpc: "2.0", method: name, params: { title: "First" } },
    { jsonrpc: "2.0", method: name, params: { title: "Second" } },
  ]);
});

const name = "publication.published";
const catalog = {
  openrpc: "1.3.2",
  info: { title: "Publishing", version: "1" },
  methods: [
    {
      name: "publication.read",
      paramStructure: "by-name",
      params: [],
      result: { name: "value", schema: { type: "string" } },
    },
  ],
  "x-notifications": [
    {
      name,
      payload: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"],
        additionalProperties: false,
      },
    },
  ],
};
type Envelope = {
  jsonrpc: "2.0";
  method: typeof name;
  params: { title: string };
};
const validators = {
  [name]: (value: unknown): value is Envelope =>
    typeof (value as Envelope).params.title === "string",
};

test("notify delivers a validated envelope exactly once and returns the receipt", async () => {
  const deliveries: Envelope[] = [];
  const receipt = { delivered: true };
  const notify = createNotifier({
    catalog,
    validators,
    send: async (envelope) => {
      deliveries.push(envelope);
      return receipt;
    },
  });

  const result = await notify(name, { title: "Published" });

  expect(deliveries).toEqual([
    { jsonrpc: "2.0", method: name, params: { title: "Published" } },
  ]);
  expect(result.isOk() && result.value).toBe(receipt);
});

test("construction requires exactly the catalog's own callable validators", () => {
  for (const [invalid, unmatched] of [
    [{}, name],
    [{ ...validators, extra: validators[name] }, "extra"],
    [Object.create(validators), name],
    [{ [name]: undefined } as unknown as typeof validators, name],
  ] as const) {
    expect(() =>
      createNotifier({ catalog, validators: invalid, send: () => undefined }),
    ).toThrow(unmatched);
  }
});

test.each(["throw", "reject"])(
  "notify returns a send %s as a failure with its original cause without retrying",
  async (kind) => {
    const failure = new Error("Delivery failed");
    let attempts = 0;
    const notify = createNotifier({
      catalog,
      validators,
      send: () => {
        attempts++;
        if (kind === "throw") throw failure;
        return Promise.reject(failure);
      },
    });
    const result = await notify(name, { title: "Published" });
    if (!result.isErr()) throw new Error("Expected a send failure");
    const error = result.error;
    if (error.kind !== "send-failed") throw new Error("Expected send-failed");
    expect(error.cause).toBe(failure);
    expect(attempts).toBe(1);
  },
);
