# @maetek/kinetik-core

## 0.15.0

### Minor Changes

- 8433057: Add the `COLLECT_INSTALLMENT` effect, which collects a quoted total in parts within one session, for example a 50% deposit and a later balance. Each part is a payment of its own. `planInstallment` returns the amount that will be charged.

  - Upgrade every server before you publish a workflow with this effect; older servers refuse it. Let open installment sessions finish before a rollback.
  - A workflow with this effect cannot also use holds, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RECALCULATE_FINAL_QUOTE` or `APPLY_CANCELLATION_POLICY` (`INSTALLMENT_MIXED_PAYMENT`).
  - `paymentInstallments` and `installmentBalanceMinor` are now reserved context keys. An event payload or initial context with a field of that name is refused.

## 0.14.2

### Patch Changes

- 7b38664: Publish from GitHub Actions with npm trusted publishing, which adds a provenance attestation to each package.

## 0.14.1

### Patch Changes

- fe05570: Name Maetek Technologies alongside Kinetik Contributors in the MIT `LICENSE` copyright line. The license terms are unchanged.

## 0.14.0

### Minor Changes

- be0a578: - **Malformed conditions are refused:** a rule's `conditions` or a transition's `guard` that Kinetik would misread now fails with `MALFORMED_CONDITION` when it is published, in `kinetik validate`, `simulate` and `chaos`, and in the MCP tools. Before, a condition without its `all`/`any`/`not` wrapper, or with an unknown operator, was dropped without a message and **always matched**: the rule applied to every order, and the guard let every allowed role pass. Unknown keys in a condition or group and `{}` inside a group are refused too. `{}` at the top level still means "always".
  - **Stored versions keep working:** stored rulesets and workflows are read as before, so prices and sessions under way do not change. New in core: `validateStoredRuleSet`, `StoredRuleSetSchema`, `StoredConditionGroupSchema`, `auditRuleSetPublishRules`, `findConditionIssues`, `isUnconditional`. `evaluatePricing` accepts stored rulesets, so it does not report malformed conditions; call `validateRuleSet` first.
  - **Audit:** `server.auditStoredDefinitions(tenantId)` now covers rulesets as well (`kind: 'ruleset'`). Earlier releases stored an unwrapped condition as `{}`, which looks like an intended "always": the audit reports such guards as `GUARD_ALWAYS_MATCHES`, and such rules as `RULE_ALWAYS_MATCHES` with `{ includeUnconditionalRules: true }`. After upgrading, run the audit and run `kinetik validate` on your source files.
- 1ee8b18: Time slots can no longer be oversold by respelling their time (behaviour change): `formatSlotSku` now builds one SKU per instant, so `2026-03-07T18:00:00Z`, `2026-03-07T18:00:00.000Z` and `2026-03-07T10:00:00-08:00` all give `slot:<productId>:2026-03-07T18:00:00.000Z`. Times without a zone keep their clock time, and text that is not a date with a time, such as a slot ID, is only trimmed as before. Build slot SKUs with `formatSlotSku` or `canonicalStockSku` instead of by hand.

  Custom storage adapters should implement the new optional `StorageAdapter.mergeStockSpellings?(tenantId, sku)`, which moves stock and reservations stored under other spellings onto the new key. Without it, units sold before the upgrade no longer count towards the capacity of their slot. The helpers `canonicalStockSku`, `datedSlotSkuPrefix`, `DATED_SLOT_SKU_PATTERN` and `planStockMerge` do most of the work.

## 0.13.1

### Patch Changes

- 6da7cc8: - **Rate limits (`#167`):** an event no longer locks its session when Stripe keeps answering `429`. `StripePaymentAdapter` now watches every request the Stripe SDK really sends. When all of them were refused and the event did nothing else, it answers the new `503 PAYMENT_RATE_LIMITED` and is forgotten, so any event may follow. The sweeper does not finish a forgotten event: the app has to send it again. The outcome is still `503 PAYMENT_INDETERMINATE`, to be repeated or finished by the sweeper, when an earlier request may have gone through, when the event has already moved money, and for payments made while a session is created or by a `CUSTOM` effect. Update both packages: with only one of them updated, everything stays as before.
  - **Crash after a payment (`#170`):** when an event has other effects before a refund, a hold release, a cancellation fee or a `CUSTOM` effect, the server now records its position before running that effect. Before, a resume after a crash started again from the earlier effects. If one of them failed, or the provider refused the API key, the event was forgotten and the next attempt could pay a refund twice. This costs one more session write for such events.

