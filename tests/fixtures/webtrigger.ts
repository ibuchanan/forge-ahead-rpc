import { ok } from "@forge-ahead/errors";

export const body = (method = "write.one", params: unknown = {}) =>
  JSON.stringify({ jsonrpc: "2.0", id: 7, method, params });
export const request = (overrides: Record<string, unknown> = {}) => ({
  method: "POST",
  headers: {
    "Content-Type": ["application/json"],
    Authorization: ["Basic secret"],
  },
  body: body(),
  ...overrides,
});
export const catalog = {
  openrpc: "1.3.2",
  info: { title: "Example", version: "1.0" },
  methods: [
    {
      name: "write.one",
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
};
// Fresh recorder and options per test: no shared mutable state between tests.
export const fixture = () => {
  const calls: string[] = [];
  const options = {
    catalog,
    reviewedPolicy: {
      "write.one": {
        callPath: ["web"] as const,
        execution: "asApp" as const,
        audit: "standard" as const,
      },
    },
    handlers: {
      "write.one": async (
        _: never,
        context: { principal: { accountId: string } },
      ) => {
        calls.push(context.principal.accountId);
        return ok("saved");
      },
    },
    inputValidators: { "write.one": () => true },
    outputValidators: { "write.one": () => true },
    selection: () => ({ "write.one": "asApp" as const }),
    authorize: () => true,
    installation: (context: { installation?: { id: string } }) =>
      context.installation,
    authenticate: async () => ({
      kind: "authenticated" as const,
      principal: { accountId: "verified" },
    }),
    context: (
      installation: { id: string },
      principal: { accountId: string },
    ) => ({ installation, principal }),
  };
  return { calls, options };
};
export const forgeContext = { installation: { id: "trusted" } };
