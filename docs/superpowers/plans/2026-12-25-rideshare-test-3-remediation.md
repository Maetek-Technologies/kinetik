# Rideshare Test 3 Remediation Implementation Plan (Waves 1–5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all 23 vetted new findings (`#83`–`#105`) from the third MetroRide end-to-end test (`docs/rideshare-test-3`) across core, storage adapters, eventbus-redis, server, client, React hooks, UI, Tauri offline plugin docs, CLI/MCP, Studio, reference apps, and documentation.

**Architecture:** Staged across 5 waves — day-one breakages (Wave 1), live SSE access revocation & telemetry isolation (Wave 2), author-safety validation, time guards & timestamp skew protection (Wave 3), reporting upgrades, offline `flushedCommands` & MCP simulator fixes (Wave 4), and React stream hooks, reference apps, Studio conflict diff UX, dependency upgrades & rolling-upgrade docs (Wave 5). Every wave leaves `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` green.

**Tech Stack:** TypeScript, pnpm + Turborepo, Biome, Vitest, Zod, Hono, Drizzle ORM + PostgreSQL/PGlite, Stripe SDK, Redis (`ioredis` devDependency for type check), React 19, Tauri v2 + Rust (`tauri-plugin-kinetik`), Changesets.

**Spec:** `/Users/tony/Projects/kinetik/docs/rideshare-test-3/FINDINGS.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-3/KINETIK_REPORT.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-3/PLAN.md`.

## Locked User Decisions

1. **`#94` (`clientTimestamp` future skew):** Default to flagging, not HTTP 400 rejection, so `flushOfflineQueue` never drops legitimate offline driver steps on a slightly fast phone clock. Add `maxClientTimestampFutureSkewSeconds?: number` (default `300`) and `clientTimestampFuturePolicy?: 'flag' | 'reject'` (default `'flag'`) on `KinetikServerConfig`. Under `'flag'`, preserve `clientTimestamp` and set `clientTimestampSkewed: true` on `TransitionHistoryEntry` and `SessionTelemetrySnapshot`; under `'reject'`, throw `HttpError(400, 'VALIDATION_ERROR', ...)`. Enforce at the server boundary (`parseOptionalClientTimestamp` using `this.now()`), NEVER inside `ClientTimestampSchema` (which is reused for query bounds like `createdBefore=2099-...`).
2. **`#85` (Operator capacity state filter):** Server-level `operatorCapacityExcludeStates?: readonly string[]` and `operatorCapacityIncludeStates?: readonly string[]` (mutually exclusive) on `KinetikServerConfig`, passed through `CompareAndSaveSessionOptions.operatorClaim` to both Memory and Postgres adapters. Zero Postgres DDL migration required.
3. **`#84` (Strict effect-param validation):** Use `.strict()` on all 12 closed built-in effects in `packages/core/src/workflow/schema.ts`, with `RECALCULATE_FINAL_QUOTE` accepting `{ allowOperatorMetrics?: boolean, enforceEligibility?: boolean, metadata?: Record<string, unknown> }`. Keep `EMIT_DISPATCH_EVENT`, `SEND_NOTIFICATION`, and `CUSTOM` (requiring non-empty `params.name`) open. Validate `APPLY_CANCELLATION_POLICY.params.referenceState` exists in `workflow.states`. Document validation tightening in changeset/changelog.
4. **Scope & Execution:** Cover all 5 waves (all 23 findings `#83`–`#105`) sequentially using **subagent-driven development**.

## Global Constraints

- **Storage Parity:** Every `StorageAdapter` change in `packages/core/src/adapters/contracts.ts` MUST be implemented identically in `packages/adapter-memory` and `packages/adapter-postgres`. Every Postgres table/column/index change MUST maintain exact 1:1 parity between `packages/adapter-postgres/src/schema.ts` and `packages/adapter-postgres/src/migrations.ts` (enforced by `packages/adapter-postgres/tests/postgres-adapter.test.ts:1713`).
- **Core Purity:** `packages/core` is zero-IO (`zod` sole runtime dep). Never call `Date.now()` or `new Date()` for current time in `core`; pass timestamps as arguments. Library packages never read `process.env`.
- **Payment & Trust Safety:** Never leak `clientSecret` to non-customers; never leak rival operator IDs or telemetry on revoked streams; never let untrusted customers set `session.metadata`; keep `RESERVED_CONTEXT_KEYS` accurate.
- **React/UI & Client Purity:** `@maetek/kinetik-ui/archetypes` must stay React-free; `@maetek/kinetik-client` and `@maetek/kinetik-eventbus-redis` must have zero Node-only/Tauri/ioredis runtime deps (`ioredis` in `devDependencies` only).
- **Build & Typecheck Discipline:** Vitest resolves workspace `@maetek/kinetik-*` from `src/` via `vitest.aliases.ts`, but `typecheck`, `build`, `start`, and `demo` read `dist/`. Run `pnpm --filter <pkg>... build` after modifying upstream packages before running package-level `typecheck`. After EVERY wave, run `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.

## Review Focus

1. **Live SSE revocation (`#93`):** An operator who loses access (via admin `ASSIGN_OPERATOR` reassignment, `UNASSIGN_OPERATOR`, another driver claiming an open offer they were watching, or dynamic `authorizeSession` revocation) MUST NOT receive the revoking transition's new `operatorId` or any subsequent telemetry; stream closes immediately, and `packages/client/src/sse.ts` stops retrying on genuine Kinetik `403`/`404` envelopes.
2. **Concurrent claim serialization with `includeStates` (`#85`):** An in-flight `ASSIGN_OPERATOR` claim sits in `currentState = 'Searching'` with `pendingTransition.outcome.currentState = 'EnRoute'` and `claimingOperatorId = 'drv_A'`; Postgres and Memory MUST match `claimingOperatorId` against `pendingTransition.outcome.currentState`, never `current_state`.
3. **Concurrent GPS telemetry + workflow transition (`#104`):** Continuous `POST /telemetry` writes MUST NOT bump `session.revision` or cause `409 SESSION_CONFLICT` on concurrent `POST /events` on either Memory or Postgres (PGlite), while `getSessionById` / `listSessions` / `listSessionsPage` still return the latest `latestTelemetry`.
4. **Offline queue safety under future clock skew (`#94`):** Under default `'flag'` policy, a phone clock set to 2099 records `clientTimestampSkewed: true` and returns 200/202 (never 400, so `flushOfflineQueue` never drops queued steps), while query bounds like `createdBefore=2099-01-01T00:00:00Z` still work.
5. **Studio atomic pre-flight publish (`#103`):** A stale `RuleSet` or `Workflow` version MUST abort before any `upsertProduct` call executes (zero partial publish), and local edits must remain intact on conflict.

