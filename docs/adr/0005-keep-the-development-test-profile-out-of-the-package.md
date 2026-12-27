# 0005: Keep the development test profile out of the package

<!-- cspell:words webtrigger Workdown -->

- Status: Accepted
- Date: 2026-12-27

## Context

`createTestProfileSelection` can select every reviewed web Command in a
build with the development gate enabled. The packaged build compiles that
gate off. The development profile suite imports `dist-development/` directly
from this checkout. The tracer uses the ordinary package entry and only
exercises the plain dispatcher.

The repository documents Workdown's separate Development loopback and
app-owned admission. Its packed consumer fixtures supply their own Command
selection through the normal webtrigger API. They do not import a development
bundle. We did not verify Workdown's live app imports.

## Decision

Publish only the production build. An installed consumer always gets its
own `productionSelection` callback from `createTestProfileSelection`. Do not
add a development subpath, export condition, or runtime switch. To exercise
the test profile, build it explicitly from a checkout with
`bun run build:development` and use the separate `dist-development/` output.

## Consequences

An ordinary package import cannot opt in and accidentally widen Command
selection in a production artifact. Consumers that want the library's test
profile need a checkout; installed consumers can still supply explicit
selection for their own development routes. Selection is not authentication
or authorization, and this decision does not change either.

See the [development test profile reference][profile] and the
[Workdown development loopback context][loopback].

[profile]: ../reference/core.md#development-test-profile
[loopback]: ../../specs/testing/vitest-webtrigger-helpers.md#problem-statement
