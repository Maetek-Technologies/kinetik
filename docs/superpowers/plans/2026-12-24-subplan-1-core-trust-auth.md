# Sub-Plan 1: Core Schema, Dependencies, Trust & Auth Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate high-severity dependency advisories and lock down Kinetik's context hygiene, operator assignment, back-office trust boundaries, fact-to-fact guards, OIDC expiry enforcement, error sanitization, and anonymous price estimates (Findings #8, #11, #20, #22, #23, #25, #32, #36, #48).

**Architecture:** Harden pure domain schemas and workflow evaluation in `@maetek/kinetik-core` first (`RESERVED_CONTEXT_KEYS`, `ASSIGN_OPERATOR`, `CheckoutSession.operatorId`, `RuleCondition.valueFromFact`, role-aware transition error selection, and `initialContextSchema`), then enforce default `operator` session isolation, `admin`/`system`-only quote/session/amount trust, OIDC `exp` requirements, sanitized 500s, and stateless `POST /v1/quotes/estimate` in `@maetek/kinetik-server`, `@maetek/kinetik-client`, and `@maetek/kinetik-react`.

**Tech Stack:** TypeScript, Zod, Drizzle ORM, Hono, Vitest, Biome, Changesets.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages: only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
- Postgres 1:1 schema parity: every table, column, nullability rule, primary key, and index in `packages/adapter-postgres/src/schema.ts` (Drizzle) must match `packages/adapter-postgres/src/migrations.ts` (idempotent bootstrap SQL), verified by `packages/adapter-postgres/tests/postgres-adapter.test.ts`.
- Payment & CAS safety (`transition-runner.ts`): all irreversible external operations must be listed in `EXTERNAL_EFFECTS` and executed with journal-derived idempotency keys between `compareAndSaveSession` checkpoints. `KinetikError` (except `PAYMENT_INDETERMINATE`) denotes definitive non-execution; any other error leaves the transition pending for retry/reconciliation.
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.
- `@maetek/kinetik-core` remains 100% zero-IO (no timers, network, clocks, or `process.env`).

## Review Focus

- Prototype-pollution or missing-fact paths in `valueFromFact` (e.g. `valueFromFact: "__proto__.polluted"` or undefined right-hand fact): `eq` must return `false`, never treating `undefined === undefined` as a match (`Task 2`).
- Operator attempting to spoof `payload.operatorId` during self-claim `ASSIGN_OPERATOR`: `session.operatorId` must always bind to `actor.id`, ignoring `payload.operatorId` (`Task 3`).
- Concurrent `operator` self-claim race on an unassigned session: `ASSIGN_OPERATOR` must fail with `409 OPERATOR_ALREADY_ASSIGNED` if another operator already claimed the session (`Task 3`).
- Unauthenticated `POST /v1/quotes/estimate` supplying spoofed `metrics` or `customer`: must return `403 UNTRUSTED_PRICING_INPUT` when `resolvePricingContext` is absent and ignore client overrides when present (`Task 6`).
- OIDC token with non-numeric/string/`NaN` `exp` or missing `exp`: must be rejected by default when `requireExpiration` is omitted (`true` default) (`Task 5`).

---

### Task 1: Resolve `drizzle-orm` and `zod` Security Advisories (#48)

**Files:**
- Modify: `packages/adapter-postgres/package.json:40-46`
- Modify: `examples/rideshare-reference/package.json:28-36`
- Modify: `packages/core/package.json:40-45`
- Modify: `packages/ui/package.json:54-60`
- Modify: `packages/cli/package.json:48-55`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Consumes: existing workspace package manifests.
- Produces: patched dependency ranges with zero high/critical advisories in `pnpm audit` for `drizzle-orm` (≥ `0.45.2`) and `zod` (patched release resolving `GHSA-mrhx-c7xc-m3w5`).

- [ ] **Step 1: Verify current advisories reproduce**

Run: `pnpm audit --audit-level=high`
Expected: Reports `GHSA-gpj5-g38j-94v9` (`drizzle-orm`) and `GHSA-mrhx-c7xc-m3w5` (`zod`).