---

## Wave 1 — Day-One Breakages (`#90`, `#97`, `#99`, `#85`)

### Task 1: Fix Ungrouped Postgres Session Report (`#90`)

**Files:**
- Modify: `packages/adapter-postgres/src/storage.ts:895-952` (`summarizeSessions`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts:1493-1540` (`runStorageContractSuite`)

- [ ] **Step 1:** In `summarizeSessions`, make `groupKeySql` `undefined` when `options.groupBy === undefined`. Build `groupByExprs` without `groupKeySql` when ungrouped (`[kinetikSessions.status, kinetikSessions.currentState, paymentStatusSql, currencySql]`), and conditionally omit/avoid constant `GROUP BY ''`. Never pass a non-integer string constant in `GROUP BY`.
- [ ] **Step 2:** Add ungrouped `summarizeSessions('tnt_1')` (with matching rows AND with empty filter result) to `runStorageContractSuite` so both Memory and PGlite verify it.
- [ ] **Step 3:** Verify with `pnpm --filter @maetek/kinetik-adapter-postgres test`.
- [ ] **Step 4:** Commit: `fix(adapter-postgres): omit constant GROUP BY expression for ungrouped session reports`

### Task 2: Remove Fake `'pm_default_card'` Fallback in `CheckoutOrchestrator` (`#97`)

**Files:**
- Modify: `packages/ui/src/checkout-orchestrator.tsx:25-60,175-248` (`CheckoutOrchestratorLabels`, `DefaultPaymentAuthorizationStep`)
- Modify: `apps/customer-app/src/App.tsx:355-370` (wire `defaultPaymentMethodId` from `bridge.payments.selectPaymentMethod()`)
- Test: `packages/ui/tests/components.test.tsx` (update existing calls around lines 473, 537, 567, 607 that expect enabled Authorize button to pass `defaultPaymentMethodId`, plus new tests for missing payment method behavior)
- Test: `apps/customer-app/tests/customer-app.test.tsx`

- [ ] **Step 1:** Add `missingPaymentMethod?: string` to `CheckoutOrchestratorLabels` (do NOT add untracked top-level props without updating `packages/cli/src/taxonomy.ts:214-233`).
- [ ] **Step 2:** In `DefaultPaymentAuthorizationStep`: initialize `useState(defaultPaymentMethodId ?? '')`; in `useEffect`, always sync `setPaymentMethodId(defaultPaymentMethodId ?? '')` when `defaultPaymentMethodId` changes. Compute `trimmedPaymentMethodId = paymentMethodId.trim(); hasPaymentMethod = trimmedPaymentMethodId.length > 0;`.
- [ ] **Step 3:** When neither `renderPaymentMethod` nor `showPaymentMethodInput` is set: render `labels?.paymentMethodSummary ?? 'Payment method on file'` if `hasPaymentMethod`, else render `<p role="status" data-kinetik-payment-method-missing="true">{labels?.missingPaymentMethod ?? 'No payment method selected.'}</p>`. Disable non-`CANCEL` transition buttons when `!hasPaymentMethod` (`disabled={isTransitioning || (!isCancel && (hasPendingPayment || !hasPaymentMethod))}`), and guard `onClick` so non-`CANCEL` never sends empty `paymentMethodId`. Keep `CANCEL` enabled.
- [ ] **Step 4:** In `apps/customer-app/src/App.tsx`, load/pass `defaultPaymentMethodId` using `bridge.payments.selectPaymentMethod()` (synchronously initialized or updated via bridge so initial render in tests works without race).
- [ ] **Step 5:** Update `packages/ui/tests/components.test.tsx` and add tests covering no `'pm_default_card'` fallback, missing message, disabled Authorize button, enabled `CANCEL` button, and re-enabling when payment method is provided.
- [ ] **Step 6:** Verify with `pnpm --filter @maetek/kinetik-ui test && pnpm --filter @maetek/kinetik-customer-app test`.
- [ ] **Step 7:** Commit: `fix(ui): remove pm_default_card fallback and disable payment actions without a payment method`

### Task 3: Fix Mobile `Kinetik.Sheet` Positioning & Width Under `showModal()` (`#99`)

**Files:**
- Modify: `packages/ui/src/primitives/sheet.tsx:167-194`
- Test: `packages/ui/tests/adaptive-primitives.test.tsx:549-682`

- [ ] **Step 1:** In `KinetikSheet` mobile `baseDialogStyle` (`resolvedTarget === 'mobile'`), add `top: 'auto'`, `maxWidth: '100%'`, `maxHeight: 'calc(100dvh - env(safe-area-inset-top, 0px))'`, and `overflowY: 'auto' as const`.
- [ ] **Step 2:** In `web` branch (`sheet.tsx:181-194`), also add `maxHeight: 'calc(100dvh - 32px)'` and `overflowY: 'auto' as const` so tall web dialogs scroll cleanly.
- [ ] **Step 3:** Add inline-style assertions in `adaptive-primitives.test.tsx` verifying mobile sheet styles include `top: 'auto'`, `bottom: '0px'`, `maxWidth: '100%'`, and `overflowY: 'auto'`.
- [ ] **Step 4:** Verify with `pnpm --filter @maetek/kinetik-ui test`.
- [ ] **Step 5:** Commit: `fix(ui): override browser dialog:modal top and max-width styles on mobile Kinetik.Sheet`

### Task 4: State-Filtered Operator Capacity Limit (`#85`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:127-140` (`CompareAndSaveSessionOptions.operatorClaim`)
- Modify: `packages/server/src/types.ts:190-198` (`KinetikServerConfig`)
- Modify: `packages/server/src/kinetik.ts:697-720` (constructor validation & runner config)
- Modify: `packages/server/src/services/transition-runner.ts:125-145,212-230`
- Modify: `packages/adapter-memory/src/storage.ts:304-335`
- Modify: `packages/adapter-postgres/src/storage.ts:710-765`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/operator-assignment.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // CompareAndSaveSessionOptions.operatorClaim
  operatorClaim?: {
    operatorId: string;
    maxActiveSessions: number;
    excludeStates?: readonly string[];
    includeStates?: readonly string[];
  };
  // KinetikServerConfig
  operatorCapacityExcludeStates?: readonly string[];
  operatorCapacityIncludeStates?: readonly string[];
  ```

- [ ] **Step 1:** Validate in `Kinetik` constructor (`kinetik.ts:697`): cannot set both `operatorCapacityExcludeStates` and `operatorCapacityIncludeStates`; each entry must be a non-empty string (throw `KinetikError('INVALID_CONFIG', ...)`).
- [ ] **Step 2:** In `TransitionRunner.start` (`transition-runner.ts:212-225`): determine target state `nextState = transition.outcome.currentState`. Only attach `operatorClaim` when `maxActiveSessionsPerOperator` is set AND `nextSession.status === 'active'` AND `nextState` matches the include/exclude filter.
- [ ] **Step 3:** In BOTH Memory and Postgres adapters, evaluate committed `operatorId` against `session.currentState` AND pending `pendingTransition.claimingOperatorId` against `pendingTransition.outcome.currentState ?? session.currentState`. Parameterize arrays safely in Postgres (`sql` / `inArray` / `notInArray` / `= ANY(...)` / `<> ALL(...)`), keeping `pg_advisory_xact_lock` and partial indexes untouched.
- [ ] **Step 4:** Add tests covering: (a) 1 ride in excluded `AwaitingTip` allows claiming next ride under `maxActiveSessionsPerOperator: 1`, (b) 1 ride in counted `EnRoute` still gets `409 OPERATOR_AT_CAPACITY`, (c) `includeStates: ['EnRoute', 'InProgress']` still serializes two concurrent claims starting from `Searching` (verifying `claimingOperatorId` uses `pendingTransition.outcome.currentState`), (d) invalid config rejected at startup.
- [ ] **Step 5:** Verify Wave 1: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.
- [ ] **Step 6:** Commit: `feat(core,server,adapters): support include/exclude state filters for maxActiveSessionsPerOperator`

---

## Wave 2 — Access Control, Live Streams & Telemetry Isolation (`#93`, `#92`, `#91`, `#104`, `#98`)

### Task 5: Live Session SSE Re-Authorization, Replacement Notices & `authorizeSession` Parity (`#93`, `#92`, `#91`)

**Files:**
- Modify: `packages/server/src/kinetik.ts:476-479,535-545,625-645,971-1025,3547-3575`
- Modify: `packages/server/src/types.ts:199-206` (update `authorizeSession` JSDoc)
- Modify: `packages/client/src/sse.ts:294-319`
- Test: `packages/server/tests/live-streams.test.ts`, `packages/client/tests/client.test.ts`

- [ ] **Step 1:** Add `close: () => void` to `SseStreamWriter` (`kinetik.ts:476-479`) and implement in `createSseResponse` (`kinetik.ts:625-635`) calling `cleanup()` and `try { controller.close(); } catch {}`.
- [ ] **Step 2:** Add helper `getPreviousOperatorId(data: Record<string, unknown>): string | undefined` reading the first executed `ASSIGN_OPERATOR` or `UNASSIGN_OPERATOR` entry's `details.previousOperatorId`.
- [ ] **Step 3:** Add shared `buildOperatorUnavailableEvent(auth, event, postTransitionSession, workflowCache)`:
  - Require `auth.role === 'operator'`, `event.type === 'session.transitioned'`, `this.config.operatorSessionAccess !== 'tenant_wide'`, and string `fromState`/`toState`.
  - `wasAssignedToCaller = previousOperatorId === auth.userId`.
  - `wasOpenOfferLost = previousOperatorId === undefined && isStateClaimableByOperator(workflow, fromState) && (!isStateClaimableByOperator(workflow, toState) || hasExecutedAssignOperator(event.data))`.
  - If `this.config.authorizeSession` is configured, evaluate it against a reconstructed pre-transition view (`withoutPending(postTransitionSession)` with `currentState: fromState`, `status` from `workflow?.states[fromState]?.terminal`, and `operatorId`/`context.operatorId` restored to `previousOperatorId` or deleted when `undefined`), failing closed on error.
  - Return redacted `{ id: event.id, type: 'session.unavailable', tenantId: event.tenantId, sessionId: event.sessionId, timestamp: event.timestamp, data: { sessionId: event.sessionId, fromState, toState } }`.
  - Delegate `filterOperatorStreamEvent` (`kinetik.ts:971-1019`) to this helper when `!allowed`.
- [ ] **Step 4:** In `GET /v1/checkout/sessions/:sessionId/stream` (`kinetik.ts:3547-3575`): compute `needsLiveAuthCheck = Boolean(this.config.authorizeSession) || (auth.role === 'operator' && this.config.operatorSessionAccess !== 'tenant_wide')`. When `false`, forward synchronously with `stripClientSecret(event.data)` for non-customers. When `true`, serialize events through an async FIFO queue with per-stream `workflowCache` and `closed` flag; re-fetch `latest = await this.config.storage.getSessionById(auth.tenantId, sessionId)` and re-check `canAccessSession(auth, latest, 'stream', workflowCache)` (fail closed); on revocation emit at most one redacted `session.unavailable` (never the revoking transition or rival telemetry), set `closed = true`, and call `writer.close()`.
- [ ] **Step 5:** In `packages/client/src/sse.ts:294-319`, break out of retry loop and transition to `'closed'` on genuine Kinetik `403`/`404` JSON error envelopes (`code !== 'STREAM_ERROR' && code !== 'INVALID_RESPONSE' && code !== 'REQUEST_FAILED'`), preserving retry on proxy/network errors.
- [ ] **Step 6:** Add tests covering reassignment (`ASSIGN_OPERATOR` and `[UNASSIGN_OPERATOR, ASSIGN_OPERATOR]`), unassigned operator watching open offer when rival claims, unrelated operator NOT receiving `session.unavailable` on reassignment, `authorizeSession` allow/deny + dynamic revocation, `Last-Event-ID` replay, and client SSE stopping on genuine Kinetik `404` while retrying proxy HTML `404`.
- [ ] **Step 7:** Verify with `pnpm --filter @maetek/kinetik-server exec vitest run tests/live-streams.test.ts && pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 8:** Commit: `fix(server,client): enforce live session SSE revocation, emit replacement unavailable notices, and support authorizeSession`

### Task 6: Decouple Telemetry Persistence from Session `revision` (`#104`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:190-220` (`StorageAdapter.saveSessionTelemetry?`)
- Modify: `packages/adapter-memory/src/storage.ts`
- Modify: `packages/adapter-postgres/src/schema.ts` (add `kinetikSessionTelemetry` table & include in `kinetikSchema`)
- Modify: `packages/adapter-postgres/src/migrations.ts` (add identical `CREATE TABLE IF NOT EXISTS kinetik_session_telemetry ...`)
- Modify: `packages/adapter-postgres/src/storage.ts` (implement `saveSessionTelemetry` + `LEFT JOIN` merge in `getSessionById`, `listSessions`, `listSessionsPage`)
- Modify: `packages/server/src/kinetik.ts:3515-3540`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/telemetry-and-quotes.test.ts`

**Interfaces:**
- Produces: `StorageAdapter.saveSessionTelemetry?(tenantId: string, sessionId: string, telemetry: SessionTelemetrySnapshot): Promise<void>;`

- [ ] **Step 1:** Memory adapter: add `sessionTelemetry` nested map; `saveSessionTelemetry` writes only if session exists without touching `revision`; merge in `getSessionById`, `listSessions`, `listSessionsPage` preferring newer timestamp over legacy `session.latestTelemetry`.
- [ ] **Step 2:** Postgres adapter: add `kinetik_session_telemetry (tenant_id text NOT NULL, session_id text NOT NULL, payload jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id, session_id))` identically to `schema.ts` (exported & in `kinetikSchema`) and `migrations.ts`. Implement `saveSessionTelemetry` via `INSERT ... SELECT ... FROM kinetik_sessions ... ON CONFLICT DO UPDATE`, and `LEFT JOIN kinetik_session_telemetry` in `getSessionById`, `listSessions`, `listSessionsPage` preferring newer timestamp over legacy `payload.latestTelemetry`.
- [ ] **Step 3:** Server (`kinetik.ts:3515-3540`): use `storage.saveSessionTelemetry` when available (best-effort `.catch(() => {})`, safe even during active `pendingTransition`); keep existing `if (!session.pendingTransition) compareAndSaveSession(...)` fallback for third-party adapters lacking it.
- [ ] **Step 4:** Update `telemetry-and-quotes.test.ts:446-495` and add concurrent telemetry + transition stress test on both Memory and PGlite asserting 0 `SESSION_CONFLICT` errors and latest telemetry preserved.
- [ ] **Step 5:** Verify with `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts`.
- [ ] **Step 6:** Commit: `fix(core,adapters,server): isolate session telemetry writes from session revision`

### Task 7: Add `metrics` to `quoteSummary` and Hydrate `quoteSummary` in Stream Snapshots (`#98`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:500-509` (`SessionQuoteSummarySchema`)
- Modify: `packages/server/src/kinetik.ts:456-465,558-588,904-969,3547-3570`
- Modify: `packages/react/src/use-checkout-session.ts:253-270`
- Test: `packages/client/tests/client.test.ts:710-738`, `packages/server/tests/live-streams.test.ts`, `packages/react/tests/hooks.test.tsx`

