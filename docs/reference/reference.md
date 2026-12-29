# API reference

<!-- markdownlint-disable MD013 -->

The reference has one page per package entry point, matching the top-level
files in `src/`. The [OpenRPC profile](openrpc-profile.md) specifies the
catalog that the generator and runtime both read.

| Entry point                  | Source                | Reference                      |
| ---------------------------- | --------------------- | ------------------------------ |
| `forge-ahead-rpc`            | `src/index.ts`        | [core.md](core.md)             |
| `forge-ahead-rpc/webtrigger` | `src/webtrigger.ts`   | [webtrigger.md](webtrigger.md) |
| `forge-ahead-rpc/forge`      | `src/forge.ts`        | [forge.md](forge.md)           |
| `forge-ahead-rpc/generator`  | `src/generator.ts`    | [generator.md](generator.md)   |
| `forge-ahead-rpc/client`     | `src/client-entry.ts` | [client.md](client.md)         |
| `forge-ahead-rpc/discovery`  | `src/discovery.ts`    | [discovery.md](discovery.md)   |
| `forge-ahead-rpc/testing`    | `src/testing.ts`      | [testing.md](testing.md)       |

## Package exports

| Entry point                  | Runtime exports                                                                                                                                                                                                                                | Type exports                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `forge-ahead-rpc`            | `checkDiscovery`, `createAuditSession`, `createDispatcher`, `createExecutor`, `createNotifier`, `createTestProfileSelection`, `createReviewedDispatcher`, `publishedDocument`, `resolveRpcProblem`, `RpcConfigurationError`, `rpcErrorCatalog` | `AuditEvent`, `AuditPhase`, `AuditPort`, `AuditReason`, `DiscoveryDifferences`, `DiscoveryMismatch`, `DispatchAudit`, `DispatcherOptions`, `ExecutionFailure`, `ExecutionMode`, `JsonRpcResponse`, `NotificationFailure`, `OpenRpcDocument`, `PreHandlerFailure`, `ReviewedPolicy`, `ReviewedPolicyTable`, `RpcConfigurationErrorKind`, `RpcContractDriftEntry`, `ReviewedDispatcher`, `ReviewedOptions` |
| `forge-ahead-rpc/webtrigger` | `createWebtrigger`, `jiraBasicAuthenticator`, `jiraSiteInstallation`                                                                                                                                                                           | `AdmissionRequirement`, `AuthenticationResult`, `JiraBasicAuthenticationResult`, `JiraBasicAuthenticatorOptions`, `JiraSiteInstallation`, `UserReader`, `WebtriggerAuthenticator`, `WebtriggerOptions`, `WebtriggerRequest`, `WebtriggerResponse`                                                                                                                                                        |
| `forge-ahead-rpc/generator`  | `generateContract`, `generateContractFiles` (build-time only)                                                                                                                                                                                  | None                                                                                                                                                                                                                                                                                                                                                                                                     |
| `forge-ahead-rpc/client`     | `createRpcClient`, `fetchTransport`, `webtriggerTransport`                                                                                                                                                                                     | `RpcClient`, `RpcClientFailure`, `RpcError`, `RpcTransport`                                                                                                                                                                                                                                                                                                                                              |
| `forge-ahead-rpc/testing`    | `createRecordingSend`, `createRpcPeerFake`, `createRpcTestHarness` (tests only)                                                                                                                                                                | None                                                                                                                                                                                                                                                                                                                                                                                                     |

`forge-ahead-rpc/discovery` exports `checkDiscovery` and the types listed in
its [reference](discovery.md).

Only these entry-point exports are supported; other source modules and generated fixture helpers are internal.
