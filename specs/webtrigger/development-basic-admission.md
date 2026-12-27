# Development Basic credential admission

<!-- cspell:words webtrigger -->

Status: deferred, not declined, 2026-12-26 (P3). Section 7 of Workdown's
upstream request, kept until it is grilled into a full spec. API names are
illustrative. Follows the
[principles for deferred capabilities](../README.md#principles-for-deferred-capabilities).
Proposed home: the webtrigger adapter.

## Proposal

Reverses the README's position that the Jira admin authenticator is fixture
code only, in a narrowly gated form:

- `environmentGate({ allow, readEnvironment })`: `allow` defaults to
  `["DEVELOPMENT"]` and rejects `"PRODUCTION"` at construction. Outside
  `allow` or when unreadable, return 403 with a fixed body before reading the
  request body.
- `jiraBasicAuthenticator({ fetch?, wrap? })`: Basic credential checked with
  Jira `myself`, active `atlassian` accounts only; never logs, audits, or
  echoes the credential.
- `jiraSiteInstallation(forgeContext)`: derive `{ cloudId, apiBase }` from a
  Jira site `installContext` ARI.

## Open questions

- Should the Basic gate allow `STAGING` at all?
