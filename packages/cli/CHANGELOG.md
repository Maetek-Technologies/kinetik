# @maetek/kinetik-cli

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
