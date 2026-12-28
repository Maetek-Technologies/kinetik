# `@maetek/kinetik-payment-stripe`

Stripe PaymentIntents adapter implementing `@maetek/kinetik-core`'s `PaymentAdapter` interface:

- Manual-capture pre-authorization holds (`createHold`). Both `autoIncrementAuthorization` and `allowOvercapture` default to `false` (opt-in only for IC+ eligible accounts); ineligible accounts surface HTTP `502 PAYMENT_CONFIGURATION_ERROR` rather than `402 PAYMENT_FAILED`.
- `ensureCustomer` support plus forwarding optional `paymentCustomerId` to Stripe `paymentIntents.create({ customer })` on manual holds and direct captures.
- Final & adjusted captures (`capture`): checks `latest_charge.payment_method_details.card.incremental_authorization.status` before calling `incrementAuthorization` (when opted in), falls back to Stripe overcapture when eligible (`:overcapture`), and handles amounts exceeding the hold according to `onExceededHold`:
  - `'capture_authorized'` (default): captures the authorized hold (`:capture_held`) and records `shortfallMinor` (pair with `COLLECT_PAYMENT_SHORTFALL` on standard accounts; the hold then saves the card with `setup_future_usage: 'off_session'`, which needs the cardholder's consent, see `savePaymentMethod`).
  - `'fail'`: throws `PAYMENT_INCREMENT_UNAVAILABLE` or `PAYMENT_INCREMENT_DECLINED` (mapped to HTTP `402` by `@maetek/kinetik-server`) and leaves the original hold intact.
- Immediate capture for linear retail checkout flows.
- Hold cancellation/release (`releaseHold`).
- Partial and full refunds (`refund`).
- Tenant-scoped payment intent lookup (`getPaymentIntent`).
- 3-D Secure: payments that need authentication return status `requires_action` with a `clientSecret` for `stripe.handleNextAction`.
- **Rate limits:** a request answered with `429` is repeated with the same idempotency key (`rateLimitRetryDelaysMs`, default `[500, 1000, 2000]`, `[]` turns it off). If the limit persists, the error is `PAYMENT_INDETERMINATE`, with the detail `notProcessed: true` when Stripe refused every request that was really sent. The server then answers `503 PAYMENT_RATE_LIMITED` and frees the session, unless an earlier request may have gone through or the event has already moved money. A custom `client` needs the Stripe SDK's `on('request')` for this.
- **Error Sanitization:** `StripeCardError` maps to static cardholder-safe decline messages (`402 PAYMENT_FAILED`) keyed by `decline_code`/`code` without raw upstream `cause`. Non-card Stripe errors return static sanitized messages (no `cus_*`, `pi_*`, `pm_*`, `sess_*`, or idempotency keys in HTTP responses) and attach the raw upstream error via a non-enumerable `cause` property for server-side `onError` logging.
- Webhooks for the server's `/v1/webhooks/payments` route (`parseWebhook`; requires the `webhookSecret` option).
- Webhook signature verification helper (`verifyWebhookEvent`) for your own routes (throws sanitized `WEBHOOK_SIGNATURE_INVALID` with the raw error attached via non-enumerable `cause`).

## Stripe Limits & Recommended Setup

Incremental authorization and overcapture are subject to Stripe pricing plan and card-network eligibility (typically IC+ accounts, up to 10 increments per payment capped at \$500 or 500% over the previous amount, and ~15–30% overcapture depending on network and MCC). Increases do **not** extend the authorization hold window (usually 7 days for online cards).

To avoid failed or short captures on cards that do not support incremental authorization or overcapture, configure a hold buffer on `CREATE_PAYMENT_HOLD` (for example, `params: { holdBufferPercent: 20 }`) and disclose the temporary buffer to customers.

## Live Test-Mode Verification

Live Stripe tests in `tests/stripe-live.test.ts` are skipped unless `STRIPE_TEST_SECRET_KEY` (an `sk_test_...` key) is set in the environment:

```bash
STRIPE_TEST_SECRET_KEY=sk_test_... pnpm --filter @maetek/kinetik-payment-stripe test
```

## License

MIT
