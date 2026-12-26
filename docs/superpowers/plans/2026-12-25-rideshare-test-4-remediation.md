# Rideshare Test 4 Remediation Implementation Plan (Waves 1–5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all 21 vetted new findings (`#106`–`#126`, plus the remaining part of `#103`) from the fourth MetroRide end-to-end test (`docs/rideshare-test-4`) across core, storage adapters, server, client, React hooks, UI, CLI/MCP, Studio, and documentation.

**Architecture:** Staged across 5 waves — critical security, money, and data-loss blockers (Wave 1), bounded offline no-show reliability (Wave 2), live SSE fan-out scaling and completeness (Wave 3), server ops, atomic bundle publish, session metadata, and timezone reporting (Wave 4), and UI, CLI, MCP polish, docs, and changesets (Wave 5). Every wave leaves `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test` green.

**Tech Stack:** TypeScript, pnpm + Turborepo, Biome, Vitest, Zod v4 (`^4.6.6`), Hono, Drizzle ORM + PostgreSQL/PGlite, React 19, Changesets.

**Spec:** `/Users/tony/Projects/kinetik/docs/rideshare-test-4/FINDINGS.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-4/KINETIK_REPORT.md`, `/Users/tony/Projects/kinetik/docs/rideshare-test-4/PLAN.md`.

## Vetting Summary

All 21 new findings (`#106`–`#126`) were inspected and confirmed directly in source at release `4f16280`:

| # | Severity | Verified Root Cause in Source | Owning Task |
| --- | --- | --- | --- |
| 113 | **high** | `ASSIGN_OPERATOR` / `UNASSIGN_OPERATOR` (`packages/server/src/services/effect-executor.ts:2088-2142`) never clear `session.latestTelemetry` or `kinetik_session_telemetry`, and reads/snapshots return stale former-driver `actorId` + coordinates unconditionally | Task 1 |
| 121 | **high** | `REFUND_PAYMENT` (`packages/server/src/services/effect-executor.ts:1692`) reads `payload.refundAmountMinor` (undocumented in `DEVELOPERS_GUIDE.md`) vs `effect.params.amountMinor`; sending `payload.amountMinor` is silently ignored and triggers a full refund | Task 2 |
| 120 | medium | `useCheckoutSessions` (`packages/react/src/use-checkout-sessions.ts:53-116`) accepts `metadata` and `excludeMetadata` via `ListSessionsOptions` but never destructures or forwards them to `client.listSessions` | Task 3 |
| 125 | **high** | `handleRebaseOntoLatest` (`apps/studio-app/src/App.tsx:464-500`) only bumps `.version` on local artifacts without tracking a base snapshot or merging server changes, silently overwriting a colleague's edits | Task 4 |
| 114 | medium | `APPLY_CANCELLATION_POLICY` (`packages/server/src/services/effect-executor.ts:1495-1535`) only compares server receipt timestamps, and `flushOfflineQueue` (`packages/client/src/offline.ts:81-106,224-250`) treats HTTP `422 NO_SHOW_WAIT_NOT_ELAPSED` as permanent and drops all subsequent steps for the session | Task 5 |
| 115 | medium | `createTenantSseStream` (`packages/server/src/kinetik.ts:1236-1325`) registers one `eventBus.subscribeTenant` per connected driver and calls `storage.getSessionById` per driver per event (22 queries for 1 ping with 20 drivers) | Task 6 |
| 112 | low | `buildOperatorUnavailableEvent` (`packages/server/src/kinetik.ts:1165-1174`) returns `null` when `event.type !== 'session.transitioned'`, so `closeRevoked` (`kinetik.ts:3939-3962`) silently closes the ride stream if a notification/payment event arrives first | Task 7 |
| 123 | low | `useCheckoutSession` (`packages/react/src/use-checkout-session.ts:218-297,391-393`) exposes no `reconnect()`, and `refetch()` does not reopen a closed SSE stream | Task 8 |
| 124 | low | `GET /v1/health` (`packages/server/src/kinetik.ts:2295-2302`) returns static `200 ok` without checking storage connectivity or required Postgres tables (e.g. `kinetik_session_telemetry`) | Task 9 |
| 116 | low | `POST /v1/checkout/sessions/:sessionId/telemetry` (`packages/server/src/kinetik.ts:3863-3880`) uses `.catch(() => {})` / `.catch(() => false)`, swallowing storage errors without invoking `onError` | Task 10 |
| 117 | low | `metadata` is only accepted on `POST /v1/checkout/sessions` for `admin`/`system` (`packages/server/src/kinetik.ts:2932-2953`); there is no staff route to tag sessions later and no server hook at session creation | Task 11 |
| 118 | low | `summarizeSessions` (`packages/adapter-postgres/src/storage.ts:1054`, `packages/adapter-memory/src/storage.ts:132`) hardcodes UTC for `groupBy: 'day'` | Task 12 |
| 126 | low | Studio (`apps/studio-app/src/App.tsx:365-430`) saves products, ruleSet, and workflow in separate HTTP requests after pre-flight checks, allowing half-published conflicts without reporting which artifacts went live | Task 13 |
| 119 | low | `DefaultStepView` (`packages/ui/src/checkout-orchestrator.tsx:281-319`) renders `"Total charged"` as soon as `finalChargeMinor` is set, even while `paymentStatus` is still `'authorized'` (a hold) | Task 14 |
| 122 | low | Sidebar toggle (`packages/ui/src/primitives/page.tsx:70-81`), mobile swipe actions & desktop Export (`packages/ui/src/primitives/data-grid.tsx:266-308`), and sortable column headers (`data-grid.tsx:337-350`) omit button/font styles | Task 14 |
| 107 | low | `CheckoutWorkflowSchema.superRefine` (`packages/core/src/workflow/schema.ts:487-496`) emits Zod `code: 'custom'`, erasing `INVALID_EFFECT_PARAMS` and `UNKNOWN_EFFECT_REFERENCE_STATE` before CLI/MCP see them | Task 15 |
| 108 | low | `runSimulateInProcess` (`packages/cli/src/commands/simulate.ts:279-302`) mirrors operator effects only and skips `APPLY_CANCELLATION_POLICY` (`onEarlyNoShow: 'reject'`) wait-window checks | Task 16 |
| 109 | low | `runChaosSimulation` (`packages/cli/src/commands/chaos.ts:327-334`) asserts `paymentIntents.length <= 1 && capturedIntents.length <= 1`, falsely failing legitimate hold + shortfall two-part charges | Task 16 |
| 110 | low | `kinetik_check_rule_invariants` (`packages/cli/src/mcp.ts:887-916`) omits `trace` on passing scenarios but still serializes full `lineItems` for every passing scenario | Task 16 |
| 111 | low | `runGenerateScreenCommand` (`packages/cli/src/commands/generate.ts:310-335`) writes archetype JSONs to `generated/screens/screens/` instead of `domain.screensDir` from `kinetik.config.json` | Task 17 |
| 106 | low | `detectWorkspaceConfig` (`packages/cli/src/config.ts:11,80`) hardcodes `namespace: '@maetek/kinetik'` regardless of `package.json` scope, and nothing in the CLI reads `namespace` | Task 17 |

## Locked User Decisions

1. **`#114` (Offline no-show wait measurement & queue handling):** Add opt-in `waitTimeSource?: 'server' | 'client_bounded'` (default `'server'`) and `maxClockDriftSeconds?: number` (default `60`) on `APPLY_CANCELLATION_POLICY` params. Under `'client_bounded'` for `mode: 'no_show'`, accept non-skewed offline `clientTimestamp` wait deltas ONLY when real server wall-clock time elapsed since the pre-anchor server event (e.g. operator assignment / session creation) is `>= noShowWaitSeconds` and client timestamps stay within bounded drift. On the client (`flushOfflineQueue`), NEVER cascade-drop subsequent queued commands for a session on `422 NO_SHOW_WAIT_NOT_ELAPSED`: if later queued transitions exist for that session, drop only the rejected no-show step so later steps flush; if no later transition exists for that session, leave it in the queue for retry.
2. **`#125` & `#126` (Studio rebase & atomic publish):** Implement true 3-way rebase in Studio (`#125`: track last-loaded/published `baseWorkspace`, auto-adopt server versions for untouched artifacts, keep local edits on local-only artifacts, and require explicit per-artifact resolution when both local and remote edited the same artifact or no base exists) AND add an atomic multi-artifact server publish endpoint `POST /v1/admin/definitions/publish` (`#126`, transactional in Postgres and copy-on-write atomic in Memory) with graceful partial-publish reporting fallback in Studio when targeting older servers.
3. **`#121` (Partial refund safety):** Defense-in-depth — document `refundAmountMinor` in `docs/DEVELOPERS_GUIDE.md`, add a workflow graph validation issue (`REFUND_PAYLOAD_AMOUNT_KEY`) when a `REFUND_PAYMENT` transition's `payloadSchema` declares amount-like keys (`amountMinor`, `amount`, `refundAmount`, `refundMinor`) without `refundAmountMinor`, AND add a runtime guard in `effect-executor.ts` throwing `400 INVALID_TRANSITION_PAYLOAD` if `payload.refundAmountMinor` is absent while any of those amount-like keys is present in `payload`.
4. **Scope:** Cover all 21 findings (`#106`–`#126`) in 5 phased waves.

## Global Constraints

