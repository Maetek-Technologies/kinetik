# `@maetek/kinetik-payment-stripe`

Stripe PaymentIntents adapter implementing `@maetek/kinetik-core`'s `PaymentAdapter` interface:

- Manual-capture pre-authorization holds (`createHold`).
- Forwards optional `paymentCustomerId` to Stripe `paymentIntents.create({ customer })` on manual holds and direct captures.
- Final & adjusted captures with automatic `incrementAuthorization` when final amount exceeds the hold (`capture`).
- Immediate capture for linear retail checkout flows.
- Hold cancellation/release (`releaseHold`).
- Partial and full refunds (`refund`).
- Tenant-scoped payment intent lookup (`getPaymentIntent`).
- 3-D Secure: payments that need authentication return status `requires_action` with a `clientSecret` for `stripe.handleNextAction`.
- Webhooks for the server's `/v1/webhooks/payments` route (`parseWebhook`; requires the `webhookSecret` option).
- Webhook signature verification helper (`verifyWebhookEvent`) for your own routes.

## License

MIT
