# Sub-Plan 3: State Timeouts, Post-Commit Events, Tenant Streams & SSE Watchdog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Buffer transition events until after CAS commit, add declarative workflow state timeouts with a unified multi-instance-safe sweeper, add tenant-wide event streams across Memory and Redis, send SSE keep-alive heartbeats with a client idle-watchdog reconnect, persist latest session telemetry for snapshots, and expose quote inputs to authorized participants (Findings #4, #5, #6, #7, #26, #29, #33).

**Architecture:** Extend `CheckoutWorkflow` (`WorkflowStateNode.timeout`) and `CheckoutSession` (`stateEnteredAt`, `stateTimeoutAt`, `latestTelemetry`) in `@maetek/kinetik-core`, add `dueTimeoutBefore` + indexed `state_timeout_at` column to `StorageAdapter` (Memory + Postgres), add `EventBusAdapter.subscribeTenant` (Memory + Redis), buffer events in `TransitionRunner` to publish strictly post-commit, add `kinetik.sweep()` / `POST /v1/admin/sweep` / optional in-process sweeper, add `GET /v1/admin/events/stream` and `GET /v1/quotes/:quoteId`, and add SSE keep-alives + client watchdog timer.

**Tech Stack:** TypeScript, Drizzle ORM, PGlite, Redis Pub/Sub, Hono SSE, Fetch Streams, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages: only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
- Postgres 1:1 schema parity: every table, column, nullability rule, primary key, and index in `packages/adapter-postgres/src/schema.ts` (Drizzle) must match `packages/adapter-postgres/src/migrations.ts` (idempotent bootstrap SQL), verified by `packages/adapter-postgres/tests/postgres-adapter.test.ts`.
- Payment & CAS safety (`transition-runner.ts`): all irreversible external operations must be listed in `EXTERNAL_EFFECTS` and executed with journal-derived idempotency keys between `compareAndSaveSession` checkpoints.
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.
- `@maetek/kinetik-core` remains 100% zero-IO (timeouts computed purely from `timestamp` + `afterSeconds`).
- Every feature works identically on Memory adapters and Postgres + Redis adapters.

## Review Focus

- `dispatch.requested` listener immediately calling `storage.getSessionById` upon receiving the event: session MUST already reflect the committed post-transition `currentState`, never the old pre-transition state (`Task 1`).
- Two API instances calling `kinetik.sweep(tenantId)` concurrently on the same expired session: deterministic timeout idempotency key + CAS MUST ensure the timeout transition executes exactly once (`Task 2`).
- Silent TCP half-open SSE connection where `reader.read()` hangs indefinitely without closing: client idle watchdog MUST abort the stalled reader after `idleTimeoutMs` and reconnect with `Last-Event-ID`, while periodic `: keep-alive\n\n` comments reset the watchdog (`Task 4`).
- Unauthorized operator or unrelated customer calling `GET /v1/quotes/:quoteId`: MUST receive `404 QUOTE_NOT_FOUND` (no quote existence oracle) (`Task 5`).
- Telemetry update arriving while a payment transition holds an active `pendingTransition` lease: telemetry persistence MUST NOT clobber or fail the leased transition; best-effort CAS skips persistence if conflicted while still publishing the live `session.telemetry` event (`Task 5`).

---

### Task 1: Post-Commit Event Buffering in `TransitionRunner` (#26)

**Files:**
- Modify: `packages/server/src/services/effect-executor.ts:1-60, 120-165, 290-325, 595-655`
- Modify: `packages/server/src/services/transition-runner.ts:190-300`
- Test: `packages/server/tests/post-commit-events.test.ts` (Create)

**Interfaces:**
- Consumes: `EventBusAdapter.publish`.
- Produces:
  - `ExecuteEffectsResult.pendingEvents: KinetikStreamEvent[]` (events collected instead of published mid-effect).
  - `TransitionRunner` publishing `pendingEvents` only after `this.write(tenantId, committed, ...)` succeeds (or immediately after persisting `awaitingPayment` on `CustomerActionRequiredError`).

- [ ] **Step 1: Write failing tests in `packages/server/tests/post-commit-events.test.ts`**

