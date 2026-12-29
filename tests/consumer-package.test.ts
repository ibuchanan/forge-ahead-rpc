import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type {
  AuditPhase,
  AuditReason,
  Authority,
  AuthorityDecision,
  AuthorityInput,
  BuiltinErrorName,
  createDispatcher,
  createExecutor,
  DiscoveryMismatch,
  DispatchAudit,
  DispatcherOptions,
  ErrorMember,
  ExecutionFailure,
  ExecutionMode,
  JsonRpcResponse,
  NotificationFailure,
  OpenRpcDocument,
  PreHandlerFailure,
  ReviewedDispatcher,
  ReviewedOptions,
  ReviewedPolicy,
  ReviewedPolicyTable,
  resolveRpcProblem,
} from "forge-ahead-rpc";
import {
  createReviewedDispatcher,
  RpcConfigurationError,
  type RpcContractDriftEntry,
} from "forge-ahead-rpc";
import type {
  RpcClientFailure,
  RpcError,
  RpcTransport,
} from "forge-ahead-rpc/client";
import type { createAction, ForgeActionOptions } from "forge-ahead-rpc/forge";
import {
  generateContract,
  type generateContractFiles,
} from "forge-ahead-rpc/generator";
import type { createRpcPeerFake } from "forge-ahead-rpc/testing";
import type {
  AuthenticationResult,
  WebtriggerOptions,
  WebtriggerRequest,
  WebtriggerResponse,
} from "forge-ahead-rpc/webtrigger";
import type {
  CommonJsAuthenticationResult,
  CommonJsAuthority,
  CommonJsAuthorityDecision,
  CommonJsAuthorityInput,
  CommonJsClientFailure,
  CommonJsCreateAction,
  CommonJsDispatcherOptions,
  CommonJsExecutionMode,
  CommonJsForgeActionOptions,
  CommonJsJsonRpcResponse,
  CommonJsNotificationFailure,
  CommonJsPreHandlerFailure,
  CommonJsResolveRpcProblem,
  CommonJsReviewedPolicy,
  CommonJsReviewedPolicyTable,
  CommonJsRpcConfigurationError,
  CommonJsRpcContractDriftEntry,
  CommonJsWebDispatcher,
} from "./consumer-package.types.cjs";

import type { NamedPublicTypes } from "./fixtures/packed-vitest/client.types.cjs";

void (0 as unknown as NamedPublicTypes);

function configurationErrorPayload(error: unknown) {
  if (!(error instanceof RpcConfigurationError)) throw error;
  const commonJs: CommonJsRpcConfigurationError = error;
  switch (commonJs.kind) {
    case "catalog-invalid": {
      const issue: { where: string; reason: string } = commonJs.issue;
      if (error.kind === "catalog-invalid") return error.issue.where;
      return issue.reason;
    }
    case "contract-drift": {
      const drift: readonly CommonJsRpcContractDriftEntry[] = commonJs.drift;
      if (error.kind === "contract-drift") {
        const entries: readonly RpcContractDriftEntry[] = error.drift;
        return entries;
      }
      return drift;
    }
    default:
      // @ts-expect-error Other kinds have no catalog issue.
      void commonJs.issue;
      // @ts-expect-error Other kinds have no drift entries.
      void commonJs.drift;
  }
  return undefined;
}
void configurationErrorPayload;

const clientFailureMatchesCjs: Same<CommonJsClientFailure, RpcClientFailure> =
  true;
void clientFailureMatchesCjs;

const errorMemberMatchesClient: Same<ErrorMember, RpcError> = true;
void errorMemberMatchesClient;

const notificationFailureMatchesCjs: Same<
  CommonJsNotificationFailure,
  NotificationFailure
> = true;
void notificationFailureMatchesCjs;

type PublicTypes = [
  AuditPhase,
  AuditReason,
  DispatchAudit,
  ExecutionFailure,
  OpenRpcDocument,
  ReviewedOptions<object>,
  WebtriggerOptions<object, object, object, object>,
  WebtriggerRequest,
  WebtriggerResponse,
  RpcClientFailure,
  RpcError,
  RpcTransport,
];
void (0 as unknown as PublicTypes);

