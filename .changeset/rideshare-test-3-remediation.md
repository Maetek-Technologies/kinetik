---
'@maetek/kinetik-core': minor
'@maetek/kinetik-adapter-memory': minor
'@maetek/kinetik-adapter-postgres': minor
'@maetek/kinetik-eventbus-redis': patch
'@maetek/kinetik-server': minor
'@maetek/kinetik-client': minor
'@maetek/kinetik-react': minor
'@maetek/kinetik-ui': minor
'@maetek/kinetik-cli': patch
---

Remediate rideshare-test-3 findings across workflow validation, adapters, live SSE authorization, telemetry isolation, reporting, client/React/UI SDKs, and CLI simulation:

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
