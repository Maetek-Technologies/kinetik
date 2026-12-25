# Rideshare Test 2 Remediation Implementation Plan (Waves 1–6)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all 33 remaining actionable findings from the second MetroRide end-to-end test (`docs/rideshare-test-2`) across core, storage adapters, Stripe, server, client, React hooks, UI, tokens, Tauri offline plugin, CLI/MCP, Studio, and docs.

**Architecture:** Staged across 6 waves — P0 safety hotfixes (Wave 1), shortfall 3DS resolution (Wave 2), driver assignment/concurrency/streams (Wave 3), built-in cancellation policy, offline timestamps, version audit metadata, and reporting (Wave 4), CLI/validator/simulator/`auditor` role/MCP polish (Wave 5), and UI/theming/Tauri bridge/Studio upgrades + docs/changesets/verification (Wave 6). Every wave leaves `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `cargo test` green.

**Tech Stack:** TypeScript, pnpm + Turborepo, Biome, Vitest, Zod, Hono, Drizzle ORM + PostgreSQL/PGlite, Stripe SDK, Redis, React 19, Tauri v2 + Rust (`tauri-plugin-kinetik`), Changesets.

**Spec:** `/Users/tony/Projects/kinetik/docs/rideshare-test-2/FINDINGS.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-2/KINETIK_REPORT.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-2/PLAN.md`.

**Already Closed on `HEAD` (`f8a40bb`):** `#49`, `#50`, `#51` (closed by `aa74c02`; formatting portion of `#53` closed by `476fe0b`). Remaining **33 actionable items** (`#38`, `#39`, `#52`, `#53` CI/release guard, `#54`–`#82`) are covered below.

**Locked User Decisions:**
1. Execute all 6 waves sequentially with subagent-driven development.
2. `#61`: Support opt-in per-effect `requiresActionTimeoutSeconds` and `onRequiresAction: 'wait' | 'record_shortfall'`, with a **900-second (15-minute) server default** when `onFailure: 'record_shortfall'` is configured.
3. `#58`: Introduce a dedicated **`'auditor'`** read-only role (`KinetikAuthRole = WorkflowActorRole | 'auditor'`) rather than a boolean flag.
4. `#70`: Export `createTauriOfflineQueueBridge(invoke)` and `isTauriRuntime()` directly from **`@maetek/kinetik-client`** (no new npm package; zero runtime dependency on `@tauri-apps/api`).

## Global Constraints

- **Storage Parity:** Every `StorageAdapter` change in `packages/core/src/adapters/contracts.ts` MUST be implemented identically in `packages/adapter-memory` and `packages/adapter-postgres`. Every Postgres schema change MUST keep 1:1 parity between `packages/adapter-postgres/src/schema.ts` and `packages/adapter-postgres/src/migrations.ts` (enforced by `packages/adapter-postgres/tests/postgres-adapter.test.ts`).
- **Core Purity:** `packages/core` is zero-IO (`zod` sole runtime dep); timestamps and IDs are passed as arguments; never read `process.env` in library packages.
- **Payment & Trust Safety:**
  - Any irreversible external effect MUST be listed in `EXTERNAL_EFFECTS` (`packages/server/src/services/transition-runner.ts`).
  - Any server-managed context field MUST be listed in `RESERVED_CONTEXT_KEYS` (`packages/core/src/workflow/schema.ts`).
  - Server receipt `timestamp` (`this.now()`) remains authoritative for state transitions, pricing, timeouts, and cancellation grace windows; never trust client-supplied timestamps for business-rule windows.
  - `clientSecret` goes only to the owning customer and is never stored or logged; Stripe internal IDs (`cus_*`, `pi_*`, `pm_*`, `sess_...`, idempotency keys) must never leak in client-facing error responses.
- **React/UI Purity & Archetypes:** `@maetek/kinetik-ui/archetypes` must stay free of React; `@maetek/kinetik-client` must stay isomorphic (zero Node-only or Tauri runtime deps).
- **Build & Test Discipline:** Root `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml` must pass. Remember `typecheck` reads `dist/`, so build upstream packages (`pnpm --filter <pkg>... build`) before running package-level `typecheck`.

## Review Focus

1. Proxy HTML/non-Kinetik JSON 403/404 responses during offline flush must NEVER drop queued commands (`#72`).
2. `useQuote` must NEVER expose a stale `quote.id` with `isLoading: false` during the debounce window (`#67`).
3. Cancelling a timed-out `requires_action` shortfall PI must NEVER double-charge if the customer completed 3DS right before cancellation (`#61`).
4. Two concurrent `ASSIGN_OPERATOR` claims by the same operator on different open sessions must serialize atomically in both Memory and Postgres (`#60`).
5. Re-saving an identical ruleset/workflow with server-stamped `createdAt`/`createdBy` must NOT trigger spurious version bumps or `409 VERSION_CONFLICT` (`#76`).

---

## Wave 1 — Production-Safety Hotfix Release (P0)

### Task 1: Offline Sync Proxy-Error & Telemetry-Drop Safety (`#72`, `#73`)

**Files:**
- Modify: `packages/client/src/client.ts:483-520`
- Modify: `packages/client/src/offline.ts:50-70,190-210`
- Test: `packages/client/tests/offline.test.ts` (or existing client offline test file)

**Interfaces:**
- Consumes: `KinetikClientError` (`packages/client/src/errors.ts`), `KinetikClient.request` (`packages/client/src/client.ts`)
- Produces: Stricter error envelope parsing in `KinetikClient.request`; `classifyOfflineSyncError` returning `'transient'` for `INVALID_RESPONSE` and `REQUEST_FAILED`; `flushOfflineQueue` session-drop scoped to `command.kind === 'transition'`.

