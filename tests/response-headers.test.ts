import { expect, test } from "bun:test";
import { generateContract } from "../src/generator";
import { createWebtrigger } from "../src/webtrigger";
import { body, fixture, forgeContext, request } from "./fixtures/webtrigger";

function nonStorable() {
  const { options } = fixture();
  const response = { store: false } as const;
  return {
    ...options,
    catalog: {
      ...options.catalog,
      methods: options.catalog.methods.map((method) => ({
        ...method,
        "x-forge-ahead": { ...method["x-forge-ahead"], response },
      })),
    },
    reviewedPolicy: {
      "write.one": { ...options.reviewedPolicy["write.one"], response },
    },
  };
}

test("a reviewed non-storable Command returns no-store over HTTP", async () => {
  const response = await createWebtrigger(nonStorable())(
    request(),
    forgeContext,
  );
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body)).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: "saved",
  });
  expect(response.headers).toEqual({
    "Content-Type": ["application/json; charset=utf-8"],
    "Cache-Control": ["no-store"],
  });
});

test("non-storage does not depend on authentication or validation succeeding", async () => {
  const options = nonStorable();
  const handle = createWebtrigger({
    ...options,
    inputValidators: { "write.one": () => false },
  });
  const denied = await handle(
    request({ headers: { "Content-Type": ["application/json"] } }),
    forgeContext,
  );
  expect(denied.statusCode).toBe(401);
  expect(denied.headers["Cache-Control"]).toEqual(["no-store"]);
  const invalid = await handle(request(), forgeContext);
  expect(invalid.statusCode).toBe(200);
  expect(JSON.parse(invalid.body).error.code).toBe(-32602);
  expect(invalid.headers["Cache-Control"]).toEqual(["no-store"]);
  const rejected = await handle(
    request({ body: body("write.one", { token: "example" }) }),
    forgeContext,
  );
  expect(rejected.statusCode).toBe(400);
  expect(rejected.headers["Cache-Control"]).toEqual(["no-store"]);
});

test("early rejections, unknown Commands and discovery do not get the header", async () => {
  const handle = createWebtrigger(nonStorable());
  const discovery = await handle(
    request({ body: body("rpc.discover") }),
    forgeContext,
  );
  expect(discovery.headers).not.toHaveProperty("Cache-Control");
  const [method] = JSON.parse(discovery.body).result.methods;
  expect(method.name).toBe("write.one");
  expect(method).not.toHaveProperty("response");
  expect(method).not.toHaveProperty("x-forge-ahead");

  const noContext = await handle(request());
  expect(noContext.statusCode).toBe(503);
  expect(noContext.headers).not.toHaveProperty("Cache-Control");
  for (const payload of [
    "{",
    body("write.unknown"),
    `[${body()}]`,
    body("write.one", { value: "x".repeat(65_536) }),
  ]) {
    const response = await handle(request({ body: payload }), forgeContext);
    expect(response.headers).not.toHaveProperty("Cache-Control");
  }
});

test("generation includes the declaration in reviewed policy", () => {
  const generated = generateContract(nonStorable().catalog, "example.json");
  expect(generated["reviewed-policy.ts"]).toContain(
    '"response": {\n      "store": false',
  );
});

test("generation rejects unsupported response policy declarations", () => {
  const { catalog } = nonStorable();
  for (const metadata of [
    { response: { store: true } },
    { response: {} },
    { response: { store: false, headers: {} } },
    { response: null },
    { callPath: undefined },
  ]) {
    expect(() =>
      generateContract(
        {
          ...catalog,
          methods: catalog.methods.map((method) => ({
            ...method,
            // A JSON round trip drops `callPath: undefined`, leaving no path.
            "x-forge-ahead": JSON.parse(
              JSON.stringify({ ...method["x-forge-ahead"], ...metadata }),
            ),
          })),
        },
        "example.json",
      ),
    ).toThrow("x-forge-ahead.response");
  }
});

test("generated reviewed policy cannot remove the declaration", () => {
  const { options } = fixture();
  expect(() =>
    createWebtrigger({
      ...nonStorable(),
      reviewedPolicy: options.reviewedPolicy,
    }),
  ).toThrow("reviewed policy drift");
});
