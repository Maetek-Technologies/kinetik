# Sub-Plan 2: Payments, Shortfall Ledger, Post-Completion Refunds & Recalculation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Stripe and Memory holds safe by default on standard Stripe accounts, preserve metered metrics during tip recalculation, skip eligibility on final recalculation, fail fast on missing `CUSTOM` handlers, add a multi-intent payment ledger with `COLLECT_PAYMENT_SHORTFALL` and multi-charge `REFUND_PAYMENT`, support post-completion transitions on terminal states, add payment customer provisioning, fix the demo rider's fake Stripe customer ID, and return `200` on concurrent Stripe webhook deliveries (Findings #2, #3, #10, #15, #16, #18, #21, #27, #28, #30, #31).

**Architecture:** Extend `@maetek/kinetik-core` with `SessionPaymentEntrySchema`, `COLLECT_PAYMENT_SHORTFALL`, `evaluatePricing(..., { skipEligibility })`, `PaymentAdapter.ensureCustomer`, and terminal-to-terminal workflow transitions. Flip `StripePaymentAdapter` and `MemoryPaymentAdapter` to `autoIncrementAuthorization: false` / `onExceededHold: 'capture_authorized'` by default, then wire multi-intent tracking, shortfall capture, multi-intent refunds, dual-mode `resolveFinalMetrics`, missing-handler hard failures, and idempotent webhook handling in `@maetek/kinetik-server`.

