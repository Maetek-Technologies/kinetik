---
"@maetek/kinetik-server": minor
---

Rideshare test 6 remediation (`#154`, `#155`):

- **A partial refund sent as text or inside an object no longer refunds everything (`#154`, behaviour change):** an `admin`/`system` payload for `REFUND_PAYMENT` without `refundAmountMinor` is refused with `422 INVALID_TRANSITION_PAYLOAD` if any value is a number, a text that reads as an amount (`"100"`, `"$1.00"`), an object or a list. Send `fullRefund: true` to refund everything anyway, for example when the payload has a numeric `ticketId`. Plain text such as `reason` still refunds in full.
- The refund payload is checked before the session is claimed, so a refusal no longer leaves a transition pending when an earlier effect already ran.
- `fullRefund: true` overrides `params.amountMinor` of the effect.
- `createOidcJwksVerifier` refuses a token from `expiresAt` on, the instant its streams end, instead of up to one second later (`#155`).