- [ ] **Step 1:** Add `metrics: z.record(z.string(), z.unknown()).optional()` to `SessionQuoteSummarySchema`.
- [ ] **Step 2:** Copy `quote.cartContext.metrics` in `toQuoteSummary` (`kinetik.ts:456-465`) when defined.
- [ ] **Step 3:** Include `quoteSummary: stripClientSecret(session.quoteSummary)` in `toCompactSessionSummary` (`kinetik.ts:558-588`) when defined; batch-hydrate legacy sessions via `hydrateSessionQuoteSummaries` in `buildCompactTenantSnapshot` (`kinetik.ts:904-969`) and on `GET /v1/checkout/sessions/:sessionId/stream` (`kinetik.ts:3550`).
- [ ] **Step 4:** In `packages/react/src/use-checkout-session.ts:253-270`, hydrate `setQuoteSummary(snapshotSession.quoteSummary)` on `session.snapshot`.
- [ ] **Step 5:** Update `packages/client/tests/client.test.ts:727-734` to expect `metrics: { distanceMiles: 3 }`, and add snapshot tests.
- [ ] **Step 6:** Verify Wave 2: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.
- [ ] **Step 7:** Commit: `feat(core,server,react): include quote metrics in quoteSummary and hydrate quoteSummary in stream snapshots`

