# Sub-Plan 5: Tauri Plugin, Offline Sync SDK, React Hooks & Adaptive UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship usable Tauri v2 plugin permissions and attempt tracking, export resilient offline queue sync from `@maetek/kinetik-client`, fix React session reconnect state/error handling, fix `Kinetik.Action` WCAG AA contrast and dark-theme CSS variables, add custom field controls, customizable labels/base stylesheet, `pendingPayment` prop forwarding, mobile safe-area/sheet positioning, desktop non-modal inspector ARIA, and `Kinetik.DataGrid` keyboard navigation (Findings #14, #34, #35, #37, #38, #39, #40, #41, #42, #46, #47).

**Architecture:** Repair the Rust plugin (`build.rs`, `permissions/default.toml`, `record_command_attempt`) and operator app capabilities; move and harden offline sync into `@maetek/kinetik-client` (with permanent vs transient error classification); fix `useCheckoutSession` reconnect reload and error clearing in `@maetek/kinetik-react`; emit full light/dark CSS variables + WCAG-compliant `--kinetik-color-brand-foreground` in `@maetek/kinetik-tokens` & `KinetikTargetProvider`; and upgrade all `@maetek/kinetik-ui` commerce components and adaptive primitives plus optional `@maetek/kinetik-ui/styles.css`.

**Tech Stack:** Rust (Tauri v2 `tauri-plugin` build), TypeScript, React 18/19, Testing Library, jsdom, Vitest, Cargo.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages.
- `@maetek/kinetik-ui/archetypes` must stay free of React.
- When adding `./styles.css` to `packages/ui/package.json`, set `"sideEffects": ["*.css"]` (not `false`).
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and `cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml`.

## Review Focus

- Offline queue containing Ride A (permanently rejected `422 ILLEGAL_TRANSITION` because rider cancelled) followed by Ride B (valid `TRIP_STARTED`): `flushOfflineQueue` MUST drop Ride A's remaining queued commands and still flush Ride B, whereas a `503` or `409 TRANSITION_IN_PROGRESS` MUST increment attempts and preserve order without dropping (`Task 2`).
- `useCheckoutSession` receiving a user-triggered `dispatchEvent` error (`402 PAYMENT_FAILED`) while the SSE stream is already `open`: stream reconnect/open events MUST clear only stream errors, never accidentally wiping an unrelated action error (`Task 3`).
- Pressing `Enter` or `Space` while focused on an action `<button>` inside a selectable `Kinetik.DataGrid` row: MUST activate the button only and NOT fire `onRowSelect` (`Task 6`).
- `DynamicProductConfigurator` rendering a `map_pin` / `coordinates` field with no `initialValues`: MUST leave value `undefined` (not `{ lat: 0, lng: 0 }`) so submitting without picking a location fails required validation (`Task 5`).
- WCAG AA contrast ratio check across all three targets (`web` `#00C6FF`, `mobile` `#FF5500`, `desktop` `#0052FF`) with `--kinetik-color-brand-foreground` in both light and dark themes: every target button MUST have contrast ratio `>= 4.5:1` (`Task 4`).

---

### Task 1: Tauri Plugin `build.rs`, Permissions & `record_command_attempt` (#14, #41)

**Files:**
- Modify: `crates/tauri-plugin-kinetik/Cargo.toml`
- Create: `crates/tauri-plugin-kinetik/build.rs`
- Create: `crates/tauri-plugin-kinetik/permissions/default.toml`
- Modify: `crates/tauri-plugin-kinetik/src/queue.rs`
- Modify: `crates/tauri-plugin-kinetik/src/lib.rs`
- Modify: `apps/operator-app/src-tauri/capabilities/default.json`

