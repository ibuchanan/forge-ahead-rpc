import { err, ok } from "@forge-ahead/errors";
import { createWebtrigger } from "forge-ahead-rpc/webtrigger";
import { createHttpRpcClient } from "./client.support.mjs";

export const source = { installation: "source" };
export const destination = { installation: "destination" };
export const endpoint = "https://destination.example.test/rpc";
export const headers = {
  Authorization: "Bearer synthetic-peer",
  "Content-Type": "application/json",
};
export const params = { connection: "incoming-peer", document: "issue/10042" };
export const retained = {
  ...params,
  loopback: false,
  updateSequenceNumber: 12,
  workdown: "# Retained Workdown",
};

export const handle = createWebtrigger({
  catalog: {
    openrpc: "1.3.2",
    info: { title: "Retained Workdown", version: "1.0" },
    methods: [
      {
        name: "document.get",
        paramStructure: "by-name",
        "x-forge-ahead": {
          callPath: ["web"],
          execution: "asApp",
          audit: "standard",
        },
        params: [],
        result: {
          name: "document",
          schema: { type: "object", additionalProperties: false },
        },
      },
    ],
  },
  reviewedPolicy: {
    "document.get": {
      callPath: ["web"],
      execution: "asApp",
      audit: "standard",
    },
  },
  handlers: {
    "document.get": async (
      input: typeof params,
      context: typeof destination,
    ) =>
      context.installation === destination.installation &&
      input.document === params.document &&
      input.connection === params.connection
        ? ok(retained)
        : err("document-unavailable"),
  },
  errorCatalog: {
    "document-unavailable": { title: "Document unavailable", code: -32010 },
  },
  inputValidators: {
    "document.get": (input) => typeof input === "object" && input !== null,
  },
  outputValidators: {
    "document.get": (output) => typeof output === "object" && output !== null,
  },
  selection: () => ({ "document.get": "asApp" }),
  authorize: () => true,
  installation: (context: typeof destination) => context.installation,
  authenticate: async (authorization) =>
    authorization === headers.Authorization
      ? { kind: "authenticated", principal: { accountId: "fixture-peer" } }
      : { kind: "unauthorized" },
  context: (installation) => ({ installation }),
});

export function createClient(
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
  context: typeof source,
) {
  const client = createHttpRpcClient(fetch, endpoint, {
    ...headers,
    "X-Source-Installation": context.installation,
  });
  return { read: () => client.request("document.get", params, undefined) };
}