- [ ] **Step 1: Write failing tests** covering: (a) HTML 404/403 proxy responses (`INVALID_RESPONSE`), (b) non-Kinetik JSON 404/403 bodies (`REQUEST_FAILED`), (c) genuine Kinetik 404/403/409 refusals still classified as `'permanent'` (except transient conflict codes), (d) permanently refused `telemetry` command drops only itself while a following `transition` command for the same session still flushes and succeeds.
- [ ] **Step 2: Run tests to verify failure** via `pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 3: Implement minimal fix:**
  - In `KinetikClient.request` (`packages/client/src/client.ts`), only treat an error response as a structured Kinetik API error when `payload && payload.ok === false && payload.error && typeof payload.error.code === 'string' && typeof payload.error.message === 'string'`; otherwise throw `KinetikClientError` with `code: 'REQUEST_FAILED'`.
  - In `classifyOfflineSyncError` (`packages/client/src/offline.ts`), check `NON_KINETIK_ERROR_CODES = new Set(['INVALID_RESPONSE', 'REQUEST_FAILED'])` BEFORE `PERMANENT_HTTP_STATUSES` and return `'transient'`.
  - In `flushOfflineQueue` (`packages/client/src/offline.ts`), only call `droppedSessions.set(command.sessionId, ...)` when `dropSessionOnPermanentError && command.kind === 'transition'`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 5: Commit** changes (`fix(client): treat non-Kinetik proxy errors as transient and scope offline session drops to transitions`).

---

### Task 2: Prevent Stale Quote Return During Debounce (`#67`)

**Files:**
- Modify: `packages/react/src/use-quote.ts:65-209`
- Test: `packages/react/tests/use-quote.test.tsx` (or existing react hook test file)

**Interfaces:**
- Consumes: `useQuote(productSlug, inputs, options)` in `packages/react/src/use-quote.ts`
- Produces: Identical `UseQuoteResult` contract, with `isLoading: true`, `quote: null`, `breakdown: null`, and `rejections: []` immediately upon `requestKey` change during debounce.

- [ ] **Step 1: Write failing test** using fake timers verifying that immediately after changing `inputs` (t=0 ms, before 250 ms debounce expires), `isLoading === true` and `quote === null` (never returning the previous `quote.id` with `isLoading: false`), and after advancing 250 ms the new quote resolves cleanly.
- [ ] **Step 2: Run test to verify failure** via `pnpm --filter @maetek/kinetik-react test`.
- [ ] **Step 3: Implement minimal fix** in `packages/react/src/use-quote.ts`:
  - Track `settledKey: string | null` (the `requestKey` that produced the currently stored `quote` / `estimateBreakdown` / `error` / `rejections`). Update `settledKey` when `runFetch` completes (success or non-aborted error) and reset to `null` when disabled or `!productSlug`.
  - Compute `const isPendingKey = Boolean(productSlug && enabled && settledKey !== requestKey);` synchronously during render (eliminating even a 1-frame stale flash before `useEffect` fires).
  - Return `isLoading: isLoading || isPendingKey`, `quote: estimateOnly || isPendingKey ? null : quote`, `breakdown: isPendingKey ? null : (estimateOnly ? estimateBreakdown : (quote?.result ?? null))`, and `rejections: isPendingKey ? [] : rejections`.
- [ ] **Step 4: Run test to verify pass** via `pnpm --filter @maetek/kinetik-react test`.
- [ ] **Step 5: Commit** changes (`fix(react): clear stale quote and report loading immediately when inputs change`).

---

### Task 3: Corrupt Offline Queue Recovery & Reporting (`#71`)

**Files:**
- Modify: `crates/tauri-plugin-kinetik/src/queue.rs`
- Modify: `crates/tauri-plugin-kinetik/src/lib.rs`
- Modify: `crates/tauri-plugin-kinetik/permissions/default.toml` (and any command permission files in `crates/tauri-plugin-kinetik/permissions/`)

**Interfaces:**
- Produces: `QueueRecoveryNotice { recovered_at_ms: u64, backup_path: Option<String>, reason: String }`, `QueueStatus { persistent: bool, recovery_notice: Option<QueueRecoveryNotice> }` (both `Serialize`/`Deserialize` camelCase), `OfflineQueue::open_or_recover(path: PathBuf) -> Result<(Self, Option<QueueRecoveryNotice>), String>`, Tauri command `get_queue_status` (in `permissions/default.toml`), and Tauri event `"kinetik://offline-queue-recovered"`.

- [ ] **Step 1: Write failing Rust unit tests** in `crates/tauri-plugin-kinetik/src/queue.rs` verifying that corrupt/truncated JSON is moved aside to a `<stem>.corrupt.<unix_ms>.json` backup, `open_or_recover` returns `Some(QueueRecoveryNotice)`, the queue remains persistent (`path` bound and `[]` written), and subsequent `enqueue()` calls survive reload.
- [ ] **Step 2: Run tests to verify failure** via `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`.
- [ ] **Step 3: Implement recovery & command** in `queue.rs`, `lib.rs`, and `permissions/`:
  - Implement `QueueRecoveryNotice`, `QueueStatus`, and `OfflineQueue::open_or_recover(path)`. Also expose `is_persistent(&self) -> bool`.
  - In `lib.rs` `init()`, use `open_or_recover` instead of `.unwrap_or_else(|_| OfflineQueue::in_memory())` (falling back to `in_memory()` only if `app_data_dir()` fails or recovery itself fails), store `recovery_notice: Option<QueueRecoveryNotice>` in `QueueState`, emit `"kinetik://offline-queue-recovered"` with the notice payload if recovered, and register `get_queue_status`.
  - Expose `allow-get-queue-status` in `permissions/default.toml` (and `build.rs` command list if enumerated there).
- [ ] **Step 4: Run tests to verify pass** via `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`.
- [ ] **Step 5: Commit** changes (`fix(tauri-plugin): recover corrupt offline queue files and report status`).

---

### Task 4: Studio Optimistic Concurrency on Publish (`#80`)

**Files:**
- Modify: `apps/studio-app/src/App.tsx:180-235`
- Test: `apps/studio-app/tests/` (add/extend App publish tests)

**Interfaces:**
- Consumes: `client.admin.upsertProduct/upsertRuleSet/upsertWorkflow` with `{ expectedVersion }`, `listProducts/listRuleSets/listWorkflows`, `KinetikClientError` (`code === 'VERSION_CONFLICT'`).
- Produces: Safe version-checked publish flow with explicit conflict banner + "Reload Latest from Server" and "Force Publish Overwrite" buttons.

