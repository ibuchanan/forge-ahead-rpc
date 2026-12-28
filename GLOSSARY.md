# forge-ahead-rpc

JSON-RPC dispatch, contract generation, and webtrigger transport for Atlassian
Forge apps. One application-owned OpenRPC document is the reviewed contract.

## Language

**Command**:
A contract method that an application handler implements.
_Avoid_: endpoint, action, operation

**Call path**:
The kind of Forge invocation through which a caller reaches a Command: `web`,
`resolver`, or `action`.
_Avoid_: binding, transport, surface, entry point, channel

**Authority**:
A named, contract-declared check over trusted context that a Command requires
before its handler runs.
_Avoid_: role, permission (for the check itself), guard

**User reader**:
A caller-scoped way to read product data using verified credentials, available
to Authorities and to Commands that execute as the caller.
_Avoid_: user impersonation, principal

### Remediation

**Remediation**:
The set of remediation actions a Command declares as the next steps a caller
may take after an error.
_Avoid_: recovery, error guidance

**Remediation action**:
One stable, declared name for a next step, such as `correct_input`.
_Avoid_: remediation code, hint type

**Remediation hint**:
The single remediation action, with a human-readable message, that one error
response carries.
_Avoid_: remediation (for the instance), suggestion, tip

**Pre-handler failure**:
An `invalid-params` or `forbidden` error the library returns for a selected
Command before its handler runs.
_Avoid_: library failure, admission error
