# Changelog

All notable changes to this project are documented here.

## [unreleased]

### Configuration error migration

- **Breaking:** Narrow `RpcConfigurationError` on `kind` before reading
  `issue` or `drift`. Each payload is required on its corresponding variant.
  If constructing a `contract-drift` error, pass the drift entries as the
  third argument rather than passing `undefined` followed by the entries.

- Invalid generator options and unsupported Ajv standalone output now report
  `config-invalid` rather than `catalog-invalid`. Catalog and schema validation
  failures still report `catalog-invalid` with an `issue`.

### Notifier catalog migration

- **Breaking:** `createNotifier` now requires an `OpenRpcDocument`, the same
  catalog type accepted by the web dispatcher. Pass a typed catalog rather than
  an untyped value.

### Failure classification migration

- **Breaking:** Match library failures on `kind`. Replace `.name` with `.kind`
  in execution and notification failures and in the `remediation` callback's
  pre-handler failure. Direct web `invoke` failures now include `kind` alongside
  `code`, `message`, and optional `data`. Handler-authored `{ name, data }`
  inputs, JavaScript `Error.name`, and JSON-RPC wire errors are unchanged.
- **Breaking:** When `send` throws or rejects, `notify` returns a failure with
  `kind: "send-failed"` and the original `cause`. Check the Result instead of
  catching a rejected `notify` call for delivery failures.

### Contract comparison migration

- **Breaking:** `checkDiscovery` throws `RpcConfigurationError` synchronously
  for an invalid local catalog or selection, before sending a request. With
  valid setup, await the Result and use `result.value.digest` on success;
  use `result.error.kind` to distinguish discovery mismatch from an unchanged
  RPC client failure.
- **Breaking:** `generateContractFiles` returns a synchronous Result in both
  modes. Check `isErr()` for `contract-drift` instead of catching drift from
  check mode. Invalid setup still throws, as does dispatcher construction with
  mismatched reviewed artifacts. The tracer CLI reports drift and exits nonzero.

### RPC client migration

- **Breaking:** RPC client and test harness calls now return
  `ResultAsync<unknown, RpcClientFailure>`. Await the call and check
  `isOk()` or `isErr()` before using `.value` or `.error`; replace catch
  handlers for call failures with checks on `error.kind`. Regenerate the
  contract to update its typed `Caller`. `fetchTransport` still throws
  at construction for a non-HTTPS endpoint.

### Contract extensions: migration and adoption

- **Breaking:** `data.remediation` is reserved and checked on every Command,
  even when it declares no actions. Rename any application-owned use of that
  field. For a hint to survive, declare its action for the Command and send
  only `action` and a valid `message`.
- **Breaking:** Discovery now publishes `x-error-remediation` for exposed
  Commands that declare it. Update strict discovery readers or snapshots to
  accept this method extension. Hidden Commands remain private.
- **Breaking:** Web dispatcher construction rejects supplied Remediation
  action lists that differ from declaration order, even when they contain the
  same actions. Regenerate the contract rather than sorting these lists.
- Regenerate the contract and check it in. The new `remediation.ts` exports
  `remediationActions` and, when declared, `remediationDescriptions`;
  `contract.ts` adds `RemediationAction<M>` when actions are declared.
  Pass the maps to standalone executor or dispatcher callers; web entry
  points read the declarations from the catalog. Set the optional
  `remediation` callback to supply hints for eligible failures before the
  handler runs.
- Use `generateContractFiles` with `validators.components` for named
  aliases in `contract.ts` and `validate<Name>` guards in `validators.js`
  and `validators.d.ts`. Use `validators.schemas` for external draft-07
  JSON schemas, each with a `path` and an `out` for its own `.js` and
  `.d.ts` pair. Check mode detects drift in these artifacts.