- [ ] **Step 1: Write failing tests** asserting normal publish passes `{ expectedVersion: product.version }` / `ruleSet.version` / `workflow.version` (NOT `allowAutoIncrement: true`), `409 VERSION_CONFLICT` surfaces conflict UI without overwriting, "Reload Latest from Server" loads remote versions, and "Force Publish Overwrite" explicitly retries with `{ allowAutoIncrement: true }`.
- [ ] **Step 2: Run tests to verify failure** via `pnpm --filter @maetek/kinetik-studio-app test`.
- [ ] **Step 3: Implement conflict-safe publish** in `apps/studio-app/src/App.tsx` (note: pass `expectedVersion` for each upsert; note `upsertProduct`/`upsertRuleSet`/`upsertWorkflow` accept `SaveDefinitionRequestOptions` — check exact field name in `packages/client/src/types.ts`).
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-studio-app test`.
- [ ] **Step 5: Commit** changes (`fix(studio): send expectedVersion on publish and handle version conflicts`).

---

### Task 5: Sanitize Stripe Raw Errors & Forward Operational Failures to `onError` (`#82`)

**Files:**
- Modify: `packages/payment-stripe/src/adapter.ts:105-145,335-495`
- Modify: `packages/server/src/errors.ts:124-195`
- Modify: `packages/server/src/kinetik.ts:1295-1310`
- Test: `packages/payment-stripe/tests/stripe-adapter.test.ts`
- Test: `packages/server/tests/error-sanitization.test.ts`

**Interfaces:**
- Produces: Sanitized customer-safe `KinetikError` messages and `details` from `StripePaymentAdapter` (raw upstream error preserved via `cause`, non-serialized to HTTP JSON); `onError` invoked in `server/src/kinetik.ts` for `mapped.status >= 500`, `PAYMENT_CONFIGURATION_ERROR`, `PAYMENT_INDETERMINATE`, and payment errors carrying an upstream `cause`.

- [ ] **Step 1: Write failing tests** in `stripe-adapter.test.ts` and `error-sanitization.test.ts` asserting: (a) `StripeInvalidRequestError`, `StripeIdempotencyError`, `StripeAPIError`, `StripeConnectionError`, and `StripeAuthenticationError` never leak `cus_*`, `pi_*`, `pm_*`, `sess_...:CREATE_PAYMENT_HOLD:0`, or raw Stripe prose in message/details while attaching raw error on `cause`; (b) genuine `StripeCardError` declines (`insufficient_funds`, `expired_card`, `incorrect_cvc`, `card_declined`, etc.) produce helpful customer-safe messages scrubbed of internal IDs; (c) hardcoded messages around lines 345/461/476 never leak tenant IDs, PI IDs, or `incrementDeclinedError.message`; (d) server `onError` receives the raw error/cause on operational payment errors while HTTP JSON stays sanitized.
- [ ] **Step 2: Run tests to verify failure** via `pnpm --filter @maetek/kinetik-payment-stripe test && pnpm --filter @maetek/kinetik-server exec vitest run tests/error-sanitization.test.ts`.
- [ ] **Step 3: Implement sanitization and `onError` forwarding** in `adapter.ts`, `errors.ts` (if needed), and `kinetik.ts`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-payment-stripe test && pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5: Commit** changes (`fix(payment-stripe,server): sanitize non-card Stripe errors and forward raw causes to onError`).

---

### Task 6: Gate npm Releases on Full CI & Auto-Format Version Bumps (`#53`)

**Files:**
- Modify: `package.json`
- Modify: `.github/workflows/release.yml`

- [ ] **Step 1: Update `package.json`** `"version-packages"` script to `"changeset version && biome format --write ."`.
- [ ] **Step 2: Update `.github/workflows/release.yml`** to install Rust toolchain + Tauri Linux deps (matching `.github/workflows/ci.yml`) and run `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml` before `changesets/action@v1`.
- [ ] **Step 3: Verify** `pnpm lint && node -e "const fs=require('fs'); const s=fs.readFileSync('.github/workflows/release.yml','utf8'); if(!s.includes('pnpm lint')||!s.includes('pnpm test')||!s.includes('cargo test')) process.exit(1); console.log('release.yml OK');"`.
- [ ] **Step 4: Commit** changes (`ci: gate npm releases on full CI checks and format changeset version bumps`).

---

## Wave 2 — Shortfall 3-D Secure / Bank-Check Resolution (P1)

### Task 7: Checkpoint Payment Ledger Visibility & Resolve Stalled Shortfall `requires_action` (`#61`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts` (`PendingTransition.awaitingPayment` with optional `expiresAt?: string`, `fallbackToShortfall?: boolean`)
- Modify: `packages/server/src/services/transition-runner.ts:214-255,365-415`
- Modify: `packages/server/src/services/effect-executor.ts:883-1086`
- Modify: `packages/server/src/services/reconciler.ts:120-280`
- Modify: `packages/server/src/services/sweeper.ts:150-260`
- Modify: `packages/adapter-memory/src/payment.ts` (ensure `releaseHold` cancels `requires_action` intents and returns `'released'`, or `'captured'` if already captured)
- Test: `packages/server/tests/shortfall-and-multi-refund.test.ts`

**Interfaces:**
- Produces: Immediate mirroring of committed payment-ledger fields onto `current.context` at `EXTERNAL_EFFECTS` checkpoints; `COLLECT_PAYMENT_SHORTFALL` params `onRequiresAction?: 'wait' | 'record_shortfall'` (default `'wait'`) and `requiresActionTimeoutSeconds?: number` (default `900` when `onFailure === 'record_shortfall'` and `onRequiresAction === 'wait'`); safe cancel-then-verify fallback in both `effect-executor.ts` and `reconciler.ts`/`sweeper.ts`.