type Authenticator = Extract<
  WebtriggerOptions<object, object, object, object>["authenticate"],
  (...args: never) => unknown
>;
const authenticationResultMatchesCallback: [
  Same<AuthenticationResult<object>, Awaited<ReturnType<Authenticator>>>,
  Same<CommonJsAuthenticationResult<object>, AuthenticationResult<object>>,
] = [true, true];
void authenticationResultMatchesCallback;

const authorityTypesMatchOptions: [
  Same<
    ReviewedOptions<object>["authorities"],
    Readonly<Record<string, Authority<object>>> | undefined
  >,
  Same<Parameters<Authority<object>>[0], AuthorityInput<object>>,
  Same<Awaited<ReturnType<Authority<object>>>, AuthorityDecision>,
  Same<AuthorityDecision, boolean>,
  Same<CommonJsAuthority<object>, Authority<object>>,
  Same<CommonJsAuthorityInput<object>, AuthorityInput<object>>,
  Same<CommonJsAuthorityDecision, AuthorityDecision>,
] = [true, true, true, true, true, true, true];
void authorityTypesMatchOptions;

// Named contracts describe the same input and output shapes as the factories.
const dispatcherTypesMatchFactories: [
  Same<
    DispatcherOptions<object>,
    Parameters<typeof createDispatcher<object>>[0]
  >,
  Same<DispatcherOptions<object>, Parameters<typeof createExecutor<object>>[0]>,
  Same<
    JsonRpcResponse,
    Awaited<ReturnType<ReturnType<typeof createDispatcher<object>>>>
  >,
  Same<
    ReviewedDispatcher<object>,
    ReturnType<typeof createReviewedDispatcher<object>>
  >,
  Same<
    ReviewedPolicyTable | undefined,
    ReviewedOptions<object>["reviewedPolicy"]
  >,
  Same<ReviewedPolicy, ReviewedPolicyTable[string]>,
  Same<ExecutionMode, "asApp" | "asUser">,
  Same<ExecutionMode, ReviewedPolicy["execution"]>,
  Same<
    PreHandlerFailure,
    Parameters<NonNullable<DispatcherOptions<object>["remediation"]>>[0]
  >,
  Same<PreHandlerFailure["entry"], "execute" | "dispatch" | "invoke">,
  Same<CommonJsDispatcherOptions<object>, DispatcherOptions<object>>,
  Same<CommonJsExecutionMode, ExecutionMode>,
  Same<CommonJsJsonRpcResponse, JsonRpcResponse>,
  Same<CommonJsPreHandlerFailure, PreHandlerFailure>,
  Same<CommonJsReviewedPolicy, ReviewedPolicy>,
  Same<CommonJsReviewedPolicyTable, ReviewedPolicyTable>,
  Same<CommonJsWebDispatcher<object>, ReviewedDispatcher<object>>,
] = [
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
];
void dispatcherTypesMatchFactories;

const broadAuditEmitter: DispatchAudit = {
  emit: async (_phase: AuditPhase, _reason: AuditReason) => true,
};
void broadAuditEmitter;

// One JSON-RPC error member shape: the peer fake scripts what the client reports,
// and catalog entries narrow it to JSON-only data.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameProblemResolver: Same<
  typeof resolveRpcProblem,
  CommonJsResolveRpcProblem
> = true;
void sameProblemResolver;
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

// Failure names: built-in names are a literal union, and application names
// are exactly the error catalog's keys, inferred by createExecutor.
type FailureKind<
  Catalog extends Record<string, { title: string; code: number }> = Record<
    never,
    never
  >,
> = Extract<
  Awaited<ReturnType<ReturnType<typeof createExecutor<object, Catalog>>>>,
  { error: unknown }