- Declare `x-notifications` to generate `Notifications` in `contract.ts`
  and `notificationValidators` in `validators.js` and `validators.d.ts`.
  Pass the catalog, generated `validators`, and an app-owned `send` to
  `createNotifier`. It validates before sending once and never retries.
  Delivery is outbound only; inbound calls still require an `id`.
  Tests can capture deliveries with `createRecordingSend`.

### 🚀 Features

- Export the `RpcClient` type from `forge-ahead-rpc/client`. The test harness
  and discovery check use the same `ResultAsync` type as the transport client.
- [**breaking**] 01 Publish remediation vocabulary in discovery
- 02 Generate remediation action types and map
- [**breaking**] 03 Validate handler remediation hints
- 04 Add remediation hints to pre-handler failures
- _(generator)_ 06 Generate component validators
- _(generator)_ 07 Generate external schema validators
- _(generator)_ 08 Declare and generate notifications
- _(notifier)_ 09 Deliver validated notifications

### 🐛 Bug Fixes

- _(schema)_ [**breaking**] Enforce full runtime profile
- 12 Resume release after failed push

### 🚜 Refactor

- Consolidate shared parsing helpers
- Move reviewed policy parsing into catalog
- 05 Track error catalog names by type
- 04 Share the dispatch frame
- 06 Use Results at transport boundaries
- 07 Tie audit reasons to phases
- 08 Tidy outbound and build-profile edges
- 02 Copy validated schemas with structuredClone
- 03 Parse review metadata once
- 04 Collapse the error catalog into one table
- 05 One error vocabulary in dispatch
- Merge request pipeline into dispatch
- [**breaking**] 07 Reject wrong-mode selections
- 08 Give audit ports one opening point
- 09 Make webtrigger flow straight-line
- 10 Keep measured coverage current
- 11 Simplify generator and client helpers
- _(generator)_ 05 Extract the validator module builder

### 📚 Documentation

- Specify command runtime extensions

### 🧪 Testing

- 01 Pin audit event sequences
- Fix envelope JSON round-trip expectation

## [0.2.0] - 2026-12-25

### 🚀 Features

- _(generator)_ Support numeric bounds and string patterns
- _(generator)_ Support bounded arrays
- _(generator)_ Support oneOf unions
- _(discovery)_ Export the published discovery view
- _(web)_ Invoke web Commands without JSON-RPC framing
- _(audit)_ Export the audit session for direct callers
- _(client)_ Share one RPC client across transports
- _(discovery)_ Check deployed discovery against the catalog
- _(errors)_ Let handler failures carry error data
- _(errors)_ [**breaking**] Report executor failures with data
- _(web)_ [**breaking**] Let authorize wait, optionally for discovery
- _(generator)_ [**breaking**] Own artifact file names and drift check
- _(errors)_ [**breaking**] Type failure names by error catalog
- _(schema)_ Accept title and description annotations
- _(schema)_ Accept examples annotations on schemas
- _(schema)_ Accept and publish param descriptions

### 🐛 Bug Fixes

- _(webtrigger)_ Share one correlation ID per request
- _(web)_ [**breaking**] Fail closed on critical methods without audit
- _(web)_ Apply one rule to unpublished audits
- _(webtrigger)_ Classify authentication once
- _(testing)_ [**breaking**] Reuse the webtrigger transport in the harness
- _(schema)_ [**breaking**] Bound method summaries and descriptions

### 🚜 Refactor

- _(shapes)_ Share plain-object guard and error type
- _(executor)_ Own the routable command table
- _(dispatcher)_ Share one command runner, drop json-rpc-2.0
- _(catalog)_ Parse the catalog once
- _(schema)_ Drive schema rules from one keyword table
- _(errors)_ Type built-in error names
- _(generator)_ Trim the contract generator
- _(schema)_ Trim profile and reviewed-policy checks
- _(testing)_ [**breaking**] Trim the RPC peer fake and test harness
- _(webtrigger)_ Trim web authentication and authorization
- _(errors)_ [**breaking**] Simplify error-name typing
- _(audit)_ Inline one-caller helpers

