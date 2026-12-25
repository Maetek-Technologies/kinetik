# Sub-Plan 6: CLI, Live-System MCP Tools, Reference App & Docs Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix CLI `--config` relative directory resolution and empty-folder warnings, statically surface required/missing `CUSTOM` effects in validation and simulation, add file-path inputs, compact trace defaults, and 4 read-only live-system tools to `kinetik mcp`, update CLI README & bundled skill, fix and CI-typecheck all Developer's Guide recipes, align `examples/rideshare-reference` and reference apps, and add Changesets (Findings #1, #12, #13, #17, #19, #24).

**Architecture:** Enhance `packages/cli/src/commands/{validate,simulate}.ts` and `packages/cli/src/mcp.ts` (keeping CLI completely React-free at runtime; reading `KINETIK_API_URL`/`KINETIK_API_TOKEN` only in CLI entrypoint `runner.ts`, passing config into `handleMcpRequest`/`startMcpStdioServer`), update docs + `apps/web/scripts/generate-docs.mjs` output, add an automated TypeScript snippet verifier for `docs/DEVELOPERS_GUIDE.md`, and update `examples/rideshare-reference` to showcase the hardened workflow (`ASSIGN_OPERATOR`, `timeout`, `COLLECT_PAYMENT_SHORTFALL`, terminal-to-terminal `REFUND`).

**Tech Stack:** TypeScript, Node 22, Zod, `@maetek/kinetik-client`, Vitest, Changesets.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`

## Global Constraints

- Dependency flow (`CLAUDE.md`): `core` → (`adapter-memory`, `adapter-postgres`, `payment-stripe`, `eventbus-redis`) → `server` → `client` → `react` → `ui` (styled by `tokens`), plus `cli` (must never import React at runtime) and `crates/tauri-plugin-kinetik`.
- No `process.env` in library packages: only `examples/rideshare-reference` and CLI entrypoints may read environment variables.
- Docs portal content in `apps/web/src/data/docs.ts` must stay in sync with `docs/DEVELOPERS_GUIDE.md` (run `apps/web/scripts/generate-docs.mjs`).
- Toolchain & verification: Node 22+ compatible, Biome formatting/linting (`pnpm lint`), full TypeScript source + test typecheck (`pnpm typecheck`), Vitest suite (`pnpm test`), Rust tests (`cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml`), and Changesets for published `@maetek/kinetik-*` packages.

## Review Focus

- `kinetik validate --config ../other-dir/kinetik.config.json` invoked from an unrelated `cwd`: MUST resolve `domain.*Dir` relative to `path.dirname(configPath)` and emit warnings if a configured folder is missing or has zero `.json` files (`Task 1`).
- Workflow with `{ type: 'CUSTOM', params: {} }` (missing `name`) or misspelled handler name checked against `registeredCustomEffects`: validation MUST fail with `MISSING_CUSTOM_EFFECT_NAME` / `UNKNOWN_CUSTOM_EFFECT` (`Task 1`).
- Live MCP tool (`kinetik_live_get_session`) invoked when `KINETIK_API_URL` / `--api-url` is not configured: MUST return `isError: true` with a clear configuration message rather than crashing the stdio MCP server (`Task 2`).
- `kinetik_live_reconcile_preview` invoked via MCP: MUST ALWAYS force `dryRun: true` regardless of caller arguments (strictly read-only, never mutates live state) (`Task 2`).
- Any future breaking signature change to `KinetikClient` or `useQuote`: the automated `docs/DEVELOPERS_GUIDE.md` TypeScript snippet test MUST fail `pnpm test` (`Task 3`).

---

### Task 1: `kinetik validate --config` Path Resolution, Warnings & Custom Effect Reporting (#17, #19)

**Files:**
- Modify: `packages/cli/src/commands/validate.ts:1-234`
- Modify: `packages/cli/src/commands/simulate.ts:1-140`
- Modify: `packages/cli/src/runner.ts`
- Test: `packages/cli/tests/validate-and-simulate.test.ts`

**Interfaces:**
- Consumes: `loadKinetikConfig`, `CheckoutWorkflow`, `validateWorkflowGraph`.
- Produces:
  - `ValidateCommandResult.warnings: StructuredIssue[]` and `ValidateCommandOptions.strict?: boolean` / `registeredCustomEffects?: string[]`.
  - `DocumentValidationResult.requiredCustomEffects?: string[]` (sorted unique list of `CUSTOM` effect `params.name` values).
  - `WorkflowSimulationSummary.requiredCustomEffects: string[]`.
  - Validation errors `MISSING_CUSTOM_EFFECT_NAME` and (when `registeredCustomEffects` is passed) `UNKNOWN_CUSTOM_EFFECT`.

- [ ] **Step 1: Write failing tests in `packages/cli/tests/validate-and-simulate.test.ts`**

Add tests:
- `resolves domain directories relative to configPath directory even when invoked from another cwd`.
- `emits warnings for missing or empty configured domain directories and fails under strict: true`.
- `lists requiredCustomEffects on workflow validation and simulation, rejects missing params.name with MISSING_CUSTOM_EFFECT_NAME, and flags unknown handlers against registeredCustomEffects`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-cli exec vitest run tests/validate-and-simulate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement config-relative resolution, warnings, and custom effect extraction**

- In `validate.ts`: compute `baseDir = existsSync(configPath) ? path.dirname(configPath) : cwd` and resolve every `domainDirs.*` relative to `baseDir`; push `DOMAIN_DIR_MISSING` / `DOMAIN_DIR_EMPTY` warnings when a directory is absent or has 0 JSON files; fail (`ok: false`) if `options.strict && warnings.length > 0`.
- Extract `collectCustomEffectNames(workflow)` checking `onEnterEffects`, `onExitEffects`, and `transition.effects` for `type === 'CUSTOM'`, emitting `MISSING_CUSTOM_EFFECT_NAME` for blank/missing `params.name` and `UNKNOWN_CUSTOM_EFFECT` if `registeredCustomEffects` is provided and excludes the name. Return `requiredCustomEffects` from both `validateDomainDocument('workflow', ...)` and `runSimulateInProcess`.
- Wire `--strict` flag in `packages/cli/src/runner.ts`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-cli test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cli/src/commands/validate.ts packages/cli/src/commands/simulate.ts packages/cli/src/runner.ts packages/cli/tests/validate-and-simulate.test.ts
git commit -m "fix(cli): resolve validate dirs from configPath, warn on empty dirs, and report required CUSTOM effects"
```

