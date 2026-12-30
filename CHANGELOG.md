# Changelog

All notable changes to this project are documented here.

## [0.6.1] - 2026-12-30

### 📚 Documentation

- _(spec)_ Propose a shared packed-package checker

### ⚙️ Miscellaneous Tasks

- _(dagger)_ Release through Cattle Drive

## [0.6.0] - 2026-12-29

### 🚀 Features

- _(rpc)_ [**breaking**] 02 Declare and enforce reviewed call paths
- _(forge)_ 04 Add the reviewed resolver call path
- _(forge)_ 05 Add the reviewed action call path
- _(rpc)_ Simplify reviewed dispatch configuration
- _(rpc)_ [**breaking**] Remove the web call path alias

### 🐛 Bug Fixes

- _(generator)_ 03 Reject invalid action Command declarations
- _(webtrigger)_ 02 Finish observation on serialization failure
- _(webtrigger)_ Refuse backslash paths in the Basic reader

### 🚜 Refactor

- _(webtrigger)_ 01 Share post-admission pipeline
- _(rpc)_ 01 Make Command observation states explicit
- _(rpc)_ Inline single-use helpers
- _(forge)_ Strip action context by destructuring
- _(rpc)_ Use one cache for resolved error catalogs
- _(rpc)_ Scope call flow by reviewed call path
- _(rpc)_ Name internal dispatch contracts
- _(rpc)_ [**breaking**] Name the reviewed layer and scope it by path
- _(rpc)_ Share the Jira myself read
- _(rpc)_ Keep call paths out of the core pipeline

### 📚 Documentation

- _(spec)_ Specify Forge call paths
- _(spec)_ 005 Distinguish identity outages from denials

### 🎨 Styling

- _(rpc)_ Reorder error catalog imports

### 🧪 Testing

- _(webtrigger)_ 03 Pin discovery selection failures
- _(audit)_ 04 Verify late acknowledgement stays blocked
- _(client)_ 05 Verify out-of-order RPC calls
- _(testing)_ 06 Pin RPC peer script and abort behavior
- _(generator)_ 07 Verify recovery after partial writes

### ⚙️ Miscellaneous Tasks

- _(tooling)_ Refresh development dependencies

## [0.5.0] - 2026-12-28

### 🚀 Features

- _(rpc)_ Let installations strengthen criticality
- _(webtrigger)_ Observe web calls
- _(webtrigger)_ [**breaking**] 20 Give asUser handlers the caller reader
- _(webtrigger)_ 21 Support non-storable Command responses

### 🚜 Refactor

- _(webtrigger)_ Simplify validation checks

### 📚 Documentation

- _(webtrigger)_ Add Basic admission install checks

### ⚙️ Miscellaneous Tasks

- _(release)_ V0.5.0

## [0.4.0] - 2026-12-27

### 🚀 Features

- _(rpc)_ 01 Enforce contract-declared app authorities
- _(webtrigger)_ 02 Gate admission by environment
- _(webtrigger)_ 03 Resolve trusted Jira site installations
- _(webtrigger)_ 04 Hand off caller-scoped user readers
- _(rpc)_ 05 Ship the Jira administer authority
- _(webtrigger)_ 06 Verify Jira Basic credentials
- _(webtrigger)_ 07 Require authorities for Basic admission
- _(webtrigger)_ 08 Export Jira Basic admission
- _(rpc)_ 06 Export named Authority types
- _(types)_ 15 Export names for public RPC signatures
- _(discovery)_ 17 Ship a standalone discovery entry
- _(webtrigger)_ [**breaking**] Carry authenticator requirements

### 🐛 Bug Fixes

- _(webtrigger)_ 02 Audit failed installation selection
- _(authority)_ Classify authority drift as contract drift
- _(jira)_ Reject inherited installation context

### 🚜 Refactor