**Interfaces:**
- Consumes: `tauri-plugin = { version = "2", features = ["build"] }`.
- Produces:
  - `QueuedCommand.last_error: Option<String>` (`#[serde(default)]`).
  - `OfflineQueue::record_attempt(&mut self, idempotency_key: &str, last_error: Option<String>) -> Result<Option<QueuedCommand>, String>`.
  - Tauri command `record_command_attempt` exposed in `invoke_handler` and `permissions/default.toml` (`kinetik:default` granting `allow-enqueue-command`, `allow-list-commands`, `allow-ack-command`, `allow-record-command-attempt`, `allow-clear-commands`).
  - `apps/operator-app/src-tauri/capabilities/default.json` enabling `"kinetik:default"`.

- [ ] **Step 1: Add failing unit test in `crates/tauri-plugin-kinetik/src/queue.rs`**

Add test `records_attempts_and_persists_last_error_across_reloads` verifying `record_attempt("k1", Some("network timeout"))` increments `attempts`, stores `last_error`, and persists cleanly to disk.

- [ ] **Step 2: Run cargo test to verify failure**

Run: `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`
Expected: FAIL (`record_attempt` / `last_error` missing).

- [ ] **Step 3: Implement `build.rs`, `permissions/default.toml`, `record_command_attempt`, and operator capability**

- Add `[build-dependencies] tauri-plugin = { version = "2", features = ["build"] }` in `crates/tauri-plugin-kinetik/Cargo.toml`.
- Create `crates/tauri-plugin-kinetik/build.rs` calling `tauri_plugin::Builder::new(&["enqueue_command", "list_commands", "ack_command", "record_command_attempt", "clear_commands"]).build()`.
- Create `crates/tauri-plugin-kinetik/permissions/default.toml` defining `[default]` permissions for all 5 commands.
- Add `last_error` + `record_attempt` to `src/queue.rs` and register `record_command_attempt` in both `init` and `init_with_path` in `src/lib.rs`.
- Add `"kinetik:default"` to `permissions` array in `apps/operator-app/src-tauri/capabilities/default.json`.

- [ ] **Step 4: Run cargo test and operator-app cargo check**

Run: `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml && cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/tauri-plugin-kinetik apps/operator-app/src-tauri/capabilities/default.json
git commit -m "fix(tauri-plugin-kinetik): add build.rs, default permissions, and record_command_attempt"
```

---

### Task 2: Reusable Smart Offline Queue Sync in `@maetek/kinetik-client` (#41)

**Files:**
- Create: `packages/client/src/offline.ts`
- Modify: `packages/client/src/index.ts`
- Modify: `apps/operator-app/src/offline/queue.ts`
- Test: `packages/client/tests/offline.test.ts` (Create)

**Interfaces:**
- Consumes: `KinetikClient`, `KinetikClientError`, `PublishTelemetryRequest`.
- Produces:
  - `QueuedOperatorCommand` (including optional `lastError?: string`), `OfflineCommandQueue` (with `recordAttempt`), `DroppedOfflineCommand`, `FlushResult = { flushed, remaining, dropped, error? }`.
  - `classifyOfflineSyncError(error: unknown): 'permanent' | 'transient'`.
  - `createOfflineCommandQueue(bridge?)` and `flushOfflineQueue(queue, client, options?: { dropSessionOnPermanentError?: boolean })`.

- [ ] **Step 1: Write failing tests in `packages/client/tests/offline.test.ts`**

Add tests:
- `drops permanently rejected command and remaining commands for that session while continuing to flush other sessions` (Ride A `422 ILLEGAL_TRANSITION` dropped; Ride B `TRIP_STARTED` flushed).
- `treats network error, 408, 429, 503, and 409 TRANSITION_IN_PROGRESS/SESSION_CONFLICT as transient and records attempt without dropping`.
- `respects dropSessionOnPermanentError: false by dropping only the rejected command`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-client exec vitest run tests/offline.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `packages/client/src/offline.ts` and refactor `apps/operator-app/src/offline/queue.ts`**

