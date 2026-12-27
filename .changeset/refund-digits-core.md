---
"@maetek/kinetik-core": minor
---

Refund texts with a digit (`#161`, behaviour change): without `refundAmountMinor` or `fullRefund: true`, `findRefundPayloadProblem` now flags every text that contains a digit, such as `"USD $1.00"`, `"Rs 100"` or `"see ride 4821"`, instead of recognising amounts by pattern. Dates, UUIDs and references made of parts (`"TKT-48213"`, `"pm_1Nab"`) are not flagged. In `reason` only an amount at the start counts, so `"duplicate of ride 4821"` stays fine. This also restores `"EUR 1.00 €"`, which 0.10.0 refused and 0.11.0 did not.