- _(webtrigger)_ 03 Bundle per-call trusted inputs
- _(webtrigger)_ 04 Share authentication result types
- _(webtrigger)_ 05 Consolidate authority checks
- _(webtrigger)_ 07 Extract the environment gate
- _(webtrigger)_ 08 Let authenticators declare requirements
- _(webtrigger)_ 09 Make admission stages explicit
- _(rpc)_ 10 Consolidate Command admission
- _(config)_ Centralize configuration error construction
- _(generator)_ 12 Share schema profile checks
- _(catalog)_ 13 Simplify parsing and publishing
- _(generator)_ 14 Split planning, writing and checking
- _(errors)_ 16 Defer built-in catalog construction
- _(errors)_ Extract the shared failure constructor
- _(schema)_ Define rules per schema profile
- _(generator)_ Simplify Ajv helper detection
- _(dispatch)_ Separate admission from execution

### 📚 Documentation

- Organize RPC reference and specs by entry point
- Specify authorities and development Basic admission
- _(spec)_ Record the authority drift question
- _(profile)_ 18 Clarify production-only package selection

### 🧪 Testing

- _(webtrigger)_ 01 Split development Basic admission tests
- _(generator)_ 12 Pin external schema profile behavior

### ⚙️ Miscellaneous Tasks

- _(tooling)_ 19 Run lint tasks in parallel with Bun
- _(release)_ V0.4.0

## [0.3.0] - 2026-12-27

### 🚀 Features

- [**breaking**] 01 Publish remediation vocabulary in discovery
- 02 Generate remediation action types and map
- [**breaking**] 03 Validate handler remediation hints
- 04 Add remediation hints to pre-handler failures
- _(generator)_ 06 Generate component validators
- _(generator)_ 07 Generate external schema validators
- _(generator)_ 08 Declare and generate notifications
- _(notifier)_ 09 Deliver validated notifications
- _(types)_ 07 Export named consumer contracts
- _(errors)_ 09 Resolve RPC failures to Problem Details
- _(errors)_ 10 Accept catalog problems from handlers
- _(client)_ [**breaking**] 11 Return typed Results from RPC calls
- _(discovery)_ [**breaking**] 12 Return typed discovery Results
- _(notifier)_ [**breaking**] 13 Return send failures in Results
- _(errors)_ 14 Export typed RPC configuration errors
- _(generator)_ 15 Report artifact drift as structured data

### 🐛 Bug Fixes

- _(schema)_ [**breaking**] Enforce full runtime profile
- 12 Resume release after failed push
- _(remediation)_ [**breaking**] 03 Centralize error hint rules
- _(discovery)_ [**breaking**] 12 Return configuration failures as Results
- _(generator)_ 01 Preserve every Command key
- _(catalog)_ [**breaking**] 04 Unify reviewed artifact drift checks
- _(catalog)_ 05 Own parsed discovery metadata
- _(config)_ [**breaking**] 10 Narrow RPC configuration errors by kind
- _(rpc)_ [**breaking**] 11 Unify public failure handling
- _(generator)_ [**breaking**] 12 Build contract artifacts separately
- _(generator)_ 14 Guard Ajv standalone export rewriting
- _(rpc)_ [**breaking**] 15 Align domain names and RPC boundaries
- _(client)_ 01 Share RPC client declarations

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
- _(catalog)_ 02 Parse Command remediation once
- _(web)_ 04 Share the reviewed catalog view
- _(dispatch)_ 05 Share the Command admission pipeline
- _(schema)_ 06 Share schema profile and reference walking
- _(package)_ 08 Enforce public entry boundaries
- 02 Share RPC guards and failure construction
- _(catalog)_ 03 Own reviewed policy and remediation
- _(web)_ 06 Resolve routable Commands before admission
- _(dispatch)_ 07 Compose admission stages
- _(webtrigger)_ 08 Separate audit session failures
- _(errors)_ 09 Reuse resolved RPC error definitions
- _(schema)_ 13 Decompose the schema profile

### 📚 Documentation

- Specify command runtime extensions
- _(release)_ 10 Record contract extension migration

### 🎨 Styling

- Organize imports and exports

### 🧪 Testing

- 01 Pin audit event sequences
- Fix envelope JSON round-trip expectation
- 01 Pin remediation and audit criticality

### ⚙️ Miscellaneous Tasks

- _(release)_ V0.3.0

### ◀️ Revert

- _(release)_ 10 Restore the changelog template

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

### ⚙️ Miscellaneous Tasks

- _(release)_ V0.2.0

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