Classify `KinetikClientError` with status `400`, `403`, `404`, `422`, or `409` (except `code === 'TRANSITION_IN_PROGRESS' || code === 'REQUEST_IN_PROGRESS' || code === 'SESSION_CONFLICT'`) as `'permanent'`; everything else as `'transient'`. Re-export from `packages/client/src/index.ts`, and refactor `apps/operator-app/src/offline/queue.ts` to delegate to `@maetek/kinetik-client` (passing its Tauri `invoke` bridge with `plugin:kinetik|record_command_attempt`).

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-client test && pnpm --filter @maetek/kinetik-operator-app test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/client apps/operator-app/src/offline/queue.ts
git commit -m "feat(client): export resilient offline command queue with permanent vs transient error classification"
```

---

### Task 3: `useCheckoutSession` Reconnect State Sync & Error Clearing (#34, #35)

**Files:**
- Modify: `packages/react/src/use-checkout-session.ts:100-175`
- Test: `packages/react/tests/hooks.test.tsx`

**Interfaces:**
- Consumes: `client.subscribeSession`, `loadSession`.
- Produces: `useCheckoutSession` automatically reloading full session view (`currentStep`, `availableTransitions`, `pendingPayment`, `session`) whenever a `session.snapshot` differs in `(currentState, revision)` or when `currentStep` is absent, and clearing stream errors when SSE transitions to `'open'` without wiping user-action errors.

- [ ] **Step 1: Write failing tests in `packages/react/tests/hooks.test.tsx`**

Add tests:
- `reloads step, transitions, and pendingPayment when reconnect snapshot has a newer state or revision`.
- `clears stream connection error when SSE transitions back to open`.
- `preserves user action error (e.g. 402 PAYMENT_FAILED) when SSE stream emits open`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-react exec vitest run tests/hooks.test.tsx`
Expected: FAIL on all 3 tests.

- [ ] **Step 3: Implement reconnect reload and scoped error clearing in `packages/react/src/use-checkout-session.ts`**

Track `lastLoadedRef` (`{ state: string; revision: number | undefined } | null`), `currentStepRef`, and `streamErrorRef` (boolean). Set `streamErrorRef.current = true` inside SSE `onError` and `false` inside `dispatchEvent`/`confirmPayment` catches. On `onStateChange('open')`, clear error iff `streamErrorRef.current`. On `session.snapshot`, trigger `void loadSession(controller.signal)` whenever `incoming.currentState !== lastLoadedRef.current?.state || incoming.revision !== lastLoadedRef.current?.revision || !currentStepRef.current`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-react test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/react/src/use-checkout-session.ts packages/react/tests/hooks.test.tsx
git commit -m "fix(react): reload full checkout view on reconnect snapshot drift and clear recovered stream errors"
```

---

### Task 4: Tokens, Dark Theme CSS Variables & `Kinetik.Action` Contrast (#38)

**Files:**
- Modify: `packages/tokens/src/tokens.ts:15-185`
- Modify: `packages/ui/src/target-provider.tsx:1-123`
- Modify: `packages/ui/src/primitives/action.tsx:1-107`
- Test: `packages/tokens/tests/tokens.test.ts`
- Test: `packages/ui/tests/adaptive-primitives.test.tsx`

**Interfaces:**
- Consumes: `KINETIK_DARK_THEME_OVERRIDES`, `KINETIK_TARGET_PRESETS`.
- Produces:
  - `TargetTokenPreset.brandForegroundHex: string` (`#0F172A` for `web` `#00C6FF` and `mobile` `#FF5500`; `#F8FAFC` for `desktop` `#0052FF`).
  - `computeContrastRatio(fgHex: string, bgHex: string): number` exported from `@maetek/kinetik-tokens`.
  - `KinetikTargetProvider` injecting all `--kinetik-color-*` variables for both `theme="light"` and `theme="dark"`, plus `--kinetik-color-brand-foreground`.
  - `KinetikAction` reading `var(--kinetik-color-...)`, accepting `type?: 'button' | 'submit' | 'reset'` (default `'button'`), and optional `onClick`.