---

## Wave 3 — Author-Safety Validation, Time Guards & Timestamp Bounds (`#84`, `#86`, `#94`)

### Task 8: Validate Built-In Effect `params` & `referenceState` in Core (`#84`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:10-40,122-324`
- Test: `packages/core/tests/workflow.test.ts`, `packages/cli/tests/validate-and-simulate.test.ts`
- Update: `packages/server/tests/cancellation-policy.test.ts:578-587`, `packages/server/tests/shortfall-and-multi-refund.test.ts:751`

**Built-In Effect Parameter Schemas (strict on 12 closed effects; open on 3):**
1. `CREATE_PAYMENT_HOLD`: `z.object({ holdBufferPercent: z.number().finite().min(0).max(500).optional(), autoProvisionCustomer: z.boolean().optional() }).strict()`
2. `CAPTURE_PAYMENT`: `z.object({ autoProvisionCustomer: z.boolean().optional() }).strict()`
3. `COLLECT_PAYMENT_SHORTFALL`: `z.object({ onFailure: z.enum(['fail', 'record_shortfall']).optional(), onRequiresAction: z.enum(['wait', 'record_shortfall']).optional(), requiresActionTimeoutSeconds: z.number().finite().positive().optional(), autoProvisionCustomer: z.boolean().optional() }).strict()`
4. `RELEASE_PAYMENT_HOLD`: `z.object({ reason: z.string().min(1).optional() }).strict()`
5. `APPLY_CANCELLATION_POLICY`: `z.object({ mode: z.enum(['cancel', 'no_show']).optional(), chargeActors: z.array(WorkflowActorRoleSchema).optional(), referenceState: z.string().min(1).optional(), freeWindowSeconds: z.number().int().min(0).optional(), feeMinor: z.number().int().min(0).optional(), noShowFeeMinor: z.number().int().min(0).optional(), noShowWaitSeconds: z.number().int().min(0).optional(), onEarlyNoShow: z.enum(['release', 'reject']).optional(), reason: z.string().min(1).optional() }).strict()`
6. `REFUND_PAYMENT`: `z.object({ amountMinor: z.number().int().positive().optional(), reason: z.string().min(1).optional() }).strict()`
7. `ASSIGN_OPERATOR`: `z.object({ operatorId: z.string().min(1).optional(), allowReassign: z.boolean().optional() }).strict()`
8. `UNASSIGN_OPERATOR`: `z.object({}).strict()`
9. `RECALCULATE_FINAL_QUOTE`: `z.object({ allowOperatorMetrics: z.boolean().optional(), enforceEligibility: z.boolean().optional(), metadata: z.record(z.string(), z.unknown()).optional() }).strict()`
10. `RESERVE_INVENTORY`: `z.object({ ttlSeconds: z.number().int().min(0).optional(), slotStart: z.string().min(1).optional() }).strict()`
11. `RELEASE_INVENTORY`: `z.object({}).strict()`
12. `COMMIT_INVENTORY`: `z.object({}).strict()`
13. `EMIT_DISPATCH_EVENT`: open (`z.record(z.string(), z.unknown())`)
14. `SEND_NOTIFICATION`: open (`z.record(z.string(), z.unknown())`)
15. `CUSTOM`: open (`params.name` validated in `validate.ts` / CLI to preserve `MISSING_CUSTOM_EFFECT_NAME`)

