# Notifications

<!-- cspell:words workdown -->

Status: shipped in 0.3.0. Accepted 2026-12-26 alongside [error
remediation](remediation.md) and [validator
extensions](../generator/validator-extensions.md), whose pipeline it reuses.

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

## Shipped behavior

The [OpenRPC profile](../../docs/reference/openrpc-profile.md#outbound-notifications)
specifies the `x-notifications` declaration and its generated artifacts.
[Outbound notifications](../../docs/reference/core.md#notifier)
specifies `createNotifier`, its failures, and `createRecordingSend`.

## Decisions

- Notifications are outbound only. Inbound envelopes without `id` stay
  `invalid-request`.
- Discovery never publishes notifications, and there is no opt-in flag.
- Delivery, retries, deduplication, and at-least-once semantics belong to the
  app; the library neither queues nor retries.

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