- [ ] **Step 1: Write failing tests** in `packages/server/tests/shortfall-and-multi-refund.test.ts` covering:
  - (a) Captured primary hold (`paymentStatus`, `capturedAmountMinor`, `paymentIntents`, `paymentShortfallMinor`) is visible on `GET /sessions/:id` while shortfall awaits 3DS.
  - (b) `onRequiresAction: 'record_shortfall'` immediately cancels waiting shortfall PI via `releaseHold` and completes transition with shortfall recorded (and if `releaseHold` reports `'captured'`, records capture instead).
  - (c) Default 900 s timeout with `onFailure: 'record_shortfall'` sets `awaitingPayment.expiresAt` and `fallbackToShortfall: true`; once elapsed, `sweep()`/`reconcile()` cancels waiting PI and completes transition cleanly with `paymentShortfallMinor` recorded.
  - (d) Late 3DS completion right before timeout (`getIntent`/`releaseHold` returns `'captured'`) commits the capture with zero double-charge.
  - (e) A state-timeout sweep while `awaitingPayment` is active does NOT mark `lastFailure: 'definitive'`, and `reconciler.ts` reports paused shortfall sessions with their captured primary hold.
- [ ] **Step 2: Run tests to verify failure** via `pnpm --filter @maetek/kinetik-server exec vitest run tests/shortfall-and-multi-refund.test.ts`.
- [ ] **Step 3: Implement ledger checkpoint mirroring, `onRequiresAction` / `requiresActionTimeoutSeconds` handling, and safe reconciler/sweeper resolution** across the listed files.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5: Commit** changes (`fix(server): surface captured holds during 3DS shortfall and resolve timed-out shortfall actions`).

---

## Wave 3 — Driver Assignment, Concurrency & Live Operator/Tenant Streams (P1)

### Task 8: `UNASSIGN_OPERATOR` Effect & Back-Office Reassignment (`#59`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:10-24,468-475`
- Modify: `packages/server/src/services/effect-executor.ts:1562-1587,1625-1635`
- Modify: `packages/server/src/services/transition-runner.ts:164-192,370-385`
- Modify: `packages/server/src/kinetik.ts:257-279`
- Test: `packages/server/tests/operator-assignment.test.ts` (new test file)

**Interfaces:**
- Produces: `'UNASSIGN_OPERATOR'` in `WorkflowEffectTypeSchema` (NOT in `EXTERNAL_EFFECTS`); `PendingTransitionSchema.outcome.operatorId: z.string().min(1).nullable().optional()` where `null` explicitly deletes `session.operatorId` and `session.context.operatorId`; back-office (`admin`/`system`) reassignment in `ASSIGN_OPERATOR` when `effect.params?.allowReassign !== false`.

- [ ] **Step 1: Write failing tests** covering: (a) Driver A claims, then `UNASSIGN_OPERATOR` returns session to searching state with `operatorId` and `context.operatorId` deleted; (b) Driver B can now see and claim the ride; (c) admin can directly reassign from Driver B to Driver C via `ASSIGN_OPERATOR`; (d) Driver A attempting to claim Driver C's ride still gets `409 OPERATOR_ALREADY_ASSIGNED`.
- [ ] **Step 2: Run tests to verify failure** via `pnpm --filter @maetek/kinetik-server exec vitest run tests/operator-assignment.test.ts`.
- [ ] **Step 3: Implement `UNASSIGN_OPERATOR`, nullable `outcome.operatorId` clearing, and back-office reassignment** across `core` and `server`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5: Commit** changes (`feat(core,server): add UNASSIGN_OPERATOR effect and allow back-office reassignment`).

---

