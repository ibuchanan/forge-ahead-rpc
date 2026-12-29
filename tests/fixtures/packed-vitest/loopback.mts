import { ok } from "@forge-ahead/errors";
import { createRpcPeerFake } from "forge-ahead-rpc/testing";
import { createWebtrigger } from "forge-ahead-rpc/webtrigger";
import { expect, test } from "vitest";

const destination = createWebtrigger({
  catalog: {
    openrpc: "1.3.2",
    info: { title: "Local destination", version: "1.0" },
    methods: [
      {
        name: "installation.read",
        paramStructure: "by-name",
        "x-forge-ahead": {
          callPath: ["web"],
          execution: "asApp",
          audit: "standard",
        },
        params: [],
        result: { name: "installation", schema: { type: "string" } },
      },
    ],
  },
  reviewedPolicy: {
    "installation.read": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
  },
  handlers: {
    "installation.read": async (_, context: { installation: string }) =>
      ok(context.installation),
  },
  inputValidators: { "installation.read": () => true },
  outputValidators: {
    "installation.read": (value) => typeof value === "string",
  },
  selection: () => ({ "installation.read": "asApp" }),
  authorize: () => true,
  installation: (context: { installation: string }) => context.installation,
  authenticate: async (authorization) =>
    authorization === "Bearer synthetic-peer"
      ? { kind: "authenticated", principal: { accountId: "fixture" } }
      : { kind: "unauthorized" },
  context: (installation) => ({ installation }),
});

test("routes the request to the registered installation, not the wire claim", async () => {
  const endpoint = "https://destination.example.test/rpc";
  const peer = createRpcPeerFake();
  peer.webtrigger(endpoint, destination, { installation: "destination" });
  const response = await peer.fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer synthetic-peer",
      "Content-Type": "application/json",
      "X-Installation": "source",
    },
    body: '{"jsonrpc":"2.0","id":7,"method":"installation.read","params":{}}',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(
    "application/json; charset=utf-8",
  );
  expect(await response.json()).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "destination",
  });
});

test("preserves missing bodies and query parameters for webtrigger ingress", async () => {
  const endpoint = "https://destination.example.test/rpc";
  const withQuery = `${endpoint}?source=wire`;
  const peer = createRpcPeerFake();
  const context = { installation: "destination" };
  peer.webtrigger(endpoint, destination, context);
  peer.webtrigger(withQuery, destination, context);
  const headers = {
    Authorization: "Bearer synthetic-peer",
    "Content-Type": "application/json",
  };
  const missingBody = await peer.fetch(endpoint, { method: "POST", headers });
  expect(missingBody.status).toBe(400);
  const query = await peer.fetch(withQuery, {
    method: "POST",
    headers,
    body: "{",
  });
  expect(query.status).toBe(400);
  expect(await query.json()).toEqual({ error: "Request rejected" });
});
