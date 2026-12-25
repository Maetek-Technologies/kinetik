# @maetek/kinetik-cli

## 0.4.0

### Minor Changes

- 4ac99ac: Remediate rideshare-test-2 findings across domain schemas, storage and event-bus adapters, server APIs, client/React/UI SDKs, design tokens, and CLI/MCP:

  - **Core (`@maetek/kinetik-core`):** Add `UNASSIGN_OPERATOR` and `APPLY_CANCELLATION_POLICY` effect types, `noShowFeeMinor`/`noShowWaitSeconds` on `CancellationPolicySchema`, `cancellationFeeMinor` in `RESERVED_CONTEXT_KEYS`, `ClientTimestampSchema` on history/telemetry entries, server-authored audit fields (`createdAt`/`createdBy` on workflows/rulesets and `updatedAt`/`updatedBy` on products, ignored during version equality checks), `SessionQuoteSummary`, expanded `ListSessionsOptions` (with `sortBy`, `states`, `productId`, and date bounds), `summarizeSessions` reporting contracts, `CompareAndSaveSessionOptions.operatorClaim`, `EventBusAdapter.listTenantEventsAfter?`, and `OnDemandServiceSchema` input cross-validation.
  - **Storage & event-bus adapters (`@maetek/kinetik-adapter-memory`, `@maetek/kinetik-adapter-postgres`, `@maetek/kinetik-eventbus-redis`):** Implement bounded per-tenant event retention and `Last-Event-ID` replay (`MemoryEventBusAdapter` and optional Redis Streams `xadd`/`xrange` in `RedisEventBusAdapter`), atomic `operatorClaim` enforcement (with PostgreSQL partial indexes and two-argument `pg_advisory_xact_lock(hashtext(tenantId), hashtext(operatorId))`), `kinetik_sessions.created_at` backfill and keyset index, `sortBy: 'createdAt'`, `summarizeSessions`, batch `getQuotesByIds`, and `captured` idempotency / `requires_action` cleanup in `MemoryPaymentAdapter.releaseHold`.
  - **Stripe (`@maetek/kinetik-payment-stripe`):** Sanitize non-card Stripe errors and `verifyWebhookEvent` (`WEBHOOK_SIGNATURE_INVALID`) while preserving raw provider errors on a non-enumerable `cause`.
  - **Server (`@maetek/kinetik-server`):** Add read-only `'auditor'` role (`KinetikAuthRole`, `isAuditReadRole`, excluded from `createMultiIdpAuth` customer provisioning), `maxActiveSessionsPerOperator` (validated positive integer; `INVALID_CONFIG` otherwise), `UNASSIGN_OPERATOR`, `APPLY_CANCELLATION_POLICY`, `GET /v1/operator/events/stream`, `Last-Event-ID` replay with compact `tenant.snapshot` fallback, `GET /v1/admin/reports/sessions`, `clientTimestamp` preservation, server-authored version metadata, `quoteSummary` hydration, 3-D Secure shortfall ledger mirroring and 900s default fallback timeout under CAS lease, and `onError` forwarding for operational payment failures and `WEBHOOK_SIGNATURE_INVALID` with `cause`.
  - **Client & React (`@maetek/kinetik-client`, `@maetek/kinetik-react`):** Export `createTauriOfflineQueueBridge`, `isTauriRuntime`, `QueueStatus`, and `QueueRecoveryNotice`; add `subscribeOperatorEvents` and `admin.getSessionReport`; forward `clientTimestamp` in `flushOfflineQueue`; treat non-Kinetik proxy errors as transient and scope permanent session drops to `transition` commands; expand `useCheckoutSessions` with filters, `sortBy`, cursor pagination, and `loadMore`; clear stale quotes synchronously in `useQuote`.
  - **Tokens & UI (`@maetek/kinetik-tokens`, `@maetek/kinetik-ui`):** Scope target CSS presets with `:not([data-kinetik-component])` for brand inheritance; add `KinetikTargetProvider` `brand` prop, `Kinetik.Page` sidebar labels/CSS var, controlled `DynamicProductConfigurator` `values` with synchronous batching, subtotal-before-fees ordering in `QuoteReceiptCard`, native `<dialog>` modal handling and `closeLabel` in `Kinetik.Sheet`, `queuedLabel`/nowrap badge in `Kinetik.StatusBanner`, and customer-ready defaults in `CheckoutOrchestrator`.
  - **CLI & MCP (`@maetek/kinetik-cli`):** Support `ASSIGN_OPERATOR`/`UNASSIGN_OPERATOR` and `serviceTiers` input validation in `simulate`, switch `kinetik_live_reconcile_preview` to `GET /v1/admin/reconciliation`, return compact summaries by default in `kinetik_live_list_sessions`, add `MCP_LIVE_API_UNREACHABLE` diagnostics with redacted URLs, and tighten `KINETIK_UI_TAXONOMY` exhaustiveness.