- **Storage Parity:** Every `StorageAdapter` addition in `packages/core/src/adapters/contracts.ts` MUST be implemented identically in `packages/adapter-memory` and `packages/adapter-postgres`. No Postgres DDL migration is required by this plan; keep exact 1:1 parity between `packages/adapter-postgres/src/schema.ts` and `packages/adapter-postgres/src/migrations.ts` (enforced by `packages/adapter-postgres/tests/postgres-adapter.test.ts`).
- **Core Purity:** `packages/core` is zero-IO (`zod@^4.6.6` sole runtime dep). Never call `Date.now()` or `new Date()` for current time in `core`; pass timestamps as arguments. Library packages never read `process.env`.
- **Payment & Trust Safety:** Never leak former-operator `actorId`/coordinates to riders or other operators; never silently turn a partial refund into a full refund; never leak `clientSecret`; preserve `authorizeSession` deny/error fail-closed suppression on SSE streams; never allow `customer`, `operator`, or `auditor` to mutate `session.metadata`.
- **Schema & Docs Parity:** If `getKinetikConfigJsonSchema()` changes, `apps/web/public/schemas/kinetik.config.v1.json` MUST be updated to match (`packages/cli/tests/config-and-init.test.ts`). All TypeScript fenced blocks in `docs/DEVELOPERS_GUIDE.md` are typechecked by `packages/cli/tests/docs-snippets.test.ts`; regenerate web docs via `pnpm --filter @maetek/kinetik-web generate:docs`.
- **Build & Typecheck Discipline:** Vitest resolves workspace `@maetek/kinetik-*` from `src/` via `vitest.aliases.ts`, while `typecheck`, `build`, `start`, and `demo` read `dist/`. Run `pnpm --filter <pkg>... build` after modifying upstream packages before running package-level `typecheck`. After EVERY wave, run `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.

## Review Focus

1. **Telemetry race on driver handoff (`#113`):** An in-flight `POST /telemetry` from Driver A arriving right after `UNASSIGN_OPERATOR` or admin reassignment to Driver B MUST NOT persist Driver A's coordinates onto the reassigned session, and legacy rows already storing Driver A's `latestTelemetry` MUST be stripped on read/list/snapshot once Driver A is no longer `session.operatorId`.
2. **Offline no-show spoof prevention vs. continued trip (`#114`):** Under `waitTimeSource: 'client_bounded'`, a driver who claims a ride, immediately backdates `ARRIVE.clientTimestamp` by 10 minutes, and sends `NO_SHOW` 5 seconds after assignment MUST still be rejected (`422 NO_SHOW_WAIT_NOT_ELAPSED`) because server wall-clock time since assignment is `< noShowWaitSeconds`; meanwhile, a driver who genuinely taps early no-show offline and then `START` -> `COMPLETE` MUST have `START` and `COMPLETE` flush cleanly without being cascade-dropped.
3. **SSE revocation with `authorizeSession` fail-closed + non-transition events (`#112`, `#115`):** When `SEND_NOTIFICATION` precedes `session.transitioned` on reassignment, the replaced driver's session stream MUST emit a single redacted `session.unavailable` and close — EXCEPT when `authorizeSession` denies or throws on the pre-transition/last-authorized view, in which case `session.unavailable` MUST still be suppressed (preserving existing `live-streams.test.ts` fail-closed tests).
4. **Studio 3-way rebase with no base snapshot (`#125`):** When Studio opens a workspace imported from JSON or upgraded from pre-fix `localStorage` (no `baseWorkspace` available), Rebase MUST NOT guess that local edits are clean — it MUST treat differing artifacts as conflicting and require explicit per-artifact selection ("Keep Local" vs "Take Server").
5. **Atomic bundle publish rollback & backward compatibility (`#126`):** When `POST /v1/admin/definitions/publish` hits a `VERSION_CONFLICT` on the `RuleSet` or `Workflow` after validating a `Product`, ZERO changes to `Product` may commit in either Postgres or Memory; and if Studio talks to an older server returning `404` on `/v1/admin/definitions/publish`, it falls back to sequential saves and explicitly lists already-published artifacts in the conflict banner.

---

## Wave 1 — Critical Security, Money & Data-Loss Blockers (`#113`, `#121`, `#120`, `#125`)

### Task 1: Clear and Guard Operator Telemetry Across Driver Changes (`#113`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts` (`PendingTransitionSchema.outcome.latestTelemetry` -> `.nullable().optional()`)
- Modify: `packages/core/src/adapters/contracts.ts` (`StorageAdapter.clearSessionTelemetry?`)
- Modify: `packages/core/src/adapters/helpers.ts` (export `sanitizeSessionTelemetry(session: CheckoutSession): CheckoutSession`)
- Modify: `packages/core/src/index.ts` (export `sanitizeSessionTelemetry`)
- Modify: `packages/adapter-memory/src/storage.ts` (implement `clearSessionTelemetry`, guard `saveSessionTelemetry` for operator actor match, handle cleared telemetry)
- Modify: `packages/adapter-postgres/src/storage.ts` (implement `clearSessionTelemetry`, guard `saveSessionTelemetry` SQL `WHERE` clause when `actorRole === 'operator'`)
- Modify: `packages/server/src/services/effect-executor.ts:2088-2142` (signal telemetry clear on `UNASSIGN_OPERATOR` and when `ASSIGN_OPERATOR` changes `operatorId`)
- Modify: `packages/server/src/services/transition-runner.ts` (`applyOutcome` deletes `latestTelemetry` when `outcome.latestTelemetry === null`; call `storage.clearSessionTelemetry?.(tenantId, session.id)` on commit when operator changed/unassigned)
- Modify: `packages/server/src/kinetik.ts` (apply `sanitizeSessionTelemetry` on session reads, lists, and compact stream snapshots)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/telemetry-and-quotes.test.ts`, `packages/server/tests/live-streams.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // packages/core/src/adapters/contracts.ts
  clearSessionTelemetry?(tenantId: string, sessionId: string): Promise<void>;

  // packages/core/src/adapters/helpers.ts
  export function sanitizeSessionTelemetry(session: CheckoutSession): CheckoutSession;
  ```

- [ ] **Step 1: Add `sanitizeSessionTelemetry` and nullable `PendingTransition.outcome.latestTelemetry` in `core`**
  - In `PendingTransitionSchema.outcome` (`packages/core/src/workflow/schema.ts:651`), change `latestTelemetry: SessionTelemetrySnapshotSchema.optional()` to `latestTelemetry: SessionTelemetrySnapshotSchema.nullable().optional()`.
  - In `packages/core/src/adapters/helpers.ts`, implement `sanitizeSessionTelemetry(session)`: if `session.latestTelemetry?.data?.actorRole === 'operator'`, resolve `currentOperatorId = session.operatorId ?? (typeof session.context.operatorId === 'string' ? session.context.operatorId : undefined)`. If `!currentOperatorId || session.latestTelemetry.data.actorId !== currentOperatorId`, return a copy of `session` with `latestTelemetry` omitted. Otherwise return `session`.
  - Add `clearSessionTelemetry?(tenantId: string, sessionId: string): Promise<void>` to `StorageAdapter` in `packages/core/src/adapters/contracts.ts` and export `sanitizeSessionTelemetry` from `packages/core/src/index.ts`.

- [ ] **Step 2: Implement `clearSessionTelemetry` and guarded `saveSessionTelemetry` in both adapters**
  - **Memory (`packages/adapter-memory/src/storage.ts`):**
    - Add `async clearSessionTelemetry(tenantId, sessionId)` deleting `sessionId` from `this.sessionTelemetry.get(tenantId)`.
    - In `saveSessionTelemetry`: look up `const session = this.sessions.get(tenantId)?.get(sessionId)`. If missing, return. If `telemetry.data.actorRole === 'operator'`, verify `(session.operatorId ?? session.context.operatorId) === telemetry.data.actorId`; if not, return without writing (closes TOCTOU race).
  - **Postgres (`packages/adapter-postgres/src/storage.ts`):**
    - Add `async clearSessionTelemetry(tenantId, sessionId)` executing `DELETE FROM kinetik_session_telemetry WHERE tenant_id = ${tenantId} AND session_id = ${sessionId}`.
    - In `saveSessionTelemetry`: when `telemetry.data.actorRole === 'operator'` and `typeof telemetry.data.actorId === 'string'`, add `AND coalesce(payload->>'operatorId', payload->'context'->>'operatorId') = ${telemetry.data.actorId}` to the `INSERT ... SELECT ... FROM kinetik_sessions WHERE ...` query so a stale in-flight write from a former driver is a safe no-op.

- [ ] **Step 3: Clear telemetry on `UNASSIGN_OPERATOR` and operator-changing `ASSIGN_OPERATOR`, plus read-side sanitization in `server`**
  - In `packages/server/src/services/effect-executor.ts`: track `clearTelemetry = false`. Set `clearTelemetry = true` in `UNASSIGN_OPERATOR`, and in `ASSIGN_OPERATOR` whenever `existingOperatorId !== assignee` (whether `existingOperatorId` was previously set to another operator or previously unassigned with stale telemetry). Return `clearTelemetry` on `ExecuteEffectsResult` (or set `latestTelemetry: null` on the returned outcome).
  - In `packages/server/src/services/transition-runner.ts`: in `applyOutcome`, when `outcome.latestTelemetry === null`, omit `latestTelemetry` from the merged session (mirroring how `operatorId: null` deletes `operatorId`). After committing a transition with `outcome.latestTelemetry === null`, invoke `await this.config.storage.clearSessionTelemetry?.(tenantId, session.id)` (best-effort after CAS commit, and also guard on read).
  - In `packages/server/src/kinetik.ts`: pass sessions returned by `getSessionById` / `loadSession`, `listSessions` / `listSessionsPage` responses, `session.snapshot`, and `toCompactSessionSummary` through `sanitizeSessionTelemetry(...)`.

- [ ] **Step 4: Write failing tests first & verify pass**
  - Add contract test in `packages/adapter-postgres/tests/postgres-adapter.test.ts` (`runStorageContractSuite`) covering `clearSessionTelemetry` and stale-operator rejection in `saveSessionTelemetry` on both Memory and PGlite.
  - Add server tests in `packages/server/tests/telemetry-and-quotes.test.ts` verifying:
    1. Driver A sends telemetry, gives up ride (`UNASSIGN_OPERATOR`) -> Driver B listing open rides, Driver B opening ride, Rider opening ride, and stream snapshots all see `latestTelemetry === undefined` (no Driver A `actorId` or coordinates).
    2. Driver A sends telemetry, admin reassigns to Driver B (`ASSIGN_OPERATOR`) -> Rider and Driver B see `latestTelemetry === undefined` until Driver B sends their own ping.
    3. Legacy row with `session.latestTelemetry.data = { actorId: 'drv_a', actorRole: 'operator', ... }` on a session now assigned to `drv_b` (or unassigned) has `latestTelemetry` stripped on read/list/snapshot.
    4. Admin/system telemetry (`actorRole: 'admin'`) is still preserved on reads.
  - Run: `pnpm --filter @maetek/kinetik-core... build && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts tests/live-streams.test.ts`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git commit -m "fix(core,adapters,server): clear and guard operator telemetry on driver change or unassignment"`