## 0.13.0

### Minor Changes

- f33821d: - **Shortfalls on a new card (`#166`, behaviour change):** when the session's workflow contains `COLLECT_PAYMENT_SHORTFALL` and a payment customer is known, `CREATE_PAYMENT_HOLD` now saves the card to that customer (`CreatePaymentHoldInput.savePaymentMethod`, sent to Stripe as `setup_future_usage: 'off_session'`). Before, Stripe refused the second charge and the shortfall was only recorded. Storing a card needs the cardholder's consent: set `params: { savePaymentMethod: false }` on `CREATE_PAYMENT_HOLD` to switch it off, or `true` to save the card in any workflow.
  - **Reused idempotency keys:** Stripe's error for a key that was used with other parameters is now `503 PAYMENT_INDETERMINATE` instead of `402 PAYMENT_FAILED`, because the earlier request may have succeeded. A hold that was interrupted before this upgrade is read back instead of being made a second time.
  - **Rate limits (`#167`):** `StripePaymentAdapter` repeats a request that Stripe answered with `429` up to three times (after 0.5, 1 and 2 seconds, `rateLimitRetryDelaysMs`) with the same idempotency key, for at most about 10 seconds. If the limit persists, the outcome stays `PAYMENT_INDETERMINATE`, because the Stripe SDK may have sent the request before without reporting it.
  - **Resumed payments:** the payment customer of a hold or charge is journaled before the payment is sent and reused when it is resumed. Before, a customer that was linked or changed in between could lock the session, or lead to a second hold or charge.
  - **Upgrade note:** do not run old and new server versions side by side while holds are pending, and let pending transitions finish before you roll back. An old version that resumes a hold started by the new one can make a second hold.

### Patch Changes

- f33821d: Refund reasons that start with a currency (`#164`, behaviour change): without `refundAmountMinor` or `fullRefund: true`, an `admin`/`system` refund whose `reason` starts with a currency code in any letter case and a number (`"Usd 100"`, `"usd100"`, `"Usd: 1.00 refund"`), or with a common abbreviation or name (`"Rs 100"`, `"kr. 100"`, `"zł 100"`, `"S/ 100"`, `"Euro 100"`), is refused with `422 INVALID_TRANSITION_PAYLOAD`. Before, it refunded the whole charge. Signs, quotes and marks before the amount no longer hide it (`"−1.00"`, `"~100"`, `"US $100"`). Codes that are also words are read as a currency when written in capitals, or when the amount stands alone or has a symbol, cents or at least three digits, so `"Try 2 failed"` and `"All 3 stops missed"` are still accepted.

  Some plain sentences are now refused too, such as `"Rm 204 was not ready"`, `"Euro 2024 trip"`, `"All 120 riders left"` or `"~2 hours late"`. Send `fullRefund: true` with them to refund everything. A very long `reason` no longer slows the check down.

## 0.12.0

### Minor Changes

- d0e9288: Refund texts with a digit (`#161`, behaviour change): without `refundAmountMinor` or `fullRefund: true`, `findRefundPayloadProblem` now flags every text that contains a digit, such as `"USD $1.00"`, `"Rs 100"` or `"see ride 4821"`, instead of recognising amounts by pattern. Dates, UUIDs and references made of parts (`"TKT-48213"`, `"pm_1Nab"`) are not flagged. In `reason` only an amount at the start counts, so `"duplicate of ride 4821"` stays fine. This also restores `"EUR 1.00 €"`, which 0.10.0 refused and 0.11.0 did not.