- [ ] **Step 2: Upgrade `drizzle-orm` and `zod` ranges across workspace packages**

Bump `drizzle-orm` to `^0.45.2` in `packages/adapter-postgres/package.json` and `examples/rideshare-reference/package.json`. Bump `zod` to the minimum patched range resolving `GHSA-mrhx-c7xc-m3w5` (e.g. `^4.3.6` or `^4.6.6` per npm registry) across `packages/core`, `packages/ui`, and `packages/cli`, then run `pnpm install` and adapt any Zod v4 call sites (`z.record(z.string(), z.unknown())`, custom issue codes `'custom'`, and issue path typing `(string | number | symbol)[]`).

- [ ] **Step 3: Verify build, typecheck, tests, and zero high advisories**

Run: `pnpm build && pnpm typecheck && pnpm test && pnpm audit --audit-level=high`
Expected: All builds, typechecks, and unit tests pass; `pnpm audit` reports no `drizzle-orm` or `zod` high advisories.

- [ ] **Step 4: Commit**

```bash
git add package.json packages/*/package.json examples/*/package.json pnpm-lock.yaml packages/core packages/ui packages/cli
git commit -m "chore(deps): upgrade drizzle-orm and zod to resolve security advisories"
```

---

### Task 2: Fact-to-Fact Conditions, Context Hygiene & Role-Aware Transition Errors in Core (#20, #22, #23)

**Files:**
- Modify: `packages/core/src/pricing/schema.ts:18-30`
- Modify: `packages/core/src/pricing/engine.ts:118-175`
- Modify: `packages/core/src/workflow/schema.ts:7-32, 235-378`
- Modify: `packages/core/src/workflow/engine.ts:110-245, 315-365`
- Test: `packages/core/tests/workflow.test.ts`
- Test: `packages/core/tests/pricing.test.ts`

**Interfaces:**
- Consumes: `resolveFact`, `evaluateConditionGroup`, `validateAgainstJsonSchema`.
- Produces:
  - `RuleConditionSchema` supporting optional `valueFromFact?: string` (`.superRefine` requiring `value !== undefined` or `valueFromFact !== undefined` except when `operator === 'exists'`).
  - `RESERVED_CONTEXT_KEYS` including `'paymentCustomerId'`, `'paymentIntents'`, and `'operatorId'`.
  - `CheckoutWorkflowSchema` optional `initialContextSchema?: JsonSchemaObject`.
  - `CheckoutSessionSchema` optional `operatorId?: string`, mirrored in `PendingTransitionSchema.shape.outcome.operatorId?: string`.
  - `WorkflowEffectTypeSchema` including `'ASSIGN_OPERATOR'`.
  - `buildGuardContext` exposing `session.operatorId` and `session.customerId`.
  - `transitionSession` copying only keys declared in `transition.payloadSchema.properties` into `nextContext` when `payloadSchema.properties` is present.

- [ ] **Step 1: Write failing tests in `packages/core/tests/pricing.test.ts` and `packages/core/tests/workflow.test.ts`**

