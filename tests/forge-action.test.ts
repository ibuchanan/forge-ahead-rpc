import { expect, mock, test } from "bun:test";
import { ok } from "@forge-ahead/errors";
import {
  createAction,
  type ForgeActionOptions,
  type JiraSiteInstallation,
  jiraSiteInstallation,
} from "../src/forge";
import type {
  AuditEvent,
  CommandObservation,
  UserReader,
} from "../src/webtrigger";

const cloudId = "12345678-1234-1234-1234-123456789abc";
const account = { accountId: "caller", accountType: "atlassian", active: true };
const forgeContext = {
  installContext: `ari:cloud:jira::site/${cloudId}`,
  principal: { accountId: account.accountId },
};
const method = "note.preview";

function fixture() {
  const reviewedPolicy = {
    [method]: { execution: "asApp", audit: "standard", callPath: ["action"] },
    "note.read": { execution: "asApp", audit: "standard", callPath: ["web"] },
  } as const;
  const handler = mock(async (_params: unknown) => ok("preview"));
  const other = mock(async () => ok("other"));
  const validate = mock((value: unknown) =>
    Boolean(
      value &&
        typeof value === "object" &&
        Object.keys(value).length === 1 &&
        "text" in value &&
        typeof value.text === "string",
    ),
  );
  const requestJira = mock(async (_path: string) => Response.json(account));
  const context = mock(() => ({}));
  const options = {
    reviewedPolicy,
    catalog: {
      openrpc: "1.3.2",
      info: { title: "Notes", version: "1" },
      methods: Object.entries(reviewedPolicy).map(([name, review]) => ({
        name,
        paramStructure: "by-name" as const,
        params: [{ name: "text", required: true, schema: { type: "string" } }],
        result: { name: "text", schema: { type: "string" } },
        "x-forge-ahead": review,
      })),
    },
    handlers: { [method]: handler, "note.read": other },
    inputValidators: { [method]: validate, "note.read": validate },
    outputValidators: { [method]: () => true, "note.read": () => true },
    selection: () => ({ [method]: "asApp", "note.read": "asApp" }) as const,
    authorize: () => true,
    installation: jiraSiteInstallation,
    context,
    asUser: () => ({ requestJira }),
  } satisfies ForgeActionOptions<object, JiraSiteInstallation>;

  return { options, requestJira, handler, other, validate };
}

test("rejects Commands not reviewed for action before the function is created", () => {
  const { options } = fixture();
  for (const name of ["note.read", "note.unknown", "rpc.discover"])
    expect(() => createAction(name, options)).toThrow(
      expect.objectContaining({ kind: "config-invalid" }),
    );
});

test("rejects missing or invalid action capabilities and reserved error codes", () => {
  const { options } = fixture();
  for (const invalid of [
    { installation: undefined },
    { context: null },
    { asUser: false },
    { wrap: false },
    { present: "invalid" },
    { errorCatalog: { busy: { code: -32002, title: "Busy" } } },
  ]) {
    expect(() =>
      createAction(method, { ...options, ...invalid } as typeof options),
    ).toThrow(expect.objectContaining({ kind: "config-invalid" }));
  }
});

test("presents a successful JSON-RPC response as the Forge return value", async () => {
  const { options } = fixture();
  const present = mock((_response: unknown) => ({ summary: "ready" }));
  const action = createAction(method, { ...options, present });
  expect(await action({ text: "hello" }, forgeContext)).toEqual({
    summary: "ready",
  });
  expect(present.mock.lastCall).toEqual([
    { jsonrpc: "2.0", id: 1, result: "preview" },
  ]);
});

test("preserves retry advice when identity verification is unavailable and presentation fails", async () => {
  const f = fixture();
  f.requestJira.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const present = mock(
    (
      response: Parameters<
        NonNullable<ForgeActionOptions<object, object>["present"]>
      >[0],
    ) => {
      if ("error" in response) response.error.message = "changed";
      throw new Error("presenter failed");
    },
  );
  const action = createAction(method, { ...f.options, present });
  await expect(action({ text: "hello" }, forgeContext)).rejects.toThrow(
    "Identity verification unavailable (-32002). Retry later.",
  );
  expect(present.mock.lastCall?.[0]).toMatchObject({
    error: {
      code: -32002,
      data: { remediation: { action: "retry_later", message: "Retry later." } },
    },
  });
  expect(f.handler).not.toHaveBeenCalled();
});