**Tech Stack:** TypeScript, Stripe SDK v18, Zod, Hono, Vitest, Biome.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages: only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
- Postgres 1:1 schema parity: every table, column, nullability rule, primary key, and index in `packages/adapter-postgres/src/schema.ts` (Drizzle) must match `packages/adapter-postgres/src/migrations.ts` (idempotent bootstrap SQL), verified by `packages/adapter-postgres/tests/postgres-adapter.test.ts`.
- Payment & CAS safety (`transition-runner.ts`): all irreversible external operations (`CREATE_PAYMENT_HOLD`, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RELEASE_PAYMENT_HOLD`, `REFUND_PAYMENT`, `COMMIT_INVENTORY`, `RELEASE_INVENTORY`, `CUSTOM`) must be listed in `EXTERNAL_EFFECTS` and executed with journal-derived idempotency keys between `compareAndSaveSession` checkpoints. `KinetikError` (except `PAYMENT_INDETERMINATE`) denotes definitive non-execution; any other error leaves the transition pending for retry/reconciliation.
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.
- `@maetek/kinetik-core` remains 100% zero-IO.

## Review Focus

- Indeterminate failure mid-way through a 2-intent `REFUND_PAYMENT` (shortfall intent refunded, primary capture refund times out): retry must read persisted `context.paymentIntents` progress and refund only the remaining primary capture without double-refunding the shortfall (`Task 4`).
- `COLLECT_PAYMENT_SHORTFALL` triggering 3-D Secure `requires_action` after `CAPTURE_PAYMENT` already captured the primary hold: `TransitionRunner` must resume at `COLLECT_PAYMENT_SHORTFALL` using `awaitingPayment`, never re-executing `CAPTURE_PAYMENT` (`Task 4`).
- Terminal state declaring a transition back to a non-terminal state (e.g. `Paid (terminal) -> InProgress (non-terminal)`): `validateWorkflowGraph` must reject with `TERMINAL_TO_NON_TERMINAL` (`Task 1`).
- Opt-in `autoIncrementAuthorization: true` on an ineligible Stripe account returning HTTP 400 `"not eligible for the requested card features"`: must throw `PAYMENT_CONFIGURATION_ERROR` (HTTP `502`) rather than `PAYMENT_FAILED` (HTTP `402` declined card) (`Task 2`).
- Second `RECALCULATE_FINAL_QUOTE` triggered by a `customer` supplying both `tipMinor` and spoofed `actualDistanceMiles`: must reject with `403 UNTRUSTED_PRICING_INPUT`, while clean `{ tipMinor }` preserves `context.finalMetrics` (`Task 3`).

---

### Task 1: Core Multi-Intent Schema, `COLLECT_PAYMENT_SHORTFALL`, `skipEligibility`, `ensureCustomer` & Terminal Transitions (#3, #10, #21, #27)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:7-32, 95-190, 290-335`
- Modify: `packages/core/src/workflow/engine.ts:145-260`
- Modify: `packages/core/src/pricing/engine.ts:480-560`
- Modify: `packages/core/src/adapters/contracts.ts:220-285`
- Test: `packages/core/tests/workflow.test.ts`
- Test: `packages/core/tests/pricing.test.ts`

**Interfaces:**
- Consumes: `WorkflowEffectTypeSchema`, `validateWorkflowGraph`, `evaluatePricing`, `PaymentAdapter`.
- Produces:
  - `WorkflowEffectTypeSchema` adding `'COLLECT_PAYMENT_SHORTFALL'`.
  - `SessionPaymentEntrySchema` & `SessionPaymentEntry` exported from `@maetek/kinetik-core`.
  - `EvaluatePricingOptions = { skipEligibility?: boolean }` parameter on `evaluatePricing`.
  - `EnsurePaymentCustomerInput`, `PaymentCustomerRecord`, and optional `PaymentAdapter.ensureCustomer?(input: EnsurePaymentCustomerInput): Promise<PaymentCustomerRecord>`.
  - `validateWorkflowGraph` permitting transitions on `terminal: true` states iff every target state is also `terminal: true` (`TERMINAL_TO_NON_TERMINAL` otherwise).
  - `canTransition` / `getAvailableTransitions` evaluating declared transitions on `terminal: true` states (rejecting `TRANSITION_FROM_TERMINAL_STATE` only when `currentNode.transitions.length === 0`).

- [ ] **Step 1: Write failing tests in `packages/core/tests/workflow.test.ts` and `packages/core/tests/pricing.test.ts`**

Add tests:
- `allows declared terminal-to-terminal transitions (e.g. Paid -> Refunded) while setting status completed` (asserts `status === 'completed'`, `getAvailableTransitions` returns `[REFUND]` for `admin`, and `transitionSession` advances to `Refunded`).
- `rejects terminal state transitioning to a non-terminal state in validateWorkflowGraph` (asserts issue code `TERMINAL_TO_NON_TERMINAL`).
- `still rejects events on terminal states with no declared transitions` (asserts `TRANSITION_FROM_TERMINAL_STATE`).
- `skips eligibility phase when skipEligibility is true` (`maxDistance` rule with `distanceMiles: 50` returns `eligible: true` and `totalMinor > 0`).

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-core exec vitest run tests/workflow.test.ts tests/pricing.test.ts`
Expected: FAIL on all 4 tests.

- [ ] **Step 3: Implement core workflow, pricing, and adapter contract additions**

- In `packages/core/src/workflow/schema.ts`: add `'COLLECT_PAYMENT_SHORTFALL'` to `WorkflowEffectTypeSchema`; export `SessionPaymentEntrySchema` (`paymentIntentId`, `kind: z.enum(['hold', 'direct', 'shortfall'])`, `status`, `currency`, `authorizedAmountMinor`, `capturedAmountMinor`, `refundedAmountMinor`, `paymentMethodId?`, `createdAt`, `updatedAt`); update `validateWorkflowGraph` so terminal states may declare transitions only to other `terminal: true` states (`TERMINAL_TO_NON_TERMINAL`).
- In `packages/core/src/workflow/engine.ts`: in `canTransition` and `getAvailableTransitions`, replace `if (currentNode.terminal || session.status === 'completed')` with `if (currentNode.terminal && currentNode.transitions.length === 0)` (keeping `session.status = targetNode.terminal ? 'completed' : 'active'`).
- In `packages/core/src/pricing/engine.ts`: add `options?: EvaluatePricingOptions` (`{ skipEligibility?: boolean }`) to `evaluatePricing`; skip `'eligibility'` phase when `options?.skipEligibility === true`.
- In `packages/core/src/adapters/contracts.ts`: add `EnsurePaymentCustomerInput`, `PaymentCustomerRecord`, and optional `ensureCustomer` on `PaymentAdapter`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-core test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/tests
git commit -m "feat(core): support terminal-to-terminal transitions, skipEligibility, payment ledger schema, and ensureCustomer"
```

---

### Task 2: Safe Default Hold Options in Stripe & Memory Payment Adapters + `ensureCustomer` (#10, #16, #30)

**Files:**
- Modify: `packages/payment-stripe/src/types.ts:40-104`
- Modify: `packages/payment-stripe/src/adapter.ts:110-310`
- Modify: `packages/adapter-memory/src/payment.ts:40-85, 290-390`
- Modify: `packages/server/src/errors.ts:120-165`
- Test: `packages/payment-stripe/tests/stripe-adapter.test.ts`
- Test: `packages/adapter-memory/tests/memory-adapters.test.ts`

**Interfaces:**
- Consumes: `PaymentAdapter.ensureCustomer` (Task 1).
- Produces:
  - `StripePaymentAdapter` defaults: `autoIncrementAuthorization = false`, `allowOvercapture = false`, `onExceededHold = 'capture_authorized'`.
  - `StripeClientLike.customers?: { create(...) }` and `StripePaymentAdapter.ensureCustomer`.
  - `KinetikError('PAYMENT_CONFIGURATION_ERROR')` mapped to HTTP `502` when Stripe rejects ineligible card feature options.
  - `MemoryPaymentAdapterOptions`: `autoIncrementAuthorization?: boolean` (default `false`), `onExceededHold?: 'capture_authorized' | 'fail'` (default `'capture_authorized'`), and `MemoryPaymentAdapter.ensureCustomer`.

- [ ] **Step 1: Write failing tests in `packages/payment-stripe/tests/stripe-adapter.test.ts` and `packages/adapter-memory/tests/memory-adapters.test.ts`**

Add tests:
- `omits incremental authorization and overcapture options by default on createHold` (`payment_method_options` omitted).
- `maps Stripe feature-ineligibility 400 error to PAYMENT_CONFIGURATION_ERROR` (with `autoIncrementAuthorization: true` and mock throwing 400 `"This account is not eligible for the requested card features"`).
- `provisions a Stripe customer via ensureCustomer with idempotency key` (returns `{ provider: 'stripe', paymentCustomerId }`).
- `caps capture at authorized hold and reports shortfallMinor by default` (hold `1000`, capture `1500` on default `MemoryPaymentAdapter` → `capturedAmountMinor === 1000`, `shortfallMinor === 500`).
- `provisions deterministic payment customer id via ensureCustomer` (repeated calls return identical `cus_mem_*`).

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-payment-stripe test && pnpm --filter @maetek/kinetik-adapter-memory test`
Expected: FAIL on all 5 new tests.

- [ ] **Step 3: Implement Stripe and Memory adapter changes**

- In `packages/payment-stripe/src/adapter.ts`: default `autoIncrementAuthorization = config.autoIncrementAuthorization ?? false`, `allowOvercapture = config.allowOvercapture ?? false`, `onExceededHold = config.onExceededHold ?? 'capture_authorized'`. In `mapStripeError`, detect `statusCode === 400` matching `/not eligible for the requested card features/i` and throw `KinetikError('PAYMENT_CONFIGURATION_ERROR', ...)`. Implement `ensureCustomer` calling `this.client.customers.create` with `idempotencyKey`.
- In `packages/server/src/errors.ts`: map `PAYMENT_CONFIGURATION_ERROR` to HTTP `502`.
- In `packages/adapter-memory/src/payment.ts`: add `autoIncrementAuthorization` (default `false`) and `onExceededHold` (default `'capture_authorized'`); when `input.amountMinor > existing.authorizedAmountMinor` and no explicit fault overrides and `!this.autoIncrementAuthorization`, cap at `existing.authorizedAmountMinor` with `shortfallMinor` (`'capture_authorized'`) or throw `PAYMENT_INCREMENT_UNAVAILABLE` (`'fail'`). Implement `ensureCustomer`. Update existing IC+ tests to pass `autoIncrementAuthorization: true` explicitly.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-payment-stripe test && pnpm --filter @maetek/kinetik-adapter-memory test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/payment-stripe packages/adapter-memory packages/server/src/errors.ts
git commit -m "fix(payments): default incremental auth/overcapture to opt-in, align memory shortfalls, and add ensureCustomer"
```

---

### Task 3: `RECALCULATE_FINAL_QUOTE` Metric Preservation, Dual-Mode Metering & Missing `CUSTOM` Handler Hard Failure (#2, #18, #21)

**Files:**
- Modify: `packages/server/src/types.ts:70-150`
- Modify: `packages/server/src/services/effect-executor.ts:310-420, 725-765`
- Modify: `packages/server/src/services/transition-runner.ts:35-65, 200-235`
- Modify: `packages/server/src/errors.ts:120-165`
- Test: `packages/server/tests/recalculation-and-custom-effects.test.ts` (Create)

**Interfaces:**
- Consumes: `evaluatePricing(..., { skipEligibility })` (Task 1), `isBackOfficeRole` (Sub-Plan 1 Task 3).
- Produces:
  - `FinalMetricsRequest` and `KinetikServerConfig.resolveFinalMetrics?: (req: FinalMetricsRequest) => Promise<Record<string, unknown>> | Record<string, unknown>`.
  - `RECALCULATE_FINAL_QUOTE` preserving `context.finalMetrics`, skipping eligibility by default (`params.enforceEligibility === true` opts back in), and enforcing `allowOperatorMetrics` / `resolveFinalMetrics`.
  - `CUSTOM` effect throwing `KinetikError('MISSING_CUSTOM_EFFECT_HANDLER')` (HTTP `500`, rolling back transition) when handler or `params.name` is missing.

- [ ] **Step 1: Write failing tests in `packages/server/tests/recalculation-and-custom-effects.test.ts`**

Add tests:
- `preserves context.finalMetrics when RECALCULATE_FINAL_QUOTE runs a second time for a tip` (first transition meters `distanceMiles: 12`; second `customer` transition sends `{ tipMinor: 300 }` → `finalTotalMinor` preserved and `finalChargeMinor === finalTotalMinor + 300`).
- `rejects metered payload from customer on second RECALCULATE_FINAL_QUOTE` (`403 UNTRUSTED_PRICING_INPUT`).
- `supports resolveFinalMetrics and allowOperatorMetrics: false for server-side metering`.
- `skips eligibility checks on RECALCULATE_FINAL_QUOTE by default and enforces them when enforceEligibility is true`.
- `fails and rolls back transition when CUSTOM effect handler is missing` (HTTP `500 MISSING_CUSTOM_EFFECT_HANDLER`, session stays in prior state).

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/recalculation-and-custom-effects.test.ts`
Expected: FAIL on all 5 tests.

- [ ] **Step 3: Implement recalculation and custom effect fail-fast logic**

- In `packages/server/src/services/effect-executor.ts`:
  - In `RECALCULATE_FINAL_QUOTE`: initialize `mergedMetrics` from `isPlainRecord(context.finalMetrics) ? { ...context.finalMetrics } : { ...(storedQuote.cartContext.metrics ?? {}) }`. Reject `customer` metered payloads (`UNTRUSTED_PRICING_INPUT`); reject `operator` metered payloads when `effect.params?.allowOperatorMetrics === false`; merge `await input.resolveFinalMetrics(...)` over operator metrics when configured. Pass `{ skipEligibility: effect.params?.enforceEligibility !== true }` to `evaluatePricing`.
  - In `CUSTOM`: throw `new KinetikError('MISSING_CUSTOM_EFFECT_HANDLER', ...)` when `!handlerName || !handler`.
- In `packages/server/src/errors.ts`: map `MISSING_CUSTOM_EFFECT_HANDLER` to HTTP `500`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src packages/server/tests/recalculation-and-custom-effects.test.ts
git commit -m "fix(server): preserve finalMetrics on recalculation, skip eligibility by default, and fail fast on missing CUSTOM handlers"
```

---

### Task 4: Multi-Intent Payment Ledger, `COLLECT_PAYMENT_SHORTFALL` & Multi-Charge `REFUND_PAYMENT` (#27, #28)

**Files:**
- Modify: `packages/server/src/services/transition-runner.ts:15-30`
- Modify: `packages/server/src/services/effect-executor.ts:225-620`
- Test: `packages/server/tests/shortfall-and-multi-refund.test.ts` (Create)

**Interfaces:**
- Consumes: `SessionPaymentEntry`, `WorkflowEffectType = 'COLLECT_PAYMENT_SHORTFALL'` (Task 1), `MemoryPaymentAdapter` shortfall defaults (Task 2).
- Produces:
  - `EXTERNAL_EFFECTS` including `'COLLECT_PAYMENT_SHORTFALL'`.
  - `context.paymentIntents: SessionPaymentEntry[]` updated by `CREATE_PAYMENT_HOLD`, `CAPTURE_PAYMENT`, `COLLECT_PAYMENT_SHORTFALL`, `RELEASE_PAYMENT_HOLD`, and `REFUND_PAYMENT`.
  - `COLLECT_PAYMENT_SHORTFALL` with `params.onFailure?: 'fail' | 'record_shortfall'` (default `'fail'`).
  - Multi-intent `REFUND_PAYMENT` refunding shortfall charges first (LIFO) then primary capture using `${effectIdempotencyKey}:${entry.paymentIntentId}` sub-keys, persisting per-intent progress so retries after an indeterminate error never double-refund.

- [ ] **Step 1: Write failing tests in `packages/server/tests/shortfall-and-multi-refund.test.ts`**

Add tests:
- `captures hold then collects shortfall in a second PaymentIntent and tracks both in context.paymentIntents` (hold `1414`, final `3627` → 2 entries, `capturedAmountMinor === 3627`, `paymentShortfallMinor === 0`).
- `skips COLLECT_PAYMENT_SHORTFALL when paymentShortfallMinor is 0`.
- `pauses at COLLECT_PAYMENT_SHORTFALL for 3-D Secure without re-capturing primary hold on confirm`.
- `leaves shortfall recorded when COLLECT_PAYMENT_SHORTFALL uses onFailure: record_shortfall and card declines`.
- `refunds across shortfall and primary PaymentIntents (partial and full) including post-terminal REFUND transition`.
- `recovers cleanly when second intent refund fails with PAYMENT_INDETERMINATE` (retry skips already-refunded shortfall intent).

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/shortfall-and-multi-refund.test.ts`
Expected: FAIL on all 6 tests.

- [ ] **Step 3: Implement ledger helpers, `COLLECT_PAYMENT_SHORTFALL`, and multi-intent `REFUND_PAYMENT`**

- Add `'COLLECT_PAYMENT_SHORTFALL'` to `EXTERNAL_EFFECTS` in `packages/server/src/services/transition-runner.ts`.
- In `packages/server/src/services/effect-executor.ts`:
  - Add pure helpers `upsertPaymentEntry(context, entry)` and `syncAggregatePaymentFields(context)`.
  - Implement `case 'COLLECT_PAYMENT_SHORTFALL'`: skip when `shortfallMinor <= 0`; call `obtainPayment(..., 'capture', 'captured', awaitedPaymentIntentId, () => payments.capture({ ... }))`; catch definitive `PAYMENT_FAILED` (never `CustomerActionRequiredError` or `PAYMENT_INDETERMINATE`) when `effect.params?.onFailure === 'record_shortfall'`.
  - Update `case 'REFUND_PAYMENT'`: gather refundable entries from `context.paymentIntents` (fallback to single `context.paymentIntentId`), order `'shortfall'` before `'hold'`/`'direct'` (newest first), skip entries already refunded for this `effectIdempotencyKey`, refund sequentially with `${effectIdempotencyKey}:${entry.paymentIntentId}`, and update `context.paymentIntents` after each succeeded provider call.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/services/transition-runner.ts packages/server/src/services/effect-executor.ts packages/server/tests/shortfall-and-multi-refund.test.ts
git commit -m "feat(server): add multi-intent payment ledger, COLLECT_PAYMENT_SHORTFALL, and multi-charge REFUND_PAYMENT"
```

---

### Task 5: Payment Customer Auto-Provisioning, Demo Rider Fix & Concurrent Webhook 200 (#10, #15, #31)

**Files:**
- Modify: `packages/server/src/services/effect-executor.ts:220-265`
- Modify: `packages/server/src/kinetik.ts:616-645, 1240-1470`
- Modify: `packages/client/src/client.ts` & `packages/client/src/types.ts`
- Modify: `examples/rideshare-reference/src/metroride-config.ts:45-65`
- Test: `packages/server/tests/payment-safety.test.ts`

**Interfaces:**
- Consumes: `PaymentAdapter.ensureCustomer` (Task 2).
- Produces:
  - `POST /v1/customers/me/payment-customer` and `POST /v1/admin/customers/:customerId/payment-customer` returning `{ customer, provider, paymentCustomerId }`.
  - Auto-provisioning in `CREATE_PAYMENT_HOLD` / `CAPTURE_PAYMENT` when `payments.ensureCustomer` is implemented and `customer.paymentCustomers` has no entry (`params.autoProvisionCustomer !== false`).
  - `POST /v1/webhooks/payments` (`PAYMENT_WEBHOOK_PATH`) returning `200 OK` `{ received: true, status: 'already_in_progress' }` when a matching `pendingTransition` is leased or on `TRANSITION_IN_PROGRESS`/`SESSION_CONFLICT`.

- [ ] **Step 1: Write failing tests in `packages/server/tests/payment-safety.test.ts`**

Add tests:
- `auto-provisions payment customer on first hold and persists it on Customer.paymentCustomers`.
- `POST /v1/customers/me/payment-customer provisions and returns paymentCustomerId idempotently`.
- `returns 200 already_in_progress when payment webhook arrives during an active leased transition`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/payment-safety.test.ts`
Expected: FAIL on all 3 new tests.

- [ ] **Step 3: Implement customer provisioning routes, auto-provisioning, demo rider cleanup, and webhook 200 handling**

- In `packages/server/src/kinetik.ts`:
  - In `POST /v1/webhooks/payments`: if `pending && this.runner.isLeased(pending)`, return `c.json(success({ received: true, status: 'already_in_progress' }))`. Also catch `HttpError` with `code === 'TRANSITION_IN_PROGRESS' || code === 'SESSION_CONFLICT'` and return `200 { received: true, status: 'already_in_progress' }`.
  - Add `POST /v1/customers/me/payment-customer` and `POST /v1/admin/customers/:customerId/payment-customer`.
- In `packages/server/src/services/effect-executor.ts`: if `!paymentCustomerId && payments.ensureCustomer && input.session.customerId && effect.params?.autoProvisionCustomer !== false`, provision and persist on the stored `Customer` before calling `createHold` / `capture`.
- In `packages/client/src/client.ts`: add `ensurePaymentCustomer()` and `admin.ensurePaymentCustomer(customerId)`.
- In `examples/rideshare-reference/src/metroride-config.ts`: change `metrorideDemoCustomer.paymentCustomers` from `{ stripe: 'cus_metroride_demo_rider' }` to `{}`.

- [ ] **Step 4: Run full workspace verification for Sub-Plan 2**

Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`
Expected: All builds, typecheck, lint, and tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server packages/client examples/rideshare-reference
git commit -m "feat(payments): add payment customer provisioning, remove fake demo Stripe ID, and return 200 on concurrent webhooks"
```