### Patch Changes

- Updated dependencies [4ac99ac]
  - @maetek/kinetik-core@0.6.0
  - @maetek/kinetik-adapter-memory@0.6.0
  - @maetek/kinetik-server@0.6.0
  - @maetek/kinetik-client@0.6.0
  - @maetek/kinetik-tokens@0.2.1
  - @maetek/kinetik-ui@0.5.0

## 0.3.0

### Minor Changes

- 531761d: Harden trust boundaries, payment holds, multi-intent shortfalls & refunds, declarative state timeouts, SSE streaming, storage concurrency, offline sync, adaptive UI, and CLI/MCP live inspection across all 11 `@maetek/kinetik-*` packages:

  - **Trust, auth & workflow guards (`core`, `server`, `client`, `react`):**
    - First-class `ASSIGN_OPERATOR` workflow effect supporting race-safe CAS operator self-claim (`actor.id`) and back-office central dispatch (`payload.operatorId`), top-level `CheckoutSession.operatorId`, and fact-to-fact `valueFromFact` conditions for pricing rules and workflow guards.
    - Anonymous stateless price previews via `POST /v1/quotes/estimate`, `client.estimateQuote()`, and `useQuote(..., { estimateOnly: true })`.
    - Sanitized `500` HTTP error envelopes with optional `onError` server logging hook, role-aware transition error selection, and patched `drizzle-orm` / `zod` dependencies.
  - **Multi-intent payment ledger, shortfalls, terminal transitions & recalculation (`core`, `payment-stripe`, `adapter-memory`, `server`, `client`):**
    - Reserved `context.paymentIntents` ledger (`hold` | `direct` | `shortfall`), `COLLECT_PAYMENT_SHORTFALL` effect (`onFailure: 'fail' | 'record_shortfall'`), and multi-charge `REFUND_PAYMENT` (LIFO shortfall-first with mid-effect CAS checkpointing).
    - Terminal-to-terminal post-completion workflow transitions (e.g., `Paid -> Refunded`), `PaymentAdapter.ensureCustomer()` + `/v1/customers/me/payment-customer`, preserved `context.finalMetrics` across repeated `RECALCULATE_FINAL_QUOTE` runs (`skipEligibility: true` by default), and `200 OK` on concurrent payment webhooks during leased transitions.
  - **Declarative state timeouts, post-commit events, tenant streams & SSE watchdog (`core`, `adapter-memory`, `adapter-postgres`, `eventbus-redis`, `server`, `client`, `react`):**
    - Declarative `WorkflowStateNode.timeout` (`afterSeconds`, `event`, `payload`), `stateEnteredAt` / `stateTimeoutAt` session deadlines, and unified CAS-safe `kinetik.sweep()` / `POST /v1/admin/sweep` / `kinetik.startSweeper()`.
    - Post-CAS-commit stream event emission, tenant-wide `EventBusAdapter.subscribeTenant()` + `GET /v1/admin/events/stream` (`client.subscribeTenantEvents()`), `: keep-alive` SSE heartbeats + client idle-watchdog auto-reconnect, persisted `latestTelemetry` in snapshots, and `GET /v1/quotes/:quoteId` + session quote summaries.
  - **Optimistic concurrency, version history & cursor pagination (`core`, `adapter-memory`, `adapter-postgres`, `server`, `client`):**
    - `expectedVersion` / `If-Match` / `ETag` optimistic concurrency on products (`Product.version`), rulesets, and workflows (`409 VERSION_CONFLICT`), immutable `GET /v1/admin/{rulesets,workflows}/:id/versions[/:version]` endpoints, and base64url keyset cursor pagination on sessions and customers (plus escaped customer `query` search).
  - **Offline sync SDK, React stream recovery & adaptive UI (`client`, `react`, `tokens`, `ui`):**
    - Reusable `createOfflineCommandQueue` and `flushOfflineQueue` in `@maetek/kinetik-client` classifying permanent (`400`/`403`/`404`/`409`/`422`) vs. transient failures.
    - `useCheckoutSession` full-view reload on SSE reconnect snapshot drift and automatic stream-error clearing.
    - WCAG AA `--kinetik-color-brand-foreground` and dark-theme CSS variables in `@maetek/kinetik-tokens` / `KinetikTargetProvider`, `DynamicProductConfigurator` custom field renderers (without `{ lat: 0, lng: 0 }` coordinate defaults), `CheckoutOrchestrator` `pendingPayment` prop + humanized labels, `@maetek/kinetik-ui/styles.css`, mobile safe-area/fixed bottom `Kinetik.Sheet`, non-modal desktop inspector ARIA, and `Kinetik.DataGrid` keyboard focus management.
  - **CLI validation & 13-tool MCP server (`cli`):**
    - Config-relative directory resolution and empty-folder warnings (`--strict`) in `kinetik validate`, static `requiredCustomEffects` reporting (`MISSING_CUSTOM_EFFECT_NAME` / `UNKNOWN_CUSTOM_EFFECT`), `*Path` file inputs and compact trace defaults on MCP tools, and 4 read-only live inspection MCP tools (`kinetik_live_list_sessions`, `kinetik_live_get_session`, `kinetik_live_get_session_audit`, `kinetik_live_reconcile_preview`).

  ### Breaking Default & Contract Changes

  - **Operator session isolation (`#8`):** `KinetikServerConfig.operatorSessionAccess` now defaults to `'assigned_only'`. Operators can only read/list/transition sessions assigned to their `userId` (`session.operatorId`) or unassigned sessions in a state offering an `operator`-permitted `ASSIGN_OPERATOR` transition (returning `404 SESSION_NOT_FOUND` otherwise). Opt into legacy behavior explicitly with `operatorSessionAccess: 'tenant_wide'`.
  - **OIDC token expiration required (`#11`):** `createOidcJwksVerifier` now rejects JWTs missing a finite numeric `exp` claim by default (`requireExpiration: true`).
  - **Safe-by-default Stripe hold options (`#16`) & memory payment parity (`#30`):** `StripePaymentAdapter` and `MemoryPaymentAdapter` now default `autoIncrementAuthorization` and `allowOvercapture` to `false` and `onExceededHold` to `'capture_authorized'` so captures exceeding an authorized hold succeed up to the held amount and record `shortfallMinor` for `COLLECT_PAYMENT_SHORTFALL` on standard non-IC+ Stripe accounts.
  - **Fail-fast custom effects (`#18`):** Executing a `CUSTOM` workflow effect without a registered handler in `customEffectHandlers` now fails definitively with `500 MISSING_CUSTOM_EFFECT_HANDLER` instead of silently skipping.
  - **Strict context & payload hygiene (`#20`):** `'paymentCustomerId'`, `'paymentIntents'`, and `'operatorId'` are now server-reserved keys in `RESERVED_CONTEXT_KEYS`. Non-empty `initialContext` from `customer` or `operator` callers is rejected (`422 INVALID_INITIAL_CONTEXT`) unless permitted by `CheckoutWorkflow.initialContextSchema`, and transition payloads validate with `additionalProperties: false` by default when `payloadSchema.properties` is declared, merging only declared properties into `session.context`.
  - **Back-office role restriction (`#25`):** Trusted back-office privileges (client-supplied quote `metrics`/`environment`/`customer` overrides, creating sessions for arbitrary `customerId`, and payload `amountMinor` / `refundAmountMinor` overrides) are now restricted strictly to `admin` and `system` (no longer `operator`).
  - **Optimistic definition concurrency (`#43`) & adapter contracts:** `POST /v1/admin/{products,rulesets,workflows}` now rejects stale `version` submissions whose content differs from an existing `latest.version >= body.version` with `409 VERSION_CONFLICT` unless `If-Match` / `expectedVersion` matches or `allowAutoIncrement: true` is passed. Custom `StorageAdapter` and `EventBusAdapter` implementations must implement the new version-history, cursor-pagination (`listSessionsPage`, `listCustomersPage`), and `subscribeTenant` methods; `version` and `operatorId` live inside `definition`/`payload` JSONB, and PostgreSQL deployments should run `bootstrapKinetikSchema` to add `kinetik_sessions.state_timeout_at` plus `kinetik_sessions_timeout_idx`, `kinetik_sessions_tenant_updated_id_idx`, and `kinetik_customers_tenant_updated_id_idx`.