- [ ] **Step 1: Write failing tests in `packages/tokens/tests/tokens.test.ts` and `packages/ui/tests/adaptive-primitives.test.tsx`**

Add tests:
- `tokens`: `guarantees WCAG AA >= 4.5:1 contrast ratio between accentHex and brandForegroundHex for web, desktop, and mobile`.
- `ui`: `KinetikTargetProvider injects dark theme CSS variables and brand foreground variable`, `KinetikAction uses CSS custom properties instead of hardcoded hex`, and `KinetikAction accepts type="submit" without onClick`.

- [ ] **Step 2: Run tests to verify failure**

Run: `pnpm --filter @maetek/kinetik-tokens test && pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement tokens contrast metadata, provider CSS vars, and `KinetikAction` updates**

Update `packages/tokens/src/tokens.ts` (adding `brandForegroundHex` + `computeContrastRatio`), `packages/ui/src/target-provider.tsx` (flattening light tokens + dark overrides into CSS custom properties), and `packages/ui/src/primitives/action.tsx` (CSS var references + `type` prop + optional `onClick`).

- [ ] **Step 4: Run tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-tokens test && pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/tokens packages/ui/src/target-provider.tsx packages/ui/src/primitives/action.tsx packages/ui/tests/adaptive-primitives.test.tsx
git commit -m "fix(tokens,ui): ensure WCAG AA contrast on KinetikAction, wire dark theme CSS vars, and support submit type"
```

---

### Task 5: Commerce Components Polish & Optional Base Stylesheet (#37, #39, #40)

**Files:**
- Modify: `packages/core/src/workflow/schema.ts:55-68`
- Modify: `packages/ui/src/dynamic-product-configurator.tsx:1-170`
- Modify: `packages/ui/src/checkout-orchestrator.tsx:1-293`
- Modify: `packages/ui/src/quote-receipt-card.tsx:1-100`
- Create: `packages/ui/src/styles.css`
- Modify: `packages/ui/package.json` (`"sideEffects": ["*.css"]`, `"exports": { "./styles.css": "./dist/styles.css" }`)
- Modify: `packages/ui/tsup.config.ts` (copy `src/styles.css` to `dist/styles.css`)
- Test: `packages/ui/tests/components.test.tsx`

**Interfaces:**
- Consumes: `UiStep`, `PendingPayment`, `EligibilityRejection`.
- Produces:
  - `WorkflowTransition.label?: string`.
  - `DynamicProductConfiguratorProps.customFieldComponents?: Record<string, ComponentType<ProductFieldControlProps>>` (no default `{ lat: 0, lng: 0 }`).
  - `CheckoutStepComponentProps.pendingPayment: PendingPayment | null` and `CheckoutOrchestratorProps.labels`.
  - `QuoteReceiptCardProps.showRejectionCodes?: boolean` (default `false`), `emptyMessage?: string`, `loadingMessage?: string`.
  - `@maetek/kinetik-ui/styles.css` optional base stylesheet using `--kinetik-*` vars.

- [ ] **Step 1: Write failing tests in `packages/ui/tests/components.test.tsx`**

Add tests:
- `DynamicProductConfigurator renders customFieldComponents matched by key, widget, or format and leaves unpicked coordinates undefined`.
- `CheckoutOrchestrator passes pendingPayment to custom steps, disables default payment submit while pendingPayment is active, and humanizes screaming-snake event labels`.
- `QuoteReceiptCard hides internal rejection codes by default while preserving data-kinetik-rejection and custom emptyMessage`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-ui exec vitest run tests/components.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement component improvements and base stylesheet**

