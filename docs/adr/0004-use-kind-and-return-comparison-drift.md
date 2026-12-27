# 0004: Use kind for failures and return comparison drift

- Status: Accepted
- Date: 2026-12-27

## Context

Consumers match server failures on `name`, but client, discovery, and
configuration failures on `kind`. A standalone discovery check returns drift
as a Result, while a standalone generator check throws it. The discovery
check also returns invalid local configuration where other interfaces throw.

## Decision

Match library-produced failures on `kind`, including notifications and
pre-handler failures passed to Remediation. Keep JavaScript `Error.name`,
JSON-RPC wire errors, and handler-authored failure inputs unchanged. Normalize
handler inputs to `kind` before returning an execution Result.

Invalid local configuration throws synchronously, including invalid catalogs
and selections passed to `checkDiscovery`. A valid standalone comparison
returns drift as an `Err`, for both `checkDiscovery` and
`generateContractFiles` in check mode. A dispatcher still throws on drift at
construction: reviewed artifacts that do not match are invalid setup for a
running dispatcher. The generator CLI reports drift and exits nonzero.

## Consequences

Callers can match all library failures with one field and handle expected
comparison findings without catching exceptions. This breaks callers that
read `.name` on server failures, catch drift from the generator check, or
expect invalid discovery configuration in a Result.
