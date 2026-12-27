# Site Admin authorization

<!-- cspell:words mypermissions -->

Status: deferred, not declined, 2026-12-26 (P2, with [call
paths](../forge/call-paths.md)). Section 6 of Workdown's upstream request, kept
until it is grilled into a full spec. API names are illustrative. Follows the
[principles for deferred
capabilities](../README.md#principles-for-deferred-capabilities). Proposed home:
dispatch in the core runtime, after method selection. The shipped
`jira:site-admin` authority reads through the identity-bound reader from
[user-mode execution](../forge/user-mode-execution.md).

## Correction to the original request

`forbidden` with audit reason `unavailable` already exists for a throwing
`authorize` or `canActAsUser`.

## Proposal

- Declare `x-forge-ahead.authority: ["jira:site-admin"]`, carried in generated
  policy.
- The shipped `jira:site-admin` authority checks `mypermissions` `ADMINISTER`
  through the identity-bound reader, only for declaring methods.
- Authorities run in dispatch after method selection and before input
  validation, on every call path.
- Denial is `forbidden`/`denied`; an unavailable read is
  `forbidden`/`unavailable` and emits an observation event.
- App authorities: `authorities: { name: (context) => boolean | undefined }`
  for installation-dependent checks. Param-dependent checks stay in handlers.
- Release with [call paths](../forge/call-paths.md) and
  [user-mode execution](../forge/user-mode-execution.md) so no path
  dispatches without authorization.