- [ ] **Step 1:** Validate built-in effect params inside `validateWorkflowGraph()` across all `onEnterEffects`, `onExitEffects`, and `transition.effects`, reporting crisp `WorkflowValidationIssue` paths and codes (`INVALID_EFFECT_PARAMS`, `UNKNOWN_EFFECT_REFERENCE_STATE` when `APPLY_CANCELLATION_POLICY.params.referenceState` is missing from `workflow.states`). This preserves `WorkflowEffect` TS typing and CLI `MISSING_CUSTOM_EFFECT_NAME` behavior.
- [ ] **Step 2:** Verify all existing workflows across `examples/`, `packages/`, and `apps/` pass cleanly (update the 2 server tests expecting `validateWorkflow` to accept invalid params; keep direct `executeEffects` defense-in-depth assertions).
- [ ] **Step 3:** Add comprehensive tests in `packages/core/tests/workflow.test.ts` and `packages/cli/tests/validate-and-simulate.test.ts`.
- [ ] **Step 4:** Verify with `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-cli test && pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5:** Commit: `feat(core): validate built-in workflow effect params and referenceState`

### Task 9: Early No-Show Rejection Option & Pure Time Facts for Workflow Guards (`#86`)

**Files:**
- Modify: `packages/core/src/workflow/engine.ts:144-225,324-365,420-430`
- Modify: `packages/server/src/kinetik.ts:1549,1634,1691,1741,3453`
- Modify: `packages/server/src/services/effect-executor.ts:1425-1565`
- Modify: `packages/server/src/errors.ts` (map `NO_SHOW_WAIT_NOT_ELAPSED` to HTTP `422`)
- Test: `packages/core/tests/workflow.test.ts`, `packages/server/tests/cancellation-policy.test.ts`

- [ ] **Step 1:** In `buildGuardContext(session, actor, payload, timestamp?)`, expose `enteredAt = session.stateEnteredAt ?? session.history[session.history.length - 1]?.timestamp ?? session.createdAt`, `session.stateEnteredAt`, `session.createdAt`, `session.stateTimeoutAt`, and when `timestamp` is valid ISO: `session.elapsedInStateSeconds`, `session.elapsedSinceCreatedSeconds`, and `timing: { now: timestamp, stateEnteredAt: enteredAt, elapsedInStateSeconds, elapsedSinceCreatedSeconds }`. Never call `Date.now()` in `core`.
- [ ] **Step 2:** Accept optional `timestamp?: string` on `canTransition` (`request`) and `getAvailableTransitions` (5th arg). Pass `this.now()` / `timestamp` / `pending.startedAt` at all 5 call sites in `kinetik.ts`.
- [ ] **Step 3:** In `effect-executor.ts` `APPLY_CANCELLATION_POLICY`, support `onEarlyNoShow?: 'release' | 'reject'` (default `'release'`). Check early no-show rejection before `if (!paymentIntentId)` early return when `mode === 'no_show' && withinGraceWindow && onEarlyNoShow === 'reject'`, throwing `KinetikError('NO_SHOW_WAIT_NOT_ELAPSED', ..., { elapsedSeconds, noShowWaitSeconds, remainingSeconds })` mapped to HTTP `422` in `errors.ts`.
- [ ] **Step 4:** Add core guard tests and server `onEarlyNoShow: 'reject'` tests (verifying hold stays intact and succeeds after wait window, while default `'release'` remains backward compatible).
- [ ] **Step 5:** Verify with `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-server exec vitest run tests/cancellation-policy.test.ts`.
- [ ] **Step 6:** Commit: `feat(core,server): add elapsed time facts to workflow guards and onEarlyNoShow reject option`