---

### Task 2: Prevent Silent Full Refunds on Mismatched Amount Keys (`#121`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts` (add `AMBIGUOUS_REFUND_PAYLOAD_KEYS` check in `validateWorkflowGraph`)
- Modify: `packages/server/src/services/effect-executor.ts:1690-1725` (runtime guard rejecting ambiguous amount keys when `refundAmountMinor` is absent)
- Test: `packages/core/tests/workflow.test.ts`, `packages/cli/tests/validate-and-simulate.test.ts`, `packages/server/tests/shortfall-and-multi-refund.test.ts`

**Interfaces:**
- Constants in `packages/core/src/workflow/schema.ts` (exported for server reuse):
  ```ts
  export const AMBIGUOUS_REFUND_PAYLOAD_KEYS = [
    'amountMinor',
    'amount',
    'refundAmount',
    'refundMinor',
  ] as const;
  ```

- [ ] **Step 1: Add static validation in `validateWorkflowGraph` (`packages/core/src/workflow/schema.ts`)**
  - For every transition whose `effects` OR target state's `onEnterEffects` includes `REFUND_PAYMENT`:
    - Inspect `transition.payloadSchema?.properties` (when present).
    - If `properties` does NOT contain `refundAmountMinor`, and contains any key in `AMBIGUOUS_REFUND_PAYLOAD_KEYS` (`amountMinor`, `amount`, `refundAmount`, `refundMinor`), push issue:
      - `path`: `states.${key}.transitions[${i}].payloadSchema.properties.${badKey}`
      - `code`: `'REFUND_PAYLOAD_AMOUNT_KEY'`
      - `message`: `Transition "${transition.event}" invokes REFUND_PAYMENT and declares payloadSchema property "${badKey}", which is ignored at runtime and would issue a full refund. Use "refundAmountMinor" instead.`

- [ ] **Step 2: Add runtime guard in `effect-executor.ts` (`case 'REFUND_PAYMENT'`)**
  - Before executing `payments.refund(...)`: if `trustedBackOffice && payload.refundAmountMinor === undefined`, check whether any key in `AMBIGUOUS_REFUND_PAYLOAD_KEYS` is present with a non-undefined value on `payload`.
  - If found, throw:
    ```ts
    throw new KinetikWorkflowError(
      'INVALID_TRANSITION_PAYLOAD',
      `REFUND_PAYMENT requires "refundAmountMinor" in the event payload for partial refunds; received "${matchedKey}" which would be ignored. Omit amount fields for a full refund or pass "refundAmountMinor".`,
      { fromState: input.session.currentState, actorRole: input.actor?.role },
    );
    ```
  - Preserve existing full-refund behavior when `payload` has no amount keys (e.g. `{}` or `{ reason: 'duplicate' }`), and preserve `effect.params.amountMinor` when configured in the workflow definition.

- [ ] **Step 3: Write tests & verify**
  - Core test (`packages/core/tests/workflow.test.ts`): workflow with `REFUND_PAYMENT` transition declaring `payloadSchema.properties.amountMinor` fails validation with `REFUND_PAYLOAD_AMOUNT_KEY`; workflow declaring `refundAmountMinor` (or only `reason`) passes.
  - Server test (`packages/server/tests/shortfall-and-multi-refund.test.ts`): admin sending `{ amountMinor: 450 }` to a `REFUND_PAYMENT` transition is rejected with HTTP `400 INVALID_TRANSITION_PAYLOAD` and `0` refunded in payment adapter; sending `{ refundAmountMinor: 450 }` refunds exactly `450`; sending `{ reason: 'goodwill' }` still performs a full refund.
  - Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-server exec vitest run tests/shortfall-and-multi-refund.test.ts`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "fix(core,server): reject ambiguous refund payload amount keys instead of issuing silent full refunds"`

---

### Task 3: Forward `metadata` and `excludeMetadata` in `useCheckoutSessions` (`#120`)

**Files:**
- Modify: `packages/react/src/use-checkout-sessions.ts:50-120`
- Test: `packages/react/tests/hooks.test.tsx`

- [ ] **Step 1: Destructure, canonicalize, and forward metadata filters**
  - Add helper `stableRecordKey(record?: Record<string, SessionMetadataValue>): string | undefined` sorting keys via `Object.keys(record).sort()` before `JSON.stringify` so object key order or fresh inline object literals (`metadata={{ synthetic: true }}`) do not trigger infinite re-fetch loops.
  - Destructure `metadata` and `excludeMetadata` from `options` in `useCheckoutSessions`.
  - Compute `stableMetadata` and `stableExcludeMetadata` via `useMemo` keyed on their canonical JSON strings, and include both in `baseParams` (which feeds both `fetchSessions` and `loadMore`).

- [ ] **Step 2: Write unit tests & verify**
  - In `packages/react/tests/hooks.test.tsx`, add tests verifying:
    1. `useCheckoutSessions({ metadata: { source: 'promo' }, excludeMetadata: { synthetic: true } })` passes both filters to `client.listSessions(...)` on initial load and `loadMore()`.
    2. Re-rendering with a new object literal holding identical key/values (`{ a: 1, b: 'x' }` -> `{ b: 'x', a: 1 }`) does not trigger a duplicate fetch.
  - Run: `pnpm --filter @maetek/kinetik-react test`
  - Expected: PASS.

- [ ] **Step 3: Commit**
  - `git commit -m "fix(react): forward metadata and excludeMetadata filters in useCheckoutSessions"`

---

### Task 4: Implement True 3-Way Rebase in Studio (`#125`)

**Files:**
- Modify: `apps/studio-app/src/utils/publish-diff.ts` (add `StudioBaseSnapshot`, `stripAuditAndVersion`, `classifyRebaseArtifact`, `buildRebasePlan`)
- Modify: `apps/studio-app/src/App.tsx` (persist & update `baseWorkspace`, replace version-bumping `handleRebaseOntoLatest` with 3-way rebase + per-conflict choice UI when both sides changed or base is missing)
- Test: `apps/studio-app/tests/studio-app.test.tsx` (or existing publish-diff/App test files — inspect `apps/studio-app/tests/` first)

**Interfaces:**
- Produces in `apps/studio-app/src/utils/publish-diff.ts`:
  ```ts
  export interface StudioBaseSnapshot {
    products: Product[];
    ruleSet: RuleSet;
    workflow: CheckoutWorkflow;
  }

  export type RebaseArtifactResolution =
    | 'auto_take_remote'   // local unchanged vs base, remote changed -> silently adopt remote
    | 'auto_keep_local'    // local changed vs base, remote unchanged -> keep local (no conflict)
    | 'manual_required';   // both changed vs base, OR base unavailable -> user must pick 'local' | 'remote'

  export interface RebaseArtifactPlan {
    kind: PublishArtifactKind;
    id: string;
    label: string;
    resolution: RebaseArtifactResolution;
    local: Product | RuleSet | CheckoutWorkflow;
    remote: Product | RuleSet | CheckoutWorkflow;
    diffLines: string[];
  }
  ```

- [ ] **Step 1: Add 3-way classification helpers in `apps/studio-app/src/utils/publish-diff.ts`**
  - Implement `stripAuditAndVersion(artifact)`: returns a shallow clone without `version`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy` so equality checks compare only authored content.
  - Implement `buildRebasePlan(localWorkspace, remoteWorkspace, baseWorkspace | null, conflicts)`:
    - For each conflicting item in `conflicts`:
      - Find matching `baseItem` in `baseWorkspace` (by `id` for product/ruleSet/workflow).
      - If `!baseItem`: `resolution = 'manual_required'`.
      - Else compare `localChanged = stableStringify(stripAuditAndVersion(local)) !== stableStringify(stripAuditAndVersion(baseItem))` and `remoteChanged = stableStringify(stripAuditAndVersion(remote)) !== stableStringify(stripAuditAndVersion(baseItem))`.
      - If `!localChanged && remoteChanged`: `resolution = 'auto_take_remote'`.
      - Else if `localChanged && !remoteChanged`: `resolution = 'auto_keep_local'`.
      - Else: `resolution = 'manual_required'`.

- [ ] **Step 2: Track `baseWorkspace` and wire 3-way rebase in `apps/studio-app/src/App.tsx`**
  - Store `baseWorkspace: StudioBaseSnapshot | null` in state and persist it inside `STUDIO_STORAGE_KEY` JSON (older saved state without `baseWorkspace` loads as `null`).
  - Update `baseWorkspace` whenever Studio loads from server (`handleReloadFromServer`), finishes a clean publish (`publishWorkspace`), or selects a template (`null` on JSON import since server base is unknown).
  - Compute `rebasePlan` when conflicts are detected; store per-item manual choices `manualChoices: Record<string, 'local' | 'remote'>` (initially empty — NO silent default overwrite!).
  - In the conflict UI:
    - For `auto_take_remote` items, display clearly: `"Unchanged locally — will adopt server vN"`.
    - For `manual_required` items, display radio/toggle buttons: `"Keep My Version (overwrite server vN)"` vs `"Take Server Version (vN)"`.
    - Disable `"Rebase My Changes onto Latest Versions"` until every `manual_required` item has an explicit choice selected.
  - When `"Rebase My Changes onto Latest Versions"` runs:
    - For `'auto_take_remote'` or manual `'remote'`: replace the local artifact with the FULL `remote` artifact (updating `baseWorkspace` for that artifact to `remote` too!).
    - For `'auto_keep_local'` or manual `'local'`: keep the local artifact body with `version: remote.version` (and update `baseWorkspace` for that artifact to `remote` so subsequent rebases know the new baseline).
    - Status banner summarizes both adopted server artifacts and kept local artifacts (never claims "cleanly" when overwriting a colleague without explicit selection).

- [ ] **Step 3: Write tests & verify Wave 1**
  - Test 1 (MetroRide scenario): base has peak `1.6x` and product description `"A"`. Local edits ONLY product description -> `"B"`. Colleague publishes RuleSet v2 with peak `1.5x`. Publish detects conflict on RuleSet v2 -> Rebase auto-adopts server RuleSet v2 (`1.5x`) and keeps local product description (`"B"`) -> Publish succeeds with BOTH `"B"` AND `1.5x` intact!
  - Test 2 (True conflict): both local and colleague edit RuleSet -> Rebase button stays disabled until user explicitly picks `"Keep My Version"` or `"Take Server Version"` for RuleSet; picking `"Take Server Version"` adopts colleague's RuleSet, picking `"Keep My Version"` rebases local RuleSet onto `v2`.
  - Test 3 (No base snapshot, e.g. imported JSON): differing RuleSet requires explicit manual choice and cannot silently overwrite.
  - Run Wave 1 full verification: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.
  - Expected: All builds, typechecks, lint, and tests PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "fix(studio-app): use 3-way rebase to preserve untouched server edits and prompt on overlapping conflicts"`