---

### Task 2: MCP File-Path Inputs, Compact Traces & 4 Read-Only Live-System Tools (#1, #24)

**Files:**
- Modify: `packages/cli/package.json` (add `@maetek/kinetik-client: workspace:*` if absent)
- Modify: `packages/cli/src/mcp.ts:1-638`
- Modify: `packages/cli/src/runner.ts` (read `--api-url`/`--token` or `KINETIK_API_URL`/`KINETIK_API_TOKEN` in CLI entrypoint only)
- Test: `packages/cli/tests/mcp.test.ts`

**Interfaces:**
- Consumes: `createKinetikClient` from `@maetek/kinetik-client`, `validateDomainDocument`, `runSimulateInProcess`, `runInvariantsInProcess`, `runReplayInProcess`.
- Produces:
  - `McpRuntimeConfig = { apiUrl?: string; token?: string; fetchImpl?: FetchLike }`.
  - `*Path` file alternatives on design-time MCP tools (`documentPath`, `screenPath`, `productPath`, `ruleSetPath`, `workflowPath`, `scenariosPath`, `sessionPath`, `quotePath`, `pinnedRuleSetPath`, `candidateRuleSetPath`).
  - `includeTraces?: boolean` (default `false`) on `kinetik_check_rule_invariants` and `kinetik_simulate_workflow`.
  - 4 read-only live tools: `kinetik_live_list_sessions`, `kinetik_live_get_session`, `kinetik_live_get_session_audit`, `kinetik_live_reconcile_preview` (hardcoded `dryRun: true`).

- [ ] **Step 1: Write failing tests in `packages/cli/tests/mcp.test.ts`**

Add tests:
- `accepts *Path file inputs for validate and simulate MCP tools`.
- `omits full traces by default on kinetik_check_rule_invariants and includes them when includeTraces: true or scenario fails`.
- `lists all 13 MCP tools (9 design-time + 4 read-only live tools)`.
- `returns clear isError configuration message when live MCP tool is called without apiUrl`.
- `executes all 4 read-only live tools via mock fetchImpl and forces dryRun: true on kinetik_live_reconcile_preview`.

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-cli exec vitest run tests/mcp.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `*Path` loading, compact trace defaults, and live MCP tools**

- Add a helper `loadJsonOrPath(value, filePath, label)` in `packages/cli/src/mcp.ts`.
- Default `includeTraces = false`: strip `trace` arrays from passing `invariants.scenarios` and workflow quote output unless `includeTraces: true` (always retain `trace` on failed scenarios for debugging).
- Make `handleMcpRequest(raw, runtimeConfig?)` support async dispatch (`handleMcpRequestAsync` or `Promise<JsonRpcResponse | null>` awaited in `startMcpStdioServer`), backing the 4 `kinetik_live_*` tools with `createKinetikClient({ baseUrl, getToken, fetch })` and forcing `dryRun: true` inside `kinetik_live_reconcile_preview`.
- Parse `--api-url` / `--token` (falling back to `KINETIK_API_URL` / `KINETIK_API_TOKEN`) inside `packages/cli/src/runner.ts` only.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-cli test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/cli
git commit -m "feat(cli): add MCP file-path inputs, compact trace defaults, and 4 read-only live inspection tools"
```

---

### Task 3: CLI README, Bundled Skill, Developer's Guide Recipes & Doc-Snippet CI Gate (#12, #13)

**Files:**
- Modify: `packages/cli/README.md`
- Modify: `packages/cli/skill/SKILL.md`
- Modify: `docs/DEVELOPERS_GUIDE.md:1010-1040, 1135-1150` (plus endpoint table for new routes)
- Modify: `apps/web/src/data/docs.ts` & `apps/web/public/llms.txt` (via `node apps/web/scripts/generate-docs.mjs`)
- Create: `packages/cli/tests/docs-snippets.test.ts`

**Interfaces:**
- Consumes: `docs/DEVELOPERS_GUIDE.md`, workspace `@maetek/kinetik-*` exported types.
- Produces: accurate 13-tool MCP documentation, typechecked Developer's Guide recipes, synced web docs portal, and permanent Vitest CI snippet check.

- [ ] **Step 1: Write failing snippet typecheck test `packages/cli/tests/docs-snippets.test.ts`**

Extract fenced `ts` and `tsx` code blocks from `docs/DEVELOPERS_GUIDE.md`, write them into a temp directory referencing workspace `src/`/`dist/` types, and run TypeScript compiler checking (`tsc --noEmit`). Assert zero type errors — catching `client.abandonPendingPayment`, wrong `dispatchEvent(sessionId, 'AUTHORIZE_PAYMENT', ...)` arity (line 1020), and wrong `useQuote({ productSlug: 'day-pass', quantity: 1 })` call (line 1141).

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @maetek/kinetik-cli exec vitest run tests/docs-snippets.test.ts`
Expected: FAIL reporting the broken snippets in `docs/DEVELOPERS_GUIDE.md`.

