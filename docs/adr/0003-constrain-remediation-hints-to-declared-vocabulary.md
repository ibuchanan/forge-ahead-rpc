# 0003: Constrain remediation hints to the declared vocabulary

- Status: Accepted
- Date: 2026-12-26

## Context

Handlers could already return any JSON `data`, and the reference suggested
remediation guidance as one use. A consumer needed hints on pre-handler
failures too, which the library produces before any handler runs.

## Decision

A remediation hint is valid only if its action appears in the method's
`x-error-remediation`. `data.remediation` is reserved for every method: the
library removes an invalid or undeclared hint, even one a handler returned, and
keeps the rest of `data`. Pre-handler hints come from a synchronous app
callback, checked the same way.

## Considered options

- **A general pre-handler data hook** returning any JSON. Rejected: it would be
  a second way, outside review, to put data into errors.
- **A contract mapping from failure to action.** Rejected: wording is
  app-owned and differs by entry (HTTP versus Chat). The callback can still
  default its message to the declared description.
- **Turning an invalid hint into `internal-error`**, as invalid handler `data`
  does. Rejected: a hint is advisory, and hiding the real error code costs
  callers more than a missing hint.

## Consequences

- Breaking for 0.x: a handler that put free-form `remediation` into `data`
  loses it unless the method declares the action.
- The contract and `rpc.discover` become the complete list of hints a caller
  can see.

See [the error remediation specification](../../specs/error-remediation.md).
