---
"@maetek/kinetik-core": minor
"@maetek/kinetik-payment-stripe": minor
"@maetek/kinetik-server": minor
---

- **Shortfalls on a new card (`#166`, behaviour change):** when the session's workflow contains `COLLECT_PAYMENT_SHORTFALL` and a payment customer is known, `CREATE_PAYMENT_HOLD` now saves the card to that customer (`CreatePaymentHoldInput.savePaymentMethod`, sent to Stripe as `setup_future_usage: 'off_session'`). Before, Stripe refused the second charge and the shortfall was only recorded. Storing a card needs the cardholder's consent: set `params: { savePaymentMethod: false }` on `CREATE_PAYMENT_HOLD` to switch it off, or `true` to save the card in any workflow.
- **Reused idempotency keys:** Stripe's error for a key that was used with other parameters is now `503 PAYMENT_INDETERMINATE` instead of `402 PAYMENT_FAILED`, because the earlier request may have succeeded. A hold that was interrupted before this upgrade is read back instead of being made a second time.
- **Rate limits (`#167`):** `StripePaymentAdapter` repeats a request that Stripe answered with `429` up to three times (after 0.5, 1 and 2 seconds, `rateLimitRetryDelaysMs`) with the same idempotency key, for at most about 10 seconds. If the limit persists, the outcome stays `PAYMENT_INDETERMINATE`, because the Stripe SDK may have sent the request before without reporting it.
- **Resumed payments:** the payment customer of a hold or charge is journaled before the payment is sent and reused when it is resumed. Before, a customer that was linked or changed in between could lock the session, or lead to a second hold or charge.
- **Upgrade note:** do not run old and new server versions side by side while holds are pending, and let pending transitions finish before you roll back. An old version that resumes a hold started by the new one can make a second hold.