Add tests:
- `publishes dispatch.requested only after the session transition is committed to storage` (inside listener, `storage.getSessionById` returns `currentState === 'PreAuthHold'`, not `'Quote'`).
- `does not publish dispatch.requested when a later effect or final CAS write fails`.
- `still publishes payment.updated(requires_action) when a payment pauses for 3-D Secure`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/post-commit-events.test.ts`
Expected: FAIL because `EMIT_DISPATCH_EVENT` currently publishes before `TransitionRunner` commits `committed`.

- [ ] **Step 3: Refactor `executeEffects` and `TransitionRunner` to buffer and flush events post-commit**

- In `effect-executor.ts`: pass a buffering `EventBusAdapter` wrapper (returning `pendingEvents: KinetikStreamEvent[]` from `executeEffects` and attaching any `requires_action` event onto `CustomerActionRequiredError`), so both built-in effects and `CUSTOM` handlers publishing via `ctx.eventBus.publish(...)` append to the buffer.
- In `transition-runner.ts`: accumulate buffered events across all effects in `run()`; flush them sequentially via `this.config.eventBus.publish` **after** `await this.write(tenantId, committed, ...)` succeeds. On `CustomerActionRequiredError`, flush the `requires_action` event right after `recordFailure` persists `awaitingPayment`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/services/effect-executor.ts packages/server/src/services/transition-runner.ts packages/server/tests/post-commit-events.test.ts
git commit -m "fix(server): publish transition and dispatch events strictly after CAS commit"
```

---

### Task 2: Declarative State Timeouts & Unified `kinetik.sweep()` Engine (#4)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:60-185, 315-378`
- Modify: `packages/core/src/workflow/engine.ts:80-115, 330-370`
- Modify: `packages/core/src/adapters/contracts.ts:38-55`
- Modify: `packages/adapter-memory/src/storage.ts:200-245`
- Modify: `packages/adapter-postgres/src/schema.ts:100-125`
- Modify: `packages/adapter-postgres/src/migrations.ts:55-80`
- Modify: `packages/adapter-postgres/src/storage.ts` (`saveSession`, `compareAndSaveSession`, `listSessions`)
- Create: `packages/server/src/services/sweeper.ts`
- Modify: `packages/server/src/types.ts` & `packages/server/src/kinetik.ts`
- Modify: `packages/client/src/client.ts` & `packages/client/src/types.ts`
- Test: `packages/core/tests/workflow.test.ts`
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`
- Test: `packages/server/tests/timeouts-and-sweeper.test.ts` (Create)

**Interfaces:**
- Consumes: `reconcileTenantSessions`, `TransitionRunner`, `StorageAdapter.listSessions`.
- Produces:
  - `WorkflowStateTimeoutSchema = z.object({ afterSeconds: z.number().positive(), event: z.string().min(1), payload: z.record(z.string(), z.unknown()).optional() })` on `WorkflowStateNodeSchema`.
  - `CheckoutSession.stateEnteredAt?: string` and `CheckoutSession.stateTimeoutAt?: string | null` (plus matching fields on `PendingTransition.outcome`).
  - `ListSessionsOptions.dueTimeoutBefore?: string`.
  - Postgres column `kinetik_sessions.state_timeout_at TIMESTAMPTZ` + partial index `kinetik_sessions_timeout_idx ON kinetik_sessions (tenant_id, state_timeout_at) WHERE state_timeout_at IS NOT NULL`.
  - `kinetik.sweep(tenantId, options?): Promise<SweepReport>`, `POST /v1/admin/sweep`, `KinetikServerConfig.sweeper?: { intervalMs: number; tenantIds: readonly string[] }`, `kinetik.startSweeper()` / `kinetik.stopSweeper()`, and `KinetikClient.admin.sweep()`.

- [ ] **Step 1: Write failing tests across core, postgres, and server**

Add tests:
- `core/tests/workflow.test.ts`: `computes stateTimeoutAt on state entry and clears it when transitioning to a state without timeout` and `rejects state timeout whose event has no system-allowed transition` (`INVALID_TIMEOUT_EVENT`).
- `adapter-postgres/tests/postgres-adapter.test.ts`: `filters sessions by dueTimeoutBefore using state_timeout_at index`.
- `server/tests/timeouts-and-sweeper.test.ts`:
  - `fires due timeout transitions as system and releases payment holds when no driver accepts`.
  - `executes timeout exactly once when two sweepers run concurrently`.
  - `combines due timeout firing and interrupted payment reconciliation in one sweep()`.
  - `POST /v1/admin/sweep requires admin role and returns SweepReport`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/timeouts-and-sweeper.test.ts`
Expected: FAIL on new tests.

- [ ] **Step 3: Implement timeout schema, storage index, and unified sweeper**

