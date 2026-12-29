# Forge adapters

<!-- cspell:words mypermissions actionProvider workdown -->

Import `defineResolvers`, `createAction`, and `jiraSiteInstallation` from
`forge-ahead-rpc/forge` in the backend. The entry point works in ESM and
CommonJS on Node.js 22 and has no Forge dependency or peer dependency.

## Register Commands

`defineResolvers(resolver, options)` registers exactly the Commands whose
reviewed `callPath` includes `resolver`. It takes the same `ReviewedOptions`
as `createWebtrigger`, including the catalog, handlers, validators,
installation selection, and authorization, but not the web-only
`DiscoveryOptions`. A supplied generated `reviewedPolicy`
is checked for drift; it is not required for registration. It does not
register `rpc.discover` or take a separate list of Commands.

```ts
import api, { route } from "@forge/api";
import Resolver from "@forge/resolver";
import { defineResolvers, jiraSiteInstallation } from "forge-ahead-rpc/forge";
import { reviewedOptions } from "./commands";

const resolver = new Resolver();

defineResolvers(resolver, {
  ...reviewedOptions,
  installation: jiraSiteInstallation,
  context: (installation, principal, callPath) => ({
    installation,
    principal,
    callPath,
  }),
  asUser: () => {
    const jira = api.asUser();
    return {
      requestJira(path, init) {
        switch (path) {
          case "/rest/api/3/myself":
            return jira.requestJira(route`/rest/api/3/myself`, init);
          case "/rest/api/3/mypermissions?permissions=ADMINISTER":
            return jira.requestJira(
              route`/rest/api/3/mypermissions?permissions=ADMINISTER`,
              init,
            );
          default:
            throw new Error("Unsupported Jira route");
        }
      },
    };
  },
});

export const handler = resolver.getDefinitions();
```

Add app-owned route mappings for the reads your Commands need. Bind the Jira
client to the current Forge invocation with `api.asUser()`, not by passing an
account ID for impersonation. The optional `wrap(reader)` applies to both
identity verification and subsequent reader calls, including Jira Authority
checks. Only `asUser` handlers receive `context.user.request`.

## Invoke Commands

From UI Kit or Custom UI, call `invoke("note.write", params)` from
`@forge/bridge`. Pass a named params object, or `{}` for a Command with no
params. The method is the registered key. Tenant and account come only from
backend `request.context`: `jiraSiteInstallation` resolves Jira's site from
`installContext`, and `/rest/api/3/myself` verifies the active Atlassian
account against `accountId`. Neither browser context nor payload supplies
identity or installation.

The callback returns `{ result }` or `{ error }`, without the JSON-RPC
protocol version or ID. Dispatch errors preserve the same code, message, and
data as HTTP, including reviewed Remediation. A refused identity returns
`-32001 Not permitted`. If verification is unavailable, the response is
`-32002 Identity verification unavailable` with
`data.remediation: { action: "retry_later", message: "Retry later." }`.
No automatic retry is performed, and resolver adapters reserve that code.

On admitted calls, the optional audit port uses the same correlation ID as
observation. Observation events carry `callPath: "resolver"` with no
`httpStatus`. Critical resolver Commands still require an acknowledged audit
publisher.

See the [Forge resolver reference][resolver] and the
[call paths spec](../../specs/forge/call-paths.md).

[resolver]: https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/

## Bind a Forge action

`createAction(method, options)` binds one Command whose reviewed `callPath`
includes `action`. Export the returned function and reference it from the
manifest's `action` module via a `function` entry. Reference the action from
`automation:actionProvider` to make it available in Automation, or from the
relevant [Rovo manifest module][action] to make it available in Rovo.

```ts
import { createAction, jiraSiteInstallation } from "forge-ahead-rpc/forge";
import { reviewedOptions, bindJiraAsUser } from "./commands";

export const previewNote = createAction("note.preview", {
  ...reviewedOptions,
  installation: jiraSiteInstallation,
  asUser: bindJiraAsUser,
  context: (installation, principal, callPath) => ({
    installation,
    principal,
    callPath,
  }),
});
```

The action takes the same reviewed dispatch and admission options as the
resolver. Its Forge function receives `(payload, context)`; only the second
argument supplies `installContext` and `principal.accountId`. The same Jira
reader verifies the caller. Missing identity is refused, even for an
`asApp` Command. The adapter removes `payload.context` before validation;
other payload members are named params. Observation uses `callPath: "action"`.

By default, the action returns the Command result or throws an `Error` with
the JSON-RPC message and code. An identity outage throws
`Identity verification unavailable (-32002). Retry later.`
An optional `present(response)` receives the full JSON-RPC response on
success or failure and can reshape the return for Rovo. If the presenter
throws or rejects, the default applies. **Returning an error as a normal
value makes Automation treat the step as successful.**

### Workdown migration

Declare `callPath` per Command and restrict `workdown.export` to `["web"]`.
Replace handwritten resolver and Scout action admission with
`defineResolvers` and `createAction`. Use the context factory's `callPath`
argument instead of inferring the path from the principal's shape.

[action]: https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
