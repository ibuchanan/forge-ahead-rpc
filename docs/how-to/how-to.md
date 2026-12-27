# How-to guide

## Handle a failed RPC call

Await the call, then use `isErr()` and narrow the failure by `kind`. For
example, an operator script can report an HTTP status separately from a
Command error:

```ts
const result = await rpc.call("document.get", { document: "issue/10042" });
if (result.isErr()) {
  const failure = result.error;
  if (failure.kind === "http") {
    console.error(`Endpoint returned HTTP ${failure.status}`);
  } else {
    console.error(failure.message);
  }
  process.exitCode = 1;
} else {
  console.log(result.value);
}
```

This works with `createRpcClient` and `createRpcTestHarness`. If you use a
contract-generated `Caller`, regenerate the contract so the type reflects
its Command-specific success value. See the [RPC client reference](../reference/client.md)
for the failure kinds and fields.

## Verify Jira Basic admission on an installed app

Local tests can't establish three deployment facts that
[Jira Basic admission](../reference/webtrigger.md#jira-basic-admission-optional)
depends on. Check them on a Jira app you own before you rely on the route,
and record the results under **Further Notes** in the
[spec](../../specs/webtrigger/development-basic-admission.md#further-notes).

You need a Forge app whose dynamic webtrigger uses `jiraSiteInstallation`,
`jiraBasicAuthenticator()`, and an `environment` gate. Its manifest must
declare `api.atlassian.com` as a backend fetch domain. At least one Command
must declare `jira:administer` or another authority.

1. Add a temporary probe to the webtrigger function, before it calls the
   handler from `createWebtrigger`. Log only these two values, never the
   request or its headers:

   ```ts
   console.log(
     JSON.stringify({
       installContext: context.installContext,
       environmentType: getAppContext().environmentType,
     }),
   );
   ```

2. Deploy and install in the default development environment, then in a
   custom one:

   ```sh
   forge deploy -e development
   forge install --product jira --site example.atlassian.net -e development
   forge environments create -e probe
   forge deploy -e probe
   forge install --product jira --site example.atlassian.net -e probe
   ```

3. Get a webtrigger URL for each installation with
   `forge webtrigger create --functionKey <key> -e <environment>`.
4. Call discovery once per token type you expect developers to use, such as a
   classic API token and a scoped API token. Read the token from the
   environment so it stays out of shell history:

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$WEBTRIGGER_URL" \
     -u "$JIRA_EMAIL:$JIRA_API_TOKEN" \
     -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"rpc.discover","params":{}}'
   ```

5. Read the probe output with `forge logs -e <environment>`, then remove the
   probe and redeploy.

| Fact to confirm                                                   | Pass                                                  | If it fails                                                                                     |
| ----------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Token types authenticate against `api.atlassian.com/ex/jira/{id}` | `200` for each token type                             | `401` means Jira rejected that token type at this base. Record which ones work.                 |
| `installContext` shape in dynamic webtrigger calls                | Logged value is exactly `ari:cloud:jira::site/{uuid}` | Any other shape returns `401` or `503` before Jira is called. Record the observed shape.        |
| `environmentType` in custom development environments              | `DEVELOPMENT` in both `development` and `probe`       | Any other value returns `403`, and listing it in `allow` may not be possible. Record the value. |

Also confirm the gate holds: deploy the same build to `production`, install
it, and check that the same `curl` call returns `403`.
