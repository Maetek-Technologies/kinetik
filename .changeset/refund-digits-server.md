---
"@maetek/kinetik-server": minor
---

- **Refund texts with a digit (`#161`, behaviour change):** an `admin`/`system` refund without `refundAmountMinor` is refused with `422 INVALID_TRANSITION_PAYLOAD` when any text other than `reason` contains a digit, unless it is a date, a UUID or a reference such as `"TKT-48213"`. Send `fullRefund: true` next to notes such as `"see ride 4821"`.
- **Faults in `authorizeSession` (`#162`):** an `HttpError` or `KinetikError` of status 500 or more thrown by the hook no longer reaches the caller with its own code and message. Every caller gets a plain `500 INTERNAL_ERROR`, and `onError` receives the original error.