```ts
// packages/core/tests/pricing.test.ts
it('evaluates valueFromFact comparisons and rejects undefined-vs-undefined equality or prototype paths', () => {
  const leaf = { fact: 'actor.id', operator: 'eq' as const, valueFromFact: 'session.operatorId' };
  expect(evaluateConditionGroup(leaf, { actor: { id: 'drv_1' }, session: { operatorId: 'drv_1' } }).matched).toBe(true);
  expect(evaluateConditionGroup(leaf, { actor: { id: 'drv_2' }, session: { operatorId: 'drv_1' } }).matched).toBe(false);
  expect(evaluateConditionGroup(leaf, { actor: {}, session: {} }).matched).toBe(false);
  expect(
    evaluateConditionGroup(
      { fact: 'actor.id', operator: 'eq', valueFromFact: '__proto__.polluted' },
      { actor: { id: undefined } },
    ).matched,
  ).toBe(false);
});

// packages/core/tests/workflow.test.ts
it('reserves paymentCustomerId, paymentIntents, and operatorId in RESERVED_CONTEXT_KEYS', () => {
  expect(
    findReservedContextKeys({ paymentCustomerId: 'cus_1', paymentIntents: [], operatorId: 'op_1' }),
  ).toEqual(['paymentCustomerId', 'paymentIntents', 'operatorId']);
});

it('merges only payloadSchema-declared properties into session.context', () => {
  // Transition with payloadSchema.properties = { note: { type: 'string' } }
  // Assert undeclared key `sneaky: 1` is rejected when additionalProperties is omitted/false,
  // and never appears in result.session.context even if allowed.
});

it('prefers caller-role failure over unauthorized-actor failure when multiple transitions share an event', () => {
  // Transition 0: allowedActors ['admin']; Transition 1: allowedActors ['customer'] with failing guard.
  // Customer calling canTransition must receive code === 'GUARD_FAILED', not 'UNAUTHORIZED_ACTOR'.
});

it('exposes session.operatorId and session.customerId to valueFromFact guards', () => {
  // Guard { fact: 'actor.id', operator: 'eq', valueFromFact: 'session.operatorId' }
  // Allowed for assigned operator, denied for different operator.
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-core exec vitest run tests/pricing.test.ts tests/workflow.test.ts`
Expected: FAIL on all 5 new tests.

- [ ] **Step 3: Implement core schema and engine updates**

- In `packages/core/src/pricing/schema.ts`: add `valueFromFact: z.string().min(1).optional()` to `RuleConditionSchema` with `.superRefine`.
- In `packages/core/src/pricing/engine.ts`: in `evaluateSingleCondition`, resolve `expected = condition.valueFromFact ? resolveFact(context, condition.valueFromFact) : condition.value`; for `eq`/`neq` when `condition.valueFromFact` is set and `actual === undefined && expected === undefined`, set `matched = false`.
- In `packages/core/src/workflow/schema.ts`: add `'ASSIGN_OPERATOR'` to `WorkflowEffectTypeSchema`; add `'paymentCustomerId'`, `'paymentIntents'`, and `'operatorId'` to `RESERVED_CONTEXT_KEYS`; add optional `initialContextSchema: JsonSchemaObjectSchema.optional()` to `CheckoutWorkflowSchema`; add optional `operatorId: z.string().min(1).optional()` to `CheckoutSessionSchema` and `PendingTransitionSchema.shape.outcome`.
- In `packages/core/src/workflow/engine.ts`:
  - In `buildGuardContext`: include `operatorId: session.operatorId`, `customerId: session.customerId` under `session`, and expose `operatorId: session.operatorId ?? session.context.operatorId` in `context`.
  - In `canTransition`: track `roleMatchedFailure` separately from `firstFailure`; return `roleMatchedFailure ?? firstFailure`. When `candidate.payloadSchema` has `properties` and `additionalProperties === undefined`, validate with `{ ...candidate.payloadSchema, additionalProperties: false }`.
  - In `transitionSession`: when `transition.payloadSchema?.properties` exists, filter merged `payload` keys to `Object.keys(transition.payloadSchema.properties)` before spreading into `nextContext`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-core test`
Expected: PASS across all core tests.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src packages/core/tests
git commit -m "feat(core): add valueFromFact guards, ASSIGN_OPERATOR schema, reserved keys, and role-aware errors"
```

---

### Task 3: `ASSIGN_OPERATOR` Effect, Default Operator Session Isolation & Back-Office Trust (#8, #20, #25)

**Files:**
- Modify: `packages/server/src/types.ts:100-150`
- Modify: `packages/server/src/errors.ts:120-165`
- Modify: `packages/server/src/services/quote-context.ts:1-81`
- Modify: `packages/server/src/services/effect-executor.ts:185-230, 570-620, 710-760`
- Modify: `packages/server/src/services/transition-runner.ts:15-40, 220-265`
- Modify: `packages/server/src/kinetik.ts:190-240, 1020-1220`
- Modify: `packages/adapter-memory/src/storage.ts:200-235`
- Modify: `packages/adapter-postgres/src/storage.ts` (session `operatorId` filter)
- Test: `packages/server/tests/operator-trust.test.ts` (Create)