---

## Wave 2 — Offline No-Show Reliability (`#114`)

### Task 5: Opt-In Bounded Client-Timestamp Wait Measurement & Safe Offline Queue Handling (`#114`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:55-68` (add `waitTimeSource?: 'server' | 'client_bounded'` and `maxClockDriftSeconds?: number` to `APPLY_CANCELLATION_POLICY` strict params schema)
- Modify: `packages/server/src/services/effect-executor.ts:1410-1540` (implement bounded client-timestamp wait calculation when `mode === 'no_show' && waitTimeSource === 'client_bounded'`)
- Modify: `packages/client/src/offline.ts:80-110,180-274` (never cascade-drop subsequent session commands on `NO_SHOW_WAIT_NOT_ELAPSED`; drop only the rejected step if later transitions for the same session are queued, else keep for retry)
- Test: `packages/core/tests/workflow.test.ts`, `packages/server/tests/cancellation-policy.test.ts`, `packages/client/tests/offline.test.ts` (or `client.test.ts`)

**Interfaces:**
- Produces on `APPLY_CANCELLATION_POLICY` params (`packages/core/src/workflow/schema.ts`):
  ```ts
  waitTimeSource: z.enum(['server', 'client_bounded']).optional(), // default 'server'
  maxClockDriftSeconds: z.number().int().min(0).max(300).optional(), // default 60
  ```

