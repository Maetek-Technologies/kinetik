# `@maetek/kinetik-payment-stripe`

Stripe PaymentIntents adapter implementing `@maetek/kinetik-core`'s `PaymentAdapter` interface:

- Manual-capture pre-authorization holds (`createHold`).
- Final & adjusted captures with automatic `incrementAuthorization` when final amount exceeds the hold (`capture`).
- Immediate capture for linear retail checkout flows.
- Hold cancellation/release (`releaseHold`).
- Partial and full refunds (`refund`).
- Tenant-scoped payment intent lookup (`getPaymentIntent`).
- Webhook signature verification helper (`verifyWebhookEvent`).

## License

MIT