## 0.11.0

### Minor Changes

- 9c0d6d5: Refund amounts written in words (`#160`, behaviour change): `findRefundPayloadProblem` now flags any text that starts with an amount, such as `"100 cents"`, `"1 dollar"`, `"usd 100"`, `"100c"` or `"(1.00)"`. Before, such a refund returned the whole charge. Dates and UUIDs are not flagged. `findRefundPayloadWarnings` also returns `REFUND_PAYLOAD_TEXT_KEY` for each free-text property other than `reason` on a back-office refund transition that does not declare `refundAmountMinor`.

## 0.10.0

### Minor Changes

- 2aaa152: Rideshare test 6 remediation (`#154`, `#159`):

  - **Refund payload rule widened (`#154`, behaviour change):** a transition that runs `REFUND_PAYMENT` must declare `refundAmountMinor` in its `payloadSchema`, or only `string`/`boolean` properties. Objects, lists and untyped properties now fail with `REFUND_PAYLOAD_AMOUNT_KEY` on publish, as numbers already did. Stored versions keep working.
  - New payload flag `fullRefund: true` (`FULL_REFUND_PAYLOAD_KEY`), accepted by every refund transition even when the pinned `payloadSchema` does not list it.
  - New `findRefundPayloadProblem(payload)` and `findRefundPayloadWarnings(workflow)`.
  - The `REFUND_PAYLOAD_AMOUNT_KEY` message, also shown by `auditStoredDefinitions`, no longer says that the field would issue a full refund: the server refuses it (`#159`).

## 0.9.0

### Minor Changes

- 692d28f: Rideshare test 5 remediation (`#127`, `#128`, `#134`, `#135`, `#136`, `#138`):

  - **Refund payload rule widened (`#135`, behaviour change):** a transition that runs `REFUND_PAYMENT` may only declare a `number`/`integer` property in its `payloadSchema` if it also declares `refundAmountMinor`. Anything else fails with `REFUND_PAYLOAD_AMOUNT_KEY`, not just the four names `amountMinor`, `amount`, `refundAmount`, `refundMinor`.
  - **Stored workflows are checked structurally only (`#138`):** `validateWorkflowGraph(workflow, { rules: 'publish' | 'structural' })` splits the rules. Publish-time rules (currently `REFUND_PAYLOAD_AMOUNT_KEY`) run on publish and in the CLI. `createCheckoutSession` now uses the new `validateStoredWorkflow` / `StoredCheckoutWorkflowSchema`, so a rule added in a later release never stops sessions on a version that was valid when published. Refund transitions always accept `refundAmountMinor`, even when the pinned `payloadSchema` does not list it. New `auditWorkflowPublishRules(workflow)` lists what a stored version would fail if published today.
  - **Upgrade note from 0.7.0:** workflows stored under 0.7.0 whose refund transitions declare `amountMinor`, `amount`, `refundAmount` or `refundMinor` keep working. Partial refunds on them must send `refundAmountMinor`. Publishing a new version requires fixing the `payloadSchema`.
  - **Effect params (`#128`):** `INVALID_EFFECT_PARAMS` messages list the params the effect accepts, and `getBuiltInEffectParamKeys(type)` returns them (`undefined` for the open `EMIT_DISPATCH_EVENT`, `SEND_NOTIFICATION`, `CUSTOM`).
  - **Operator metrics (`#127`):** added `OPERATOR_METRICS_PAYLOAD_KEYS` and `findOperatorMetricsPayloadWarnings(workflow)` for transitions that run `RECALCULATE_FINAL_QUOTE` with `allowOperatorMetrics` but declare none of `actualDistanceMiles`, `actualDurationMinutes`, `actualMetrics`.
  - **Reserved context key (`#136`):** `cancellationFeeBasis` is now in `RESERVED_CONTEXT_KEYS`, so callers can no longer write it.
  - **Contract additions (`#124`, `#141`, `#153`):** `StorageHealthResult.missingColumns?: string[]` (`"table.column"`), and `KinetikStreamEventType` gains `'session.metadata_updated'` (a back-office caller changed `session.metadata`) and `'stream.auth_expired'` (final frame before the server closes a stream whose credential expired or was revoked; never on the event bus, never replayed). Exhaustive `switch` statements over the event type need the two new cases.
  - **Invalid scenarios (`#134`):** `checkRuleInvariants` and `compareRuleSetRegression` accept `invalidScenarios` and report each as an `INVALID_SCENARIO` violation (`ok: false`) instead of the caller aborting the batch.

