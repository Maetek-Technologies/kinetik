---
"@maetek/kinetik-core": minor
---

Refund amounts written in words (`#160`, behaviour change): `findRefundPayloadProblem` now flags any text that starts with an amount, such as `"100 cents"`, `"1 dollar"`, `"usd 100"`, `"100c"` or `"(1.00)"`. Before, such a refund returned the whole charge. Dates and UUIDs are not flagged. `findRefundPayloadWarnings` also returns `REFUND_PAYLOAD_TEXT_KEY` for each free-text property other than `reason` on a back-office refund transition that does not declare `refundAmountMinor`.