- In `packages/core`: add `timeout` to `WorkflowStateNodeSchema`; validate in `validateWorkflowGraph` that `timeout.event` matches a transition on that state whose `allowedActors` includes `'system'` (`INVALID_TIMEOUT_EVENT`). Compute `stateEnteredAt` and `stateTimeoutAt` purely from `timestamp` + `afterSeconds` in `createCheckoutSession` and `transitionSession`.
- In `packages/adapter-memory` & `packages/adapter-postgres`: add `state_timeout_at` column + `ALTER TABLE kinetik_sessions ADD COLUMN IF NOT EXISTS state_timeout_at timestamptz;` + partial index `kinetik_sessions_timeout_idx` in both `schema.ts` and `migrations.ts`; persist `session.stateTimeoutAt` on save/CAS and filter `dueTimeoutBefore`.
- In `packages/server/src/services/sweeper.ts` & `kinetik.ts`: implement `sweepTenant(deps, tenantId, options)` dispatching due timeouts as `actor: { id: 'system:timeout', role: 'system' }` with idempotency key `timeout:${session.id}:${session.currentState}:${session.stateEnteredAt ?? session.updatedAt}` (swallowing `SESSION_CONFLICT` / `ILLEGAL_TRANSITION` races cleanly), then invoking `reconcileTenantSessions`. Expose `kinetik.sweep`, `POST /v1/admin/sweep`, `startSweeper()`, `stopSweeper()`, and `KinetikClient.admin.sweep()`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/adapter-postgres packages/server packages/client
git commit -m "feat(core,adapters,server): add declarative state timeouts and unified CAS-safe sweeper"
```

---

### Task 3: Tenant-Wide Event Bus & Admin Event Stream (`GET /v1/admin/events/stream`) (#5)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts:285-302`
- Modify: `packages/adapter-memory/src/event-bus.ts`
- Modify: `packages/eventbus-redis/src/adapter.ts`
- Modify: `packages/server/src/kinetik.ts:1830-1925`
- Modify: `packages/client/src/client.ts` & `packages/client/src/types.ts`
- Test: `packages/adapter-memory/tests/memory-adapters.test.ts`
- Test: `packages/eventbus-redis/tests/redis-event-bus.test.ts`
- Test: `packages/server/tests/tenant-stream.test.ts` (Create)

**Interfaces:**
- Consumes: `EventBusAdapter`, `KinetikStreamEvent`.
- Produces:
  - `EventBusAdapter.subscribeTenant(tenantId: string, handler: EventSubscriber): () => void`.
  - `formatRedisTenantEventChannel(prefix: string, tenantId: string): string` (`${prefix}:tenant:${encodeURIComponent(tenantId)}`).
  - `GET /v1/admin/events/stream` (optional `?types=a,b` filter; requires `admin` or `system` role).
  - `KinetikClient.subscribeTenantEvents(options: StreamTenantEventsOptions): SessionSubscription`.

- [ ] **Step 1: Write failing tests across memory, redis, and server**

Add tests:
- `memory-adapters.test.ts`: `delivers all tenant session events to subscribeTenant without leaking cross-tenant events`.
- `redis-event-bus.test.ts`: `publishes to both session and tenant channels and dispatches subscribeTenant callbacks across instances`.
- `server/tests/tenant-stream.test.ts`: `streams events across multiple sessions to admin on GET /v1/admin/events/stream with optional types filter` and `rejects customer and operator roles on GET /v1/admin/events/stream with 403`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-eventbus-redis test && pnpm --filter @maetek/kinetik-server exec vitest run tests/tenant-stream.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `subscribeTenant`, `/v1/admin/events/stream`, and client helper**

