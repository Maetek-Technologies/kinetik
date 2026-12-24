# MetroRide Build Test Remediation & Framework Hardening Design

**Date:** 2026-12-24
**Baseline Commit:** `eacfc41`
**Source Evidence:** `docs/rideshare-test-1/{PLAN.md,FINDINGS.md,KINETIK_REPORT.md}`

---

## 1. Intent and Why

An end-to-end external build test ("MetroRide": web portal, Android rider and driver apps on Tauri v2, macOS admin app, Clerk JWKS auth, Postgres, Redis, and live Stripe test mode) proved that Kinetik's core pricing, versioned rules/workflows, and crash-safe payment journaling hold up across 263 live rides and kill-recovery chaos tests. However, it surfaced **48 findings** (11 high, 25 medium, 12 low) where unsafe defaults, missing lifecycle primitives, mobile/SSE gaps, or UI/CLI rough edges forced the application to build custom workarounds.

Kinetik is pre-release and not yet in external users' hands. The goal of this effort is to address **all 48 findings cleanly at the root**—fixing breaking defaults and contracts directly without legacy shims—so that rerunning the full MetroRide test suite against Kinetik requires none of those workarounds and returns zero issues.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- Eliminate all 48 findings documented in `docs/rideshare-test-1/FINDINGS.md`.
- Ship safe-by-default payment holds (working on standard non-IC+ Stripe accounts), strict role trust boundaries, OIDC `exp` enforcement, and context/payload hygiene.
- Provide first-class general commerce primitives for the lifecycle gaps MetroRide had to hand-roll: operator assignment, state timeouts + combined background sweeper, multi-payment shortfall collection + multi-payment refunds, post-completion transitions, tenant-wide SSE feeds + heartbeats/watchdogs, anonymous price estimates, optimistic definition concurrency, version history, cursor pagination, and resilient offline command sync.
- Repair Tauri v2 plugin permissions, React session stream reconciliation, adaptive UI accessibility/keyboard/layout defects, CLI config resolution, live-system MCP inspection tools, and Developer's Guide snippet accuracy.

### Non-Goals
- **Domain-specific dispatch/matching algorithms:** Kinetik remains a domain-agnostic commerce and fulfillment engine (rideshare, bookings, delivery, retail). Driver presence, geospatial driver ranking, and offer fan-out remain application logic built atop Kinetik's general `dispatch.requested`, `ASSIGN_OPERATOR`, state `timeout`, quote retrieval, and tenant event stream primitives.
- ** Marketplace / Stripe Connect split payouts:** Out of scope for this test pass.
- **Backwards-compatibility shims for `0.3.x`/`0.4.x` unsafe defaults:** Clean breaking changes are preferred now, documented via Changesets.

### Anti-Goals
- Violating `core` purity: `@maetek/kinetik-core` must remain 100% zero-IO (no timers, network, clocks, or `process.env`).
- Introducing mandatory external infrastructure for local/unit workflows: every new feature (including state timeouts, tenant event streams, shortfalls, and cursor pagination) must work identically on `MemoryStorageAdapter` + `MemoryPaymentAdapter` + `MemoryEventBusAdapter` as on Postgres + Stripe + Redis.
- Silent partial charges or silent effect skips: money shortfalls and missing custom effect handlers must never be silently swallowed.

---

## 3. Global Constraints