**Interfaces:**
- Consumes: `CheckoutSession.operatorId`, `WorkflowEffectType = 'ASSIGN_OPERATOR'`, `CheckoutWorkflow.initialContextSchema` (from Task 2).
- Produces:
  - `KinetikServerConfig.operatorSessionAccess?: 'assigned_only' | 'tenant_wide'` (default `'assigned_only'`).
  - `isBackOfficeRole(role: WorkflowActorRole): boolean` returning `role === 'admin' || role === 'system'`.
  - `ASSIGN_OPERATOR` effect execution setting `session.operatorId` and mirroring `context.operatorId`.
  - `initialContext` validation on `POST /v1/checkout/sessions` rejecting non-empty `initialContext` for `customer`/`operator` unless declared in `workflow.initialContextSchema`.

- [ ] **Step 1: Write failing tests in `packages/server/tests/operator-trust.test.ts`**

Cover all 6 assertions:
- `blocks operator from supplying quote metrics, environment, or customer attributes` (`403 UNTRUSTED_PRICING_INPUT` without `resolvePricingContext`; overrides ignored with it).
- `blocks operator from creating a checkout session for another customer` (`403 FORBIDDEN`).
- `blocks customer from sending paymentCustomerId or undeclared initialContext` (`422 RESERVED_CONTEXT_KEY` for `paymentCustomerId`, `422 INVALID_INITIAL_CONTEXT` for undeclared `{ foo: 'bar' }`).
- `supports self-claim ASSIGN_OPERATOR bound to actor.id and blocks second operator` (spoofed `{ operatorId: 'drv_other' }` ignored → `session.operatorId === 'drv_A'`; concurrent/second claim fails with `409 OPERATOR_ALREADY_ASSIGNED`; driver B gets `404 SESSION_NOT_FOUND` on `GET`, `POST /events`, `POST /telemetry`, `GET /stream`, and does not see session in `GET /v1/checkout/sessions`).
- `supports dispatch-only ASSIGN_OPERATOR when allowedActors excludes operator` (before `system` assigns, driver A gets `404`; after assignment, only driver A can access).
- `blocks operator from overriding amountMinor or refundAmountMinor in payment payloads`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/operator-trust.test.ts`
Expected: FAIL on all 6 tests.

- [ ] **Step 3: Implement operator trust, `ASSIGN_OPERATOR`, and `initialContext` enforcement**

- In `packages/server/src/services/quote-context.ts`: change `trusted` to `(auth.role === 'admin' || auth.role === 'system') || config.allowClientPricingContext === true`.
- In `packages/server/src/services/effect-executor.ts`:
  - Restrict `trustedBackOffice = input.actor?.role === 'admin' || input.actor?.role === 'system'` for `payloadAmount` (`amountMinor`) and `payloadRefundAmount` (`refundAmountMinor`).
  - Handle `case 'ASSIGN_OPERATOR'`: resolve `assignee = input.actor?.role === 'operator' ? input.actor.id : asString(payload.operatorId) ?? asString(effect.params?.operatorId)`. Throw `INVALID_TRANSITION_PAYLOAD` if missing; throw `KinetikError('OPERATOR_ALREADY_ASSIGNED', ...)` (mapped to HTTP `409` in `errors.ts`) if `session.operatorId && session.operatorId !== assignee`. Write `session.operatorId = assignee` and `context.operatorId = assignee`. Return updated `operatorId` from `executeEffects` and propagate into `pending.outcome.operatorId` in `transition-runner.ts`.
- In `packages/server/src/kinetik.ts`:
  - Add `canOperatorAccessSession(workflow, session, auth)`: if `config.operatorSessionAccess === 'tenant_wide'`, return `true`; if `session.operatorId`, return `session.operatorId === auth.userId`; otherwise return `true` only if `workflow.states[session.currentState]?.transitions` contains a transition whose `allowedActors` includes `'operator'` AND whose `effects` (or target `onEnterEffects`) includes `type === 'ASSIGN_OPERATOR'`.
  - Apply `canOperatorAccessSession` in `loadSession` and `GET /v1/checkout/sessions`.
  - In `POST /v1/checkout/sessions`: reject `auth.role === 'operator'` creating a session for another `customerId` (`403 FORBIDDEN`); validate `initialContext` against `workflow.initialContextSchema` for non-back-office roles (rejecting non-empty `initialContext` with `422 INVALID_INITIAL_CONTEXT` when absent, filtering to declared keys when present).
- In `packages/adapter-memory/src/storage.ts` and `packages/adapter-postgres/src/storage.ts`: match `options.operatorId` against `session.operatorId ?? session.context.operatorId`.

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-adapter-postgres test`
Expected: PASS (updating any existing test fixture that relied on permissive operator defaults to use `ASSIGN_OPERATOR` or `admin`/`system` where intended).

