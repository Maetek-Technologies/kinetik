---
"@maetek/kinetik-core": minor
"@maetek/kinetik-server": minor
---

Add the `COLLECT_INSTALLMENT` effect, which collects a quoted total in parts within one session, for example a 50% deposit and a later balance. Each part is a payment of its own. `planInstallment` returns the amount that will be charged.

- Upgrade every server before you publish a workflow with this effect; older servers refuse it. Let open installment sessions finish before a rollback.
- A workflow with this effect cannot also use holds, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RECALCULATE_FINAL_QUOTE` or `APPLY_CANCELLATION_POLICY` (`INSTALLMENT_MIXED_PAYMENT`).
- `paymentInstallments` and `installmentBalanceMinor` are now reserved context keys. An event payload or initial context with a field of that name is refused.