### Task 9: Atomic Active-Session Limit per Operator (`#60`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:131-135`
- Modify: `packages/core/src/workflow/schema.ts` (optional `claimingOperatorId?: string` on `PendingTransitionSchema`)
- Modify: `packages/adapter-memory/src/storage.ts:221-234`
- Modify: `packages/adapter-postgres/src/schema.ts`, `packages/adapter-postgres/src/migrations.ts`, `packages/adapter-postgres/src/storage.ts:559-591`
- Modify: `packages/server/src/types.ts:152-238`
- Modify: `packages/server/src/services/transition-runner.ts:133-195`
- Modify: `packages/server/src/errors.ts` (map `OPERATOR_AT_CAPACITY` to HTTP `409`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/operator-assignment.test.ts`

**Interfaces:**
- Produces: `KinetikServerConfig.maxActiveSessionsPerOperator?: number`; `CompareAndSaveSessionOptions = { operatorClaim?: { operatorId: string; maxActiveSessions: number } }`; `KinetikError('OPERATOR_AT_CAPACITY')` mapped to HTTP `409`; atomic counting of both committed `operatorId`/`context.operatorId` AND pending `pendingTransition.claimingOperatorId` across active sessions (`id !== session.id`).

- [ ] **Step 1: Write failing tests** running concurrent `Promise.all` claims for 2 different open sessions by the same operator with `maxActiveSessionsPerOperator: 1` against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` (PGlite), asserting exactly 1 succeeds and 1 fails with `409 OPERATOR_AT_CAPACITY` (also testing when the transition has effects so `claimingOperatorId` is checked before commit!).
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** `claimingOperatorId`, `maxActiveSessionsPerOperator`, `CompareAndSaveSessionOptions`, synchronous check in Memory, transactional `pg_advisory_xact_lock(hashtext(tenantId || ':' || operatorId))` in Postgres (if PGlite rejects `pg_advisory_xact_lock`, stop and report for re-plan!), and partial index in both `schema.ts` and `migrations.ts` (preserving exact parity).
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5: Commit** changes (`feat(core,adapters,server): enforce atomic maxActiveSessionsPerOperator on claim`).

---

### Task 10: Operator Live Feed (`#62`) & `Last-Event-ID` Replay / Compact Snapshot (`#78`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:352-360`
- Modify: `packages/adapter-memory/src/event-bus.ts`
- Modify: `packages/eventbus-redis/src/types.ts`, `packages/eventbus-redis/src/adapter.ts`
- Modify: `packages/server/src/kinetik.ts:2914-2958`
- Modify: `packages/client/src/client.ts:697-715`, `packages/client/src/types.ts`
- Test: `packages/server/tests/live-streams.test.ts` (new or existing SSE test), `packages/eventbus-redis/tests/`, `packages/client/tests/`

**Interfaces:**
- Produces: Optional `EventBusAdapter.listTenantEventsAfter?(tenantId, lastEventId, options?) => Promise<{ events: KinetikStreamEvent[]; truncated: boolean }>`; `MemoryEventBusAdapter` with bounded `maxRetainedEvents` (default `2000`); `RedisEventBusAdapter` optional Redis Streams (`xadd`/`xrange`) support (falling back to `{ events: [], truncated: true }` when client lacks stream methods); `GET /v1/operator/events/stream` & `client.subscribeOperatorEvents(options)`; `Last-Event-ID` replay + compact `tenant.snapshot` on `GET /v1/admin/events/stream` and `GET /v1/operator/events/stream`; redacted `session.unavailable` event `{ sessionId, fromState, toState }` when a claimable session is taken/cancelled.

- [ ] **Step 1: Write failing tests** covering: (a) operator isolation (operator A never sees operator B's assigned session events or PII); (b) rival claim/cancel emits redacted `session.unavailable` with zero customer/other-driver PII; (c) customer receives `403` on `/v1/operator/events/stream`; (d) `Last-Event-ID` replays missed events without gaps/duplicates (including when `?types=` filter skips the anchor event); (e) fresh connect or evicted/truncated `Last-Event-ID` emits compact `tenant.snapshot` (no `finalQuote.trace`, no full `history`, no `processedIdempotencyKeys`); (f) `MemoryEventBusAdapter` respects `maxRetainedEvents`; (g) `RedisEventBusAdapter` replays when stream methods exist and returns `truncated: true` when Pub/Sub-only.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** bounded retention, optional replay contract, subscribe-before-replay ordering with dedup by `event.id`, compact snapshot helper, serialized async auth queue for `/v1/operator/events/stream`, and `client.subscribeOperatorEvents`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-eventbus-redis test && pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 5: Commit** changes (`feat(core,adapters,server,client): add operator event stream and Last-Event-ID replay with compact snapshots`).

---

## Wave 4 — Built-in Cancellation Policy, Offline Timestamps, Price History Audit & Reporting (P1/P2)

### Task 11: Built-in `APPLY_CANCELLATION_POLICY` Effect + Fixed Guide Recipe (`#63`)

**Files:**
- Modify: `packages/core/src/products/schema.ts:12-16`
- Modify: `packages/core/src/workflow/schema.ts:10-24,382-403`
- Modify: `packages/server/src/services/transition-runner.ts:25-34`
- Modify: `packages/server/src/services/effect-executor.ts`
- Modify: `docs/DEVELOPERS_GUIDE.md:1011-1063`
- Test: `packages/server/tests/cancellation-policy.test.ts` (new test file)

**Interfaces:**
- Produces: Extended `CancellationPolicySchema` (`noShowFeeMinor?: number`, `noShowWaitSeconds?: number`); `'APPLY_CANCELLATION_POLICY'` in `WorkflowEffectTypeSchema` and `EXTERNAL_EFFECTS`; `'cancellationFeeMinor'` in `RESERVED_CONTEXT_KEYS`.

- [ ] **Step 1: Write failing tests** covering: (a) cancel within `freeWindowSeconds` releases hold and sets `cancellationFeeMinor = 0`; (b) customer cancel after `freeWindowSeconds` captures `feeMinor` (capped at `authorizedAmountMinor`), updates `paymentIntents`/`paymentStatus`/`capturedAmountMinor`/`cancellationFeeMinor`, and emits `payment.updated`; (c) operator/admin cancel is free by default (`chargeActors: ['customer']`); (d) `mode: 'no_show'` captures `noShowFeeMinor ?? feeMinor` even when triggered by operator; (e) server `timestamp` is always used (ignoring `clientTimestamp`); (f) subsequent `REFUND_PAYMENT` refunds the captured cancellation fee cleanly.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement `APPLY_CANCELLATION_POLICY`** in `core` and `server/src/services/effect-executor.ts`, and update `docs/DEVELOPERS_GUIDE.md` `Recipe: Cancellation Fees` (showcasing built-in `APPLY_CANCELLATION_POLICY` and fixing the `CUSTOM` handler recipe to update `paymentIntents`, `paymentStatus`, `capturedAmountMinor`, and `cancellationFeeMinor` + no-show variant). Keep `examples/rideshare-reference` compatible/green.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-example-rideshare test`.
- [ ] **Step 5: Commit** changes (`feat(core,server,docs): add built-in APPLY_CANCELLATION_POLICY effect and fix cancellation fee recipe`).

---

### Task 12: Preserve Offline `clientTimestamp` Alongside Server Receipt Time (`#74`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:363-372,432-435`
- Modify: `packages/core/src/workflow/engine.ts:29-35,430-450`
- Modify: `packages/server/src/kinetik.ts:1140-1190,2724-2885`
- Modify: `packages/client/src/types.ts:231-255`
- Modify: `packages/client/src/offline.ts:165-186`
- Test: `packages/core/tests/`, `packages/server/tests/`, `packages/client/tests/`

**Interfaces:**
- Produces: Optional ISO-8601 `clientTimestamp?: string` on `TransitionHistoryEntry`, `SessionTelemetrySnapshot`, `TransitionRequest`, `DispatchEventRequest`, and `PublishTelemetryRequest`; forwarded by `flushOfflineQueue` from `command.createdAt`.

- [ ] **Step 1: Write failing tests** proving 3 queued offline commands with distinct `createdAt` timestamps preserve distinct `clientTimestamp` values in `session.history` and `latestTelemetry` when flushed together, while `timestamp` equals server receipt time, and malformed `clientTimestamp` returns HTTP `400 VALIDATION_ERROR`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** `clientTimestamp` schema field, validation, persistence in `transitionSession` / `kinetik.ts` (never replacing authoritative server `timestamp`), and forwarding in `flushOfflineQueue`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-client test`.
- [ ] **Step 5: Commit** changes (`feat(core,server,client): preserve clientTimestamp alongside server receipt time for offline commands`).

---

### Task 13: Server-Recorded `createdAt` & `createdBy` on Versioned Definitions (`#76`)

**Files:**
- Modify: `packages/core/src/pricing/schema.ts:164-194`
- Modify: `packages/core/src/workflow/schema.ts:337-355`
- Modify: `packages/core/src/products/schema.ts:27-40`
- Modify: `packages/core/src/primitives/versioning.ts:45-85`
- Modify: `packages/server/src/kinetik.ts:1480-1595`
- Modify: `packages/adapter-postgres/src/storage.ts:318-360` (and workflow version reads)
- Test: `packages/core/tests/`, `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/`

**Interfaces:**
- Produces: Optional `createdAt?: string` and `createdBy?: string` on `RuleSet` and `CheckoutWorkflow` (and optional `updatedAt?: string`, `updatedBy?: string` on `Product`); `planVersion()` ignoring audit metadata keys during canonical equality check.

- [ ] **Step 1: Write failing tests** proving: (a) `POST /v1/admin/rulesets`, `/workflows`, `/products` stamp server `createdAt`/`createdBy` (or `updatedAt`/`updatedBy`) and ignore/overwrite client-forged values; (b) `listRuleSetVersions` returns `createdAt` and `createdBy` (and Postgres backfills `createdAt` from `kinetik_ruleset_versions.created_at` / `kinetik_workflow_versions.created_at` when legacy JSONB lacks it); (c) re-saving identical ruleset JSON by a different admin at a later timestamp does NOT trigger a version bump or `409 VERSION_CONFLICT`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** schema fields, `planVersion()` audit-key stripping, server stamping, and Postgres legacy `created_at` backfill.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`.
- [ ] **Step 5: Commit** changes (`feat(core,adapters,server): record server-authored createdAt and createdBy on definition versions`).

---

### Task 14: Reporting Filters, Totals Route, Stable Sorting, `quoteSummary`, & `useCheckoutSessions` Paging (`#77`, `#64`, `#66`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:39-60,115-150`
- Modify: `packages/core/src/workflow/schema.ts:483-515` (optional `quoteSummary` on `CheckoutSessionSchema`)
- Modify: `packages/adapter-memory/src/storage.ts:210-345`
- Modify: `packages/adapter-postgres/src/schema.ts:112-135`
- Modify: `packages/adapter-postgres/src/migrations.ts:64-85`
- Modify: `packages/adapter-postgres/src/storage.ts:515-690`
- Modify: `packages/server/src/kinetik.ts:2080-2280` (plus new `GET /v1/admin/reports/sessions`)
- Modify: `packages/client/src/client.ts:320-370,568-600`, `packages/client/src/types.ts`
- Modify: `packages/react/src/use-checkout-sessions.ts:1-95`
- Test: `packages/adapter-memory/tests/`, `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/`, `packages/react/tests/`

**Interfaces:**
- Produces: Extended `ListSessionsOptions` (`states?: string[]`, `createdAfter?: string`, `createdBefore?: string`, `updatedAfter?: string`, `updatedBefore?: string`, `productId?: string`, `sortBy?: 'updatedAt' | 'createdAt'`); `StorageAdapter.summarizeSessions(tenantId, options) => Promise<SessionSummaryReport>` (grouped by currency + optional `groupBy?: 'operatorId' | 'productId'`); optional `StorageAdapter.getQuotesByIds?(tenantId, quoteIds)`; `GET /v1/admin/reports/sessions` & `client.admin.getSessionReport(options)`; `CheckoutSession.quoteSummary`; `UseCheckoutSessionsResult` with `nextCursor`, `hasMore`, `isLoadingMore`, `loadMore()`.

- [ ] **Step 1: Write failing tests** covering: (a) Postgres `created_at` column + backfill + schema/migration parity; (b) `states`, `createdAfter`/`createdBefore`, `updatedAfter`/`updatedBefore`, `productId`, and stable `sortBy: 'createdAt'` keyset paging (unaffected by later updates/refunds) on BOTH Memory and Postgres; (c) `GET /v1/admin/reports/sessions` returning exact per-currency totals without summing across currencies plus `byStatus`/`byState`/`byPaymentStatus` and `groupBy`; (d) `GET /v1/checkout/sessions` returning `quoteSummary` (both persisted at creation and legacy batch-hydrated); (e) `useCheckoutSessions` forwarding `cursor`/`sortBy`/filters and appending pages cleanly via `loadMore()` with deduplication by `id`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** across `core`, `adapter-memory`, `adapter-postgres`, `server`, `client`, and `react`. (Wire `GET /v1/admin/reports/sessions` with `requireAdmin` now; Task 16 widens it to `requireAdminRead`.)
- [ ] **Step 4: Run tests to verify pass** across `core`, `adapter-memory`, `adapter-postgres`, `server`, `client`, and `react`.
- [ ] **Step 5: Commit** changes (`feat(core,adapters,server,client,react): add reporting filters, session totals, quoteSummary, stable sortBy, and hook paging`).

---

## Wave 5 — CLI, Validator, Simulator & MCP Polish (P2)

### Task 15: Simulator `ASSIGN_OPERATOR`/`UNASSIGN_OPERATOR` + Product `serviceTiers` Validation (`#54`, `#56`)

**Files:**
- Modify: `packages/cli/src/commands/simulate.ts:93-310`
- Modify: `packages/cli/src/commands/validate.ts:147-180`
- Modify: `packages/core/src/products/schema.ts:66-95` (check all existing repo fixtures first!)
- Test: `packages/cli/tests/` (add reference MetroRide workflow simulation test + `serviceTiers` validation/simulation tests)

- [ ] **Step 1: Write failing tests** covering: (a) simulating `examples/rideshare-reference` `metrorideWorkflow` happy path (`AUTHORIZE_PAYMENT` → `OPERATOR_ASSIGNED` → `TRIP_STARTED` → `TRIP_COMPLETED` → `SUBMIT_TIP`) passes end-to-end; (b) `UNASSIGN_OPERATOR` clears `session.operatorId` and `context.operatorId` in simulator; (c) product with `serviceTiers` and no `vehicleTier`/`serviceTier` in `inputSchema.properties` (or `requiresOriginDestination: true` without `origin`/`destination`) fails validation; (d) `runSimulateInProcess`, `runInvariantsInProcess`, and `runRegressionInProcess` validate cart inputs via `validateProductInputs(product, cart.inputs)` and catch `INVALID_SERVICE_TIER`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** `ASSIGN_OPERATOR`/`UNASSIGN_OPERATOR` handling in `simulate.ts` (mirroring `effect-executor.ts`, skipping on `result.replayed`), `inputSchema` cross-validation in `core` (or `validate.ts` if any fixture legitimately omits it — stop & report if existing tests show intentional omission!), and `validateProductInputs` calls in `simulate.ts`.
- [ ] **Step 4: Run tests to verify pass** via `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-cli test`.
- [ ] **Step 5: Commit** changes (`fix(core,cli): apply operator assignment in simulator and cross-validate serviceTiers inputs`).

---

### Task 16: `'auditor'` Role, Read-Only Reconcile Preview, Compact Live List, Unreachable API Hint & Exhaustive MCP Taxonomy (`#58`, `#57`, `#52`, `#55`)

**Files:**
- Modify: `packages/server/src/auth/types.ts`, `packages/server/src/auth/oidc-jwks.ts`, `packages/server/src/auth/multi-idp.ts`
- Modify: `packages/server/src/types.ts:14-35,250-260`, `packages/server/src/index.ts`
- Modify: `packages/server/src/kinetik.ts` (`requireAdminRead` vs `requireAdmin`, `canAccessSession`, quote reads, mutating routes)
- Modify: `packages/cli/src/mcp.ts:382-405,575-590,905-999`
- Modify: `packages/cli/src/taxonomy.ts:29-170`
- Test: `packages/server/tests/auditor-role.test.ts` (new test file), `packages/cli/tests/mcp.test.ts`

**Interfaces:**
- Produces: Exported `KinetikAuthRole = WorkflowActorRole | 'auditor'` in `@maetek/kinetik-server` (while `WorkflowActorRoleSchema` in `core` stays unchanged); `isAuditReadRole(role)` (`admin | system | auditor`) and `requireAdminRead(auth)` (`admin | auditor`); `kinetik_live_reconcile_preview` calling `GET /v1/admin/reconciliation`; compact `kinetik_live_list_sessions` (default `limit: 20`, optional `includeFullDetails?: boolean`); structured `MCP_LIVE_API_UNREACHABLE` diagnostic; compile-time exhaustive `defineTaxonomyEntry<Props>` in `packages/cli/src/taxonomy.ts`.

- [ ] **Step 1: Write failing tests** covering: (a) `'auditor'` token succeeds on read-only admin `GET`s (products, rulesets, workflows, inventory, customers, reconciliation, reports/sessions, events/stream, sessions*, quotes/:id) and receives `403` on every mutating route (`POST`/`PATCH`/`DELETE`, including `POST /v1/admin/reconciliation/run`, `POST /v1/admin/sweep`, `POST /v1/quotes`, `POST /v1/checkout/sessions*`, `PATCH /v1/customers/me`); (b) `kinetik_live_reconcile_preview` calls `GET /v1/admin/reconciliation` (updating existing `mcp.test.ts:893-917`); (c) `kinetik_live_list_sessions` returns compact summaries by default (and full objects when `includeFullDetails: true`); (d) unreachable live API returns `MCP_LIVE_API_UNREACHABLE` naming the sanitized `baseUrl` and hint without leaking tokens/credentials; (e) `KINETIK_UI_TAXONOMY` includes all props on every component (verified by `tsc` exhaustiveness).
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** `'auditor'` role across server auth + routes, MCP live tool fixes, and exhaustive `defineTaxonomyEntry<Props>` (`props: Record<keyof Props & string, true>`).
- [ ] **Step 4: Run tests & typecheck** via `pnpm --filter @maetek/kinetik-server... build && pnpm --filter @maetek/kinetik-cli... build && pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-cli test && pnpm --filter @maetek/kinetik-cli typecheck`.
- [ ] **Step 5: Commit** changes (`feat(server,cli): add auditor role, read-only reconcile preview, compact live list, unreachable hints, and exhaustive UI taxonomy`).

---

## Wave 6 — UI Components, Theming, Tauri Bridge & Studio (P2/P3)

### Task 17: Tokens Theming, Sidebar Button, Configurator, Receipt, Mobile Sheet/Banner & Default Checkout Steps (`#38`, `#68`, `#79`, `#65`, `#69`, `#75`, `#39`)

**Files:**
- Modify: `packages/tokens/src/emitters.ts:64-78`
- Modify: `packages/ui/src/target-provider.tsx:86-127`
- Modify: `packages/ui/src/primitives/page.tsx:5-85`
- Modify: `packages/ui/src/primitives/sheet.tsx:5-135`
- Modify: `packages/ui/src/primitives/status-banner.tsx:6-115`
- Modify: `packages/ui/src/dynamic-product-configurator.tsx:24-118`
- Modify: `packages/ui/src/quote-receipt-card.tsx:90-130`
- Modify: `packages/ui/src/checkout-orchestrator.tsx:48-275`
- Modify: `packages/ui/src/styles.css`
- Modify: `packages/cli/src/taxonomy.ts` (sync all newly added UI props!)
- Test: `packages/tokens/tests/tokens.test.ts`, `packages/ui/tests/adaptive-primitives.test.tsx`, `packages/ui/tests/components.test.tsx`

- [ ] **Step 1: Write failing tests** covering: (a) `tokens.css` emitted rules do not match primitive elements carrying `[data-kinetik-component]`, and `KinetikTargetProvider` `brand` prop sets `--kinetik-color-brand-primary` / `--kinetik-color-brand-foreground`; (b) `Kinetik.Page` sidebar toggle uses CSS variables (`var(--kinetik-color-brand-primary)`) and custom `hideSidebarLabel`/`showSidebarLabel` (defaulting to `'Hide Sidebar'`/`'Show Sidebar'`); (c) `DynamicProductConfigurator` supports controlled `values` prop and composes back-to-back same-tick field updates without losing the first change; (d) `QuoteReceiptCard` renders `base_rate` + `modifiers` above `Subtotal`, and `fees_and_taxes` below `Subtotal` and above `Total`; (e) `Kinetik.Sheet` calls `showModal()` when supported, handles `cancel`, uses `closeLabel` (default `'Close'`), and `Kinetik.StatusBanner` sets `whiteSpace: 'nowrap'`/`flexShrink: 0` on queued pill with optional `queuedLabel`; (f) `CheckoutOrchestrator` default steps humanize state names (with optional `labels.stateNames`), hide raw telemetry JSON behind `showRawTelemetry` (default `false`), and replace raw `'pm_default_card'` input with customer-ready summary + optional `defaultPaymentMethodId` / `renderPaymentMethod` / `showPaymentMethodInput`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** all UI/token updates and update `packages/cli/src/taxonomy.ts` so exhaustive compile-time checks pass. Note: keep `packages/ui/tests/components.test.tsx` passing (use `defaultPaymentMethodId` or `showPaymentMethodInput` where tests need to type a PM ID). Check `apps/customer-app` and `apps/studio-app` don't break.
- [ ] **Step 4: Build & verify** via `pnpm --filter @maetek/kinetik-tokens... build && pnpm --filter @maetek/kinetik-ui... build && pnpm --filter @maetek/kinetik-tokens test && pnpm --filter @maetek/kinetik-ui test && pnpm --filter @maetek/kinetik-cli typecheck`.
- [ ] **Step 5: Commit** changes (`fix(tokens,ui,cli): fix brand color inheritance, configurator batching, receipt order, sheet modal, and default checkout steps`).

---

### Task 18: Export Tauri Offline Queue Bridge from `@maetek/kinetik-client` (`#70`)

**Files:**
- Modify: `packages/client/src/offline.ts`, `packages/client/src/index.ts`
- Modify: `apps/operator-app/src/offline/queue.ts`
- Modify: `crates/tauri-plugin-kinetik/Cargo.toml`
- Test: `packages/client/tests/offline.test.ts`, `apps/operator-app/tests/`

**Interfaces:**
- Produces: `TauriInvokeFn`, `isTauriRuntime()`, `createTauriOfflineQueueBridge(invoke: TauriInvokeFn)` (wrapping `enqueue_command`, `list_commands`, `ack_command`, `record_command_attempt` with `lastError: lastError ?? null`, `clear_commands`, and `get_queue_status`) exported from `@maetek/kinetik-client` with zero runtime dependency on `@tauri-apps/api`.

- [ ] **Step 1: Write failing tests** in `packages/client/tests/offline.test.ts` testing all bridge methods with a mock `invoke` (including `lastError: null` mapping and `getQueueStatus()`).
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** bridge exports in `packages/client`, refactor `apps/operator-app/src/offline/queue.ts` to consume them, and verify `crates/tauri-plugin-kinetik/Cargo.toml` has crates.io metadata (`description`, `license`, `repository`, `readme`).
- [ ] **Step 4: Verify** `pnpm --filter @maetek/kinetik-client... build && pnpm --filter @maetek/kinetik-client test && pnpm --filter @maetek/kinetik-operator-app test && cargo check --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`.
- [ ] **Step 5: Commit** changes (`feat(client,operator-app): export Tauri offline queue bridge from @maetek/kinetik-client`).

---

### Task 19: Kinetik Studio Authoring & Simulator Upgrades (`#81`)

**Files:**
- Modify: `apps/studio-app/src/components/MobileSimulator.tsx`
- Modify: `apps/studio-app/src/components/WorkflowEditor.tsx`
- Modify: `apps/studio-app/src/components/RuleSandbox.tsx`
- Modify: `apps/studio-app/src/App.tsx`
- Test: `apps/studio-app/tests/`

- [ ] **Step 1: Write failing tests** covering: (a) `MobileSimulator` offers `'admin'` actor, stubs unknown `CUSTOM` effects with a visible warning banner in the trace instead of crashing, displays `stateTimeoutAt`, and provides a "Trigger Timeout / Sweep" control; (b) `WorkflowEditor` shows timeout badges on SVG nodes and lets authors edit `node.timeout` (`afterSeconds`, `event`); (c) `RuleSandbox` exposes `customer` attributes, `promoCodes`, `environment` demand / free-form JSON facts, and binds Vehicle Tier cleanly to schema/product; (d) `App.tsx` manages multiple products (`products: Product[]` + switcher + "Add Product") while remaining backward-compatible with legacy single-product `{ product, ruleSet, workflow }` JSON import, share links, and `STUDIO_STORAGE_KEY`.
- [ ] **Step 2: Run tests to verify failure**.
- [ ] **Step 3: Implement** upgrades across all 4 Studio files.
- [ ] **Step 4: Verify** `pnpm --filter @maetek/kinetik-studio-app test && pnpm --filter @maetek/kinetik-studio-app typecheck`.
- [ ] **Step 5: Commit** changes (`feat(studio): add admin actor, stubbed custom effects, timeouts, sandbox facts, and multi-product workspaces`).

---

### Task 20: Docs Sync, Changesets & Full Monorepo Verification

**Files:**
- Modify: `docs/DEVELOPERS_GUIDE.md` (document `'auditor'` role, `UNASSIGN_OPERATOR`, `APPLY_CANCELLATION_POLICY`, `maxActiveSessionsPerOperator`, `GET /v1/operator/events/stream`, `GET /v1/admin/reports/sessions`, `Last-Event-ID`, `clientTimestamp`, `createdAt`/`createdBy` on versions, `createTauriOfflineQueueBridge`, updated `useCheckoutSessions` & UI props)
- Regenerate: `apps/web/src/data/generated-docs.ts` and `apps/web/public/llms.txt` via `pnpm --filter @maetek/kinetik-web generate:docs`
- Create: `.changeset/rideshare-test-2-remediation.md` covering all modified `@maetek/kinetik-*` packages

- [ ] **Step 1: Update `docs/DEVELOPERS_GUIDE.md`**, run `pnpm --filter @maetek/kinetik-web generate:docs`, and add `.changeset/rideshare-test-2-remediation.md`.
- [ ] **Step 2: Run full monorepo verification** (must ALL exit 0):
  - `pnpm build`
  - `pnpm typecheck`
  - `pnpm lint`
  - `pnpm test` (includes `packages/cli/tests/docs-snippets.test.ts` and `packages/adapter-postgres/tests/postgres-adapter.test.ts`)
  - `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`
- [ ] **Step 3: Commit** docs & changeset (`docs: sync Developer's Guide and add changeset for rideshare-test-2 remediation`).
