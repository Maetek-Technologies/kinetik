---
"@maetek/kinetik-react": patch
---

`useCheckoutSession().latestTelemetry` is cleared when the session's operator is replaced or unassigned (`#169`). Before, a customer kept seeing the first driver's position, next to the new driver's name, until the new driver reported one. The hook learns of the change from the transition event, a snapshot, a reload, or the answer of `dispatchEvent()` / `confirmPayment()`, and ignores positions of the previous operator that arrive late.
