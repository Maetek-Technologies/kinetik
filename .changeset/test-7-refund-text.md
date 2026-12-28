---
"@maetek/kinetik-core": patch
"@maetek/kinetik-server": patch
---

Refund reasons that start with a currency (`#164`, behaviour change): without `refundAmountMinor` or `fullRefund: true`, an `admin`/`system` refund whose `reason` starts with a currency code in any letter case and a number (`"Usd 100"`, `"usd100"`, `"Usd: 1.00 refund"`), or with a common abbreviation or name (`"Rs 100"`, `"kr. 100"`, `"zł 100"`, `"S/ 100"`, `"Euro 100"`), is refused with `422 INVALID_TRANSITION_PAYLOAD`. Before, it refunded the whole charge. Signs, quotes and marks before the amount no longer hide it (`"−1.00"`, `"~100"`, `"US $100"`). Codes that are also words are read as a currency when written in capitals, or when the amount stands alone or has a symbol, cents or at least three digits, so `"Try 2 failed"` and `"All 3 stops missed"` are still accepted.

Some plain sentences are now refused too, such as `"Rm 204 was not ready"`, `"Euro 2024 trip"`, `"All 120 riders left"` or `"~2 hours late"`. Send `fullRefund: true` with them to refund everything. A very long `reason` no longer slows the check down.