- [ ] **Step 3: Fix docs recipes, update CLI README & skill, and regenerate web docs**

- Fix `docs/DEVELOPERS_GUIDE.md`:
  - Replace the 3-D Secure recipe around lines 1012–1035 with valid `client.dispatchEvent(sessionId, { event: 'AUTHORIZE_PAYMENT', payload: { paymentMethodId } })`, `client.confirmPayment(sessionId)`, and the real abandonment flow (matching `client` API).
  - Fix line 1141 `useQuote('day-pass', {}, { quantity: 1 })`.
  - Document the new routes (`POST /v1/quotes/estimate`, `GET /v1/quotes/:quoteId`, `POST /v1/admin/sweep`, `GET /v1/admin/events/stream`, `GET /v1/admin/{rulesets,workflows}/:id/versions`, `POST /v1/customers/me/payment-customer`, `If-Match`/cursor query parameters).
- Update `packages/cli/README.md` and `packages/cli/skill/SKILL.md` to list all **13 MCP tools** (9 design-time + 4 read-only live tools) with `--api-url`/`--token` usage.
- Run `node apps/web/scripts/generate-docs.mjs` to sync `apps/web/src/data/docs.ts` and `apps/web/public/llms.txt`.

- [ ] **Step 4: Run test to verify pass**

Run: `pnpm --filter @maetek/kinetik-cli exec vitest run tests/docs-snippets.test.ts`
Expected: PASS (0 type errors across all extracted snippets).

- [ ] **Step 5: Commit**

```bash
git add packages/cli/README.md packages/cli/skill/SKILL.md packages/cli/tests/docs-snippets.test.ts docs/DEVELOPERS_GUIDE.md apps/web/src/data/docs.ts apps/web/public/llms.txt
git commit -m "docs: fix Developer's Guide recipes, document all 13 MCP tools, and typecheck guide snippets in CI"
```

---

### Task 4: Reference App Alignment & Changesets

**Files:**
- Modify: `examples/rideshare-reference/src/metroride-config.ts` & `src/app.ts`
- Modify: `examples/rideshare-reference/tests/*.test.ts`
- Modify: `apps/{customer-app,operator-app,studio-app,web}` (only where needed for updated defaults/signatures)
- Create: `.changeset/rideshare-test-1-remediation.md`

**Interfaces:**
- Consumes: all APIs from Sub-Plans 1–6.
- Produces: green monorepo + MetroRide reference example + Changeset covering every modified published `@maetek/kinetik-*` package.

- [ ] **Step 1: Update `examples/rideshare-reference` and affected apps**

Update `metrorideWorkflow` in `examples/rideshare-reference/src/metroride-config.ts` to showcase `ASSIGN_OPERATOR` (self-claim), `timeout` on `PreAuthHold`, `valueFromFact` assigned-driver guard on `TRIP_STARTED`/`TRIP_COMPLETED`, `COLLECT_PAYMENT_SHORTFALL`, and terminal-to-terminal `REFUND` where applicable. Verify `apps/customer-app`, `apps/operator-app`, `apps/studio-app`, and `apps/web` build and pass tests cleanly against updated defaults.

- [ ] **Step 2: Add Changeset entry**

Create `.changeset/rideshare-test-1-remediation.md` listing minor/major version bumps (noting breaking default changes for #8, #11, #16, #20, #25, #30, #43) for every modified published `@maetek/kinetik-*` package.

- [ ] **Step 3: Run full end-to-end verification suite**

Run:
```bash
pnpm build && pnpm typecheck && pnpm lint && pnpm test && cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml && cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml && pnpm --filter @maetek/kinetik-example-rideshare demo && pnpm audit --audit-level=high
```
Expected: Every command exits 0.

- [ ] **Step 4: Commit**

```bash
git add examples/rideshare-reference apps .changeset
git commit -m "chore: align reference apps with hardened defaults and add changeset"
```