### Task 10: Guard Future-Skewed Offline `clientTimestamp` (`#94`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:363-376,438-446` (`clientTimestampSkewed?: boolean` on `TransitionHistoryEntrySchema` and `SessionTelemetrySnapshotSchema`)
- Modify: `packages/core/src/workflow/engine.ts:445-465` (propagate `request.clientTimestampSkewed` onto `historyEntry` when `true`)
- Modify: `packages/core/src/workflow/types.ts` (or wherever `TransitionRequest` lives: add `clientTimestampSkewed?: boolean`)
- Modify: `packages/server/src/types.ts` (`maxClientTimestampFutureSkewSeconds?: number`, `clientTimestampFuturePolicy?: 'flag' | 'reject'`)
- Modify: `packages/server/src/kinetik.ts:98-118,697-720,3390,3478,3527`
- Test: `packages/server/tests/telemetry-and-quotes.test.ts`

- [ ] **Step 1:** Validate `maxClientTimestampFutureSkewSeconds` (default `300`, non-negative finite number or `Infinity`) and `clientTimestampFuturePolicy` (default `'flag'`, `'flag' | 'reject'`) in `Kinetik` constructor.
- [ ] **Step 2:** Update `parseOptionalClientTimestamp(raw, nowIso, maxFutureSkewSeconds, policy)` to return `{ clientTimestamp?: string; clientTimestampSkewed?: boolean }`. Do NOT alter `ClientTimestampSchema` or `parseOptionalIsoQueryBound` (`createdBefore=2099-...` must keep working).
- [ ] **Step 3:** Thread `clientTimestampSkewed` through `dispatchEventInternal` / `transitionSession` and `/telemetry`.
- [ ] **Step 4:** Add tests for default `'flag'` (2099 accepted with `clientTimestampSkewed: true`), `'reject'` (400 `VALIDATION_ERROR` for 2099, accepts within tolerance), past/normal timestamps omitting `clientTimestampSkewed`, and `createdBefore=2099-01-01T00:00:00Z` query succeeding.
- [ ] **Step 5:** Verify Wave 3: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.
- [ ] **Step 6:** Commit: `feat(core,server): flag or reject future-skewed offline clientTimestamp values`

---

## Wave 4 — Reporting Upgrades, Offline Sync & MCP Simulator (`#95`, `#101`, `#105`, `#100`, `#87`, `#88`)