### Patch Changes

- Updated dependencies [531761d]
  - @maetek/kinetik-core@0.5.0
  - @maetek/kinetik-adapter-memory@0.5.0
  - @maetek/kinetik-server@0.5.0
  - @maetek/kinetik-client@0.5.0
  - @maetek/kinetik-tokens@0.2.0
  - @maetek/kinetik-ui@0.4.0

## 0.2.0

### Minor Changes

- Add Phases A–D reliability, auditability, and testing features:

  - **Reconciliation sweeper & hold-expiry monitor:** `kinetik.reconcile()`, `GET /v1/admin/reconciliation`, `POST /v1/admin/reconciliation/run`, `ListSessionsOptions` filters (`hasPendingTransition`, `paymentStatus`), `client.admin.getReconciliationReport()` / `runReconciliation()`, and `kinetik reconcile` CLI command. Auto-resumes only unleased transitions inside `maxAutoResumeAgeHours` (default `20`h) and flags older ones, expiring holds (`holdWarningHours`, default `120`h), and captured shortfalls.
  - **Atomic `time_slot_resource` slot capacity enforcement:** `formatSlotSku()`, `StorageAdapter.ensureStockOnHand()` (`ON CONFLICT DO NOTHING` in PostgreSQL), `resolveInventoryTarget()` enforcing `capacityPerSlot`, `minBookingSlots`, and `maxBookingSlots` (`422 INVALID_SLOT_BOOKING`), and `?slotStart=` availability on `GET /v1/catalog/products/:slug`.
  - **Pricing audit records & time-travel replay:** `buildPricingAuditRecord()`, `verifyPricingAuditRecord()` (canonical JSON + SHA-256 digest + optional HMAC-SHA256 signature via Web Crypto), `replaySessionPricing()`, `GET /v1/checkout/sessions/:sessionId/audit`, `POST /v1/admin/sessions/:sessionId/replay`, `client.getSessionAudit()`, `client.admin.replaySession()`, and `kinetik replay`.
  - **Chaos payment fault injection, simulator & rule invariants:** 6 structured fault modes and `getOperationLog()` on `MemoryPaymentAdapter`, `checkRuleInvariants()` and `compareRuleSetRegression()` in `@maetek/kinetik-core`, `kinetik simulate --chaos / --invariants / --candidate`, and 2 new MCP tools (`kinetik_replay_pricing` and `kinetik_check_rule_invariants`, 9 tools total).

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.4.0
  - @maetek/kinetik-adapter-memory@0.4.0
  - @maetek/kinetik-server@0.4.0
  - @maetek/kinetik-ui@0.3.3

