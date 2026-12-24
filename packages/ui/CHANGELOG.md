# @maetek/kinetik-ui

## 0.3.3

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.4.0
  - @maetek/kinetik-client@0.4.0
  - @maetek/kinetik-react@0.3.2

## 0.3.2

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.1
  - @maetek/kinetik-client@0.3.1
  - @maetek/kinetik-react@0.3.1

## 0.3.1

### Patch Changes

- Release Wave 1 developer unblocking updates alongside session listing, customer profiles, and multi-IdP OIDC/JWKS auth:

  - Add `listSessions`, `Customer` / `CustomerIdentity` schemas, saved addresses, and `paymentCustomerId` forwarding across `core`, `adapter-memory`, `adapter-postgres`, `payment-stripe`, `server`, `client`, and `react`.
  - Add zero-dependency Web Crypto `createOidcJwksVerifier`, `createMultiIdpAuth`, `createStaticTokenVerifier`, `/v1/customers/me`, and `/v1/admin/customers*` routes in `@maetek/kinetik-server`.
  - Add built-in `cors` option (`boolean | KinetikCorsConfig`) in `@maetek/kinetik-server` handling `OPTIONS` preflight before auth middleware.
  - Fix dark-mode contrast on `KinetikStatusBanner` in `@maetek/kinetik-ui` using CSS custom properties.

- Updated dependencies
  - @maetek/kinetik-core@0.3.0
  - @maetek/kinetik-client@0.3.0
  - @maetek/kinetik-react@0.3.0

## 0.3.0

### Minor Changes

- Add `<KinetikTargetProvider>`, target-adaptive `Kinetik.*` primitives (`Page`, `DataGrid`, `Action`, `Sheet`, `StatusBanner`), and zero-React Zod layout archetype contracts (`@maetek/kinetik-ui/archetypes`).

## 0.2.1

### Patch Changes

- 071cd13: Pin pricing ruleset versions on quotes (`RECALCULATE_FINAL_QUOTE` now evaluates with the quoted ruleset version) and standardize Kinetik naming and brand assets across packages.
- Updated dependencies [071cd13]
  - @maetek/kinetik-core@0.2.1
  - @maetek/kinetik-client@0.2.1
  - @maetek/kinetik-react@0.2.1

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
  - @maetek/kinetik-client@0.2.0
  - @maetek/kinetik-react@0.2.0