### Task 11: Add `tipMinor` Totals & Operator Self-Report Endpoint (`#95`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:86-101` (`SessionCurrencyTotals.tipMinor`)
- Modify: `packages/adapter-memory/src/storage.ts:485-530`
- Modify: `packages/adapter-postgres/src/storage.ts:895-960`
- Modify: `packages/server/src/kinetik.ts:2365-2395` (`GET /v1/operator/reports/sessions`)
- Modify: `packages/client/src/client.ts:440-455` (`getOperatorSessionReport`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/list-sessions.test.ts`, `packages/client/tests/client.test.ts`

- [ ] **Step 1:** Add `tipMinor: number` (default `0`) to `SessionCurrencyTotals`; aggregate non-negative finite `context.tipMinor` identically in Memory and Postgres (`CASE WHEN jsonb_typeof(...) = 'number' AND ... >= 0 THEN ... ELSE 0 END`).
- [ ] **Step 2:** Add `GET /v1/operator/reports/sessions` gated by `auth.role === 'operator' || isBackOfficeRole(auth.role)` (else `403 OPERATOR_REQUIRED`). For `operator`, reject mismatched `operatorId` or any `customerId` query param with `403 FORBIDDEN` and unconditionally pin `operatorId: auth.userId`.
- [ ] **Step 3:** Add `client.getOperatorSessionReport(options?)`.
- [ ] **Step 4:** Update exact `toEqual` currency snapshots and add tip + operator isolation tests.
- [ ] **Step 5:** Verify with `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/list-sessions.test.ts && pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 6:** Commit: `feat(core,adapters,server,client): include tipMinor in session reports and add operator self-report endpoint`

### Task 12: Session `metadata`, Inclusion/Exclusion Filters & Expanded Report `groupBy` (`#101`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:510-544` (`SessionMetadataValueSchema`, `SessionMetadataSchema`, `CheckoutSessionSchema.metadata?`)
- Modify: `packages/core/src/workflow/engine.ts` (`createCheckoutSession` accepts optional `metadata`)
- Modify: `packages/core/src/adapters/contracts.ts:42-84` (`SessionSummaryGroupBy`, `ListSessionsOptions.metadata?`, `ListSessionsOptions.excludeMetadata?`)
- Modify: `packages/adapter-memory/src/storage.ts:340-410,505-545`
- Modify: `packages/adapter-postgres/src/storage.ts:785-845,895-955`
- Modify: `packages/server/src/kinetik.ts:143-225,2365-2395,2700-2770`
- Modify: `packages/client/src/types.ts:127-136`, `packages/client/src/client.ts` (`appendSessionFilterParams`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/list-sessions.test.ts`, `packages/client/tests/client.test.ts`

- [ ] **Step 1:** Add `SessionMetadataValueSchema = z.union([z.string(), z.number().finite(), z.boolean()])`, `SessionMetadataSchema` (key regex `/^[A-Za-z0-9_.-]{1,64}$/`, forbidding `__proto__`, `constructor`, `prototype`), and `CheckoutSessionSchema.metadata?`.
- [ ] **Step 2:** On `POST /v1/checkout/sessions`, allow `metadata` only for `isBackOfficeRole(auth.role)` (throw `403 FORBIDDEN` for `customer` or `operator`).
- [ ] **Step 3:** Expand `SessionSummaryGroupBy = 'operatorId' | 'productId' | 'status' | 'state' | 'day'` (`day` = UTC `YYYY-MM-DD` of `createdAt`).
- [ ] **Step 4:** Add `metadata` and `excludeMetadata` filters to `ListSessionsOptions` (inherited by `SummarizeSessionsOptions`), parsed from `metadata.<k>` / `excludeMetadata.<k>` query params (max 20 entries, strict key regex, parameterized SQL — NEVER `sql.raw`; `IS DISTINCT FROM` for exclusion so missing metadata passes!).
- [ ] **Step 5:** Update client `CreateSessionRequest` and query serializer; add full Memory + PGlite + server + client tests.
- [ ] **Step 6:** Verify with `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/list-sessions.test.ts && pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 7:** Commit: `feat(core,adapters,server,client): add session metadata, include/exclude report filters, and status/state/day groupBy`

### Task 13: Offline Queue `flushedCommands` & Tauri Recovery Documentation (`#105`, `#100`)

**Files:**
- Modify: `packages/client/src/offline.ts:68-73,182-269`
- Test: `packages/client/tests/offline.test.ts`
- Modify: `crates/tauri-plugin-kinetik/README.md`, `packages/client/README.md`, `docs/DEVELOPERS_GUIDE.md` (§6C)

- [ ] **Step 1:** Add `flushedCommands: QueuedOperatorCommand[]` to `FlushResult` (keep `flushed: number` unchanged), pushing `cloneCommand(command)` right after `await queue.ack(command.idempotencyKey)` and returning on both completion and transient-error paths (`[]` on empty queue).
- [ ] **Step 2:** Add unit tests covering full flush, mixed flush + permanent drop, partial flush halted by transient error (exact FIFO order, `flushedCommands.length === flushed`), and empty queue.
- [ ] **Step 3:** Document in `crates/tauri-plugin-kinetik/README.md`, `packages/client/README.md`, and `docs/DEVELOPERS_GUIDE.md` §6C that `kinetik://offline-queue-recovered` emits during plugin `setup()` before WebView JS listeners exist, and apps MUST call `bridge.getQueueStatus()` on mount.
- [ ] **Step 4:** Verify with `pnpm --filter @maetek/kinetik-client test && cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`.
- [ ] **Step 5:** Commit: `feat(client,docs): return flushedCommands from flushOfflineQueue and document getQueueStatus startup check`

### Task 14: MCP Workflow Simulator Eligibility Gate & Concise Failure Output (`#87`, `#88`)

**Files:**
- Modify: `packages/cli/src/commands/simulate.ts:171-294`
- Modify: `packages/cli/src/mcp.ts:220-265,770-810`
- Modify: `packages/cli/README.md`
- Test: `packages/cli/tests/mcp.test.ts`, `packages/cli/tests/validate-and-simulate.test.ts`

- [ ] **Step 1:** In `runSimulateInProcess`, when `spec.workflow` is defined and `!quote.eligible`, skip session creation/transitions and return `{ ok: false, command: 'simulate', error: { message: \`Cannot simulate workflow: quote is ineligible (\${reasons})\` }, quote }`. Keep pricing-only simulation (`!spec.workflow`) returning `ok: true` with `eligible: false`.
- [ ] **Step 2:** In `kinetik_simulate_workflow` (`mcp.ts:798-806`), omit `quote.trace` when `!includeTraces && result.quote && result.quote.eligible` (even on workflow transition failure), retaining trace on ineligible quotes or when `includeTraces: true`. When `!result.ok && result.workflowRun?.error`, order `error` and `workflowRun` BEFORE `quote` in the serialized response.
- [ ] **Step 3:** Update tool descriptions in `mcp.ts` and `packages/cli/README.md`; add tests for all 4 cases.
- [ ] **Step 4:** Verify Wave 4: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.
- [ ] **Step 5:** Commit: `fix(cli): block workflow simulation on ineligible quotes and omit pricing trace on workflow failures`

---

## Wave 5 — React Hooks, Reference Apps, Studio Conflict UX, Redis/Deps & Docs (`#96`, `#103`, `#89`, `#83`, `#102`)

### Task 15: React Stream Hooks (`useOperatorEvents`, `useTenantEvents`) & Reference App Adoption (`#96`)

**Files:**
- Create: `packages/react/src/use-event-stream.ts`
- Modify: `packages/react/src/index.ts`
- Modify: `apps/operator-app/src/App.tsx:180-220`
- Modify: `examples/rideshare-reference/src/metroride-config.ts:408-588`
- Modify: `examples/rideshare-reference/src/app.ts:40-60,140-264`
- Test: `packages/react/tests/hooks.test.tsx`, `apps/operator-app/tests/`, `examples/rideshare-reference/tests/rideshare-reference.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface UseEventStreamOptions {
    enabled?: boolean;
    types?: readonly KinetikStreamEventType[];
    lastEventId?: string;
    idleTimeoutMs?: number;
    onEvent?: (event: KinetikStreamEvent) => void;
    onError?: (error: Error) => void;
  }
  export interface UseEventStreamResult {
    connectionState: SseConnectionState;
    latestEvent: KinetikStreamEvent | null;
    error: Error | null;
    reconnect: () => void;
  }
  export function useOperatorEvents(options?: UseEventStreamOptions): UseEventStreamResult;
  export function useTenantEvents(options?: UseEventStreamOptions): UseEventStreamResult;
  ```

- [ ] **Step 1:** Implement `useOperatorEvents` and `useTenantEvents` sharing an internal `useEventStream` helper that stabilizes `types` via joined key and keeps `onEvent`/`onError` in refs. Export from `packages/react/src/index.ts`.
- [ ] **Step 2:** Wire `apps/operator-app/src/App.tsx` live mode to `useOperatorEvents` / `subscribeOperatorEvents` (refreshing on `session.created`, `session.transitioned`, `session.unavailable`, `tenant.snapshot`).
- [ ] **Step 3:** Add `OPERATOR_UNASSIGNED` (`DispatchMatch -> PreAuthHold` with `{ type: 'UNASSIGN_OPERATOR' }`, guarded to assigned operator or admin/system) to `examples/rideshare-reference/src/metroride-config.ts`, and pass `maxActiveSessionsPerOperator: options.maxActiveSessionsPerOperator ?? 1` in `examples/rideshare-reference/src/app.ts`.
- [ ] **Step 4:** Add/update tests in `react`, `operator-app`, `rideshare-reference`, and verify `customer-app`.
- [ ] **Step 5:** Commit: `feat(react,operator-app,example-rideshare): add stream hooks and exercise UNASSIGN_OPERATOR and operator limits`

### Task 16: Studio Pre-Flight Version Checks & Non-Destructive Conflict Diff UI (`#103`)

**Files:**
- Create: `apps/studio-app/src/utils/publish-diff.ts`
- Modify: `apps/studio-app/src/App.tsx:190-210,310-425,645-680`
- Test: `apps/studio-app/tests/publish-concurrency.test.tsx`

- [ ] **Step 1:** Create pure `publish-diff.ts` producing structured conflict descriptors and human-readable field/rule/state diffs between local and remote artifacts.
- [ ] **Step 2:** In `publishWorkspace` (when `!force`), pre-flight fetch all remote products, rulesets, and workflows via `Promise.all` before calling ANY `upsert*`. Abort on any drift, collecting all conflicts and preserving local state. Catch residual TOCTOU `409 VERSION_CONFLICT` with the same diff UI.
- [ ] **Step 3:** Render non-destructive conflict UI with diffs and actions: **Rebase My Changes onto Latest Versions**, **Copy My Changes (JSON)**, **Discard Local & Reload Latest** (in-app confirmation step), and **Force Publish Overwrite** (in-app confirmation step).
- [ ] **Step 4:** Extend `publish-concurrency.test.tsx` to assert zero `upsertProduct` calls on stale `RuleSet`, diff rendering, Rebase workflow, and Reload confirmation protection.
- [ ] **Step 5:** Verify with `pnpm --filter @maetek/kinetik-studio-app test`.
- [ ] **Step 6:** Commit: `fix(studio): pre-flight check all artifact versions before publish and show non-destructive conflict diffs`

### Task 17: Fix `ioredis` `xrange` Type & Upgrade `@hono/node-server` + `vitest` (`#89`, `#83`)

**Files:**
- Modify: `packages/eventbus-redis/src/types.ts:5-18`
- Modify: `packages/eventbus-redis/package.json` (add `ioredis` to `devDependencies` ONLY)
- Modify: `packages/eventbus-redis/tests/redis-event-bus.test.ts` (compile-time assignability test against real `import type Redis from 'ioredis'`)
- Modify: `packages/cli/tests/docs-snippets.test.ts:81-91` (resolve real `ioredis` types instead of fake stub)
- Modify: `examples/rideshare-reference/package.json:25` (`"@hono/node-server": "^2.1.3"`)
- Modify: `package.json:23` (upgrade `"vitest"` to `^4.x`, aligning peer deps if needed)
- Regenerate `pnpm-lock.yaml` via `pnpm install`

- [ ] **Step 1:** Narrow `RedisPublisherLike.xrange?` to `(key: string, start: string, end: string): Promise<RedisStreamEntry[]>`. Add `ioredis` as `devDependency` in `packages/eventbus-redis/package.json` and add compile-time type test in `redis-event-bus.test.ts`.
- [ ] **Step 2:** Replace fake `declare module 'ioredis'` stub in `packages/cli/tests/docs-snippets.test.ts` with real `ioredis` declarations.
- [ ] **Step 3:** Bump `@hono/node-server` to `^2.1.3` in `examples/rideshare-reference/package.json` and `vitest` to `^4.x` in root `package.json`. Run `pnpm install` (only this step with `BypassSandbox: true` if needed for registry access).
- [ ] **Step 4:** Verify `pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm --filter @maetek/kinetik-cli exec vitest run tests/docs-snippets.test.ts`.
- [ ] **Step 5:** Commit: `chore(eventbus-redis,deps): align xrange type with ioredis and upgrade @hono/node-server and vitest`

### Task 18: Rolling-Upgrade Docs, Guide Sync, Changesets & Final Verification (`#102`)

**Files:**
- Modify: `docs/DEVELOPERS_GUIDE.md` (add **Rolling Upgrades & Definition Compatibility** after line 441; sync all new APIs/options from Waves 1–5)
- Modify: `deploy/README.md` (add rolling-upgrade & rollback order note)
- Regenerate: `apps/web/src/data/generated-docs.ts` and `apps/web/public/llms.txt` via `pnpm --filter @maetek/kinetik-web generate:docs`
- Create: `.changeset/rideshare-test-3-remediation.md` (document all affected packages and explicitly call out `#84` validation tightening)

- [ ] **Step 1:** Update `docs/DEVELOPERS_GUIDE.md` and `deploy/README.md` with rolling-upgrade order (additive DB migrations → replace all servers → publish workflows/rulesets using new features; reverse before rollback) plus all new options/endpoints/hooks.
- [ ] **Step 2:** Run `pnpm --filter @maetek/kinetik-web generate:docs`.
- [ ] **Step 3:** Create `.changeset/rideshare-test-3-remediation.md`.
- [ ] **Step 4:** Run full verification:
  - `pnpm build`
  - `pnpm typecheck`
  - `pnpm lint`
  - `pnpm test`
  - `pnpm --filter @maetek/kinetik-cli exec vitest run tests/docs-snippets.test.ts`
  - `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`
- [ ] **Step 5:** Commit: `docs: document rolling upgrades, sync guide/web docs, and add changeset for rideshare-test-3 remediation`