test("refuses an identity mismatch without retry advice, even for an otherwise valid Command", async () => {
  const f = fixture();
  f.requestJira.mockResolvedValueOnce(
    Response.json({ ...account, accountId: "different" }),
  );
  const present = mock((response: unknown) => response);
  const action = createAction(method, { ...f.options, present });
  expect(await action({ text: "hello" }, forgeContext)).toEqual({
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32001, message: "Not permitted" },
  });
  expect(f.handler).not.toHaveBeenCalled();
});

test("refuses missing trusted installation or principal without reading Jira", async () => {
  const f = fixture();
  const action = createAction(method, f.options);
  for (const context of [
    { principal: forgeContext.principal },
    { installContext: forgeContext.installContext, accountId: "caller" },
  ]) {
    await expect(
      action({ text: "hello", context: forgeContext }, context),
    ).rejects.toThrow(/^Not permitted \(-32001\)$/);
  }
  expect(f.requestJira).not.toHaveBeenCalled();
  expect(f.handler).not.toHaveBeenCalled();
});

test("runs Authorities with the wrapped caller reader and correlates action audit and observation", async () => {
  const f = fixture();
  const review = {
    ...f.options.reviewedPolicy[method],
    authority: ["enabled"],
  };
  const reads: string[] = [];
  const events: AuditEvent[] = [];
  const observations: CommandObservation[] = [];
  const path = "/rest/api/3/issue/NOTE-1";
  const action = createAction(method, {
    ...f.options,
    catalog: {
      ...f.options.catalog,
      methods: f.options.catalog.methods.map((entry) =>
        entry.name === method ? { ...entry, "x-forge-ahead": review } : entry,
      ),
    },
    reviewedPolicy: { ...f.options.reviewedPolicy, [method]: review },
    authorities: {
      enabled: async ({ reader }) => (await reader?.(path))?.status === 200,
    },
    wrap:
      (reader): UserReader =>
      (path, signal) => {
        reads.push(path);
        return reader(path, signal);
      },
    audit: {
      source: "urn:notes",
      identity: (installation) => ({
        installationId: installation.cloudId,
        environment: "development",
      }),
      timeoutMs: 100,
      onFailure: mock(),
      publish: async (event) => {
        events.push(event);
      },
    },
    observe: {
      observers: [
        (event) => {
          observations.push(event);
        },
      ],
    },
  });
  expect(await action({ text: "hello" }, forgeContext)).toBe("preview");
  expect(reads).toEqual(["/rest/api/3/myself", path]);
  expect(events.map((event) => event.data.reason)).toEqual([
    "allowed",
    "succeeded",
  ]);
  expect(observations.map((event) => [event.phase, event.callPath])).toEqual([
    ["started", "action"],
    ["finished", "action"],
  ]);
  expect(observations[1]).toMatchObject({
    outcome: "succeeded",
    correlationId: events[0]?.data.correlationId,
  });
  expect(observations[1]).not.toHaveProperty("httpStatus");
});

test("runs the fixed action from the catalog without passing payload context to the Command", async () => {
  const f = fixture();
  const { reviewedPolicy: _snapshot, ...options } = f.options;
  const action = createAction(method, options);
  const payload = Object.freeze({
    text: "hello",
    context: {
      cloudId: "abcdef00-1234-1234-1234-123456789abc",
      method: "note.read",
    },
  });
  expect(await action(payload, forgeContext)).toBe("preview");
  expect(f.options.context).toHaveBeenCalledWith(
    { cloudId, apiBase: `https://api.atlassian.com/ex/jira/${cloudId}` },
    { accountId: "caller" },
    "action",
  );
  expect(f.validate).toHaveBeenCalledWith({ text: "hello" });
  expect(f.handler.mock.calls[0]?.[0]).toEqual({ text: "hello" });
  expect(f.other).not.toHaveBeenCalled();
  expect(f.requestJira.mock.calls.map(([path]) => path)).toEqual([
    "/rest/api/3/myself",
  ]);
});
