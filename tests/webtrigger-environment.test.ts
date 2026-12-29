import { expect, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import * as fc from "fast-check";
import { RpcConfigurationError } from "../src/index";
import { createWebtrigger, type WebtriggerRequest } from "../src/webtrigger";

const forgeContext = { installContext: "ari:cloud:confluence::site/test" };
const rejected = {
  statusCode: 403,
  headers: { "Content-Type": ["application/json; charset=utf-8"] },
  body: '{"error":"Request rejected"}',
};

function fixture() {
  const calls: string[] = [];
  return {
    calls,
    options: {
      catalog: {
        openrpc: "1.3.2",
        info: { title: "Example", version: "1.0" },
        methods: [
          {
            name: "write",
            paramStructure: "by-name",
            "x-forge-ahead": {
              callPath: ["web"],
              execution: "asApp",
              audit: "standard",
            },
            params: [],
            result: { name: "result", schema: { type: "string" } },
          },
        ],
      },
      reviewedPolicy: {
        write: {
          callPath: ["web"] as const,
          execution: "asApp" as const,
          audit: "standard" as const,
        },
      },
      handlers: {
        write: async (
          _: never,
          context: { installation: string; accountId: string },
        ) => {
          calls.push("handler");
          return ok(`${context.installation} ${context.accountId}`);
        },
      },
      inputValidators: { write: () => true },
      outputValidators: { write: () => true },
      selection: () => ({ write: "asApp" as const }),
      authorize: () => {
        calls.push("authorize");
        return true;
      },
      installation: (context: typeof forgeContext) => {
        calls.push("installation");
        return context.installContext;
      },
      authenticate: async () => {
        calls.push("authenticate");
        return {
          kind: "authenticated" as const,
          principal: { accountId: "verified" },
        };
      },
      context: (installation: string, principal: { accountId: string }) => {
        calls.push("context");
        return { installation, accountId: principal.accountId };
      },
      audit: {
        source: "urn:test:environment",
        identity: (installation: string) => {
          calls.push("identity");
          return { installationId: installation, environment: "STAGING" };
        },
        async publish(event: { data: { reason: string } }) {
          calls.push(event.data.reason);
        },
        onFailure(phase: string) {
          calls.push(`failure:${phase}`);
          throw new Error("reporter unavailable");
        },
        timeoutMs: 1000,
      },
    },
  };
}

test("refused environments reject arbitrary requests before ingress or app callbacks", async () => {
  await fc.assert(
    fc.asyncProperty(fc.anything(), async (request) => {
      const { options, calls } = fixture();
      const handler = createWebtrigger({
        ...options,
        environment: { read: () => "development" },
      });
      const unreadableRequest = new Proxy(
        {},
        {
          get: () => {
            throw new Error("request was read");
          },
        },
      ) as WebtriggerRequest;

      expect(await handler(request as WebtriggerRequest)).toEqual(rejected);
      expect(await handler(request as WebtriggerRequest, forgeContext)).toEqual(
        rejected,
      );
      expect(await handler(unreadableRequest, forgeContext)).toEqual(rejected);
      expect(calls).toEqual([]);
    }),
  );
});

test.each([
  ["empty", []],
  ["production", ["DEVELOPMENT", "PRODUCTION"]],
  ["unknown", ["PREVIEW"]],
  ["duplicate", ["STAGING", "STAGING"]],
  ["non-array", "DEVELOPMENT"],
] as const)(
  "rejects a %s environment allowlist at construction",
  (_label, allow) => {
    const { options } = fixture();
    const construct = () =>
      createWebtrigger({
        ...options,
        environment: {
          allow: allow as unknown as readonly ("DEVELOPMENT" | "STAGING")[],
          read: () => {
            throw new Error("must not read at construction");
          },
        },
      });

    expect(construct).toThrow(RpcConfigurationError);
    expect(construct).toThrow(
      expect.objectContaining({ kind: "config-invalid" }),
    );
  },
);

test.each([
  [
    "throws",
    () => {
      throw new Error("environment unavailable");
    },
  ],
  ["returns a non-string", () => 42 as unknown as string],
] as const)(
  "reports a failure without an audit event when the reader %s",
  async (_label, read) => {
    const { options, calls } = fixture();
    const handler = createWebtrigger({ ...options, environment: { read } });

    expect(await handler({ method: "GET" })).toEqual(rejected);
    expect(calls).toEqual(["failure:authentication"]);
  },
);

test.each([
  ["DEVELOPMENT", undefined, true],
  ["STAGING", undefined, false],
  ["STAGING", ["DEVELOPMENT", "STAGING"], true],
  ["DEVELOPMENT", ["STAGING"], false],
  ["PRODUCTION", ["DEVELOPMENT", "STAGING"], false],
] as const)(
  "reads %s with allowlist %j before admitting a Confluence Command",
  async (current, allow, allowed) => {
    const { options, calls } = fixture();
    const handler = createWebtrigger({
      ...options,
      environment: {
        ...(allow === undefined ? {} : { allow }),
        read: () => {
          calls.push("read");
          return current;
        },
      },
    });

    const response = await handler(
      {
        method: "POST",
        headers: {
          "Content-Type": ["application/json"],
          Authorization: ["test-credential"],
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "write",
          params: {},
        }),
      },
      forgeContext,
    );

    if (!allowed) {
      expect(response).toEqual(rejected);
      expect(calls).toEqual(["read"]);
      return;
    }
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: "ari:cloud:confluence::site/test verified",
    });
    expect(calls).toEqual([
      "read",
      "installation",
      "authenticate",
      "identity",
      "authenticated",
      "context",
      "authorize",
      "allowed",
      "handler",
      "succeeded",
    ]);
  },
);
