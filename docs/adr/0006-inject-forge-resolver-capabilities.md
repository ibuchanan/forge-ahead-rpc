# 0006: Inject Forge resolver capabilities

- Status: Accepted
- Date: 2026-12-28

## Context

The Forge adapter needs a Resolver and access to the current user's Jira
client. Importing Forge packages into the adapter would leave consumers
responsible for compatible peer versions and require Forge module mocks for
local tests.

## Decision

Accept the app's Resolver and `asUser` binder as structural capabilities in
`forge-ahead-rpc/forge`. The subpath does not import `@forge/api` or
`@forge/resolver` and declares neither as a peer dependency. The app supplies
its own route construction and stays responsible for using the current
invocation's Jira client.

## Consequences

Consumers can use the same adapter in a Forge app and in tests with scripted
I/O. The adapter does not take the binder's caller identity on trust: every
call must return the same active Atlassian account from Jira's `/myself` as
Forge supplied in the backend invocation context. This detects a reader
bound to the wrong account; it is not a substitute for trusting app-owned
capabilities or for Command authorization.

See the [Forge adapter reference](../reference/forge.md).