1. **Dependency flow (`CLAUDE.md`):** `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
2. **No `process.env` in library packages:** Only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
3. **Postgres 1:1 schema parity:** Every table, column, nullability rule, primary key, and index in `packages/adapter-postgres/src/schema.ts` (Drizzle) must match `packages/adapter-postgres/src/migrations.ts` (idempotent bootstrap SQL), verified by `packages/adapter-postgres/tests/postgres-adapter.test.ts`.
4. **Payment & CAS safety (`transition-runner.ts`):** All irreversible external operations must be listed in `EXTERNAL_EFFECTS` and executed with journal-derived idempotency keys between `compareAndSaveSession` checkpoints. `KinetikError` (except `PAYMENT_INDETERMINATE`) denotes definitive non-execution; any other error leaves the transition pending for retry/reconciliation.
5. **Toolchain & verification:** Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.

---

## 4. Architectural Approaches Considered

1. **Approach 1 — Pure-Core State + CAS-Driven Server Primitives (Chosen):**
   Extend `CheckoutSession` in `core` with `operatorId`, `stateEnteredAt`/`stateTimeoutAt`, `latestTelemetry`, and a reserved `paymentIntents` ledger; extend workflow guards (`valueFromFact`) and terminal transitions; drive state timeouts and payment recovery through a unified CAS-protected `kinetik.sweep()` engine (callable on demand or via an optional in-process `sweeper` interval); buffer stream events in `TransitionRunner` until after the final CAS commit; add `subscribeTenant` to `EventBusAdapter`; export smart offline queue sync from `@maetek/kinetik-client`; and add read-only live tools to `kinetik mcp`.
   - *Why chosen:* Preserves zero-IO `core`, requires no new sidecar daemons or extra npm packages, and behaves identically across single-process memory tests and multi-instance Postgres + Redis deployments.
2. **Approach 2 — External Queue & Separate Feature Packages (Rejected):**
   Use a Redis delayed job queue for state timeouts and separate npm packages for offline sync and live MCP tools.
   - *Why rejected:* Breaks in-memory and Redis-free deployments for timers and adds unnecessary package fragmentation.
3. **Approach 3 — Normalized Relational Tables for Child Payments, Timers & Outbox (Rejected):**
   Add separate `kinetik_session_payments`, `kinetik_timers`, and `kinetik_outbox` tables across `StorageAdapter`.
   - *Why rejected:* Triples adapter implementation complexity for data (1–2 payment intents and 1 active timer per session) that naturally belongs to the atomic CAS-protected `CheckoutSession` aggregate.

---

## 5. Sub-Project Decomposition & Ordered Roadmap

Because the 48 findings span every package in the workspace, implementation is divided into **6 sequential sub-plans**. Each sub-plan produces a compiling, fully tested, committable milestone.

| Sub-Plan | Scope | Findings Covered (48 total) |
| --- | --- | --- |
| **1** | Core Schema, Dependencies, Trust & Auth Hardening | #8, #11, #20, #22, #23, #25, #32, #36, #48 (9) |
| **2** | Payments, Shortfall Ledger, Post-Completion Refunds & Recalculation | #2, #3, #10, #15, #16, #18, #21, #27, #28, #30, #31 (11) |
| **3** | State Timeouts, Post-Commit Events, Tenant Streams & SSE Watchdog | #4, #5, #6, #7, #26, #29, #33 (7) |
| **4** | Storage Concurrency, Version History & Cursor Pagination | #9, #43, #44, #45 (4) |
| **5** | Tauri Plugin, Offline Sync SDK, React Hooks & Adaptive UI | #14, #34, #35, #37, #38, #39, #40, #41, #42, #46, #47 (11) |
| **6** | CLI, Live-System MCP Tools, Reference App & Docs Verification | #1, #12, #13, #17, #19, #24 (6) |

---

## 6. Detailed Design by Sub-Plan

### Sub-Plan 1: Core Schema, Dependencies, Trust & Auth Hardening
**Findings:** #8, #11, #20, #22, #23, #25, #32, #36, #48

1. **Dependency Advisories (#48) [Decided]:**
   - Upgrade `drizzle-orm` from `^0.41.0` to `^0.45.2` (or latest patched `0.45.x`) in `@maetek/kinetik-adapter-postgres` and `examples/rideshare-reference`.
   - Upgrade `zod` across `@maetek/kinetik-core`, `@maetek/kinetik-ui`, and `@maetek/kinetik-cli` to resolve `GHSA-mrhx-c7xc-m3w5` (moving to `zod` `^3.25.76` / `^4.x` as required so `pnpm audit` reports zero high/critical advisories, adapting any Zod schema internals and running full test + JSON schema suites).
2. **Context Hygiene & Reserved Keys (#20) [Decided]:**
   - Add `'paymentCustomerId'`, `'paymentIntents'`, and `'operatorId'` to `RESERVED_CONTEXT_KEYS` in `packages/core/src/workflow/schema.ts`.
   - **Initial context restriction [Builder's Call]:** Add optional `initialContextSchema` (JSON Schema object) on `CheckoutWorkflowSchema`. For `customer` and `operator` callers on `POST /v1/checkout/sessions`, if `workflow.initialContextSchema` is absent, reject non-empty `initialContext` with `422 INVALID_INITIAL_CONTEXT` (or only allow empty `{}`); if `initialContextSchema` is declared, validate against it and copy **only** properties declared in `initialContextSchema.properties`. (`admin` and `system` may still pass non-reserved context fields.)
   - **Transition payload merging:** In `transitionSession`, when merging `request.payload` into `session.context`, if `transition.payloadSchema?.properties` is defined, copy **only** keys declared in `transition.payloadSchema.properties` (never arbitrary extra keys) into `session.context`, and default `additionalProperties` enforcement during payload validation when `payloadSchema.properties` is present unless `additionalProperties: true` is explicitly set.
3. **First-Class Operator Assignment & Dual-Mode Trust (#8, #25) [Decided]:**
   - Add optional top-level `operatorId?: string` to `CheckoutSessionSchema` (mirrored as read-only `context.operatorId` in guard evaluation and context snapshots for compatibility) and to `PendingTransition.outcome`.
   - Add `'ASSIGN_OPERATOR'` to `WorkflowEffectTypeSchema`.
     - When `actor.role === 'operator'`, `ASSIGN_OPERATOR` sets `session.operatorId = actor.id` (ignoring any `payload.operatorId`) and fails with `KinetikError('OPERATOR_ALREADY_ASSIGNED')` (409) if `session.operatorId` is already set to a different user.
     - When `actor.role === 'system' || actor.role === 'admin'`, `ASSIGN_OPERATOR` sets `session.operatorId` from `payload.operatorId` (or `effect.params?.operatorId`), throwing `INVALID_TRANSITION_PAYLOAD` (422) if missing.
     - Workflow authors control self-claim vs. central-dispatch declaratively via `allowedActors` on the transition containing `ASSIGN_OPERATOR` (`['operator', 'system', 'admin']` enables race-safe CAS self-claim; `['system', 'admin']` enforces dispatch-only assignment).
   - **Default session authorization for `operator` (#8):** In `KinetikServer.loadSession` and `GET /v1/checkout/sessions`:
     - By default (before `config.authorizeSession`), an `operator` may access a session **only if**:
       1. `session.operatorId === auth.userId`, OR
       2. `session.operatorId === undefined` AND the session's current workflow state has at least one transition allowing `'operator'` that emits `ASSIGN_OPERATOR` (allowing operators to view/claim open offers when the workflow permits self-claim).
     - Otherwise return `404 SESSION_NOT_FOUND` (and filter out of `listSessions`). Add optional `operatorSessionAccess?: 'assigned_only' | 'tenant_wide'` on `KinetikServerConfig` (default `'assigned_only'`).
   - **Back-office role restriction (#25):** Restrict trusted back-office privileges strictly to `auth.role === 'admin' || auth.role === 'system'` (removing `'operator'`):
     - `resolveQuoteContext`: `operator` cannot supply `metrics`, `environment`, or `customer` overrides (`403 UNTRUSTED_PRICING_INPUT` when `resolvePricingContext` is absent, ignored when present).
     - `POST /v1/checkout/sessions`: `operator` cannot create sessions on behalf of arbitrary `customerId` (`403 FORBIDDEN`, only `customer` for self or `admin`/`system` for others).
     - `effect-executor.ts`: `payload.amountMinor` and `payload.refundAmountMinor` overrides are trusted **only** for `admin` and `system`, never `operator` or `customer`.
4. **Fact-to-Fact Workflow Guards & Pricing Conditions (#22) [Decided]:**
   - Extend `ConditionLeafSchema` in `packages/core/src/pricing/schema.ts` (reused by workflow guards) to accept optional `valueFromFact?: string` as an alternative to literal `value` (validated via `.superRefine` so either `value` or `valueFromFact` is provided).
   - Expose `session.operatorId`, `session.customerId`, `session.currentState`, `actor.id`, `actor.role`, `context.*`, and `payload.*` in `buildGuardContext`, enabling guards like `{ fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' }`.
5. **Role-Aware Transition Error Selection (#23) [Decided]:**
   - In `canTransition` (`packages/core/src/workflow/engine.ts`), track failures from transitions whose `allowedActors` includes `request.actor.role` separately from `UNAUTHORIZED_ACTOR` failures, and prefer returning the payload/guard failure from the caller-permitted candidate when multiple transitions share an event name.
6. **OIDC/JWKS Token Expiry Required by Default (#11) [Decided]:**
   - In `createOidcJwksVerifier` (`packages/server/src/auth/oidc-jwks.ts`), reject tokens missing a finite numeric `exp` claim by default (`requireExpiration?: boolean`, default `true`).
7. **Sanitized 500 Internal Errors (#32) [Decided]:**
   - In `toErrorResponse` (`packages/server/src/errors.ts`), never return raw `err.message` for unhandled non-`KinetikError` / non-`HttpError` exceptions. Return generic `'An unexpected internal error occurred'` to HTTP clients and pass the raw error to an optional `onError?: (error: unknown, context: { method: string; path: string; tenantId?: string }) => void` callback on `KinetikServerConfig` (defaulting to `console.error` in server runtime only when unhandled, or silent hookable logger `[Builder's Call]: default to optional onError callback without noisy stdout in tests`).
8. **Anonymous Public Price Estimates (#36) [Decided]:**
   - Add `POST /v1/quotes/estimate` to `KinetikServer` (before auth middleware requires a bearer token).
   - Enabled when `publicEstimates?: boolean | { defaultTenantId?: string }` is configured on `KinetikServerConfig` (default `true`; tenant resolved from `X-Kinetik-Tenant` header, `body.tenantId`, or `publicEstimates.defaultTenantId`, returning `401`/`400` if no tenant can be determined).
   - Runs product input validation, `resolvePricingContext` (with an anonymous `{ userId: 'anonymous', role: 'customer', tenantId }` context — client-supplied `metrics`/`environment`/`customer` rejected unless `allowClientPricingContext: true`), and `evaluatePricing`, returning `{ estimate: QuoteResult, productId, ruleSetId, ruleSetVersion }` **without** writing a row to `kinetik_quotes`.
   - Add `client.estimateQuote(...)` in `@maetek/kinetik-client` and `estimateOnly?: boolean` option in `useQuote` (`@maetek/kinetik-react`).

---

### Sub-Plan 2: Payments, Shortfall Ledger, Post-Completion Refunds & Recalculation
**Findings:** #2, #3, #10, #15, #16, #18, #21, #27, #28, #30, #31

1. **Safe Default Stripe Hold Options (#16) & Memory Adapter Parity (#30) [Decided]:**
   - In `StripePaymentAdapter` (`packages/payment-stripe/src/adapter.ts`):
     - Change default `autoIncrementAuthorization` to `false` and `allowOvercapture` to `false`.
     - Change default `onExceededHold` to `'capture_authorized'` (so even without IC+ features, capturing a session with a shortfall captures the authorized hold and populates `shortfallMinor` for `COLLECT_PAYMENT_SHORTFALL` instead of stranding the session, unless the app explicitly configures `onExceededHold: 'fail'`).
     - If an app explicitly opts into `autoIncrementAuthorization: true` or `allowOvercapture: true` on an ineligible Stripe account and Stripe returns 400 `"not eligible for the requested card features"`, map that specific Stripe error to `KinetikError('PAYMENT_CONFIGURATION_ERROR', ...)` (HTTP `502` / setup error, distinct from `402 PAYMENT_FAILED` declined card).
   - In `MemoryPaymentAdapter` (`packages/adapter-memory/src/payment.ts`) (#30):
     - Default `autoIncrementAuthorization` to `false` and `onExceededHold` to `'capture_authorized'` so captures exceeding `authorizedAmountMinor` cap `capturedAmountMinor` at `authorizedAmountMinor` and set `shortfallMinor = requested - authorized` by default, matching standard Stripe accounts in unit tests. (Keep opt-in `autoIncrementAuthorization: true` and `onExceededHold: 'fail'` options for tests covering IC+ or strict-fail flows.)
2. **Pricing Recalculation Metrics, Metering Hook & Eligibility (#2, #21) [Decided]:**
   - **Preserve metered metrics (#2):** In `RECALCULATE_FINAL_QUOTE` (`effect-executor.ts`), initialize `mergedMetrics` from `isPlainRecord(context.finalMetrics) ? { ...context.finalMetrics } : { ...(storedQuote.cartContext.metrics ?? {}) }` before applying any new metered overrides. Running `RECALCULATE_FINAL_QUOTE` a second time (e.g., when a rider adds a `tipMinor` after drop-off) preserves the metered trip fare instead of reverting to the initial quote estimate.
   - **Dual-mode metering trust:** Support optional `resolveFinalMetrics?: (req: FinalMetricsRequest) => Promise<Record<string, unknown>> | Record<string, unknown>` on `KinetikServerConfig` plus `params.allowOperatorMetrics?: boolean` on `RECALCULATE_FINAL_QUOTE` (default `true` when `resolveFinalMetrics` is unset).
     - `customer` can never supply `actualDistanceMiles`, `actualDurationMinutes`, or `actualMetrics` (only `tipMinor` when permitted by transition `payloadSchema`).
     - Assigned `operator` may supply metered fields when `allowOperatorMetrics !== false`; if `allowOperatorMetrics === false` and an operator sends them, throw `UNTRUSTED_PRICING_INPUT` (403). If `resolveFinalMetrics` is configured, its returned metrics override operator-supplied values.
   - **Skip eligibility on final recalculation by default (#21):** Add `options?: { skipEligibility?: boolean }` to `evaluatePricing` in `core`. `RECALCULATE_FINAL_QUOTE` sets `skipEligibility: effect.params?.enforceEligibility !== true` (defaulting to skipping eligibility so a trip that ran longer/farther than an estimate boundary can still complete and be billed).
3. **Missing Custom Effect Handlers Fail Fast (#18) [Decided]:**
   - In `effect-executor.ts`, when `effect.type === 'CUSTOM'` has no `params.name` or no matching handler in `customEffectHandlers`, throw `new KinetikError('MISSING_CUSTOM_EFFECT_HANDLER', ...)` (definitive failure, HTTP `500`, rolling back the transition before any state advance rather than silently skipping).
   - Also export a helper / startup check on `createKinetikServer` (`validateRegisteredWorkflows` or check on `POST /v1/admin/workflows` when `strictCustomEffects?: boolean`, default `true` if `customEffectHandlers` is provided `[Builder's Call]: always fail at execution time on missing handler; on POST /v1/admin/workflows warn or reject when customEffectHandlers is configured and lacks a named handler`).
4. **Multi-Intent Payment Ledger, `COLLECT_PAYMENT_SHORTFALL` & Multi-Charge `REFUND_PAYMENT` (#27, #28) [Decided]:**
   - Define `SessionPaymentEntrySchema` in `core`:
     ```ts
     {
       paymentIntentId: string;
       kind: 'hold' | 'direct' | 'shortfall';
       status: PaymentIntentStatus;
       currency: CurrencyCode;
       authorizedAmountMinor: number;
       capturedAmountMinor: number;
       refundedAmountMinor: number;
       paymentMethodId?: string;
       createdAt: string;
       updatedAt: string;
     }
     ```
   - Maintain `context.paymentIntents: SessionPaymentEntry[]` (in `RESERVED_CONTEXT_KEYS`) across `CREATE_PAYMENT_HOLD`, `CAPTURE_PAYMENT`, `RELEASE_PAYMENT_HOLD`, `COLLECT_PAYMENT_SHORTFALL`, and `REFUND_PAYMENT`, while keeping `context.paymentIntentId` (primary intent) and aggregate `context.authorizedAmountMinor`, `context.capturedAmountMinor`, `context.refundedAmountMinor`, and `context.paymentShortfallMinor` accurate as sums across the ledger.
   - Add `'COLLECT_PAYMENT_SHORTFALL'` to `WorkflowEffectTypeSchema` and `EXTERNAL_EFFECTS`:
     - If `!context.paymentShortfallMinor || context.paymentShortfallMinor <= 0`, record `status: 'skipped'` and continue.
     - Otherwise, charge `shortfallMinor` via `obtainPayment(..., 'capture', 'captured', awaitedPaymentIntentId, () => payments.capture({ tenantId, sessionId, amountMinor: shortfallMinor, currency, paymentMethodId, paymentCustomerId, idempotencyKey: effectIdempotencyKey, metadata: { kind: 'shortfall', primaryPaymentIntentId } }))`.
     - `params.onFailure?: 'fail' | 'record_shortfall'` (default `'fail'` so declines or `requires_action` 3-D Secure surface cleanly; when `'record_shortfall'`, a definitive `PAYMENT_FAILED` error is caught, recorded in `effectsExecuted` details, and leaves `paymentShortfallMinor` intact for back-office reconciliation while allowing the ride to advance).
     - On success, appends the `'shortfall'` entry to `context.paymentIntents`, adds its `capturedAmountMinor` to aggregate `context.capturedAmountMinor`, sets `context.paymentShortfallMinor = 0`, and emits `payment.updated`.
   - Upgrade `REFUND_PAYMENT` (#28):
     - Reads `context.paymentIntents` (falling back to single `context.paymentIntentId` for legacy sessions).
     - Computes remaining refundable balance per captured entry (`capturedAmountMinor - refundedAmountMinor`), ordered **shortfall charges first (LIFO), then primary capture**.
     - Splits requested `refundAmountMinor` (or full remaining refundable total if omitted) across entries sequentially using deterministic sub-keys `${effectIdempotencyKey}:${entryIndex}`, updating each entry and aggregate `context.refundedAmountMinor` / `context.paymentStatus` (`'refunded'` when `refundedAmountMinor === capturedAmountMinor`, `'captured'` on partial refund). Checkpoints partial multi-intent refunds safely if a second refund call encounters an indeterminate error (`[Builder's Call]: store per-intent refund progress in context.paymentIntents so retries skip already-refunded child intents`).
5. **Post-Completion Transitions on Terminal States (#3) [Decided]:**
   - In `packages/core/src/workflow/engine.ts` (`canTransition`, `getAvailableTransitions`, `transitionSession`) and `validateWorkflowGraph`:
     - Entering a state with `terminal: true` still sets `session.status = 'completed'`.
     - Remove the blanket `if (currentNode.terminal || session.status === 'completed')` rejection! Instead, a terminal state with `transitions: []` naturally rejects events with `TRANSITION_FROM_TERMINAL_STATE`, whereas a terminal state that **explicitly declares transitions** (e.g., `Paid` with `terminal: true` declaring `REFUND -> Refunded` or partial self-transition `PARTIAL_REFUND -> Paid`) evaluates and executes those declared transitions normally!
     - `validateWorkflowGraph` requires that any transition originating from a `terminal: true` state targets a `terminal: true` state (preventing completed orders from silently re-entering active fulfillment states).
6. **Payment Customer Provisioning & Demo Rider Fix (#10, #15) [Decided]:**
   - Add optional `ensureCustomer?(input: EnsurePaymentCustomerInput): Promise<PaymentCustomerRecord>` to `PaymentAdapter` (`packages/core/src/adapters/contracts.ts`), implemented on `StripePaymentAdapter` (`client.customers.create` with idempotency key) and `MemoryPaymentAdapter`.
   - Add `POST /v1/customers/me/payment-customer` (and admin `POST /v1/admin/customers/:id/payment-customer`) to provision and link `customer.paymentCustomers[provider]` idempotently, plus auto-provision in `CREATE_PAYMENT_HOLD` / `CAPTURE_PAYMENT` when `payments.ensureCustomer` exists, the session has a stored `Customer`, and `paymentCustomerId` is empty (`effect.params?.autoProvisionCustomer !== false`).
   - In `examples/rideshare-reference/src/metroride-config.ts` (#15), remove the fake hardcoded `paymentCustomers: { stripe: 'cus_metroride_demo_rider' }` from `metrorideDemoCustomer` (`paymentCustomers: {}`) so live Stripe test keys either omit `customer` or auto-provision a real test customer cleanly.
7. **Idempotent Stripe Webhook 200 on In-Progress Transition (#31) [Decided]:**
   - In `POST /v1/payments/webhooks/:provider` (`packages/server/src/kinetik.ts`), when the target session has a currently leased `pendingTransition` (`this.runner.isLeased(pending)`), check if the active transition already covers `webhookEvent.paymentIntentId` (or is currently executing). Return `200 OK` `{ received: true, status: 'already_in_progress' }` instead of `409 TRANSITION_IN_PROGRESS` so Stripe does not mark concurrent webhook deliveries as failed.

---

### Sub-Plan 3: State Timeouts, Post-Commit Events, Tenant Streams & SSE Watchdog
**Findings:** #4, #5, #6, #7, #26, #29, #33

1. **Post-Commit Event Publishing (#26) [Decided]:**
   - Refactor `executeEffects` and `TransitionRunner` so events (`dispatch.requested`, `payment.updated`, `notification.sent`, `session.created`, `session.transitioned`) are collected in an in-memory `pendingEvents: KinetikStreamEvent[]` list during effect execution and published to `eventBus` **only after** `compareAndSaveSession` commits the final transition outcome (or immediately when throwing `CustomerActionRequiredError` after persisting `awaitingPayment`). Any subscriber reacting to `dispatch.requested` immediately reads the committed new session state.
2. **Declarative State Timeouts & Unified Sweeper (#4) [Decided]:**
   - Extend `WorkflowStateNodeSchema` in `core` with optional:
     ```ts
     timeout?: {
       afterSeconds: number; // positive integer/number
       event: string;
       payload?: Record<string, unknown>;
     }
     ```
     `validateWorkflowGraph` verifies that `timeout.event` matches a transition on that state whose `allowedActors` includes `'system'`.
   - Extend `CheckoutSessionSchema` with `stateEnteredAt?: string` and `stateTimeoutAt?: string | null`. `createCheckoutSession` and `transitionSession` compute `stateTimeoutAt` purely from `timestamp` + `targetNode.timeout.afterSeconds` (or `undefined` when the target state has no `timeout`).
   - Extend `ListSessionsOptions` with `dueTimeoutBefore?: string` (implemented in `MemoryStorageAdapter` and indexed in `PostgresStorageAdapter` via a `state_timeout_at TIMESTAMPTZ` column + partial index `WHERE state_timeout_at IS NOT NULL`).
   - Add `kinetik.sweep(tenantId, options?)` (and `POST /v1/admin/sweep` + optional `sweeper?: { intervalMs: number; tenantIds: readonly string[] }` with `kinetik.startSweeper()` / `kinetik.stopSweeper()` lifecycle methods on `KinetikServer`):
     - Fires due state timeouts via the normal transition dispatch path as `actor: { id: 'system:timeout', role: 'system' }` with deterministic idempotency key `timeout:${session.id}:${session.currentState}:${session.stateEnteredAt ?? session.updatedAt}`, so two API instances sweeping concurrently never double-fire.
     - Runs `reconcileTenantSessions(..., { dryRun: false })` in the same sweep pass.
3. **Tenant-Wide Event Stream (#5) [Decided]:**
   - Extend `EventBusAdapter` (`contracts.ts`) with `subscribeTenant(tenantId: string, handler: EventSubscriber): () => void`.
   - Implement in `MemoryEventBusAdapter` and `RedisEventBusAdapter` (publishing each event to both session channel `${prefix}:${tenant}:${session}` and tenant channel `${prefix}:${tenant}:*` / `formatRedisTenantEventChannel`, or subscribing via tenant channel so session subscribers receive zero extra traffic!). Publishing to two keys (`session` channel + `tenant` channel) in `RedisEventBusAdapter.publish` keeps `RedisSubscriberLike` simple without requiring `psubscribe` pattern commands!
   - Add `GET /v1/admin/events/stream` (and optional `types` query filter, e.g. `?types=dispatch.requested,session.transitioned`), accessible to `admin` (and `system`).
   - Add `client.subscribeTenantEvents(options)` in `@maetek/kinetik-client`.
4. **SSE Keep-Alive Heartbeats & Client Watchdog (#6, #33) [Decided]:**
   - **Server (#6):** On both `/v1/checkout/sessions/:sessionId/stream` and `/v1/admin/events/stream`, send `: keep-alive\n\n` every `sseKeepAliveMs` (configurable on `KinetikServerConfig`, default `15_000` ms), clearing the timer cleanly on stream abort/close.
   - **Client (#33):** In `subscribeToSessionStream` (`packages/client/src/sse.ts`), track activity on **every raw chunk** received from `reader.read()` (including `: keep-alive` comment frames before `parseSseChunk` filters them!) and reset an idle watchdog timer (`idleTimeoutMs` in `StreamSessionOptions`, default `45_000` ms; `0` disables). If the watchdog fires, abort that fetch reader attempt and trigger the existing exponential-backoff reconnect loop automatically.
5. **Persisted Latest Telemetry in Snapshots (#7) [Decided]:**
   - Add optional `latestTelemetry?: { timestamp: string; data: Record<string, unknown> }` to `CheckoutSessionSchema`.
   - In `POST /v1/checkout/sessions/:sessionId/telemetry`, persist `latestTelemetry` onto the session (best-effort non-conflicting update when no transition lease is active, or atomic patch) so `GET /v1/checkout/sessions/:id` and initial/reconnected `session.snapshot` SSE events carry the last known driver GPS coordinates immediately. `useCheckoutSession` hydrates `latestTelemetry` from `session.snapshot` when present.
6. **Quote Retrieval & Session Quote Inputs (#29) [Decided]:**
   - Add `GET /v1/quotes/:quoteId`: accessible to `admin`, `system`, the `customer` who owns the quote, or an `operator` authorized to read a session referencing `quoteId` (returning `404 QUOTE_NOT_FOUND` otherwise).
   - Include `quote?: { id: string; productSlug: string; inputs?: Record<string, unknown>; subtotalMinor: number; totalMinor: number; currency: CurrencyCode }` in `GetSessionResponse` / `CreateSessionResponse` (loaded from `session.quoteId`) so operators and riders immediately have pickup/dropoff `inputs` without an extra round-trip, plus `client.getQuote(quoteId)` on `KinetikClient`.

---

### Sub-Plan 4: Storage Concurrency, Version History & Cursor Pagination
**Findings:** #9, #43, #44, #45

1. **Optimistic Concurrency on RuleSets, Workflows & Products (#43) [Decided]:**
   - Add optional `expectedVersion?: number | null` (`null` or `0` = must not exist yet; positive integer `N` = current latest version must equal `N`) to `saveRuleSet`, `saveWorkflow`, and `saveProduct` (adding optional `version?: number` to `ProductSchema`, defaulting to `1` and incremented on update) across `StorageAdapter`, `MemoryStorageAdapter`, and `PostgresStorageAdapter` (enforced atomically inside a transaction / `WHERE` clause, throwing `KinetikError('VERSION_CONFLICT', ...)` mapped to HTTP `409`).
   - In `POST /v1/admin/rulesets`, `POST /v1/admin/workflows`, and `POST /v1/admin/products`:
     - Parse `If-Match` header (e.g. `"3"` or `3`) or `body.expectedVersion`.
     - Furthermore, when `body.version` is explicitly supplied on `POST /v1/admin/rulesets` or `POST /v1/admin/workflows` and an existing definition already has `latest.version >= body.version` with **different** content (stale form submission!), reject with `409 VERSION_CONFLICT` unless `allowAutoIncrement?: true` is explicitly passed—preventing two admins editing version 1 simultaneously from silently overwriting each other! (Re-submitting identical content at `latest.version` remains idempotent `200`/`201`.)
2. **Version History Listing Endpoints (#44) [Decided]:**
   - Add `listRuleSetVersions(tenantId: string, ruleSetId: string): Promise<RuleSet[]>` and `listWorkflowVersions(tenantId: string, workflowId: string): Promise<CheckoutWorkflow[]>` (ordered newest version first) to `StorageAdapter`, `MemoryStorageAdapter`, and `PostgresStorageAdapter`.
   - Expose `GET /v1/admin/rulesets/:ruleSetId/versions`, `GET /v1/admin/rulesets/:ruleSetId/versions/:version`, `GET /v1/admin/workflows/:workflowId/versions`, and `GET /v1/admin/workflows/:workflowId/versions/:version` on `KinetikServer` and `KinetikClient.admin`.
3. **Cursor Pagination & Customer Search (#9, #45) [Decided]:**
   - Extend `ListSessionsOptions` with `cursor?: string` and add `listSessionsPage(tenantId: string, options?: ListSessionsOptions): Promise<{ sessions: CheckoutSession[]; nextCursor: string | null }>` (keeping `listSessions` working or delegating to `listSessionsPage` for internal callers). Cursor encodes `(updatedAt, id)` in base64url for stable keyset pagination (`(updated_at, id) < (cursor_ts, cursor_id)` ordered by `updated_at DESC, id DESC`).
   - `GET /v1/checkout/sessions` accepts `?cursor=<token>&limit=<1..100>` and returns `{ sessions, nextCursor }` (fetching additional pages internally if `authorizeSession` filters rows so `nextCursor` never prematurely terminates).
   - Extend `ListCustomersOptions` with `cursor?: string` and `query?: string` (case-insensitive substring match against `profile.displayName`, `profile.email`, `profile.phone`, `id`, and linked identity `email` — using `ILIKE` / JSONB text extraction in Postgres and lowercase substring match in memory), plus `listCustomersPage(tenantId, options): Promise<{ customers: Customer[]; nextCursor: string | null }>`.
   - `GET /v1/admin/customers` accepts `?cursor=<token>&query=<text>&limit=<1..100>` and returns `{ customers, nextCursor }`. Update `KinetikClient` methods accordingly.

---

### Sub-Plan 5: Tauri Plugin, Offline Sync SDK, React Hooks & Adaptive UI
**Findings:** #14, #34, #35, #37, #38, #39, #40, #41, #42, #46, #47

1. **Tauri Plugin Build Script, Permissions & Attempt Counter (#14, #41) [Decided]:**
   - Add `build.rs` using `tauri-plugin` (`tauri_plugin::Builder::new(&["enqueue_command", "list_commands", "ack_command", "record_command_attempt", "clear_commands"]).build()`) and `[build-dependencies] tauri-plugin = { version = "2", features = ["build"] }` in `crates/tauri-plugin-kinetik/Cargo.toml`.
   - Add `record_command_attempt(idempotency_key: String, last_error: Option<String>) -> Result<Option<QueuedCommand>, String>` to `OfflineQueue` and `lib.rs` (incrementing `attempts` and persisting `last_error` to disk).
   - Commit generated/authored `crates/tauri-plugin-kinetik/permissions/default.toml` granting `allow-enqueue-command`, `allow-list-commands`, `allow-ack-command`, `allow-record-command-attempt`, and `allow-clear-commands`, and wire `"kinetik:default"` into `apps/operator-app/src-tauri/capabilities/default.json`!
2. **Reusable Smart Offline Queue Sync in `@maetek/kinetik-client` (#41) [Decided]:**
   - Export `createOfflineCommandQueue`, `flushOfflineQueue`, and types from `@maetek/kinetik-client` (with pluggable Tauri invoke bridge or storage callback, refactored into `apps/operator-app`).
   - `flushOfflineQueue` classifies errors:
     - **Permanent refusals** (`KinetikClientError` with HTTP `400`, `403`, `404`, `422`, or `409` *except* `TRANSITION_IN_PROGRESS` / `REQUEST_IN_PROGRESS` / `SESSION_CONFLICT`): ack/drop the permanently refused command (and optionally any queued commands for the same `sessionId` when `dropSessionOnPermanentError?: boolean`, default `true`), recording them in `FlushResult.dropped: Array<{ command, code, message }>` so subsequent rides in the queue continue flushing!
     - **Transient errors** (network failure, HTTP `408`, `429`, `5xx`, or `409 TRANSITION_IN_PROGRESS` / `REQUEST_IN_PROGRESS` / `SESSION_CONFLICT`): call `queue.recordAttempt(idempotencyKey, message)` and stop flushing for that session/pass so command ordering is preserved for retry.
3. **`useCheckoutSession` Reconnect State Sync & Error Clearing (#34, #35) [Decided]:**
   - In `packages/react/src/use-checkout-session.ts`:
     - When `onStateChange` transitions to `'open'`, clear any prior stream connection error (`setError(null)` when the active error came from `onError` / stream fetch, tracking `streamErrorRef` separately from user action errors) (#35).
     - When `session.snapshot` arrives on SSE, compare `(incoming.currentState, incoming.revision)` against the hook's last loaded `(currentState, revision)` (and check whether `currentStep` is loaded). Whenever it differs (such as after an offline reconnect where transitions occurred while disconnected), trigger `void loadSession(controller.signal)` so `currentStep`, `availableTransitions`, and `pendingPayment` all refresh atomically (#34)!
4. **Adaptive Tokens, Theme CSS Variables & `Kinetik.Action` Contrast (#38) [Decided]:**
   - In `@maetek/kinetik-tokens` and `KinetikTargetProvider`:
     - Inject full `--kinetik-*` CSS custom properties on `KinetikTargetProvider` for both `theme="light"` and `theme="dark"` (`KINETIK_DARK_THEME_OVERRIDES`), plus `--kinetik-color-brand-foreground` computed for WCAG AA ≥ 4.5:1 contrast against each target's accent (`#0F172A` dark ink on Web `#00C6FF` → 9.8:1 and Mobile `#FF5500` → 5.8:1; `#F8FAFC` light ink on Desktop `#0052FF` → 5.5:1).
   - In `KinetikAction`:
     - Read colors via CSS custom properties (`var(--kinetik-color-brand-primary)`, `var(--kinetik-color-brand-foreground)`, `var(--kinetik-color-surface-elevated)`, etc.) so `theme="dark"` and app CSS variable overrides theme every primitive.
     - Accept `type?: 'button' | 'submit' | 'reset'` (default `'button'`) and make `onClick` optional when `type="submit"`.
5. **Commerce Components Polish & Base Stylesheet (#37, #39, #40) [Decided]:**
   - **`DynamicProductConfigurator` custom field renderers (#37):** Add `customFieldComponents?: Record<string, ComponentType<ProductFieldControlProps>>` (matched by field name `key`, widget `x-kinetik-widget`, or `format`, e.g., `map_pin` or `origin`), and do **not** pre-fill `{ lat: 0, lng: 0 }` (Gulf of Guinea) as valid default coordinates when no `default` or `initialValues` is given (`undefined` until selected, failing required validation cleanly if unpicked).
   - **`CheckoutOrchestrator` `pendingPayment` prop & labels (#39, #40):**
     - Pass `pendingPayment: PendingPayment | null` in `CheckoutStepComponentProps` (#40), and disable/hide default payment submission controls while `pendingPayment` is active.
     - Add optional `label?: string` to `WorkflowTransitionSchema` in `core` (falling back to humanized event title case, e.g., `AUTHORIZE_PAYMENT` → `Authorize payment`, instead of raw screaming snake case) and customizable `labels` props on `CheckoutOrchestrator` and `QuoteReceiptCard` (#39).
     - In `QuoteReceiptCard` (#39), hide internal `rejection.code` prefixes by default (`showRejectionCodes?: boolean`, default `false`, still exposing `data-kinetik-rejection={rejection.code}` for tests) and allow `emptyMessage` override.
     - Ship an optional clean base CSS stylesheet (`@maetek/kinetik-ui/styles.css` exported in `packages/ui/package.json` `exports`) using `--kinetik-*` variables (#39).
6. **Mobile Safe-Area, `Kinetik.Sheet` Positioning/ARIA & `Kinetik.DataGrid` Keyboard Navigation (#42, #46, #47) [Decided]:**
   - **`Kinetik.Page` (#42):** Use `paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))'` on `mobile`.
   - **`Kinetik.Sheet` (#42, #46):**
     - On `mobile`, position fixed at the bottom edge (`position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 50, paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))'`) with backdrop.
     - On `web`, position centered modal overlay with `aria-modal="true"`.
     - On `desktop` (`docked-inspector`), render as a non-modal `<aside>` (or `<section role="region" aria-label={title}>` without `aria-modal="true"`) so screen readers do not lock out the main workspace (#46).
   - **`Kinetik.DataGrid` (#47):**
     - Track row DOM refs (`rowRefs.current[nextIndex]?.focus()`) so `ArrowDown` and `ArrowUp` move actual DOM focus along with `focusedIndex` (using `index` consistently instead of getting stuck).
     - In `handleTableRowKeyDown` (and row `onClick`), ignore events originating from interactive descendant elements (`event.target !== event.currentTarget` when `(event.target as HTMLElement).closest('button, a, input, select, textarea')` is non-null) so pressing `Enter` or `Space` on an action button inside a row activates the button rather than `onRowSelect`.

---

### Sub-Plan 6: CLI, Live-System MCP Tools, Reference App & Docs Verification
**Findings:** #1, #12, #13, #17, #19, #24

1. **`kinetik validate --config` Path Resolution & Empty-Folder Warnings (#17) [Decided]:**
   - In `runValidateCommand` (`packages/cli/src/commands/validate.ts`), resolve `domainDirs.*` relative to `path.dirname(configPath)` rather than `cwd` whenever a config file is loaded!
   - Include a `warnings: StructuredIssue[]` array on `ValidateCommandResult` (and warn when a configured domain directory does not exist or contains zero `.json` files; add `--strict` flag if callers want empty dirs to fail).
2. **Custom Effect Reporting in Validation & Simulation (#19) [Decided]:**
   - In `validateDomainDocument('workflow', ...)` and `runSimulateInProcess`, collect and return `requiredCustomEffects: string[]` listing every `CUSTOM` effect `params.name` referenced in the workflow, and emit a validation error (`MISSING_CUSTOM_EFFECT_NAME`) if any `CUSTOM` effect omits a non-empty `params.name`. Also allow passing `registeredCustomEffects?: string[]` to flag unknown/misspelled handler names statically!
3. **MCP File-Path Inputs, Compact Traces & Live-System Read-Only Tools (#1, #24) [Decided]:**
   - **File-path inputs & compact output (#24):** Allow design-time MCP tools (`kinetik_validate_domain`, `kinetik_validate_screen`, `kinetik_simulate_pricing`, `kinetik_simulate_workflow`, `kinetik_replay_pricing`, `kinetik_check_rule_invariants`) to accept `*Path` string alternatives (e.g., `documentPath`, `productPath`, `ruleSetPath`, `workflowPath`, `screenPath`, `scenariosPath`) resolved from disk, and add `includeTraces?: boolean` (default `false` on `kinetik_check_rule_invariants` and `kinetik_simulate_workflow` summary mode, returning full per-rule traces only on failed scenarios or when `includeTraces: true`).
   - **Read-only live-system MCP tools (#1):** Add 4 read-only runtime tools to `kinetik mcp` powered by `@maetek/kinetik-client` (configured via `kinetik mcp --api-url <url> --token <token>` or `KINETIK_API_URL` / `KINETIK_API_TOKEN` in the CLI entrypoint, with per-call optional `apiUrl` override; returning a clear configuration hint when unconfigured):
     1. `kinetik_live_list_sessions` (filters: `status`, `state`, `customerId`, `operatorId`, `limit`, `cursor`)
     2. `kinetik_live_get_session` (`sessionId` — returns session, step, transitions, quote summary, payment ledger)
     3. `kinetik_live_get_session_audit` (`sessionId` — fetches `/v1/checkout/sessions/:id/audit` pricing audit record)
     4. `kinetik_live_reconcile_preview` (calls reconciliation in strict `dryRun: true` mode — never mutates live state)
4. **CLI README, Bundled Skill & Developer's Guide Recipe Typechecking (#12, #13) [Decided]:**
   - Update `packages/cli/README.md` and `packages/cli/skill/SKILL.md` to document all 13 MCP tools (the 9 design-time tools + 4 read-only live tools) accurately (#13).
   - Fix the broken recipes in `docs/DEVELOPERS_GUIDE.md` and regenerate/sync `apps/web/src/data/docs.ts` & `apps/web/public/llms.txt` (#12):
     - Replace non-existent `client.abandonPendingPayment()` with the real API (or add `client.abandonPendingPayment(sessionId)` / document the exact `dispatchEvent` replacement flow — `[Builder's Call]: both add a convenience client.abandonPendingPayment(sessionId) helper if supported by the server endpoint OR align the 3-D Secure recipe to the exact client.dispatchEvent(sessionId, { event, payload }) signature, and fix useQuote(client, { productSlug, inputs })`).
     - Add a Vitest / `tsc` doc-snippet verification test (`packages/cli/tests/docs-snippets.test.ts` or root `tsconfig.docs.json` check) that extracts TypeScript code blocks from `docs/DEVELOPERS_GUIDE.md` and typechecks them in CI so documentation recipes can never drift from package types again!
5. **Reference App & Changesets Alignment:**
   - Update `examples/rideshare-reference`, `apps/customer-app`, `apps/operator-app`, `apps/studio-app`, and `apps/web` to use the new `ASSIGN_OPERATOR` effect, `timeout` definitions, `COLLECT_PAYMENT_SHORTFALL`, `tauri-plugin-kinetik` permissions, and updated client/UI signatures, and add Changesets for all modified `@maetek/kinetik-*` packages.

---

## 7. What Is Left to the Builder

- Exact base64url cursor payload encoding format for `listSessionsPage` and `listCustomersPage` (as long as invalid cursors return `400 INVALID_CURSOR` and pagination is deterministic under concurrent inserts).
- Internal buffering mechanics in `TransitionRunner` for post-commit event emission (provided no event is emitted if the final CAS write throws `SessionConflictError`, and `payment.updated` for `requires_action` still emits when persisting `awaitingPayment`).
- Exact CSS class/variable naming inside the new optional `@maetek/kinetik-ui/styles.css` stylesheet, provided all colors derive from `--kinetik-*` custom properties.
- Whether `zod` is upgraded to patched `^3.25.76+` or `^4.x`, chosen by checking `pnpm audit` advisory resolution and minimal public type friction across `@maetek/kinetik-core`.
