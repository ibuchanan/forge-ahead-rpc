import {
  createRpcPeerFake,
  createRpcTestHarness,
} from "forge-ahead-rpc/testing";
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

const rpc = createRpcTestHarness(handle, destination, {
  headers: { Authorization: [headers.Authorization] },
});

// Comparison test bodies start below; format both versions with the same formatter.
test("reads retained Workdown at destination ingress", async () => {
  expect(await rpc.call("document.get", params)).toMatchObject({
    value: retained,
  });
});

test("reports an unavailable document from a scripted peer", async () => {
  const peer = createRpcPeerFake();
  peer.error(endpoint, { code: -32010, message: "Document unavailable" });
  await expect(createClient(peer.fetch, source).read()).rejects.toMatchObject({
    code: -32010,
    message: "Document unavailable",
  });
});

test("reads retained Workdown over a local installation handoff", async () => {
  const peer = createRpcPeerFake();
  peer.webtrigger(endpoint, handle, destination);
  expect(await createClient(peer.fetch, source).read()).toEqual(retained);
});