## 0.1.3

### Patch Changes

- 372c486: Fix `kinetik mcp` component taxonomy accuracy, argument validation, JSON-RPC 2.0 protocol handling, and CLI version reporting:

  - Verify all `KINETIK_UI_TAXONOMY` `keyProps` at compile time against exported `@maetek/kinetik-ui` component `Props` types using `import type` only (no React loaded at runtime); remove invalid `onValidationChange` / `currency` entries and add `onSubmit`, `submitLabel`, `disabled`, `locale`, `title`, and `className`.
  - Validate all 7 MCP tool arguments with Zod before execution, returning `isError: true` with clear messages for invalid `target`/`category` enums and missing `workflow` on `kinetik_simulate_workflow`.
  - Enrich `kinetik_simulate_pricing` and `kinetik_simulate_workflow` input schemas with `cart`, `environment`, `session`, and `events` structure details and examples.
  - Return no response for any JSON-RPC notification (messages without an `id`), return `-32600` (Invalid Request) for non-object JSON values like `null`/numbers/strings/arrays without crashing, and read `MCP_SERVER_VERSION` / `kinetik --version` directly from `package.json`.

## 0.1.2

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.1
  - @maetek/kinetik-ui@0.3.2

## 0.1.1

### Patch Changes

- Updated dependencies
  - @maetek/kinetik-core@0.3.0
  - @maetek/kinetik-ui@0.3.1