- [ ] **Step 1: Extend `APPLY_CANCELLATION_POLICY` schema & server wait-time logic**
  - In `packages/core/src/workflow/schema.ts`, add `waitTimeSource` and `maxClockDriftSeconds` to `BuiltInEffectParamsSchemas.APPLY_CANCELLATION_POLICY`.
  - In `packages/server/src/services/effect-executor.ts`:
    - Parse `waitTimeSource: 'server' | 'client_bounded' = effect.params?.waitTimeSource ?? 'server'` and `maxClockDriftSeconds = parseOptionalNonNegativeIntParam(...) ?? 60`.
    - Identify `anchorEntry` (the history entry whose `timestamp` became `anchorTimestamp`) and its index `anchorIndex` in `priorHistory`.
    - Always compute `serverElapsedSeconds = Math.max(0, (serverNowMs - anchorServerMs) / 1000)`.
    - Set `elapsedSeconds = serverElapsedSeconds` and `elapsedSource: 'server' | 'client_bounded' = 'server'`.
    - When `mode === 'no_show' && waitTimeSource === 'client_bounded' && noShowWaitSeconds !== undefined && serverElapsedSeconds < noShowWaitSeconds`:
      - Require ALL of:
        1. `anchorEntry?.clientTimestamp` is present and `anchorEntry.clientTimestampSkewed !== true`.
        2. `currentEntry` (the current transition entry in `input.session.history`, or current event's `clientTimestamp`) has `clientTimestamp` present and `clientTimestampSkewed !== true`.
        3. Determine `preAnchorServerTimestamp = anchorIndex > 0 ? priorHistory[anchorIndex - 1].timestamp : input.session.createdAt`.
        4. **Real server wall-clock proof:** `(serverNowMs - Date.parse(preAnchorServerTimestamp)) / 1000 >= noShowWaitSeconds` (prevents a driver from claiming -> immediately backdating `ARRIVE` -> immediately charging no-show!).
        5. **Bounded drift check:** `clientAnchorMs >= Date.parse(preAnchorServerTimestamp) - maxClockDriftSeconds * 1000` AND `clientNowMs <= serverNowMs + maxClockDriftSeconds * 1000` AND `clientAnchorMs <= anchorServerMs + maxClockDriftSeconds * 1000`.
      - If all 5 hold, compute `clientElapsedSeconds = Math.max(0, (clientNowMs - clientAnchorMs) / 1000)`. If `clientElapsedSeconds > elapsedSeconds`, use `elapsedSeconds = clientElapsedSeconds` and `elapsedSource = 'client_bounded'`.
    - Include `elapsedSource` in `effectsExecuted` details for auditability.

- [ ] **Step 2: Fix `flushOfflineQueue` for `NO_SHOW_WAIT_NOT_ELAPSED` (`packages/client/src/offline.ts`)**
  - Add helper `isWaitNotElapsedError(error: unknown): boolean`: `error instanceof KinetikClientError && error.status === 422 && error.code === 'NO_SHOW_WAIT_NOT_ELAPSED'`.
  - In `flushOfflineQueue` loop (tracking index `i` over `pending`):
    - When `catch (err)` receives `isWaitNotElapsedError(err)`:
      - Check whether `pending.slice(i + 1)` contains any later `kind === 'transition'` command for the same `command.sessionId`.
      - **Case A (later transitions exist for the same session — e.g. rider showed up and driver ran `START` -> `COMPLETE`):** ACK and push ONLY this rejected `NO_SHOW` command to `dropped`, do **NOT** add `command.sessionId` to `droppedSessions`, and `continue` so `START` and `COMPLETE` flush cleanly!
      - **Case B (no later transition exists for this session — driver ended offline on `NO_SHOW`):** do NOT ACK (keep in queue for retry), call `await queue.recordAttempt(command.idempotencyKey, message)`, and skip any remaining telemetry for that session (or break/record error matching existing transient handling without dropping the command).

- [ ] **Step 3: Write tests & verify Wave 2**
  - Server tests (`packages/server/tests/cancellation-policy.test.ts`):
    1. Offline `ARRIVE` + `NO_SHOW` synced 1s apart after 6 min offline wait with `waitTimeSource: 'client_bounded'` -> charges `$5` no-show fee (`elapsedSource: 'client_bounded'`).
    2. Same under default `waitTimeSource: 'server'` -> still rejects `422 NO_SHOW_WAIT_NOT_ELAPSED`.
    3. Spoof attempt: driver claims ride at `T=0`, immediately sends `ARRIVE` with backdated `clientTimestamp = T-10m` and `NO_SHOW` at `T+5s` -> rejected `422 NO_SHOW_WAIT_NOT_ELAPSED` because server wall-clock since assignment is `5s < 300s`.
    4. Skewed `clientTimestamp` (`clientTimestampSkewed: true`) -> falls back to server clock and rejects `422`.
    5. Genuine early offline no-show (only 60s elapsed on phone clock, 6 min since assignment) -> still rejected `422`.
  - Client tests (`packages/client/tests/`):
    1. Queue `[ARRIVE, NO_SHOW (422 NO_SHOW_WAIT_NOT_ELAPSED), START, COMPLETE]` -> `ARRIVE`, `START`, `COMPLETE` all flush; only `NO_SHOW` is in `dropped`; `remaining === 0`.
    2. Queue `[ARRIVE, NO_SHOW (422 NO_SHOW_WAIT_NOT_ELAPSED)]` -> `ARRIVE` flushes, `NO_SHOW` stays in queue (`remaining === 1`, `dropped.length === 0`, `attempts === 1`) for retry.
  - Run Wave 2 full verification: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.

- [ ] **Step 4: Commit**
  - `git commit -m "fix(core,server,client): support bounded offline no-show waits and stop cascade-dropping queued steps on NO_SHOW_WAIT_NOT_ELAPSED"`

---

## Wave 3 — Live Stream Scaling & Completeness (`#115`, `#112`, `#123`)

### Task 6: Share Per-Tenant Event Fan-Out & Single Session Read Across Operator Streams (`#115`)

**Files:**
- Modify: `packages/server/src/kinetik.ts:1230-1445` (add shared tenant stream hub on `Kinetik` class, refactor `createTenantSseStream` and `filterOperatorStreamEvent`)
- Test: `packages/server/tests/live-streams.test.ts`

**Interfaces:**
- Internal to `Kinetik` (`packages/server/src/kinetik.ts`):
  ```ts
  interface SharedTenantEventEnvelope {
    event: KinetikStreamEvent;
    /** Lazily fetches the session at most once across all operator listeners for this event. */
    getSession: () => Promise<CheckoutSession | null>;
  }
  ```

- [ ] **Step 1: Add per-tenant shared subscription hub with lazy single-fetch `getSession`**
  - Maintain `private readonly tenantHubs = new Map<string, { listeners: Set<(envelope: SharedTenantEventEnvelope) => void>; unsubscribe: () => void }>()` and a bounded per-tenant workflow cache (`Map<string, CheckoutWorkflow | null>` keyed by `${tenantId}:${workflowId}:${workflowVersion}`, safe because stored workflow versions are immutable!).
  - When the first tenant SSE stream connects for `tenantId`, register ONE `this.config.eventBus.subscribeTenant(tenantId, ...)` callback; when the last listener disconnects, call `unsubscribe()` and delete the hub entry.
  - For each incoming `event`, construct ONE `SharedTenantEventEnvelope` whose `getSession()` memoizes `let promise: Promise<CheckoutSession | null> | undefined` calling `this.config.storage.getSessionById(tenantId, event.sessionId)` at most once.

- [ ] **Step 2: Fast-path skip unrelated operator telemetry & preserve per-stream FIFO**
  - In `filterOperatorStreamEvent(auth, envelope, workflowCache)`:
    - If `event.tenantId !== auth.tenantId || event.type === 'tenant.snapshot'`, return `null`.
    - **Zero-DB-read fast path:** if `event.type === 'session.telemetry'` AND `this.config.operatorSessionAccess !== 'tenant_wide'` AND `event.data.actorRole === 'operator'` AND `typeof event.data.actorId === 'string'` AND `event.data.actorId !== auth.userId`: return `null` immediately without calling `envelope.getSession()` or `authorizeSession`!
    - Otherwise call `const session = await envelope.getSession()` (shared across all remaining listeners!) and run `canAccessSession` / `buildOperatorUnavailableEvent`.
  - For replay events (`listTenantEventsAfter`), wrap each replayed event in a per-replay `SharedTenantEventEnvelope` (so `filterOperatorStreamEvent` uses one uniform path).
  - Keep each stream's existing `operatorQueue` FIFO drain intact so per-stream event ordering is strictly preserved.

- [ ] **Step 3: Write query-count regression test & verify**
  - In `packages/server/tests/live-streams.test.ts`, spy on `storage.getSessionById`:
    1. Connect 20 operator streams (`drv_1`..`drv_20`) on the same tenant; `drv_1` publishes a telemetry ping on their assigned ride -> assert `getSessionById` is called `<= 2` times total (1 for `POST /telemetry` + at most 1 for `drv_1`'s listener, NOT 21!).
    2. Connect 20 operator streams; trigger a `session.transitioned` event -> assert `getSessionById` from stream fan-out is called exactly `1` time total across all 20 listeners (not 20!), and every eligible/revoked driver still gets the exact expected event (`session.transitioned` or `session.unavailable`).
    3. Verify `tenant_wide` mode and `authorizeSession` hooks still behave identically and fail closed on error.
  - Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/live-streams.test.ts`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "perf(server): share tenant SSE event session lookups and skip unrelated operator telemetry checks"`

---

### Task 7: Always Emit Redacted `session.unavailable` on Session Stream Revocation (`#112`)

**Files:**
- Modify: `packages/server/src/kinetik.ts:3900-4030` (`GET /v1/checkout/sessions/:sessionId/stream` `closeRevoked`)
- Test: `packages/server/tests/live-streams.test.ts`

- [ ] **Step 1: Track `lastAuthorizedSession` and handle non-transition revoking events in `closeRevoked`**
  - In `GET /v1/checkout/sessions/:sessionId/stream`, store `let lastAuthorizedSession: CheckoutSession = session` and update `lastAuthorizedSession = withoutPending(latest)` whenever `allowed === true`.
  - In `closeRevoked(event, latest)`:
    1. First try `unavailable = latest ? await this.buildOperatorUnavailableEvent(auth, event, latest, workflowCache) : null`.
    2. If `unavailable === null && auth.role === 'operator' && this.config.operatorSessionAccess !== 'tenant_wide' && event.type !== 'session.transitioned'`:
       - If `this.config.authorizeSession` is configured, check `await this.config.authorizeSession({ auth, session: lastAuthorizedSession, action: 'stream' })` inside `try/catch`; if it returns `false` or throws, keep `unavailable = null` (fail closed — preserves existing `live-streams.test.ts:1535,1599` security guarantees!).
       - Otherwise synthesize redacted `session.unavailable`:
         ```ts
         unavailable = {
           id: event.id,
           type: 'session.unavailable',
           tenantId: auth.tenantId,
           sessionId,
           timestamp: event.timestamp,
           data: {
             sessionId,
             fromState: lastAuthorizedSession.currentState,
             ...(latest ? { toState: latest.currentState } : {}),
           },
         };
         ```
         (Never include `operatorId`, `actorId`, or rival payload data.)
    3. Send `unavailable` if non-null, mark `closed = true`, clear `eventQueue`, and call `writer.close()`.

- [ ] **Step 2: Write regression test & verify**
  - In `packages/server/tests/live-streams.test.ts`, add a test where an admin reassignment transition emits `SEND_NOTIFICATION` BEFORE `session.transitioned` (e.g. `effects: [{ type: 'ASSIGN_OPERATOR' }, { type: 'SEND_NOTIFICATION', params: { channel: 'push' } }]`), so a non-`session.transitioned` event hits the replaced driver's open session stream first -> assert the replaced driver receives `['session.snapshot', 'session.unavailable']` (redacted, no rival operatorId) and the stream closes cleanly.
  - Also verify existing `authorizeSession` deny/throw tests still suppress `session.unavailable`.
  - Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/live-streams.test.ts`
  - Expected: PASS.

- [ ] **Step 3: Commit**
  - `git commit -m "fix(server): emit redacted session.unavailable when non-transition events trigger session stream revocation"`

---

### Task 8: Add `reconnect()` and Auto-Reconnect on `refetch()` in `useCheckoutSession` (`#123`)

**Files:**
- Modify: `packages/react/src/use-checkout-session.ts:24-46,120-305,390-410`
- Test: `packages/react/tests/hooks.test.tsx`

**Interfaces:**
- Produces on `UseCheckoutSessionResult`:
  ```ts
  reconnect: () => void;
  ```

- [ ] **Step 1: Add `reconnect()` and auto-reopen closed streams after successful `refetch()`**
  - Add `const [reconnectSeq, setReconnectSeq] = useState(0);` and `const connectionStateRef = useRef<StreamConnectionState>('closed');` (updated inside `onStateChange` and when stream is disabled).
  - Add `const reconnect = useCallback(() => { setReconnectSeq((prev) => prev + 1); }, []);`.
  - Separate the SSE subscription `useEffect` (depending on `[client, sessionId, stream, loadSession, reconnectSeq]`) from the initial `loadSession` `useEffect` (depending on `[loadSession]`) so calling `reconnect()` reopens the SSE subscription without causing an unnecessary `isLoading` flash!
  - In `loadSession`, return `Promise<boolean>` (`true` on successful `client.getSession`, `false` on error/abort/no sessionId).
  - In `refetch`:
    ```ts
    const refetch = useCallback(async () => {
      const ok = await loadSession();
      if (ok && stream && sessionId && connectionStateRef.current === 'closed') {
        setReconnectSeq((prev) => prev + 1);
      }
    }, [loadSession, sessionId, stream]);
    ```
  - Return `reconnect` from `useCheckoutSession`.

- [ ] **Step 2: Write tests & verify Wave 3**
  - In `packages/react/tests/hooks.test.tsx`, test:
    1. Driver opens session stream -> stream closes (403/404 revocation, `connectionState === 'closed'`) -> driver regains ride and calls `refetch()` -> stream automatically reopens (`subscribeSession` called again) and subsequent live events arrive.
    2. Calling `reconnect()` explicitly reopens the SSE stream cleanly.
  - Run Wave 3 full verification: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.

- [ ] **Step 3: Commit**
  - `git commit -m "feat(react): add reconnect() to useCheckoutSession and reopen closed streams after refetch"`

---

## Wave 4 — Server Ops, Atomic Publish, Metadata & Timezone Reporting (`#124`, `#116`, `#117`, `#118`, `#126`)

### Task 9: Verify Storage Tables in `/v1/health` and `server.checkHealth()` (`#124`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts` (add `StorageHealthResult` and `StorageAdapter.checkHealth?`)
- Modify: `packages/core/src/index.ts` (export `StorageHealthResult`)
- Modify: `packages/adapter-memory/src/storage.ts` (implement `checkHealth`)
- Modify: `packages/adapter-postgres/src/storage.ts` (implement `checkHealth` checking all 14 `kinetikSchema` tables via unqualified `to_regclass`)
- Modify: `packages/server/src/kinetik.ts:2295-2305` (update `GET /v1/health` + expose `public async checkHealth()`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/harness.ts` / server health test

**Interfaces:**
- Produces:
  ```ts
  export interface StorageHealthResult {
    ok: boolean;
    missingTables?: string[];
    message?: string;
  }
  // StorageAdapter
  checkHealth?(): Promise<StorageHealthResult>;
  ```

- [ ] **Step 1: Implement `checkHealth` in `core`, `adapter-memory`, and `adapter-postgres`**
  - Define `REQUIRED_KINETIK_TABLES` in `packages/adapter-postgres/src/storage.ts` matching all 14 tables in `schema.ts`: `kinetik_products`, `kinetik_rulesets`, `kinetik_ruleset_versions`, `kinetik_workflows`, `kinetik_workflow_versions`, `kinetik_quotes`, `kinetik_sessions`, `kinetik_session_telemetry`, `kinetik_idempotency_keys`, `kinetik_stock`, `kinetik_reservations`, `kinetik_geofences`, `kinetik_customers`, `kinetik_customer_identities`.
  - Query Postgres with a single lightweight SQL query using `unnest` + unqualified `to_regclass(table_name)` (respects `search_path` for custom schemas!):
    ```sql
    SELECT t.name
    FROM unnest(ARRAY[...]::text[]) AS t(name)
    WHERE to_regclass(t.name) IS NULL
    ```
  - If any rows returned, return `{ ok: false, missingTables, message: `Missing required Kinetik database tables: ${missingTables.join(', ')}. Run Kinetik migrations before starting this release.` }`.
  - If the query itself throws (e.g. DB unreachable), return `{ ok: false, message: error instanceof Error ? error.message : String(error) }`.
  - `MemoryStorageAdapter.checkHealth()` returns `{ ok: true }`.

- [ ] **Step 2: Wire `checkHealth()` into `GET /v1/health` and `KinetikServer`**
  - Expose `public async checkHealth(): Promise<StorageHealthResult>` on `Kinetik`: calls `this.config.storage.checkHealth()` when defined, else returns `{ ok: true }`.
  - In `GET /v1/health`: await `this.checkHealth()`. If `!health.ok`, call `this.reportError(new Error(health.message ?? 'Storage health check failed'), { method: c.req.method, path: c.req.path })` and return HTTP `503` with standard error envelope `{ ok: false, error: { code: 'STORAGE_UNHEALTHY', message: health.message ?? 'Storage health check failed', ...(health.missingTables ? { details: { missingTables: health.missingTables } } : {}) } }`.
  - When `health.ok`, return existing `200 { ok: true, data: { status: 'ok', timestamp: this.now() } }`.

- [ ] **Step 3: Write tests & verify**
  - PGlite test (`packages/adapter-postgres/tests/postgres-adapter.test.ts`):
    1. After full migration -> `checkHealth()` returns `{ ok: true }`.
    2. After `DROP TABLE kinetik_session_telemetry` -> `checkHealth()` returns `{ ok: false, missingTables: ['kinetik_session_telemetry'], message: ... }` naming `kinetik_session_telemetry`.
  - Server test: `GET /v1/health` returns `503` with `STORAGE_UNHEALTHY` and `missingTables: ['kinetik_session_telemetry']` when `storage.checkHealth` reports a missing table, and `200 ok` once migrated.
  - Run: `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "feat(core,adapters,server): verify required database tables in checkHealth() and /v1/health"`

---

### Task 10: Report Failed Telemetry Persistence to `onError` (`#116`)

**Files:**
- Modify: `packages/server/src/kinetik.ts:3863-3885`
- Test: `packages/server/tests/telemetry-and-quotes.test.ts`

- [ ] **Step 1: Wire `this.reportError` into telemetry persistence catch handlers**
  - Replace `.catch(() => {})` on `saveSessionTelemetry` with:
    ```ts
    .catch((err) => {
      this.reportError(err, {
        method: c.req.method,
        path: c.req.path,
        tenantId: auth.tenantId,
      });
    })
    ```
  - Replace `.catch(() => false)` on the legacy `compareAndSaveSession` fallback with the same `this.reportError` call returning `false`.
  - Keep the `202` response and `eventBus.publish(event)` unchanged.

- [ ] **Step 2: Write test & verify**
  - In `packages/server/tests/telemetry-and-quotes.test.ts`, wrap `storage.saveSessionTelemetry` to reject with `new Error('disk full')`, pass an `onError` spy to `createKinetikServer`, POST telemetry -> assert HTTP `202`, event published, AND `onError` called once with the raw error and `{ method: 'POST', path: '/v1/checkout/sessions/.../telemetry', tenantId }`.
  - Run: `pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts`
  - Expected: PASS.

- [ ] **Step 3: Commit**
  - `git commit -m "fix(server): invoke onError when session telemetry persistence fails"`

---

### Task 11: Back-Office Session Metadata Updates & Creation Hook (`#117`)

**Files:**
- Modify: `packages/server/src/types.ts` (add `SessionMetadataResolverRequest`, `SessionMetadataResolver`, and `resolveSessionMetadata?` on `KinetikServerConfig`)
- Modify: `packages/server/src/kinetik.ts` (call `resolveSessionMetadata` during `POST /v1/checkout/sessions`; add `PATCH /v1/admin/sessions/:sessionId/metadata`)
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts` (add `UpdateSessionMetadataRequest` and `client.admin.updateSessionMetadata`)
- Test: `packages/server/tests/metadata-and-reports.test.ts` (or existing reporting/session test), `packages/client/tests/client.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // packages/server/src/types.ts
  export interface SessionMetadataResolverRequest {
    tenantId: string;
    auth: KinetikAuthContext;
    product: Product;
    quote: StoredQuote;
    workflow: CheckoutWorkflow;
    initialContext?: Record<string, unknown>;
    /** Back-office caller-supplied metadata (if any); caller metadata overrides hook defaults on conflict. */
    requestedMetadata?: SessionMetadata;
  }
  export type SessionMetadataResolver = (
    request: SessionMetadataResolverRequest,
  ) => Promise<SessionMetadata | undefined> | SessionMetadata | undefined;

  // PATCH /v1/admin/sessions/:sessionId/metadata body:
  // { metadata: Record<string, SessionMetadataValue | null>, mode?: 'merge' | 'replace' }
  // Default mode: 'merge' (null values remove keys); 'replace' replaces all metadata (null values rejected).
  ```

- [ ] **Step 1: Add `resolveSessionMetadata` hook to `POST /v1/checkout/sessions`**
  - After loading `product`, `quote`, and `workflow` (and validating any back-office `body.metadata`), if `this.config.resolveSessionMetadata` is set, invoke it and validate its returned object with `SessionMetadataSchema` (throwing `KinetikError('INVALID_CONFIG', ...)` or `HttpError(500)` via `onError` if invalid).
  - Merge `{ ...resolvedMetadata, ...(callerMetadata ?? {}) }` (caller back-office values win over hook defaults; customers/operators still get `403` if they send `body.metadata`, while the server hook CAN tag customer-created sessions).

- [ ] **Step 2: Add `PATCH /v1/admin/sessions/:sessionId/metadata` and client method**
  - Guard with `requireAdmin(auth)` (blocks `customer`, `operator`, and read-only `auditor` with `403`).
  - Parse `mode = body.mode ?? 'merge'` (`'merge' | 'replace'`, else `400 VALIDATION_ERROR`).
  - Validate `body.metadata` plain object: every key via `isValidSessionMetadataKey(key)`, every value via `SessionMetadataValueSchema` (or `null` allowed when `mode === 'merge'` to delete a key).
  - Load session (`404 SESSION_NOT_FOUND` if absent), compute `nextMetadata` (omit `metadata` property if resulting object is empty), and persist via `compareAndSaveSession` with up to 3 CAS retries on concurrent revision bump (preserving `pendingTransition` untouched). If all retries conflict, return `409 SESSION_CONFLICT`.
  - Return `200 success({ session: sanitizeSessionTelemetry(withoutPending(saved)) })`.
  - Add `admin.updateSessionMetadata(sessionId, input, options)` to `KinetikClient`.

- [ ] **Step 3: Write tests & verify**
  - Test `resolveSessionMetadata` tagging a customer-created ride with `{ testAccount: true }` -> filterable via `excludeMetadata.testAccount=true` on lists and reports.
  - Test `PATCH /v1/admin/sessions/:sessionId/metadata` merge, key deletion via `null`, replace mode, invalid key/value `400`, and `403` for customer, operator, and auditor.
  - Test `client.admin.updateSessionMetadata(...)` in `packages/client/tests/client.test.ts`.
  - Run: `pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-client test`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "feat(server,client): add PATCH /v1/admin/sessions/:sessionId/metadata and resolveSessionMetadata hook"`

---

### Task 12: Timezone-Aware Daily Session Reports (`#118`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts` (add `timeZone?: string` to `SummarizeSessionsOptions`)
- Modify: `packages/core/src/adapters/helpers.ts` & `packages/core/src/index.ts` (export `isValidTimeZone(timeZone: string): boolean`)
- Modify: `packages/adapter-memory/src/storage.ts:123-145,645-715` (format `groupBy: 'day'` using `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })`)
- Modify: `packages/adapter-postgres/src/storage.ts:1040-1065` (use `sql<string>\`to_char((${kinetikSessions.createdAt} AT TIME ZONE ${timeZone}), 'YYYY-MM-DD')\``)
- Modify: `packages/server/src/kinetik.ts` (parse & validate `timeZone` query param on `/v1/admin/reports/sessions` and `/v1/operator/reports/sessions`)
- Modify: `packages/client/src/client.ts` (append `timeZone` in `buildSessionReportPath`)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/` (reports test), `packages/client/tests/client.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SummarizeSessionsOptions
    extends Omit<ListSessionsOptions, 'limit' | 'cursor' | 'sortBy'> {
    groupBy?: SessionSummaryGroupBy;
    /** Optional IANA time zone (e.g. `'America/Los_Angeles'`) used when `groupBy === 'day'`. Defaults to `'UTC'`. */
    timeZone?: string;
  }
  ```

- [ ] **Step 1: Add `isValidTimeZone` in `core` and implement `timeZone` in Memory and Postgres adapters**
  - `isValidTimeZone(value: string)`: non-empty, `value.length <= 100`, no whitespace/control chars, and `new Intl.DateTimeFormat('en-US', { timeZone: value })` does not throw `RangeError`.
  - Memory adapter: validate `timeZone = options.timeZone ?? 'UTC'` (throw `KinetikError('INVALID_QUERY', ...)` if invalid); format `day` bucket with `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(parsedMs))`.
  - Postgres adapter: validate `timeZone = options.timeZone ?? 'UTC'` and use parameterized `AT TIME ZONE ${timeZone}` in `to_char((${kinetikSessions.createdAt} AT TIME ZONE ${timeZone}), 'YYYY-MM-DD')`.

- [ ] **Step 2: Wire `?timeZone=` through server routes and client**
  - Add `parseSessionReportTimeZone(c)` in `packages/server/src/kinetik.ts` throwing `HttpError(400, 'INVALID_QUERY', ...)` on invalid IANA time zone; pass to `summarizeSessions` on both `/v1/admin/reports/sessions` and `/v1/operator/reports/sessions`.
  - Pass `timeZone` in `buildSessionReportPath` (`packages/client/src/client.ts`).

- [ ] **Step 3: Write tests & verify**
  - Add contract test in `packages/adapter-postgres/tests/postgres-adapter.test.ts` (`runStorageContractSuite` — runs on BOTH Memory and PGlite): session created at `2026-12-26T02:00:00.000Z` (6:00 PM PST on Dec 25 in `America/Los_Angeles`) groups under `'2026-12-26'` with default `'UTC'` and under `'2026-12-25'` with `timeZone: 'America/Los_Angeles'`.
  - Add server test verifying `GET /v1/admin/reports/sessions?groupBy=day&timeZone=America/Los_Angeles`, `GET /v1/operator/reports/sessions?groupBy=day&timeZone=America/Los_Angeles`, and `400 INVALID_QUERY` on `timeZone=Mars/Olympus`.
  - Run: `pnpm --filter @maetek/kinetik-core... build && pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server test && pnpm --filter @maetek/kinetik-client test`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "feat(core,adapters,server,client): support IANA timeZone for groupBy=day session reports"`

---

### Task 13: Atomic Multi-Artifact Bundle Publish (`#126`)

**Files:**
- Modify: `packages/core/src/adapters/contracts.ts` (add `PublishDefinitionsInput`, `PublishDefinitionsResult`, `StorageAdapter.publishDefinitions?`)
- Modify: `packages/core/src/index.ts` (export new types)
- Modify: `packages/adapter-memory/src/storage.ts` (implement atomic `publishDefinitions`)
- Modify: `packages/adapter-postgres/src/storage.ts` (implement single-transaction `publishDefinitions`)
- Modify: `packages/server/src/kinetik.ts` (add `POST /v1/admin/definitions/publish`)
- Modify: `packages/client/src/types.ts` & `packages/client/src/client.ts` (add `client.admin.publishDefinitions`)
- Modify: `apps/studio-app/src/App.tsx` (use `client.admin.publishDefinitions` with 404 fallback + explicit reporting of already-published items on partial failure)
- Test: `packages/adapter-postgres/tests/postgres-adapter.test.ts`, `packages/server/tests/` (versioning test), `packages/client/tests/client.test.ts`, `apps/studio-app/tests/`

**Interfaces:**
- Produces:
  ```ts
  export interface PublishDefinitionsInput {
    products?: Array<{ product: Product; options?: SaveDefinitionOptions }>;
    ruleSet?: { ruleSet: RuleSet; options?: SaveDefinitionOptions };
    workflow?: { workflow: CheckoutWorkflow; options?: SaveDefinitionOptions };
  }
  export interface PublishDefinitionsResult {
    products: Product[];
    ruleSet?: RuleSet;
    workflow?: CheckoutWorkflow;
  }
  // StorageAdapter
  publishDefinitions?(
    tenantId: string,
    input: PublishDefinitionsInput,
  ): Promise<PublishDefinitionsResult>;
  ```

- [ ] **Step 1: Implement atomic `publishDefinitions` in Memory and Postgres adapters**
  - **Memory:** snapshot current tenant buckets for `products`, `ruleSets`, `ruleSetVersions`, `workflows`, `workflowVersions`; apply all product, ruleSet, and workflow saves using existing `planProductVersion`/`planRuleSetVersion`/`planWorkflowVersion` logic; if ANY throws (`VERSION_CONFLICT` or error), restore all snapshots so ZERO partial writes remain.
  - **Postgres:** factor internal product/ruleSet/workflow save helpers to accept a Drizzle `tx` handle and wrap all saves in a single `await this.db.transaction(async (tx) => { ... })` so any `VERSION_CONFLICT` rolls back the entire transaction atomically.

- [ ] **Step 2: Add `POST /v1/admin/definitions/publish` and `client.admin.publishDefinitions`**
  - Require `admin`/`system` via `requireAdmin(auth)`.
  - Validate every `product`, `ruleSet`, and `workflow` with `validateProduct`, `validateRuleSet`, `validateWorkflow`, stamping tenantId and `updatedBy`/`createdBy` identically to individual upsert routes.
  - Execute `storage.publishDefinitions` (fallback to sequential saves only for custom third-party storage adapters lacking `publishDefinitions`).
  - Return `200 success({ products, ruleSet, workflow })` or `409 VERSION_CONFLICT` with details naming the conflicting artifact.
  - Wire `client.admin.publishDefinitions(...)` in `@maetek/kinetik-client`.

- [ ] **Step 3: Wire Studio to atomic publish + partial-publish fallback reporting**
  - In `apps/studio-app/src/App.tsx`: call `client.admin.publishDefinitions(...)` when present on `client.admin`.
  - If the server returns `404` (older server without the endpoint) or a mock client omits `publishDefinitions`, fall back to sequential saves while tracking `publishedLabels: string[]` and including `Already published: ${publishedLabels.join(', ')}.` in the conflict/error message when a later artifact fails.

- [ ] **Step 4: Write tests & verify Wave 4**
  - Contract test in `postgres-adapter.test.ts` (Memory + PGlite): `publishDefinitions` with valid Product + stale RuleSet throws `VERSION_CONFLICT` AND leaves Product completely unchanged in storage.
  - Server test: `POST /v1/admin/definitions/publish` succeeds atomically when all versions match, rolls back Product when RuleSet/Workflow version is stale, and rejects `auditor`/`customer`/`operator` with `403`.
  - Studio test: verify atomic `publishDefinitions` path AND fallback sequential path reporting `"Already published: Product (...)"` when a mid-publish conflict occurs.
  - Run Wave 4 full verification: `pnpm build && pnpm typecheck && pnpm lint && pnpm test`.

- [ ] **Step 5: Commit**
  - `git commit -m "feat(core,adapters,server,client,studio-app): add atomic multi-artifact publish endpoint and partial-publish reporting"`

---

## Wave 5 — UI, CLI, MCP Polish, Docs & Changesets (`#119`, `#122`, `#107`, `#108`, `#109`, `#110`, `#111`, `#106`)

### Task 14: Fix Premature "Total charged" Label & Unstyled Primitive Buttons (`#119`, `#122`)

**Files:**
- Modify: `packages/ui/src/checkout-orchestrator.tsx:45-62,280-325`
- Modify: `packages/ui/src/primitives/page.tsx:70-85`
- Modify: `packages/ui/src/primitives/data-grid.tsx:225-355`
- Test: `packages/ui/tests/components.test.tsx`, `packages/ui/tests/adaptive-primitives.test.tsx`

- [ ] **Step 1: Fix premature `"Total charged"` in `CheckoutOrchestrator` (`#119`)**
  - Add optional `totalPrefix?: string` to `CheckoutOrchestratorLabels`.
  - In `DefaultStepView`: compute `isPaymentCaptured = session.context.paymentStatus === 'captured' || session.context.paymentStatus === 'refunded' || (typeof session.context.capturedAmountMinor === 'number' && session.context.capturedAmountMinor > 0)`.
  - Render `{isPaymentCaptured ? (labels?.totalChargedPrefix ?? 'Total charged') : (labels?.totalPrefix ?? 'Total')}: {formatMinorUnits(finalCharge, currency, locale)}` inside the existing `<p data-kinetik-final-charge="true">`.
  - Audit existing tests in `packages/ui/tests/components.test.tsx` that render a session with `finalChargeMinor` to confirm authorized vs captured expectations.

- [ ] **Step 2: Style unstyled primitive buttons (`#122`)**
  - Apply consistent `Kinetik.Action` secondary token styles (`display: 'inline-flex'`, `alignItems: 'center'`, `justifyContent: 'center'`, `borderRadius: KINETIK_TOKENS.radius.sm`, `border: '1px solid var(--kinetik-color-border-default)'`, `backgroundColor: 'var(--kinetik-color-surface-elevated)'`, `color: 'var(--kinetik-color-text-primary)'`, `font: 'inherit'`, `fontWeight: 600`, `cursor: 'pointer'`) to:
    1. Sidebar toggle button in `packages/ui/src/primitives/page.tsx:70-81`.
    2. Mobile swipe action buttons in `packages/ui/src/primitives/data-grid.tsx:266-277`.
    3. Desktop Export button in `packages/ui/src/primitives/data-grid.tsx:297-308`.
  - On sortable column header buttons (`data-grid.tsx:337-350`) and mobile row-select buttons (`data-grid.tsx:229-243`), add `font: 'inherit'` and `color: 'inherit'`.

- [ ] **Step 3: Write tests & verify**
  - `components.test.tsx`: `paymentStatus: 'authorized'` with `finalChargeMinor: 1114` renders `"Total: $11.14"` (not `"Total charged"`); `paymentStatus: 'captured'` renders `"Total charged: $11.14"`.
  - `adaptive-primitives.test.tsx`: assert sidebar toggle, export, and swipe-action buttons set `backgroundColor`, `borderRadius`, `cursor: 'pointer'`, and sortable column header buttons set `font: 'inherit'` / `color: 'inherit'`.
  - Run: `pnpm --filter @maetek/kinetik-ui test`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "fix(ui): show Total until payment is captured and style primitive buttons and sortable headers"`

---

### Task 15: Preserve Documented Workflow Graph Error Codes (`#107`)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:487-496`
- Modify: `packages/core/src/workflow/engine.ts:53-76`
- Test: `packages/core/tests/workflow.test.ts`, `packages/cli/tests/validate-and-simulate.test.ts`, `packages/cli/tests/mcp.test.ts`

- [ ] **Step 1: Preserve `issue.code` through Zod v4 `superRefine`**
  - In `packages/core/src/workflow/schema.ts:487-496`, pass `params: { kinetikCode: issue.code }` on `ctx.addIssue({ code: 'custom', path: issue.path.split('.'), message: issue.message, params: { kinetikCode: issue.code } })`.
  - In `packages/core/src/workflow/engine.ts:53-63` (`formatWorkflowValidationError`), emit `code: typeof issue.params?.kinetikCode === 'string' ? issue.params.kinetikCode : issue.code`.
  - Note: Verify with Zod `^4.6.6` that `params.kinetikCode` survives on `parsed.error.issues`; if Zod v4 omits `params` in any codepath, run `validateWorkflowGraph` inside `safeValidateWorkflow` directly after structural parse instead.

- [ ] **Step 2: Write tests & verify**
  - Verify `safeValidateWorkflow`, `kinetik validate`, and `kinetik_validate_domain` (MCP) all return exact `code: 'INVALID_EFFECT_PARAMS'`, `code: 'UNKNOWN_EFFECT_REFERENCE_STATE'`, and `code: 'REFUND_PAYLOAD_AMOUNT_KEY'` — never `"custom"`.
  - Run: `pnpm --filter @maetek/kinetik-core test && pnpm --filter @maetek/kinetik-cli test`
  - Expected: PASS.

- [ ] **Step 3: Commit**
  - `git commit -m "fix(core): preserve workflow graph validation error codes through Zod schema validation"`

---

### Task 16: Simulator Early No-Show Check, Chaos Multi-Charge Invariant & Compact Invariants MCP Output (`#108`, `#109`, `#110`)

**Files:**
- Modify: `packages/cli/src/commands/simulate.ts` (mirror `APPLY_CANCELLATION_POLICY` early-no-show wait check + expose `note` on `WorkflowSimulationSummary`)
- Modify: `packages/cli/src/commands/chaos.ts:295-345` (verify total captured amount & ledger integrity across multi-intent hold + shortfall flows)
- Modify: `packages/cli/src/mcp.ts:300-350,862-920` (add `includeLineItems?: boolean` default `false` on `kinetik_check_rule_invariants`)
- Test: `packages/cli/tests/validate-and-simulate.test.ts`, `packages/cli/tests/chaos.test.ts` (or existing chaos tests), `packages/cli/tests/mcp.test.ts`

- [ ] **Step 1: Check early no-show wait window in `runSimulateInProcess` (`#108`)**
  - Add helper `validateSimulatedCancellationEffects(product, session, effects, stepTimestamp)`: for each `APPLY_CANCELLATION_POLICY` effect with `mode === 'no_show' && onEarlyNoShow === 'reject'`, resolve `noShowWaitSeconds` (param or `product.fulfillmentConfig.cancellationPolicy?.noShowWaitSeconds`) and `anchorTimestamp` from `session.history` (`referenceState` or origin state), and throw `new KinetikError('NO_SHOW_WAIT_NOT_ELAPSED', ...)` when `elapsedSeconds < noShowWaitSeconds`.
  - Add `note` to `WorkflowSimulationSummary` clarifying that payment, inventory, and custom effects are not executed in pure in-process simulation (use `kinetik simulate --chaos` for full effect execution).

- [ ] **Step 2: Fix two-part charge invariant in `runChaosSimulation` (`#109`)**
  - Add `evaluateChaosPaymentInvariant(session, paymentIntents, operationLog)`:
    - Verify every captured intent in `paymentIntents` matches a distinct ledger entry in `session.context.paymentIntents` (no orphan duplicate intents), total captured minor units equals `session.context.capturedAmountMinor` (when numeric) and never exceeds expected total due (`finalChargeMinor ?? finalTotalMinor ?? quotedTotalMinor` + non-negative `tipMinor`).
    - Use in both early-failure and final returns of `runChaosSimulation`.

- [ ] **Step 3: Compact passing scenarios in `kinetik_check_rule_invariants` (`#110`)**
  - Add `includeLineItems: z.boolean().optional()` to `CheckRuleInvariantsArgsSchema` and its MCP JSON tool schema.
  - When `!includeLineItems`, for passing scenarios (`!failedIds.has(entry.scenarioId)`), return `{ eligible, currency, subtotalMinor, totalMinor, lineItemCount, ...(rejections.length > 0 ? { rejections } : {}) }`; keep full `lineItems` on failed scenarios or when `includeLineItems: true`.

- [ ] **Step 4: Write tests & verify**
  - `#108`: early no-show (10s of 300s) returns `ok: false` (`NO_SHOW_WAIT_NOT_ELAPSED`); after 300s returns `ok: true`.
  - `#109`: chaos run with fare (`2431`) > hold (`1838`) and 3 injected faults returns `ok: true`, `singleChargePreserved: true`, total captured `2431`.
  - `#110`: passing scenarios omit `lineItems` and include `lineItemCount` by default; failed scenarios and `includeLineItems: true` include full `lineItems`.
  - Run: `pnpm --filter @maetek/kinetik-cli test`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  - `git commit -m "fix(cli): check early no-show waits in simulator, support two-part charges in chaos, and compact passing invariants"`

---

### Task 17: Align `generate screen` with `screensDir` & Infer `init` Namespace from `package.json` (`#111`, `#106`)

**Files:**
- Modify: `packages/cli/src/commands/generate.ts:1-20,300-355` (`GenerateScreenOptions.screensDir?`, read `kinetik.config.json` `domain.screensDir` when present)
- Modify: `packages/cli/src/runner.ts` (support optional `--screens-dir` flag)
- Modify: `packages/cli/src/config.ts:10-95` (infer `namespace` from `package.json` scope in `detectWorkspaceConfig`)
- Modify: `apps/web/public/schemas/kinetik.config.v1.json` (only if `getKinetikConfigJsonSchema()` changes — keep 1:1 equality!)
- Test: `packages/cli/tests/tokens-and-generate.test.ts`, `packages/cli/tests/config-and-init.test.ts`

- [ ] **Step 1: Route `generate screen` archetypes to configured `screensDir` (`#111`)**
  - Add optional `screensDir?: string` to `GenerateScreenOptions`.
  - Resolve `archetypeDir`: (1) explicit `options.screensDir`, else (2) `loaded.config.domain.screensDir` if `kinetik.config.json` exists in `options.cwd`, else (3) `path.join(outRoot, 'screens')` (keeps standalone/no-config tests backwards-compatible).

- [ ] **Step 2: Infer `namespace` from `package.json` in `detectWorkspaceConfig` (`#106`)**
  - Add `detectPackageNamespace(cwd, resolvedName)`: read `package.json` `name` if present; if scoped (`@scope/pkg`), return `@scope`; if unscoped, return `@${pkg.name}`; else return `@${resolvedName}` (never hardcoded `@maetek/kinetik`).
  - Keep `KinetikConfigSchema.shape.namespace` optional/defaulted for backwards compatibility; update `config-and-init.test.ts` assertions and keep `apps/web/public/schemas/kinetik.config.v1.json` 1:1 synced if schema changes.

- [ ] **Step 3: Write tests & verify**
  - `tokens-and-generate.test.ts`: workspace with `kinetik.config.json` writes archetypes to `config/screens/` and `runValidateCommand({ cwd })` discovers and validates them.
  - `config-and-init.test.ts`: scoped `package.json` (`@metroride/monorepo`) yields `namespace: "@metroride"`, no `package.json` yields `@<name>`, and monorepo root test still passes.
  - Run: `pnpm --filter @maetek/kinetik-cli test`
  - Expected: PASS.

- [ ] **Step 4: Commit**
  - `git commit -m "fix(cli): write generated screen archetypes to configured screensDir and infer init namespace from package.json"`

---

### Task 18: Documentation, Web Docs Sync, Changeset & Final Verification

**Files:**
- Modify: `docs/DEVELOPERS_GUIDE.md` (document `refundAmountMinor`, `APPLY_CANCELLATION_POLICY.params.waitTimeSource: 'client_bounded'`, `PATCH /v1/admin/sessions/:sessionId/metadata`, `resolveSessionMetadata`, `?timeZone=` on session reports, `POST /v1/admin/definitions/publish`, `/v1/health` table verification & `server.checkHealth()`, `useCheckoutSession().reconnect()`, `useCheckoutSessions` metadata filters, and Studio 3-way rebase)
- Regenerate: `apps/web/src/data/generated-docs.ts` and `apps/web/public/llms.txt` via `pnpm --filter @maetek/kinetik-web generate:docs`
- Modify: `CLAUDE.md` and `docs/PROJECT_PLAN.md`
- Create: `.changeset/rideshare-test-4-remediation.md`

- [ ] **Step 1: Update `docs/DEVELOPERS_GUIDE.md`, regenerate web docs, and sync `CLAUDE.md` / `docs/PROJECT_PLAN.md`**
  - Run `pnpm --filter @maetek/kinetik-web generate:docs`.
  - Verify `packages/cli/tests/docs-snippets.test.ts` passes so every new TypeScript example compiles against live workspace `src/`.

- [ ] **Step 2: Add changeset for all modified published packages**
  - Create `.changeset/rideshare-test-4-remediation.md` covering `@maetek/kinetik-core`, `@maetek/kinetik-adapter-memory`, `@maetek/kinetik-adapter-postgres`, `@maetek/kinetik-server`, `@maetek/kinetik-client`, `@maetek/kinetik-react`, `@maetek/kinetik-ui`, `@maetek/kinetik-cli` (highlighting the `#121` runtime/validation guard on ambiguous refund payload amount keys and `#124` `/v1/health` 503 check on missing tables).

- [ ] **Step 3: Full workspace verification**
  - Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test && cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`
  - Expected: All builds, typechecks, Biome checks, Vitest suites (including `docs-snippets.test.ts` and Postgres/PGlite parity), and Rust tests PASS with zero errors.

- [ ] **Step 4: Commit**
  - `git commit -m "docs: document rideshare-test-4 remediation changes and add changeset"`

---

## Re-Plan Triggers (Stop and Hand Back If Encountered)

- If `apps/studio-app` tests reveal `StudioWorkspace` persistence or template loading conflicts with storing `baseWorkspace` in `STUDIO_STORAGE_KEY`.
- If PGlite does not support IANA timezone names in `AT TIME ZONE $1` (e.g., `'America/Los_Angeles'`) and requires a different Postgres/PGlite strategy for `#118`.
- If Zod v4 (`^4.6.6`) does not expose custom issue `params` on `parsed.error.issues` in `CheckoutWorkflowSchema.superRefine` for `#107`.
- If any existing test in `packages/ui/tests/components.test.tsx`, `packages/server/tests/live-streams.test.ts`, or `packages/cli/tests/` conflicts with the locked decisions in a way not anticipated above.