Update `WorkflowTransitionSchema` with `label`, `DynamicProductConfigurator` (remove `{ lat: 0, lng: 0 }` default, add `customFieldComponents`), `CheckoutOrchestrator` (pass `pendingPayment`, disable/hide default submit during pending action, humanize button labels via `transition.label ?? humanizeEvent(transition.event)` and `labels` overrides), `QuoteReceiptCard` (`showRejectionCodes = false`, `emptyMessage`, `loadingMessage`), and create `packages/ui/src/styles.css` wired into `tsup.config.ts` and `package.json` (`"sideEffects": ["*.css"]`).

- [ ] **Step 4: Run build and tests to verify pass**

Run: `pnpm --filter @maetek/kinetik-ui... build && pnpm --filter @maetek/kinetik-ui test`
Expected: PASS and `packages/ui/dist/styles.css` exists.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/workflow/schema.ts packages/ui
git commit -m "feat(core,ui): add custom field renderers, pendingPayment step prop, humanized labels, and base stylesheet"
```

---

### Task 6: Mobile Safe-Area, `Kinetik.Sheet` Positioning/ARIA & `Kinetik.DataGrid` Keyboard Navigation (#42, #46, #47)

**Files:**
- Modify: `packages/ui/src/primitives/page.tsx:125-150`
- Modify: `packages/ui/src/primitives/sheet.tsx:45-105`
- Modify: `packages/ui/src/primitives/data-grid.tsx:80-220`
- Test: `packages/ui/tests/adaptive-primitives.test.tsx`

**Interfaces:**
- Consumes: `useKinetikTarget`.
- Produces:
  - `KinetikPage` mobile bottom padding: `max(16px, env(safe-area-inset-bottom, 0px))`.
  - `KinetikSheet`: fixed bottom sheet with safe-area padding on `mobile`, centered modal with `aria-modal="true"` on `web`, non-modal `<aside role="region" aria-label={title}>` without `aria-modal` on `desktop`.
  - `KinetikDataGrid`: `ArrowDown`/`ArrowUp` moving real DOM focus via `rowRefs`, and ignoring Enter/Space/click events originating inside `button, a, input, select, textarea`.

- [ ] **Step 1: Write failing tests in `packages/ui/tests/adaptive-primitives.test.tsx`**

Add tests:
- `KinetikPage mobile uses max(16px, env(safe-area-inset-bottom, 0px))`.
- `KinetikSheet positions fixed at bottom on mobile, sets aria-modal on web, and renders non-modal aside without aria-modal on desktop`.
- `KinetikDataGrid moves DOM focus across rows with ArrowDown/ArrowUp and does not call onRowSelect when pressing Enter/Space on an inner button`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `page.tsx`, `sheet.tsx`, and `data-grid.tsx` fixes**

- `page.tsx`: replace `env(safe-area-inset-bottom, 16px)` with `max(16px, env(safe-area-inset-bottom, 0px))`.
- `sheet.tsx`: render `<aside role="region" aria-label={title}>` (no `aria-modal`) on `desktop`; render fixed bottom drawer with `position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 50, paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))'` on `mobile`; keep centered modal with `aria-modal="true"` on `web`.
- `data-grid.tsx`: maintain `rowRefs = useRef<Array<HTMLTableRowElement | null>>([])`; in `handleTableRowKeyDown`, compute `nextIndex`, call `setFocusedIndex(nextIndex)`, and call `rowRefs.current[nextIndex]?.focus()`; early-return on `Enter`/`Space` (and row `onClick`) if `event.target !== event.currentTarget && event.target instanceof Element && event.target.closest('button, a, input, select, textarea') !== null`.

- [ ] **Step 4: Run full workspace verification for Sub-Plan 5**

Run: `pnpm build && pnpm typecheck && pnpm lint && pnpm test && cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml && cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/ui/src/primitives packages/ui/tests/adaptive-primitives.test.tsx
git commit -m "fix(ui): repair mobile safe-area/sheet positioning, desktop sheet ARIA, and DataGrid keyboard navigation"
```
