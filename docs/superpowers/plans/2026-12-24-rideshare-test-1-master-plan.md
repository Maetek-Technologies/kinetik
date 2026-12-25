# MetroRide Build Test Remediation — Master Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement these plans sequentially, sub-plan by sub-plan, task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec:** `docs/superpowers/specs/2026-12-24-rideshare-test-1-remediation-design.md`
**Source Evidence:** `docs/rideshare-test-1/{PLAN.md,FINDINGS.md,KINETIK_REPORT.md}`
**Baseline Commit:** `eacfc41`

## Sub-Plans Overview

Implementation is divided into **6 sequential sub-plans**. Each sub-plan ends with a compiling, linted, typechecked, tested, and committable repository state.

| # | Sub-Plan | Scope | Findings | Primary Packages |
| --- | --- | --- | --- | --- |
| 1 | [subplan-1-core-trust-auth](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-1-core-trust-auth.md) | Dependency upgrades, context hygiene, `ASSIGN_OPERATOR`, back-office trust boundaries, `valueFromFact` guards, role-aware transition errors, OIDC `exp`, sanitized 500s, anonymous price estimates | #8, #11, #20, #22, #23, #25, #32, #36, #48 (9) | `core`, `adapter-memory`, `adapter-postgres`, `server`, `client`, `react`, `ui`, `cli` |
| 2 | [subplan-2-payments-shortfall-refunds](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-2-payments-shortfall-refunds.md) | Safe default hold options, `ensureCustomer`, metric preservation & `skipEligibility`, missing `CUSTOM` handler hard failures, multi-intent payment ledger, `COLLECT_PAYMENT_SHORTFALL`, multi-charge `REFUND_PAYMENT`, terminal-to-terminal transitions, demo rider fix, concurrent webhook 200 | #2, #3, #10, #15, #16, #18, #21, #27, #28, #30, #31 (11) | `core`, `payment-stripe`, `adapter-memory`, `server`, `client`, `examples/rideshare-reference` |
| 3 | [subplan-3-timeouts-streams-sse](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-3-timeouts-streams-sse.md) | Post-commit event buffering, declarative state timeouts & unified sweeper, tenant-wide event bus/stream, SSE keep-alives & client idle watchdog, persisted `latestTelemetry`, `GET /v1/quotes/:quoteId` & `quoteSummary` | #4, #5, #6, #7, #26, #29, #33 (7) | `core`, `adapter-memory`, `adapter-postgres`, `eventbus-redis`, `server`, `client`, `react` |
| 4 | [subplan-4-storage-concurrency-pagination](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-4-storage-concurrency-pagination.md) | Optimistic concurrency (`expectedVersion` / `If-Match`) on rulesets, workflows & products, version history endpoints, keyset cursor pagination for sessions and customers, customer substring search | #9, #43, #44, #45 (4) | `core`, `adapter-memory`, `adapter-postgres`, `server`, `client` |
| 5 | [subplan-5-tauri-offline-react-ui](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-5-tauri-offline-react-ui.md) | Tauri v2 plugin `build.rs`/permissions/`record_command_attempt`, reusable smart offline sync in `client`, `useCheckoutSession` reconnect & error clearing, WCAG AA contrast & dark-theme CSS vars, custom fields/labels/stylesheet, `pendingPayment` prop, mobile safe-area/sheet, desktop non-modal ARIA, `DataGrid` keyboard navigation | #14, #34, #35, #37, #38, #39, #40, #41, #42, #46, #47 (11) | `crates/tauri-plugin-kinetik`, `apps/operator-app`, `client`, `react`, `tokens`, `core`, `ui` |
| 6 | [subplan-6-cli-mcp-reference-docs](file:///Users/tony/Projects/kinetik/docs/superpowers/plans/2026-12-24-subplan-6-cli-mcp-reference-docs.md) | CLI `--config` relative dir resolution & empty-dir warnings, custom effect static reporting, MCP file-path inputs/compact traces/4 read-only live tools, CLI README & skill sync, Developer's Guide fixes & CI snippet typecheck, reference app alignment & Changesets | #1, #12, #13, #17, #19, #24 (6) | `cli`, `docs/`, `apps/web`, `examples/rideshare-reference`, `apps/*`, `.changeset/` |

**Total Findings Covered:** 9 + 11 + 7 + 4 + 11 + 6 = **48 / 48**

---

## Complete 48-Finding Traceability Matrix

| # | Severity | Sub-Plan | Task | Primary Files | Verification Command |
| --- | --- | --- | --- | --- | --- |
| 1 | medium | 6 | Task 2 | `packages/cli/src/mcp.ts`, `packages/cli/src/runner.ts`, `packages/cli/package.json` | `pnpm --filter @maetek/kinetik-cli test` |
| 2 | high | 2 | Task 3 | `packages/server/src/services/effect-executor.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/recalculation-and-custom-effects.test.ts` |
| 3 | medium | 2 | Task 1 | `packages/core/src/workflow/schema.ts`, `packages/core/src/workflow/engine.ts` | `pnpm --filter @maetek/kinetik-core exec vitest run tests/workflow.test.ts` |
| 4 | medium | 3 | Task 2 | `packages/core/src/workflow/{schema,engine}.ts`, `packages/adapter-postgres/src/{schema,migrations,storage}.ts`, `packages/server/src/services/sweeper.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/timeouts-and-sweeper.test.ts` |
| 5 | medium | 3 | Task 3 | `packages/core/src/adapters/contracts.ts`, `packages/adapter-memory/src/event-bus.ts`, `packages/eventbus-redis/src/adapter.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/tenant-stream.test.ts` |
| 6 | medium | 3 | Task 4 | `packages/server/src/types.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/tenant-stream.test.ts` |
| 7 | low | 3 | Task 5 | `packages/core/src/workflow/schema.ts`, `packages/server/src/kinetik.ts`, `packages/react/src/use-checkout-session.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts` |
| 8 | high | 1 | Task 3 | `packages/core/src/workflow/schema.ts`, `packages/server/src/{types,kinetik}.ts`, `packages/server/src/services/effect-executor.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/operator-trust.test.ts` |
| 9 | medium | 4 | Task 3 | `packages/core/src/primitives/cursor.ts`, `packages/adapter-{memory,postgres}/src/storage.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/list-sessions.test.ts` |
| 10 | medium | 2 | Tasks 1, 2, 5 | `packages/core/src/adapters/contracts.ts`, `packages/payment-stripe/src/adapter.ts`, `packages/adapter-memory/src/payment.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-payment-stripe test && pnpm --filter @maetek/kinetik-server exec vitest run tests/payment-safety.test.ts` |
| 11 | high | 1 | Task 5 | `packages/server/src/auth/oidc-jwks.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/customers-auth.test.ts` |
| 12 | low | 6 | Task 3 | `docs/DEVELOPERS_GUIDE.md`, `apps/web/src/data/docs.ts`, `packages/cli/tests/docs-snippets.test.ts` | `pnpm --filter @maetek/kinetik-cli exec vitest run tests/docs-snippets.test.ts` |
| 13 | low | 6 | Task 3 | `packages/cli/README.md`, `packages/cli/skill/SKILL.md` | `pnpm --filter @maetek/kinetik-cli test` |
| 14 | high | 5 | Task 1 | `crates/tauri-plugin-kinetik/{Cargo.toml,build.rs,permissions/default.toml,src/lib.rs}`, `apps/operator-app/src-tauri/capabilities/default.json` | `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml && cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml` |
| 15 | medium | 2 | Task 5 | `examples/rideshare-reference/src/metroride-config.ts` | `pnpm --filter @maetek/kinetik-example-rideshare test` |
| 16 | high | 2 | Task 2 | `packages/payment-stripe/src/{types,adapter}.ts`, `packages/server/src/errors.ts` | `pnpm --filter @maetek/kinetik-payment-stripe test` |
| 17 | medium | 6 | Task 1 | `packages/cli/src/commands/validate.ts`, `packages/cli/src/runner.ts` | `pnpm --filter @maetek/kinetik-cli exec vitest run tests/validate-and-simulate.test.ts` |
| 18 | high | 2 | Task 3 | `packages/server/src/services/effect-executor.ts`, `packages/server/src/errors.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/recalculation-and-custom-effects.test.ts` |
| 19 | low | 6 | Task 1 | `packages/cli/src/commands/{validate,simulate}.ts` | `pnpm --filter @maetek/kinetik-cli exec vitest run tests/validate-and-simulate.test.ts` |
| 20 | high | 1 | Tasks 2, 3 | `packages/core/src/workflow/{schema,engine}.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-core exec vitest run tests/workflow.test.ts && pnpm --filter @maetek/kinetik-server exec vitest run tests/operator-trust.test.ts` |
| 21 | medium | 2 | Tasks 1, 3 | `packages/core/src/pricing/engine.ts`, `packages/server/src/services/effect-executor.ts` | `pnpm --filter @maetek/kinetik-core exec vitest run tests/pricing.test.ts && pnpm --filter @maetek/kinetik-server exec vitest run tests/recalculation-and-custom-effects.test.ts` |
| 22 | medium | 1 | Task 2 | `packages/core/src/pricing/{schema,engine}.ts`, `packages/core/src/workflow/engine.ts` | `pnpm --filter @maetek/kinetik-core exec vitest run tests/pricing.test.ts tests/workflow.test.ts` |
| 23 | low | 1 | Task 2 | `packages/core/src/workflow/engine.ts` | `pnpm --filter @maetek/kinetik-core exec vitest run tests/workflow.test.ts` |
| 24 | low | 6 | Task 2 | `packages/cli/src/mcp.ts` | `pnpm --filter @maetek/kinetik-cli exec vitest run tests/mcp.test.ts` |
| 25 | high | 1 | Task 3 | `packages/server/src/services/{quote-context,effect-executor}.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/operator-trust.test.ts` |
| 26 | medium | 3 | Task 1 | `packages/server/src/services/{effect-executor,transition-runner}.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/post-commit-events.test.ts` |
| 27 | medium | 2 | Tasks 1, 4 | `packages/core/src/workflow/schema.ts`, `packages/server/src/services/{transition-runner,effect-executor}.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/shortfall-and-multi-refund.test.ts` |
| 28 | medium | 2 | Task 4 | `packages/server/src/services/effect-executor.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/shortfall-and-multi-refund.test.ts` |
| 29 | medium | 3 | Task 5 | `packages/server/src/kinetik.ts`, `packages/client/src/{types,client}.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/telemetry-and-quotes.test.ts` |
| 30 | low | 2 | Task 2 | `packages/adapter-memory/src/payment.ts` | `pnpm --filter @maetek/kinetik-adapter-memory test` |
| 31 | low | 2 | Task 5 | `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/payment-safety.test.ts` |
| 32 | medium | 1 | Task 4 | `packages/server/src/{errors,types,kinetik}.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/error-sanitization.test.ts` |
| 33 | high | 3 | Task 4 | `packages/client/src/{types,sse}.ts` | `pnpm --filter @maetek/kinetik-client exec vitest run tests/sse.test.ts` |
| 34 | high | 5 | Task 3 | `packages/react/src/use-checkout-session.ts` | `pnpm --filter @maetek/kinetik-react exec vitest run tests/hooks.test.tsx` |
| 35 | medium | 5 | Task 3 | `packages/react/src/use-checkout-session.ts` | `pnpm --filter @maetek/kinetik-react exec vitest run tests/hooks.test.tsx` |
| 36 | medium | 1 | Task 6 | `packages/server/src/{types,kinetik}.ts`, `packages/client/src/{types,client}.ts`, `packages/react/src/use-quote.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/public-estimate.test.ts && pnpm --filter @maetek/kinetik-react test` |
| 37 | medium | 5 | Task 5 | `packages/ui/src/dynamic-product-configurator.tsx` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/components.test.tsx` |
| 38 | medium | 5 | Task 4 | `packages/tokens/src/tokens.ts`, `packages/ui/src/target-provider.tsx`, `packages/ui/src/primitives/action.tsx` | `pnpm --filter @maetek/kinetik-tokens test && pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx` |
| 39 | low | 5 | Task 5 | `packages/core/src/workflow/schema.ts`, `packages/ui/src/{checkout-orchestrator,quote-receipt-card}.tsx`, `packages/ui/src/styles.css` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/components.test.tsx` |
| 40 | low | 5 | Task 5 | `packages/ui/src/checkout-orchestrator.tsx` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/components.test.tsx` |
| 41 | medium | 5 | Tasks 1, 2 | `crates/tauri-plugin-kinetik/src/{queue,lib}.rs`, `packages/client/src/offline.ts`, `apps/operator-app/src/offline/queue.ts` | `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml && pnpm --filter @maetek/kinetik-client exec vitest run tests/offline.test.ts` |
| 42 | low | 5 | Task 6 | `packages/ui/src/primitives/{page,sheet}.tsx` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx` |
| 43 | high | 4 | Task 1 | `packages/core/src/products/schema.ts`, `packages/core/src/primitives/versioning.ts`, `packages/adapter-{memory,postgres}/src/storage.ts`, `packages/server/src/kinetik.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/admin-concurrency.test.ts` |
| 44 | medium | 4 | Task 2 | `packages/core/src/adapters/contracts.ts`, `packages/adapter-{memory,postgres}/src/storage.ts`, `packages/server/src/kinetik.ts`, `packages/client/src/client.ts` | `pnpm --filter @maetek/kinetik-server exec vitest run tests/admin-concurrency.test.ts` |
| 45 | medium | 4 | Task 4 | `packages/core/src/adapters/contracts.ts`, `packages/adapter-{memory,postgres}/src/{schema,migrations,storage}.ts`, `packages/server/src/kinetik.ts`, `packages/client/src/client.ts` | `pnpm --filter @maetek/kinetik-adapter-postgres test && pnpm --filter @maetek/kinetik-server exec vitest run tests/customers-auth.test.ts` |
| 46 | low | 5 | Task 6 | `packages/ui/src/primitives/sheet.tsx` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx` |
| 47 | medium | 5 | Task 6 | `packages/ui/src/primitives/data-grid.tsx` | `pnpm --filter @maetek/kinetik-ui exec vitest run tests/adaptive-primitives.test.tsx` |
| 48 | medium | 1 | Task 1 | `packages/{adapter-postgres,core,ui,cli}/package.json`, `examples/rideshare-reference/package.json`, `pnpm-lock.yaml` | `pnpm audit --audit-level=high` |

---

## Final Execution & Release Gate Checklist

- [ ] `pnpm build` passes cleanly across all workspace packages and apps.
- [ ] `pnpm typecheck` passes (source and test tsconfigs).
- [ ] `pnpm lint` passes (Biome lint, formatting, and import order).
- [ ] `pnpm test` passes across all workspace packages (including `docs-snippets.test.ts` and Postgres PGlite parity checks).
- [ ] `cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml` passes.
- [ ] `cargo check --manifest-path apps/operator-app/src-tauri/Cargo.toml` passes.
- [ ] `pnpm audit --audit-level=high` reports zero high/critical advisories for `drizzle-orm` and `zod`.
- [ ] `pnpm --filter @maetek/kinetik-example-rideshare demo` runs end-to-end cleanly.
- [ ] Changesets added for every modified published `@maetek/kinetik-*` package.
- [ ] Re-run external MetroRide test suite (`docs/rideshare-test-1/PLAN.md` §15 and `KINETIK_REPORT.md` §6) against the updated packages and confirm all findings are resolved.