## 0.8.0

### Minor Changes

- fcd38d5: Remediate MetroRide Test-4 findings (`#106`–`#126`):

  - **Refund payload amount guard (`#121` — important behavior change):** `validateWorkflowGraph` now rejects `REFUND_PAYMENT` transitions declaring ambiguous `payloadSchema` amount keys (`amountMinor`, `amount`, `refundAmount`, `refundMinor`) without `refundAmountMinor` (`REFUND_PAYLOAD_AMOUNT_KEY`, preserved through Zod v4 `superRefine`), and the server runtime rejects ambiguous payload amount keys with HTTP `422 INVALID_TRANSITION_PAYLOAD` instead of ignoring them and issuing a silent full refund. Partial refunds via back-office event payloads must use `refundAmountMinor`.
  - **Database table health check (`#124` — important behavior change):** Added `StorageAdapter.checkHealth?()` (implemented in Postgres via search_path-aware `to_regclass` across all 14 required Kinetik tables, and in Memory) and `server.checkHealth()`. `GET /v1/health` now returns `503 STORAGE_UNHEALTHY` (with `details.missingTables` when tables are missing) instead of reporting `200 ok` on missing schema tables or storage failures.
  - **Operator telemetry clearing & guard (`#113`):** Added `StorageAdapter.clearSessionTelemetry?()`, `SaveSessionTelemetryOptions.requireAssignedOperator` (default `true`; `false` in `operatorSessionAccess: 'tenant_wide'`), `SanitizeSessionTelemetryOptions.allowUnassignedOperator`, `FOR SHARE` row locking in Postgres `saveSessionTelemetry`, and stale operator SSE event suppression across operator and rider streams.
  - **Bounded offline no-show wait & non-cascading flush (`#114`):** Added opt-in `waitTimeSource?: 'server' | 'client_bounded'` (default `'server'`) and `maxClockDriftSeconds?: number` (default `60`) to `APPLY_CANCELLATION_POLICY`, and updated `flushOfflineQueue` so `422 NO_SHOW_WAIT_NOT_ELAPSED` never cascade-drops later queued transitions for the session.
  - **Session metadata patching & server hook (`#117`):** Added `PATCH /v1/admin/sessions/:sessionId/metadata` (`admin` role only, `mode: 'merge' | 'replace'`, `null` deletion in merge mode), `client.admin.updateSessionMetadata()`, and `KinetikServerConfig.resolveSessionMetadata` on `POST /v1/checkout/sessions`.
  - **IANA time zones on session reports (`#118`):** Added `?timeZone=` on `/v1/admin/reports/sessions` and `/v1/operator/reports/sessions` (plus `client.admin.getSessionReport` / `client.getOperatorSessionReport`) accepting valid IANA time zone identifiers and rejecting numeric offsets with `400 INVALID_QUERY` for Memory/Postgres parity.
  - **Atomic multi-artifact publish (`#126`):** Added `POST /v1/admin/definitions/publish` (`admin` role only), `StorageAdapter.publishDefinitions?()` (single-transaction Postgres / snapshot-restore Memory), and `client.admin.publishDefinitions()`.
  - **React hooks (`#120`, `#123`):** Forwarded canonicalized `metadata`/`excludeMetadata` filters in `useCheckoutSessions`, added `reconnect()` to `useCheckoutSession`, and automatically reopened closed SSE streams after successful `refetch()`.
  - **UI polish (`#119`, `#122`):** Updated `CheckoutOrchestrator` to display `"Total"` (`totalPrefix`) until payment is captured, and applied shared secondary button token styling and inherited header fonts in `Kinetik.Page` and `Kinetik.DataGrid`.
  - **CLI & MCP (`#106`–`#111`):** Inferred `init` `namespace` from `package.json`, wrote `generate screen` archetypes to configured `domain.screensDir` (or `--screens-dir`), checked early no-show wait windows in `simulate`, validated multi-intent hold + shortfall ledgers in `simulate --chaos`, and compacted passing scenarios in `kinetik_check_rule_invariants` (`lineItemCount`, opt-in `includeLineItems`).

