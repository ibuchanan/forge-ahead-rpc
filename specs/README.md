# Specifications

<!-- markdownlint-disable MD013 -->
<!-- cspell:words webtrigger workdown -->

Specs record the problem, decisions, scope, and acceptance tests for a
capability. The [reference](../docs/reference/reference.md) specifies shipped
behavior. Like the reference, specs are organized by package entry point, and
each spec is named for the module it specifies or would add.

| Directory                             | Entry point                                        | Reference                                                  |
| ------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| [`core/`](core)                       | `forge-ahead-rpc`                                  | [core.md](../docs/reference/core.md)                       |
| [`webtrigger/`](webtrigger)           | `forge-ahead-rpc/webtrigger`                       | [webtrigger.md](../docs/reference/webtrigger.md)           |
| [`generator/`](generator)             | `forge-ahead-rpc/generator`                        | [generator.md](../docs/reference/generator.md)             |
| [`testing/`](testing)                 | `forge-ahead-rpc/testing`                          | [testing.md](../docs/reference/testing.md)                 |
| [`openrpc-profile/`](openrpc-profile) | The catalog format read by generator and runtime   | [openrpc-profile.md](../docs/reference/openrpc-profile.md) |
| [`forge/`](forge)                     | `forge-ahead-rpc/forge`                            | [forge.md](../docs/reference/forge.md)                     |
| [`tooling/`](tooling)                 | `@forge-ahead/pack-check`, a separate dev package  | None yet                                                   |

`forge-ahead-rpc/client` and `forge-ahead-rpc/discovery` have no separate
specs. See [ADR 0002](../docs/adr/0002-ship-the-rpc-client-from-its-own-entry-point.md)
and the [discovery reference](../docs/reference/discovery.md).
[JSON-RPC Backbone](json-rpc-backbone.md) is the package-wide spec that the
others build on.

## Index

| Spec                                                                                | Specifies                                             | Status                                                    |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- |
| [JSON-RPC Backbone](json-rpc-backbone.md)                                           | The package                                           | Implemented                                               |
| [Audit events](core/audit.md)                                                       | `src/internal/audit.ts`                               | Implemented                                               |
| [Error remediation](core/remediation.md)                                            | `src/internal/remediation.ts`                         | Shipped in 0.3.0                                          |
| [Notifications](core/notifier.md)                                                   | `src/internal/notifier.ts`                            | Shipped in 0.3.0                                          |
| [Authorities](core/authorities.md)                                                  | Core authorities and user reader                      | Implemented                                               |
| [Command observation](core/observation.md)                                          | `src/internal/observation.ts`                         | Implemented for the web call path                         |
| [Development Basic credential admission](webtrigger/development-basic-admission.md) | Jira Basic admission and environment gate             | Implemented                                               |
| [Non-storable responses](webtrigger/response-headers.md)                            | Reviewed response retention and HTTP translation      | Implemented for the web call path                         |
| [Validator extensions](generator/validator-extensions.md)                           | `src/generator.ts`, `src/internal/external-schema.ts` | Shipped in 0.3.0                                          |
| [OpenRPC runtime validation](generator/openrpc-runtime-validation.md)               | Background for Ajv standalone validators              | Research                                                  |
| [Testing helpers](testing/vitest-webtrigger-helpers.md)                             | `src/testing.ts`, `src/internal/testing-peer.ts`      | Shipped in 0.1.0                                          |
| [Discoverable errors and retry classification](openrpc-profile/error-metadata.md)   | `src/internal/catalog.ts`                             | Shipped in 0.1.0                                          |
| [Call paths](forge/call-paths.md)                                                   | `forge-ahead-rpc/forge` adapters                      | Implemented (P2)                                          |
| [User-mode execution](forge/user-mode-execution.md)                                 | Caller-scoped readers on reviewed call paths          | Implemented (P2)                                          |
| [Packed-package checks](tooling/pack-check.md)                                      | `@forge-ahead/pack-check`                             | Proposed                                                  |

## Principles for deferred capabilities

The deferred specs come from sections 4–9 of Workdown's upstream request;
sections 1–3 became error remediation, validator extensions, and
notifications. These principles apply to all of them:

- **The contract is the review surface.** Exposure, execution mode,
  authorization requirements, and response policy are declared in OpenRPC and
  generated into reviewed policy. The HTTP adapter translates response policy
  into headers. No runtime table can widen what was reviewed.
- **Trust comes only from Forge invocation context.** Caller params, model
  input, and Forge-added payload fields never select the tenant, principal, or
  method. Missing or contradictory context fails closed.
- **Extensions only add.** No hook admits a request, skips validation or
  authorization, or replaces an error code, message, or request ID.
- **Hooks fail safe.** A throwing or invalid hook leaves the response
  unchanged. Observation never changes an outcome.
- **The core stays Forge-free.** Anything importing `@forge/api` or
  `@forge/resolver` lives in a new optional entry point (for example
  `forge-ahead-rpc/forge`) with those as peer dependencies. That would be the
  package's first Forge peer dependency and needs an ADR.
- **No new scopes or egress.**

[Authorities](core/authorities.md) ship first, on the existing web call path.
[Call paths](forge/call-paths.md) must not ship until every path it adds runs
authorities, so no path dispatches without authorization.
[User-mode execution](forge/user-mode-execution.md) builds on the user reader
that authorities define.
[Development Basic credential admission](webtrigger/development-basic-admission.md)
ships after authorities. [Command observation](core/observation.md) ships for
the web call path; each call path adapter adds its own `callPath`.
