import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type {
  DispatchAudit,
  ExecutionFailure,
  OpenRpcDocument,
  WebOptions,
} from "forge-ahead-rpc";
import type {
  WebtriggerOptions,
  WebtriggerRequest,
  WebtriggerResponse,
} from "forge-ahead-rpc/webtrigger";
import type {
  RpcClientFailure,
  RpcError,
  RpcTransport,
} from "forge-ahead-rpc/client";
import { generateContract } from "forge-ahead-rpc/generator";
import type { createRpcPeerFake } from "forge-ahead-rpc/testing";

type PublicTypes = [
  DispatchAudit,
  ExecutionFailure,
  OpenRpcDocument,
  WebOptions<object>,
  WebtriggerOptions<object, object, object, object>,
  WebtriggerRequest,
  WebtriggerResponse,
  RpcClientFailure,
  RpcError,
  RpcTransport,
];
void (0 as unknown as PublicTypes);

// One JSON-RPC error member shape: the peer fake scripts what the client reports,
// and catalog entries narrow it to JSON-only data.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type PeerError = Parameters<ReturnType<typeof createRpcPeerFake>["error"]>[1];
type CatalogError = NonNullable<
  OpenRpcDocument["methods"][number]["errors"]
>[number];
const sharedErrorMember: [
  Same<PeerError, RpcError>,
  CatalogError extends RpcError ? true : false,
  RpcError extends CatalogError ? false : true,
] = [true, true, true];
void sharedErrorMember;

// Failure names: built-in names are a literal union in the public type, and
// application names stay plain strings, so consumers can still assert on them.
type FailureName = ExecutionFailure["name"];
const typedFailureNames: [
  FailureName extends string ? true : false,
  string extends FailureName ? true : false,
  Extract<FailureName, "forbidden">,
  Extract<FailureName, "invalid-params">,
] = [true, true, "forbidden", "invalid-params"];
void typedFailureNames;

const require = createRequire(import.meta.url);

test("consumer build-time entry generates the reviewed contract", () => {
  const spec = JSON.parse(readFileSync("examples/tracer/openrpc.json", "utf8"));
  expect(generateContract(spec, "openrpc.json")["contract.ts"]).toContain(
    '"greeting.hello"',
  );
});

test("Node 22-targeted package resolves ESM and CommonJS entries", async () => {
  const esm = spawnSync(
    "bun",
    [
      "run",
      "-e",
      'import { createDispatcher } from "forge-ahead-rpc"; import * as webtrigger from "forge-ahead-rpc/webtrigger"; if (typeof createDispatcher !== "function" || typeof webtrigger.createWebtrigger !== "function" || "createJiraAdminAuthenticator" in webtrigger) process.exit(1)',
    ],
    { encoding: "utf8" },
  );
  expect(esm.status).toBe(0);
  const runtime = {
    "forge-ahead-rpc": [
      "checkDiscovery",
      "createAuditSession",
      "createDispatcher",
      "createExecutor",
      "createTestProfileSelection",
      "createWebDispatcher",
      "publishedDocument",
      "rpcErrorCatalog",
    ],
    "forge-ahead-rpc/webtrigger": ["createWebtrigger"],
    "forge-ahead-rpc/generator": ["generateContract", "generateContractFiles"],
    "forge-ahead-rpc/client": [
      "createRpcClient",
      "fetchTransport",
      "webtriggerTransport",
    ],
  };
  for (const [entry, names] of Object.entries(runtime)) {
    const imported = await import(entry);
    expect(Object.keys(imported).sort()).toEqual(names.sort());
    expect(Object.keys(require(entry)).sort()).toEqual(names);
  }
  expect(typeof generateContract).toBe("function");
});

for (const format of ["esm", "cjs"] as const) {
  test(`${format} consumers can check generated files from the generator entry`, () => {
    const load =
      format === "esm"
        ? 'import { generateContractFiles } from "forge-ahead-rpc/generator";'
        : 'const { generateContractFiles } = require("forge-ahead-rpc/generator");';
    const result = spawnSync(
      "node",
      [
        ...(format === "esm" ? ["--input-type=module"] : []),
        "-e",
        `${load}\ngenerateContractFiles({ mode: "check", spec: "examples/tracer/openrpc.json", out: "examples/tracer/generated" });`,
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
}