### 📚 Documentation

- Fix markdown and spelling lint

### 🧪 Testing

- _(suite)_ Label rejection cases and surface skips
- _(webtrigger)_ Isolate state and share Jira helpers
- _(build)_ Always run built-package tests
- _(generator)_ Generate a Workdown-shaped catalog end to end
- _(web)_ Pin that empty handler entries do not route

## [0.1.0] - 2026-12-22

### 🚀 Features

- _(rpc)_ Add OpenRPC tracer dispatcher
- _(contract)_ Add bounded OpenRPC profile generation
- _(rpc)_ Map command outcomes to RPC failures
- _(rpc)_ Add reviewed web exposure and discovery
- _(webtrigger)_ Add fail-closed RPC ingress
- _(auth)_ Add internal-use Jira admin verifier
- _(auth)_ Require verified user execution context
- _(audit)_ Gate critical RPC writes on audit acknowledgement
- _(test)_ Add build-gated development RPC profile
- _(package)_ Add consumer generator and guide
- _(rpc)_ Preserve mapped app errors and deny absent context
- _(rpc)_ Use error catalogs for JSON-RPC failures
- _(openrpc)_ Type bounded catalog and share keywords
- _(rpc)_ Delegate method routing to json-rpc-2.0
- _(discovery)_ Add public error and retry metadata
- _(testing)_ Add inbound webtrigger test harness
- _(testing)_ Expose raw webtrigger requests
- _(testing)_ Script outbound JSON-RPC peers
- _(testing)_ Route RPC peers to local webtriggers
- _(testing)_ Script peer aborts and raw responses

### 🐛 Bug Fixes

- _(rpc)_ Keep generated web policy drift-free
- _(package)_ Declare Node 22 minimum
- _(tooling)_ Order build and coverage verification tasks
- _(generator)_ Preserve **proto** schema properties
- _(build)_ Restore missing dependency declarations
- _(release)_ Stage only files the release changes

### 💼 Other

- _(generator)_ Allowlist bundled dependencies
- _(typecheck)_ Use bun check for typechecking
- _(types)_ Emit declarations with tsdown
- _(prepare)_ Run prepare with npm

### 🚜 Refactor

- _(rpc)_ Remove legacy error mapping
- _(rpc)_ Separate core and web dispatch
- _(webtrigger)_ Move Jira admin verifier to fixture
- _(webtrigger)_ Separate validation and authentication
- _(web)_ Use build-only test profile gate
- _(generator)_ Separate contract generation seams
- _(api)_ Settle package export surface
- _(validation)_ Simplify metadata and credentials
- _(dispatcher)_ Use library error and audit hooks
- _(errors)_ Make catalog code validation cast-free
- _(webtrigger)_ Remove validation passthroughs
- _(example)_ Simplify Jira admin status mapping
- _(dispatch)_ Validate web envelope once
- _(test)_ Split schema instance generators
- _(web)_ Share reviewed policy extraction
- _(webtrigger)_ Tag authentication results

### 📚 Documentation

- _(spec)_ Record JSON-RPC design drafts
- _(rpc)_ Record webtrigger transport boundary
- _(testing)_ Add the Vitest webtrigger spec

### 🎨 Styling

- _(types)_ Format audit and OpenRPC unions

### 🧪 Testing

- _(generator)_ Use scratch for temporary files
- _(audit)_ Verify branch response and outcome contract
- _(validation)_ Add property-based invariant coverage

### ⚙️ Miscellaneous Tasks

- _(scaffold)_ Initial project scaffold
- _(lint)_ Register intentional Fallow entries
- _(package)_ Pin dependencies and clarify readiness
- _(lint)_ Ignore bundled and scripted tools
- _(lint)_ Update Biome schema reference
- _(tooling)_ Configure coverage-backed Fallow checks
- _(fallow)_ Drop redundant dependency ignores
- _(release)_ V0.1.0
