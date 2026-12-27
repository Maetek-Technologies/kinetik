---
"@maetek/kinetik-core": minor
---

Rideshare test 6 remediation (`#154`, `#159`):

- **Refund payload rule widened (`#154`, behaviour change):** a transition that runs `REFUND_PAYMENT` must declare `refundAmountMinor` in its `payloadSchema`, or only `string`/`boolean` properties. Objects, lists and untyped properties now fail with `REFUND_PAYLOAD_AMOUNT_KEY` on publish, as numbers already did. Stored versions keep working.
- New payload flag `fullRefund: true` (`FULL_REFUND_PAYLOAD_KEY`), accepted by every refund transition even when the pinned `payloadSchema` does not list it.
- New `findRefundPayloadProblem(payload)` and `findRefundPayloadWarnings(workflow)`.
- The `REFUND_PAYLOAD_AMOUNT_KEY` message, also shown by `auditStoredDefinitions`, no longer says that the field would issue a full refund: the server refuses it (`#159`).
