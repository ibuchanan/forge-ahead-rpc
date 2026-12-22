import { expect, test } from "vitest";
import {
  createClient,
  destination,
  endpoint,
  handle,
  headers,
  params,
  retained,
  source,
} from "./workdown.support.mjs";

const forgeHeaders = {
  Authorization: [headers.Authorization],
  "Content-Type": [headers["Content-Type"]],
};

// Comparison test bodies start below; format both versions with the same formatter.
test("reads retained Workdown at destination ingress", async () => {
  const response = await handle(
    {
      method: "POST",
      headers: forgeHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "document.get",
        params,
      }),
    },
    destination,
  );
  expect(response.statusCode).toBe(200);
  const reply = JSON.parse(response.body);
  expect(reply).toMatchObject({ jsonrpc: "2.0", id: 1 });
  expect(reply.result).toEqual(retained);
});

test("reports an unavailable document from a scripted peer", async () => {
  const client = createClient(async (url, init) => {
    if (url !== endpoint) throw new TypeError("Unmatched endpoint");
    const { id } = JSON.parse(String(init?.body));
    return Response.json({
      jsonrpc: "2.0",
      id,
      error: { code: -32010, message: "Document unavailable" },
    });
  }, source);
  await expect(client.read()).rejects.toMatchObject({
    code: -32010,
    message: "Document unavailable",
  });
});

test("reads retained Workdown over a local installation handoff", async () => {
  const client = createClient(async (url, init) => {
    if (url !== endpoint) throw new TypeError("Unmatched endpoint");
    const request = new Request(url, init);
    const response = await handle(
      {
        method: request.method,
        headers: Object.fromEntries(
          [...request.headers].map(([name, value]) => [name, [value]]),
        ),
        body: await request.text(),
      },
      destination,
    );
    const responseHeaders = new Headers();
    for (const [name, values] of Object.entries(response.headers)) {
      for (const value of values) responseHeaders.append(name, value);
    }
    return new Response(response.body, {
      status: response.statusCode,
      headers: responseHeaders,
    });
  }, source);
  expect(await client.read()).toEqual(retained);
});