- [ ] **Step 5: Commit**

```bash
git add packages/server packages/adapter-memory packages/adapter-postgres
git commit -m "feat(server): add ASSIGN_OPERATOR effect, default operator isolation, and back-office trust enforcement"
```

---

### Task 4: Sanitize Unhandled 500 Errors (#32)

**Files:**
- Modify: `packages/server/src/errors.ts:150-184`
- Modify: `packages/server/src/types.ts:100-150`
- Modify: `packages/server/src/kinetik.ts:505-525`
- Test: `packages/server/tests/error-sanitization.test.ts` (Create)

**Interfaces:**
- Consumes: `toErrorResponse`.
- Produces:
  - `KinetikServerConfig.onError?: (error: unknown, context: { method: string; path: string; tenantId?: string }) => void`.
  - `toErrorResponse` returning constant `'An unexpected internal error occurred'` for unknown 500 errors.

- [ ] **Step 1: Write failing test in `packages/server/tests/error-sanitization.test.ts`**

```ts
it('hides internal error messages from 500 responses and invokes onError hook', async () => {
  // Inject failing storage throwing new Error('ECONNREFUSED postgres://admin:secret@10.0.0.5:5432/prod')
  // Assert status === 500, body.error.code === 'INTERNAL_ERROR',
  // body.error.message === 'An unexpected internal error occurred',
  // body.error.message does not contain 'postgres://' or '10.0.0.5',
  // and onError spy was called with the raw Error and { method, path, tenantId }.
});
```

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/error-sanitization.test.ts`
Expected: FAIL because `body.error.message` currently leaks `err.message`.

- [ ] **Step 3: Implement error sanitization and `onError` callback**

In `packages/server/src/errors.ts`, return static `'An unexpected internal error occurred'` for unhandled exceptions in `toErrorResponse`. In `packages/server/src/kinetik.ts` (`this.app.onError`), invoke `this.config.onError?.(err, { method: c.req.method, path: c.req.path, tenantId: c.get('auth')?.tenantId })` when `status === 500`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-server test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/errors.ts packages/server/src/types.ts packages/server/src/kinetik.ts packages/server/tests/error-sanitization.test.ts
git commit -m "fix(server): sanitize unexpected 500 error messages and add onError hook"
```

---

### Task 5: Require `exp` Claim by Default in OIDC/JWKS Verifier (#11)

**Files:**
- Modify: `packages/server/src/auth/oidc-jwks.ts:15-55, 235-260`
- Test: `packages/server/tests/customers-auth.test.ts`

**Interfaces:**
- Consumes: `OidcJwksVerifierConfig`.
- Produces: `OidcJwksVerifierConfig.requireExpiration?: boolean` (default `true`).

- [ ] **Step 1: Write failing tests in `packages/server/tests/customers-auth.test.ts`**