## 0.7.0

### Minor Changes

- b18297e: Remediate rideshare-test-3 findings across workflow validation, adapters, live SSE authorization, telemetry isolation, reporting, client/React/UI SDKs, and CLI simulation:

  > **Upgrade & Migration Notes**
  >
  > - **Strict built-in effect `params` validation (`#84`):** `validateWorkflow()` and `createCheckoutSession()` now strictly validate built-in workflow effect `params` (rejecting unknown or misspelled keys with `INVALID_EFFECT_PARAMS`) and verify `APPLY_CANCELLATION_POLICY.params.referenceState` exists in `states` (`UNKNOWN_EFFECT_REFERENCE_STATE`). Audit any pre-existing stored workflows for unknown or misspelled effect `params` keys before upgrading.
  > - **`CheckoutOrchestrator` payment method requirement (`#97`):** `CheckoutOrchestrator` no longer falls back to `'pm_default_card'`; payment actions remain disabled until apps supply `defaultPaymentMethodId`, `renderPaymentMethod`, or `showPaymentMethodInput`.
  > - **Rolling upgrade & rollback order (`#102`):** Apply additive database migrations (`bootstrapKinetikSchema`), replace **all** `@maetek/kinetik-server` instances with the new release, and only then publish workflows, rulesets, or products using new effect types or parameters. Before rolling servers back, publish a compatible latest definition version first.
  > - **PostgreSQL schema addition (`#104`):** `bootstrapKinetikSchema(db)` idempotently creates the additive `kinetik_session_telemetry` table so telemetry writes stay isolated from `kinetik_sessions.revision`.

  - **Core (`@maetek/kinetik-core`):** Add strict built-in workflow effect `params` schemas and `APPLY_CANCELLATION_POLICY.params.referenceState` validation; expose pure elapsed-time facts (`session.elapsedInStateSeconds`, `session.elapsedSinceCreatedSeconds`, `timing`) in workflow guards; add `clientTimestampSkewed` on `TransitionHistoryEntry` and `SessionTelemetrySnapshot`; add `SessionQuoteSummary.metrics`; add back-office-writable `SessionMetadata` (`admin`/`system` only; `403 FORBIDDEN` for `customer`/`operator`, visible on session reads/snapshots to authorized viewers; must not store secrets, fraud flags, or sensitive internal notes; `metadata` / `excludeMetadata` filter contracts, max 20 entries) and `status` / `state` / `day` `groupBy` options; add `tipMinor` to `SessionCurrencyTotals`; add `excludeStates` / `includeStates` to `CompareAndSaveSessionOptions.operatorClaim`; and add optional `StorageAdapter.saveSessionTelemetry?`.
  - **Storage & event-bus adapters (`@maetek/kinetik-adapter-memory`, `@maetek/kinetik-adapter-postgres`, `@maetek/kinetik-eventbus-redis`):** Implement isolated `saveSessionTelemetry` (`kinetik_session_telemetry` in Postgres), `operatorClaim` state `includeStates`/`excludeStates` filters, `metadata`/`excludeMetadata` session filtering, `tipMinor` and `status`/`state`/`day` `groupBy` in `summarizeSessions` (omitting constant `GROUP BY` for ungrouped Postgres reports), and align `RedisPublisherLike.xrange` with `ioredis` v5/v6.
  - **Server (`@maetek/kinetik-server`):** Add `operatorCapacityExcludeStates` / `operatorCapacityIncludeStates`, `maxClientTimestampFutureSkewSeconds` (default `300`) and `clientTimestampFuturePolicy` (`'flag' | 'reject'`), `onEarlyNoShow?: 'release' | 'reject'` (`422 NO_SHOW_WAIT_NOT_ELAPSED`) on `APPLY_CANCELLATION_POLICY`, live SSE re-authorization with closed-stream revocation and pre-transition `authorizeSession` checks for `session.unavailable`, isolated `saveSessionTelemetry?` persistence, `quoteSummary.metrics` and stream snapshot hydration, back-office-writable `metadata` on `POST /v1/checkout/sessions` (`admin`/`system` only; `403 FORBIDDEN` for `customer`/`operator`, visible on session reads/snapshots to authorized viewers — do not store secrets, fraud flags, or sensitive internal notes) and `metadata.<k>`/`excludeMetadata.<k>` filters, `GET /v1/operator/reports/sessions`, and `tipMinor` / `status`/`state`/`day` `groupBy` reporting.
  - **Client & React (`@maetek/kinetik-client`, `@maetek/kinetik-react`):** Add `client.getOperatorSessionReport`, `metadata` on `createSession`, `metadata`/`excludeMetadata` filters on `listSessions`/`getSessionReport`, non-retryable `403`/`404` SSE termination, and `flushedCommands` on `FlushResult`; add `useOperatorEvents` and `useTenantEvents` hooks and hydrate `quoteSummary` (including `metrics`) from `session.snapshot` in `useCheckoutSession`.
  - **UI (`@maetek/kinetik-ui`):** Remove `'pm_default_card'` fallback in `CheckoutOrchestrator` (adding `labels.missingPaymentMethod`) and override browser `dialog:modal` `top` and `maxWidth` styles on mobile `Kinetik.Sheet`.
  - **CLI (`@maetek/kinetik-cli`):** Block `simulate` workflow execution on ineligible quotes and omit pricing traces on workflow simulation failures.