- Add `subscribeTenant` to `EventBusAdapter` in `packages/core/src/adapters/contracts.ts`.
- Implement `subscribeTenant` in `MemoryEventBusAdapter` and `RedisEventBusAdapter` (dual publish to both `formatRedisEventChannel` and `formatRedisTenantEventChannel`; validate matching `tenantId` in `handleMessage` for tenant channels, requiring no `psubscribe`).
- Add `GET /v1/admin/events/stream` in `packages/server/src/kinetik.ts` and `client.subscribeTenantEvents` in `packages/client/src/client.ts`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-adapter-memory test && pnpm --filter @maetek/kinetik-eventbus-redis test && pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/adapter-memory packages/eventbus-redis packages/server packages/client
git commit -m "feat(eventbus,server,client): add tenant-wide event subscriptions and GET /v1/admin/events/stream"
```

---

### Task 4: SSE Keep-Alive Heartbeats & Client Idle Watchdog Reconnect (#6, #33)

**Files:**
- Modify: `packages/server/src/types.ts:100-155`
- Modify: `packages/server/src/kinetik.ts:1830-1925`
- Modify: `packages/client/src/types.ts`
- Modify: `packages/client/src/sse.ts:95-245`
- Test: `packages/server/tests/tenant-stream.test.ts`
- Test: `packages/client/tests/sse.test.ts` (Create)

**Interfaces:**
- Consumes: `subscribeToSessionStream`, server SSE routes.
- Produces:
  - `KinetikServerConfig.sseKeepAliveMs?: number` (default `15_000`; `0` disables).
  - Server SSE routes emitting `: keep-alive\n\n` on interval and clearing timer on abort/cancel.
  - `StreamSessionOptions.idleTimeoutMs?: number` (default `45_000`; `0` disables).
  - Client idle watchdog resetting on every raw chunk (including `: keep-alive` comments) and forcing abort + reconnect when silent past `idleTimeoutMs`.

- [ ] **Step 1: Write failing tests in `packages/server/tests/tenant-stream.test.ts` and `packages/client/tests/sse.test.ts`**

Add tests:
- `server`: `emits : keep-alive SSE comment frames on sseKeepAliveMs interval and cleans up on abort`.
- `client/tests/sse.test.ts`:
  - `reconnects automatically when an open SSE stream goes silent past idleTimeoutMs` (asserts `open -> reconnecting -> open` and second snapshot delivered).
  - `stays open without reconnecting while : keep-alive comments arrive within idleTimeoutMs` (asserts `fetchImpl` called only once).

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/tenant-stream.test.ts && pnpm --filter @maetek/kinetik-client exec vitest run tests/sse.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement server keep-alive timer and client watchdog**

- In `packages/server/src/kinetik.ts`: extract shared `createSseResponse(reqSignal, keepAliveMs, subscribe)` emitting `: keep-alive\n\n` via `setInterval` and clearing it in `cleanup()` + `ReadableStream.cancel()`.
- In `packages/client/src/sse.ts`: create a per-attempt `attemptController = new AbortController()` linked to the outer `controller.signal`; start/reset an idle `setTimeout` (`idleTimeoutMs ?? 45_000`) before `reader.read()` and immediately on every non-done raw chunk read (before comment filtering); when it fires, abort `attemptController` so the read loop enters the reconnect backoff loop without setting `closed = true`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-client test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server packages/client
git commit -m "feat(server,client): add SSE keep-alive heartbeats and client idle-watchdog reconnect"
```

---

### Task 5: Persisted Latest Telemetry in Snapshots & Quote Retrieval (`GET /v1/quotes/:quoteId`) (#7, #29)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:345-378`
- Modify: `packages/server/src/kinetik.ts:830-985, 1470-1505, 1775-1895`
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts`
- Modify: `packages/react/src/use-checkout-session.ts`
- Test: `packages/server/tests/telemetry-and-quotes.test.ts` (Create)

**Interfaces:**
- Consumes: `CheckoutSessionSchema`, `StorageAdapter.getQuoteById`, `loadSession`.
- Produces:
  - `CheckoutSession.latestTelemetry?: { timestamp: string; data: Record<string, unknown> }`.
  - `GET /v1/quotes/:quoteId` (authorized for `admin`, `system`, owning `customer`, or `operator` authorized on a session with `quoteId`, returning `404 QUOTE_NOT_FOUND` otherwise).
  - `quoteSummary` (`{ id, productSlug, inputs, subtotalMinor, totalMinor, currency }`) on `GetSessionResponse` / `CreateSessionResponse`.
  - `KinetikClient.getQuote(quoteId, options?)`.

- [ ] **Step 1: Write failing tests in `packages/server/tests/telemetry-and-quotes.test.ts`**

Add tests:
- `persists latestTelemetry on session and delivers it in GET session and SSE session.snapshot`.
- `skips telemetry persistence gracefully if a transition lease is active while still publishing live event`.
- `returns quote inputs on GET /v1/quotes/:quoteId and session quoteSummary for authorized customer and assigned operator` (unrelated customer / unassigned operator receives `404 QUOTE_NOT_FOUND`).

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement telemetry persistence, `GET /v1/quotes/:quoteId`, and `quoteSummary`**

- Add `latestTelemetry` schema to `CheckoutSessionSchema`.
- In `POST /v1/checkout/sessions/:sessionId/telemetry`: if `!session.pendingTransition`, perform best-effort `compareAndSaveSession` updating `latestTelemetry` and `revision + 1` (ignoring CAS false return) before publishing `session.telemetry`.
- Add `GET /v1/quotes/:quoteId` checking ownership (`admin`/`system`, `quote.cartContext.customer?.id === auth.userId`, or an operator session matching `quoteId` via `canOperatorAccessSession`).
- Attach `quoteSummary` in `GET /v1/checkout/sessions/:sessionId` and `completeSessionCreation`.
- Update `KinetikClient` (`getQuote`, `GetSessionResponse.quoteSummary`) and `useCheckoutSession` (hydrate `latestTelemetry` from `session.latestTelemetry` on initial load and `session.snapshot`).

- [ ] **Step 4: Run full workspace verification for Sub-Plan 3**

Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`
Expected: All builds, typecheck, lint, and tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core packages/server packages/client packages/react
git commit -m "feat(core,server,client,react): persist latestTelemetry in snapshots and expose quote inputs via GET /v1/quotes/:id"
```
