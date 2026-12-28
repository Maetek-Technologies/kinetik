---
"@maetek/kinetik-payment-stripe": minor
"@maetek/kinetik-server": minor
"@maetek/kinetik-core": patch
---

- **Rate limits (`#167`):** an event no longer locks its session when Stripe keeps answering `429`. `StripePaymentAdapter` now watches every request the Stripe SDK really sends. When all of them were refused and the event did nothing else, it answers the new `503 PAYMENT_RATE_LIMITED` and is forgotten, so any event may follow. The sweeper does not finish a forgotten event: the app has to send it again. The outcome is still `503 PAYMENT_INDETERMINATE`, to be repeated or finished by the sweeper, when an earlier request may have gone through, when the event has already moved money, and for payments made while a session is created or by a `CUSTOM` effect. Update both packages: with only one of them updated, everything stays as before.
- **Crash after a payment (`#170`):** when an event has other effects before a refund, a hold release, a cancellation fee or a `CUSTOM` effect, the server now records its position before running that effect. Before, a resume after a crash started again from the earlier effects. If one of them failed, or the provider refused the API key, the event was forgotten and the next attempt could pay a refund twice. This costs one more session write for such events.