## 0.6.0

### Minor Changes

- 4ac99ac: Remediate rideshare-test-2 findings across domain schemas, storage and event-bus adapters, server APIs, client/React/UI SDKs, design tokens, and CLI/MCP:

  - **Core (`@maetek/kinetik-core`):** Add `UNASSIGN_OPERATOR` and `APPLY_CANCELLATION_POLICY` effect types, `noShowFeeMinor`/`noShowWaitSeconds` on `CancellationPolicySchema`, `cancellationFeeMinor` in `RESERVED_CONTEXT_KEYS`, `ClientTimestampSchema` on history/telemetry entries, server-authored audit fields (`createdAt`/`createdBy` on workflows/rulesets and `updatedAt`/`updatedBy` on products, ignored during version equality checks), `SessionQuoteSummary`, expanded `ListSessionsOptions` (with `sortBy`, `states`, `productId`, and date bounds), `summarizeSessions` reporting contracts, `CompareAndSaveSessionOptions.operatorClaim`, `EventBusAdapter.listTenantEventsAfter?`, and `OnDemandServiceSchema` input cross-validation.
  - **Storage & event-bus adapters (`@maetek/kinetik-adapter-memory`, `@maetek/kinetik-adapter-postgres`, `@maetek/kinetik-eventbus-redis`):** Implement bounded per-tenant event retention and `Last-Event-ID` replay (`MemoryEventBusAdapter` and optional Redis Streams `xadd`/`xrange` in `RedisEventBusAdapter`), atomic `operatorClaim` enforcement (with PostgreSQL partial indexes and two-argument `pg_advisory_xact_lock(hashtext(tenantId), hashtext(operatorId))`), `kinetik_sessions.created_at` backfill and keyset index, `sortBy: 'createdAt'`, `summarizeSessions`, batch `getQuotesByIds`, and `captured` idempotency / `requires_action` cleanup in `MemoryPaymentAdapter.releaseHold`.
  - **Stripe (`@maetek/kinetik-payment-stripe`):** Sanitize non-card Stripe errors and `verifyWebhookEvent` (`WEBHOOK_SIGNATURE_INVALID`) while preserving raw provider errors on a non-enumerable `cause`.
  - **Server (`@maetek/kinetik-server`):** Add read-only `'auditor'` role (`KinetikAuthRole`, `isAuditReadRole`, excluded from `createMultiIdpAuth` customer provisioning), `maxActiveSessionsPerOperator` (validated positive integer; `INVALID_CONFIG` otherwise), `UNASSIGN_OPERATOR`, `APPLY_CANCELLATION_POLICY`, `GET /v1/operator/events/stream`, `Last-Event-ID` replay with compact `tenant.snapshot` fallback, `GET /v1/admin/reports/sessions`, `clientTimestamp` preservation, server-authored version metadata, `quoteSummary` hydration, 3-D Secure shortfall ledger mirroring and 900s default fallback timeout under CAS lease, and `onError` forwarding for operational payment failures and `WEBHOOK_SIGNATURE_INVALID` with `cause`.
  - **Client & React (`@maetek/kinetik-client`, `@maetek/kinetik-react`):** Export `createTauriOfflineQueueBridge`, `isTauriRuntime`, `QueueStatus`, and `QueueRecoveryNotice`; add `subscribeOperatorEvents` and `admin.getSessionReport`; forward `clientTimestamp` in `flushOfflineQueue`; treat non-Kinetik proxy errors as transient and scope permanent session drops to `transition` commands; expand `useCheckoutSessions` with filters, `sortBy`, cursor pagination, and `loadMore`; clear stale quotes synchronously in `useQuote`.
  - **Tokens & UI (`@maetek/kinetik-tokens`, `@maetek/kinetik-ui`):** Scope target CSS presets with `:not([data-kinetik-component])` for brand inheritance; add `KinetikTargetProvider` `brand` prop, `Kinetik.Page` sidebar labels/CSS var, controlled `DynamicProductConfigurator` `values` with synchronous batching, subtotal-before-fees ordering in `QuoteReceiptCard`, native `<dialog>` modal handling and `closeLabel` in `Kinetik.Sheet`, `queuedLabel`/nowrap badge in `Kinetik.StatusBanner`, and customer-ready defaults in `CheckoutOrchestrator`.
  - **CLI & MCP (`@maetek/kinetik-cli`):** Support `ASSIGN_OPERATOR`/`UNASSIGN_OPERATOR` and `serviceTiers` input validation in `simulate`, switch `kinetik_live_reconcile_preview` to `GET /v1/admin/reconciliation`, return compact summaries by default in `kinetik_live_list_sessions`, add `MCP_LIVE_API_UNREACHABLE` diagnostics with redacted URLs, and tighten `KINETIK_UI_TAXONOMY` exhaustiveness.

