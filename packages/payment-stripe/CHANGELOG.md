# @maetek/kinetik-payment-stripe

## 0.3.2

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.4.0

## 0.3.1

### Patch Changes

- Fix Stripe incremental authorization handling when final capture exceeds the held amount:

  - `@maetek/kinetik-core`: add optional `shortfallMinor` on `PaymentIntentRecord` and reserve `paymentShortfallMinor` in `RESERVED_CONTEXT_KEYS`.
  - `@maetek/kinetik-server`: support `holdBufferPercent` on `CREATE_PAYMENT_HOLD`, persist/emit `paymentShortfallMinor` / `shortfallMinor` when captures are capped at the authorized hold, and map `PAYMENT_INCREMENT_UNAVAILABLE` / `PAYMENT_INCREMENT_DECLINED` to HTTP `402`.
  - `@maetek/kinetik-payment-stripe`: request `request_incremental_authorization: 'if_available'` and `request_overcapture: 'if_available'` on manual holds, verify eligibility on `latest_charge.payment_method_details.card`, fall back safely via `onExceededHold` (`'capture_authorized'` or `'fail'`) using distinct idempotency key suffixes, and never fall back on `PAYMENT_INDETERMINATE`.

- Updated dependencies
  - @maetek/kinetik-core@0.3.1

## 0.3.0

### Minor Changes

- Release Wave 1 developer unblocking updates alongside session listing, customer profiles, and multi-IdP OIDC/JWKS auth:

  - Add `listSessions`, `Customer` / `CustomerIdentity` schemas, saved addresses, and `paymentCustomerId` forwarding across `core`, `adapter-memory`, `adapter-postgres`, `payment-stripe`, `server`, `client`, and `react`.
  - Add zero-dependency Web Crypto `createOidcJwksVerifier`, `createMultiIdpAuth`, `createStaticTokenVerifier`, `/v1/customers/me`, and `/v1/admin/customers*` routes in `@maetek/kinetik-server`.
  - Add built-in `cors` option (`boolean | KinetikCorsConfig`) in `@maetek/kinetik-server` handling `OPTIONS` preflight before auth middleware.
  - Fix dark-mode contrast on `KinetikStatusBanner` in `@maetek/kinetik-ui` using CSS custom properties.

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.0

## 0.2.1

### Patch Changes

- 071cd13: Pin pricing ruleset versions on quotes (`RECALCULATE_FINAL_QUOTE` now evaluates with the quoted ruleset version) and standardize Kinetik naming and brand assets across packages.
- Updated dependencies [071cd13]
  - @maetek/kinetik-core@0.2.1

## 0.2.0

### Minor Changes

- 86c73ff: Support cards that need customer authentication (3-D Secure), and add a payment webhook route.

  - Payments that need authentication now wait for the customer instead of being canceled. The client reads `pendingPayment` from the session, authenticates, and calls `confirmPayment`.
  - `POST /v1/webhooks/payments` finishes payments when the customer does not return. Set `webhookSecret` on `StripePaymentAdapter` to use it.
  - `PaymentIntentStatus` has two new values: `requires_action` and `processing`.

### Patch Changes

- Updated dependencies [9bc9ce9]
- Updated dependencies [86c73ff]
- Updated dependencies [d193aa7]
  - @maetek/kinetik-core@0.2.0