Add tests:
- `rejects OIDC tokens without an exp claim by default` (valid RS256 JWT without `exp` returns `null` / HTTP `401`).
- `rejects OIDC tokens with non-finite or string exp` (returns `null`).
- `allows missing exp only when requireExpiration is explicitly false`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/customers-auth.test.ts -t "exp"`
Expected: FAIL because missing `exp` is currently accepted.

- [ ] **Step 3: Enforce `requireExpiration` in `packages/server/src/auth/oidc-jwks.ts`**

Default `const requireExpiration = config.requireExpiration ?? true;`. When `claims.exp !== undefined`, require `typeof claims.exp === 'number' && Number.isFinite(claims.exp)`; when `claims.exp === undefined && requireExpiration`, return `null`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/customers-auth.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server/src/auth/oidc-jwks.ts packages/server/tests/customers-auth.test.ts
git commit -m "fix(server): require exp claim by default in OIDC JWKS verifier"
```

---

### Task 6: Stateless Anonymous Price Estimates (`POST /v1/quotes/estimate`) (#36)

**Files:**
- Modify: `packages/server/src/types.ts:100-155`
- Modify: `packages/server/src/kinetik.ts:590-615, 830-985`
- Modify: `packages/client/src/types.ts`
- Modify: `packages/client/src/client.ts`
- Modify: `packages/react/src/use-quote.ts`
- Test: `packages/server/tests/public-estimate.test.ts` (Create)
- Test: `packages/react/tests/hooks.test.tsx`

**Interfaces:**
- Consumes: `resolveQuoteContext`, `evaluatePricing`.
- Produces:
  - `KinetikServerConfig.publicEstimates?: boolean | { defaultTenantId?: string }` (default `true`).
  - `POST /v1/quotes/estimate` returning `{ estimate: QuoteResult, productId, productSlug, ruleSetId, ruleSetVersion }` without persisting to storage.
  - `KinetikClient.estimateQuote(input: EstimateQuoteRequest, options?: RequestOptions): Promise<EstimateQuoteResponse>`.
  - `UseQuoteOptions.estimateOnly?: boolean` populating `UseQuoteResult.breakdown` without requiring sign-in (`quote` stays `null`).

- [ ] **Step 1: Write failing tests in `packages/server/tests/public-estimate.test.ts` and `packages/react/tests/hooks.test.tsx`**

Add tests:
- `computes a public price estimate without auth and does not write a StoredQuote` (calls `POST /v1/quotes/estimate` with `X-Kinetik-Tenant`, no `Authorization` header; asserts `200`, exact `estimate.totalMinor`, zero stored quotes).
- `rejects client-supplied pricing metrics on public estimate without resolvePricingContext` (`403 UNTRUSTED_PRICING_INPUT`; ignores overrides when `resolvePricingContext` is present).
- `returns 404 when publicEstimates is disabled`.
- `useQuote with estimateOnly calls client.estimateQuote and populates breakdown` (does not call `createQuote`).

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/public-estimate.test.ts && pnpm --filter @maetek/kinetik-react test`
Expected: FAIL because `/v1/quotes/estimate` and `estimateQuote` do not exist.

- [ ] **Step 3: Implement `POST /v1/quotes/estimate`, client method, and `useQuote({ estimateOnly })`**

- In `packages/server/src/kinetik.ts`: exempt `/v1/quotes/estimate` from mandatory bearer auth when `config.publicEstimates !== false`; resolve tenant from `X-Kinetik-Tenant`, `body.tenantId`, or `publicEstimates.defaultTenantId` (return `400 MISSING_TENANT` if absent); validate inputs via `validateProductInputs`, run `resolveQuoteContext` with anonymous `{ userId: 'anonymous', role: 'customer', tenantId }`, and run `evaluatePricing` (`422 QUOTE_INELIGIBLE` on ineligible rejections, `200` with `{ estimate, productId, productSlug, ruleSetId, ruleSetVersion }` otherwise).
- In `packages/client/src/client.ts` & `types.ts`: add `estimateQuote(input, options)`.
- In `packages/react/src/use-quote.ts`: when `options.estimateOnly === true`, call `client.estimateQuote(...)` and populate `breakdown` (`quote` stays `null`).

- [ ] **Step 4: Run full workspace verification for Sub-Plan 1**

Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`
Expected: All builds, typecheck, lint, and tests PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/server packages/client packages/react
git commit -m "feat(server,client,react): add stateless anonymous POST /v1/quotes/estimate endpoint"
```