>["error"]["kind"];
type AppCatalog = { "not-configured": { title: string; code: number } };
const typedFailureKinds: [
  ExecutionFailure["kind"] extends string ? true : false,
  string extends ExecutionFailure["kind"] ? false : true,
  Extract<ExecutionFailure["kind"], "forbidden">,
  "not-configured" extends ExecutionFailure<"not-configured">["kind"]
    ? true
    : false,
  "not-configured" extends FailureKind ? false : true,
  "not-configured" extends FailureKind<AppCatalog> ? true : false,
  "unknown" extends FailureKind<AppCatalog> ? false : true,
] = [true, true, "forbidden", true, true, true, true];
void typedFailureKinds;

// One discriminator works across the public error channels.
type ReturnedError<R> = Extract<Awaited<R>, { error: unknown }>["error"];
type PublicFailure =
  | ExecutionFailure
  | NotificationFailure
  | PreHandlerFailure
  | RpcClientFailure
  | DiscoveryMismatch
  | RpcConfigurationError
  | ReturnedError<ReturnType<ReviewedDispatcher<object>["invoke"]>>
  | ReturnedError<ReturnType<typeof generateContractFiles>>;
const failureKind = (failure: PublicFailure): string => failure.kind;
void failureKind;

// Invoke names are inferred from the app catalog while preserving the wire error.
const typedWebInvoke = (options: ReviewedOptions<object>) => {
  const builtin = createReviewedDispatcher({ ...options, errorCatalog: {} });
  const custom = createReviewedDispatcher({
    ...options,
    errorCatalog: { busy: { code: -32010, title: "Busy" } },
  });
  const builtinKind: Same<
    ReturnedError<ReturnType<typeof builtin.invoke>>["kind"],
    BuiltinErrorName
  > = true;
  const customKind: Same<
    ReturnedError<ReturnType<typeof custom.invoke>>["kind"],
    BuiltinErrorName | "busy"
  > = true;
  return [builtinKind, customKind];
};
void typedWebInvoke;

const sameForgeAction: Same<typeof createAction, CommonJsCreateAction> = true;
const sameForgeActionOptions: Same<
  ForgeActionOptions<object, object>,
  CommonJsForgeActionOptions
> = true;
void sameForgeAction;
void sameForgeActionOptions;

const require = createRequire(import.meta.url);

test("consumer bundlers can discard unused package imports", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  expect(manifest.sideEffects).toBe(false);
});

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
      'import { createDispatcher } from "forge-ahead-rpc"; import { createWebtrigger, jiraBasicAuthenticator, jiraSiteInstallation } from "forge-ahead-rpc/webtrigger"; if (![createDispatcher, createWebtrigger, jiraBasicAuthenticator, jiraSiteInstallation].every(value => typeof value === "function")) process.exit(1)',
    ],
    { encoding: "utf8" },
  );
  expect(esm.status).toBe(0);
  const runtime = {
    "forge-ahead-rpc": [
      "RpcConfigurationError",
      "checkDiscovery",
      "createAuditSession",
      "createDispatcher",
      "createExecutor",
      "createNotifier",
      "createTestProfileSelection",
      "createReviewedDispatcher",
      "publishedDocument",
      "resolveRpcProblem",
      "rpcErrorCatalog",
    ],
    "forge-ahead-rpc/webtrigger": [
      "createWebtrigger",
      "jiraBasicAuthenticator",
      "jiraSiteInstallation",
    ],
    "forge-ahead-rpc/forge": [
      "createAction",
      "defineResolvers",
      "jiraSiteInstallation",
    ],
    "forge-ahead-rpc/generator": ["generateContract", "generateContractFiles"],
    "forge-ahead-rpc/client": [
      "createRpcClient",
      "fetchTransport",
      "webtriggerTransport",
    ],
    "forge-ahead-rpc/discovery": ["checkDiscovery"],
    "forge-ahead-rpc/testing": [
      "createRecordingSend",
      "createRpcPeerFake",
      "createRpcTestHarness",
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
        `${load}\nconst result = generateContractFiles({ mode: "check", spec: "examples/tracer/openrpc.json", out: "examples/tracer/generated" }); if (!result.isOk()) throw result.error;`,
      ],
      { encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
}
