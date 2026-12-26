---
"@maetek/kinetik-core": minor
"@maetek/kinetik-adapter-memory": minor
"@maetek/kinetik-adapter-postgres": minor
"@maetek/kinetik-server": minor
"@maetek/kinetik-client": minor
"@maetek/kinetik-react": minor
"@maetek/kinetik-ui": minor
"@maetek/kinetik-cli": minor
---

Remediate MetroRide Test-4 findings (`#106`–`#126`):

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
