---
'@maetek/kinetik-core': minor
'@maetek/kinetik-server': minor
'@maetek/kinetik-client': minor
'@maetek/kinetik-react': minor
'@maetek/kinetik-ui': minor
'@maetek/kinetik-adapter-memory': minor
'@maetek/kinetik-payment-stripe': minor
---

Support cards that need customer authentication (3-D Secure), and add a payment webhook route.

- Payments that need authentication now wait for the customer instead of being canceled. The client reads `pendingPayment` from the session, authenticates, and calls `confirmPayment`.
- `POST /v1/webhooks/payments` finishes payments when the customer does not return. Set `webhookSecret` on `StripePaymentAdapter` to use it.
- `PaymentIntentStatus` has two new values: `requires_action` and `processing`.