## 0.5.0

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

## 0.4.0

### Minor Changes

- Add Phases A–D reliability, auditability, and testing features:

  - **Reconciliation sweeper & hold-expiry monitor:** `kinetik.reconcile()`, `GET /v1/admin/reconciliation`, `POST /v1/admin/reconciliation/run`, `ListSessionsOptions` filters (`hasPendingTransition`, `paymentStatus`), `client.admin.getReconciliationReport()` / `runReconciliation()`, and `kinetik reconcile` CLI command. Auto-resumes only unleased transitions inside `maxAutoResumeAgeHours` (default `20`h) and flags older ones, expiring holds (`holdWarningHours`, default `120`h), and captured shortfalls.
  - **Atomic `time_slot_resource` slot capacity enforcement:** `formatSlotSku()`, `StorageAdapter.ensureStockOnHand()` (`ON CONFLICT DO NOTHING` in PostgreSQL), `resolveInventoryTarget()` enforcing `capacityPerSlot`, `minBookingSlots`, and `maxBookingSlots` (`422 INVALID_SLOT_BOOKING`), and `?slotStart=` availability on `GET /v1/catalog/products/:slug`.
  - **Pricing audit records & time-travel replay:** `buildPricingAuditRecord()`, `verifyPricingAuditRecord()` (canonical JSON + SHA-256 digest + optional HMAC-SHA256 signature via Web Crypto), `replaySessionPricing()`, `GET /v1/checkout/sessions/:sessionId/audit`, `POST /v1/admin/sessions/:sessionId/replay`, `client.getSessionAudit()`, `client.admin.replaySession()`, and `kinetik replay`.
  - **Chaos payment fault injection, simulator & rule invariants:** 6 structured fault modes and `getOperationLog()` on `MemoryPaymentAdapter`, `checkRuleInvariants()` and `compareRuleSetRegression()` in `@maetek/kinetik-core`, `kinetik simulate --chaos / --invariants / --candidate`, and 2 new MCP tools (`kinetik_replay_pricing` and `kinetik_check_rule_invariants`, 9 tools total).

