# @maetek/kinetik-server

## 0.4.0

### Minor Changes

- Add Phases A–D reliability, auditability, and testing features:

  - **Reconciliation sweeper & hold-expiry monitor:** `kinetik.reconcile()`, `GET /v1/admin/reconciliation`, `POST /v1/admin/reconciliation/run`, `ListSessionsOptions` filters (`hasPendingTransition`, `paymentStatus`), `client.admin.getReconciliationReport()` / `runReconciliation()`, and `kinetik reconcile` CLI command. Auto-resumes only unleased transitions inside `maxAutoResumeAgeHours` (default `20`h) and flags older ones, expiring holds (`holdWarningHours`, default `120`h), and captured shortfalls.
  - **Atomic `time_slot_resource` slot capacity enforcement:** `formatSlotSku()`, `StorageAdapter.ensureStockOnHand()` (`ON CONFLICT DO NOTHING` in PostgreSQL), `resolveInventoryTarget()` enforcing `capacityPerSlot`, `minBookingSlots`, and `maxBookingSlots` (`422 INVALID_SLOT_BOOKING`), and `?slotStart=` availability on `GET /v1/catalog/products/:slug`.
  - **Pricing audit records & time-travel replay:** `buildPricingAuditRecord()`, `verifyPricingAuditRecord()` (canonical JSON + SHA-256 digest + optional HMAC-SHA256 signature via Web Crypto), `replaySessionPricing()`, `GET /v1/checkout/sessions/:sessionId/audit`, `POST /v1/admin/sessions/:sessionId/replay`, `client.getSessionAudit()`, `client.admin.replaySession()`, and `kinetik replay`.
  - **Chaos payment fault injection, simulator & rule invariants:** 6 structured fault modes and `getOperationLog()` on `MemoryPaymentAdapter`, `checkRuleInvariants()` and `compareRuleSetRegression()` in `@maetek/kinetik-core`, `kinetik simulate --chaos / --invariants / --candidate`, and 2 new MCP tools (`kinetik_replay_pricing` and `kinetik_check_rule_invariants`, 9 tools total).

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

- 9bc9ce9: Reserve real stock. `RESERVE_INVENTORY` and `RELEASE_INVENTORY` previously only set a flag.

  - Stock is tracked per SKU, checked before a customer is charged, and cannot be oversold by concurrent checkouts. Unpaid reservations lapse after 15 minutes.
  - New `COMMIT_INVENTORY` effect, `/v1/admin/inventory` endpoints, and `client.admin` stock methods. The catalog endpoint returns `inventory.inStock`.

  Breaking changes:

  - Workflows with `RESERVE_INVENTORY` fail with `409 OUT_OF_STOCK` for products with `inventoryTracking: true` until their stock is set.
  - `StorageAdapter` requires the new stock and reservation methods.
  - Postgres: run `bootstrapKinetixSchema` again to add `kinetix_stock` and `kinetix_reservations`.

- 86c73ff: Support cards that need customer authentication (3-D Secure), and add a payment webhook route.

  - Payments that need authentication now wait for the customer instead of being canceled. The client reads `pendingPayment` from the session, authenticates, and calls `confirmPayment`.
  - `POST /v1/webhooks/payments` finishes payments when the customer does not return. Set `webhookSecret` on `StripePaymentAdapter` to use it.
  - `PaymentIntentStatus` has two new values: `requires_action` and `processing`.

- d193aa7: Checkouts now finish on the workflow version they started with, instead of switching when a workflow is edited.

  - Publishing changed workflow content always creates a new version, even with an unchanged `version` number. Publishing identical content does nothing.

  Breaking changes:

  - The `version` returned by `saveWorkflow` and `POST /v1/admin/workflows` can be higher than the one sent.
  - `StorageAdapter` requires `getWorkflowVersion`, and `saveWorkflow` must keep earlier versions.
  - Postgres: run `bootstrapKinetixSchema` before deploying, to add `kinetix_workflow_versions` and copy existing workflows into it.

### Patch Changes

- Updated dependencies [9bc9ce9]
- Updated dependencies [86c73ff]
- Updated dependencies [d193aa7]
  - @maetek/kinetik-core@0.2.0
