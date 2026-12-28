# Non-storable responses

<!-- cspell:words webtrigger -->

Status: implemented for the web call path.

## Problem

A Command can return a secret that the caller receives only once. The app
should not have to wrap `createWebtrigger` and reparse the request to tell
HTTP clients and intermediaries not to store that response.

## Reviewed declaration

A web-reviewed Command may declare `"response": { "store": false }` inside
`x-forge-ahead`. The declaration concerns retaining the **response**, not
redaction, audit, or the app's own persistence. An omitted declaration leaves
behavior unchanged; it does not explicitly authorize caching. The declaration
accepts no other members or values. It is included in generated web policy
and checked for drift, never published in `rpc.discover`.

## HTTP behavior

Once bounded HTTP ingress inspection reads a top-level method name, the
adapter uses the reviewed declaration to add `Cache-Control: no-store` to
every response for that Command, including authentication and validation
failures. The name read at ingress affects only response headers; it does
not change dispatch, authentication, authorization, status, or body. Gates
that already stop before inspecting the body still do so. No header is
added if the body cannot be parsed or the method has no declaration. No runtime
header override or arbitrary header map is provided.

JSON-RPC batches are not supported. If added, one member with the
declaration must make the whole HTTP response non-storable.

## Other surfaces

In-process `invoke()` does not return HTTP metadata and cannot identify the
calling surface. UI Kit may use it normally. App review must reject wiring a
non-storable Command to a Rovo or Automation action, including via direct
`invoke()` calls: those surfaces retain or forward outputs, and the library
cannot enforce non-storage there. When reviewed action bindings exist, their
validator must reject the combination. No manifest inspection or surface
parameter is added here.