## 0.3.1

### Patch Changes

- Fix Stripe incremental authorization handling when final capture exceeds the held amount:

  - `@maetek/kinetik-core`: add optional `shortfallMinor` on `PaymentIntentRecord` and reserve `paymentShortfallMinor` in `RESERVED_CONTEXT_KEYS`.
  - `@maetek/kinetik-server`: support `holdBufferPercent` on `CREATE_PAYMENT_HOLD`, persist/emit `paymentShortfallMinor` / `shortfallMinor` when captures are capped at the authorized hold, and map `PAYMENT_INCREMENT_UNAVAILABLE` / `PAYMENT_INCREMENT_DECLINED` to HTTP `402`.
  - `@maetek/kinetik-payment-stripe`: request `request_incremental_authorization: 'if_available'` and `request_overcapture: 'if_available'` on manual holds, verify eligibility on `latest_charge.payment_method_details.card`, fall back safely via `onExceededHold` (`'capture_authorized'` or `'fail'`) using distinct idempotency key suffixes, and never fall back on `PAYMENT_INDETERMINATE`.

## 0.3.0

### Minor Changes

- Release Wave 1 developer unblocking updates alongside session listing, customer profiles, and multi-IdP OIDC/JWKS auth:

  - Add `listSessions`, `Customer` / `CustomerIdentity` schemas, saved addresses, and `paymentCustomerId` forwarding across `core`, `adapter-memory`, `adapter-postgres`, `payment-stripe`, `server`, `client`, and `react`.
  - Add zero-dependency Web Crypto `createOidcJwksVerifier`, `createMultiIdpAuth`, `createStaticTokenVerifier`, `/v1/customers/me`, and `/v1/admin/customers*` routes in `@maetek/kinetik-server`.
  - Add built-in `cors` option (`boolean | KinetikCorsConfig`) in `@maetek/kinetik-server` handling `OPTIONS` preflight before auth middleware.
  - Fix dark-mode contrast on `KinetikStatusBanner` in `@maetek/kinetik-ui` using CSS custom properties.

## 0.2.1

### Patch Changes

- 071cd13: Pin pricing ruleset versions on quotes (`RECALCULATE_FINAL_QUOTE` now evaluates with the quoted ruleset version) and standardize Kinetik naming and brand assets across packages.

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
