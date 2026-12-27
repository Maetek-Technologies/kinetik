---
"@maetek/kinetik-server": minor
---

- **Refund amounts written in words (`#160`, behaviour change):** an `admin`/`system` refund whose payload holds a text that starts with an amount (`"100 cents"`, `"(1.00)"`) and no `refundAmountMinor` is refused with `422 INVALID_TRANSITION_PAYLOAD` instead of refunding the whole charge. A note such as `"2 riders complained"` now needs `fullRefund: true` or `refundAmountMinor` next to it.
- **Reasons from `authorizeSession` (`#143`, behaviour change):** a 4xx `HttpError` or a `KinetikError` thrown by the hook is returned to `admin` and `system` callers. Customers, operators and auditors now get `404 SESSION_NOT_FOUND` for it; before, they saw the thrown error. Lists skip the session instead of failing. Other errors still answer `500`.
