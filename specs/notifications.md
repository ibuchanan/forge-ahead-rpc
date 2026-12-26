# Notifications

<!-- cspell:words workdown -->

Status: accepted library work, 2026-12-26. Ships in one minor release with
[error remediation](error-remediation.md) and
[validator extensions](validator-extensions.md), whose pipeline it reuses.

## Problem

An app can declare outbound JSON-RPC notifications in its contract, but the
library ignores them. The catalog parser skips an unknown top-level
`x-notifications`, and nothing validates, types, or builds a notification.
Inbound notifications (envelopes without `id`) are deliberately rejected as
`invalid-request`, and that stays.

Workdown's one notification, `publication.published`, has a payload schema in
the contract. The app wraps it in a hand-written envelope schema to generate a
validator, and builds `{ jsonrpc: "2.0", method, params }` by hand before
delivering it through an Automation webhook.

## Contract

Accept an optional top-level array:

```json
"x-notifications": [
  {
    "name": "publication.published",
    "summary": "A document was published.",
    "payload": { "$ref": "#/components/schemas/PublicationPublished" }
  }
]
```

- `name` follows the method-name rules, is unique, does not collide with a
  method name, and does not start with `rpc.`.
- `summary` and `description` are optional strings.
- `payload` is a schema in the bounded profile and may `$ref` components. It
  describes by-name params, so it must be an object schema.
- Any other member or a malformed entry fails generation and catalog
  construction, naming the notification and field.
- Notifications are never published by discovery, and there is no opt-in flag.

## Generation

- `contract.ts` gains `export interface Notifications`, mapping each name to
  its payload type.
- `validators.js` (with `validators.d.ts`) gains `notificationValidators`, a
  map from each name to a validator for the whole envelope:
  `{ jsonrpc: "2.0", method: <name>, params: <payload> }` with no `id` and no
  other members. It uses the [validator extensions](validator-extensions.md)
  pipeline.
- Catalogs without notifications produce byte-identical artifacts.

## Runtime

Export an outbound-only notifier from the core entry point:

```ts
const notify = createNotifier({ catalog, validators: notificationValidators, send });
const result = await notify("publication.published", params);
```

- `notify` builds the envelope, validates it, and only then calls the app's
  `send(envelope)` once. It returns `ok` with whatever `send` resolved to.
- An unknown name returns a `method-not-found` failure, and invalid params
  return `invalid-params`, using the library's named-failure shape. Neither
  calls `send`.
- A throw or rejection from `send` returns a `send-failed` result with the
  original value as its `cause`. The root entry point exports the
  `NotificationFailure` type. Delivery, retries, deduplication, and
  at-least-once semantics belong to the app; the library neither queues nor
  retries.
- `createNotifier` checks at construction that `validators` covers exactly the
  catalog's notifications.
- Inbound dispatch keeps rejecting notifications.

## Testing support

`forge-ahead-rpc/testing` adds a recording `send` that captures validated
envelopes in order.

## Acceptance tests

1. Valid params produce exactly one `send` call with an envelope that has no
   `id`. The recording `send` captures it.
2. Invalid params, unknown names, and extra envelope members never reach
   `send` and return the documented failures.
3. A throwing or rejecting `send` returns `send-failed` with the original cause.
4. Generation and catalog construction reject a duplicate name, a name that
   collides with a method, an `rpc.` prefix, a non-object payload, an
   unresolvable `$ref`, and an unknown member. Check mode reports drift.
5. Discovery output is unchanged for a catalog that declares notifications.
6. Inbound envelopes without `id` are still `invalid-request`.
7. Exercise the built ESM and CommonJS entry points.

## Consumer adoption

`notifyPublication` calls `notify("publication.published", …)` with a `send`
that posts to the Automation webhook, and stops building the envelope. The
generator stops wrapping the payload by hand.
