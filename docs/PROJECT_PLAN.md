# Kinetix Project Plan & Progress Tracker

This document tracks implementation progress across the **Kinetix (`@kinetix/*`)** monorepo — covering both the backend NPM framework and the Tauri v2 client ecosystem.

## Source-of-Truth Architecture Docs

- [kinetix_backend_npm_framework_context.md](./kinetix_backend_npm_framework_context.md) — Monorepo, `@kinetix/core`, adapter contracts, `@kinetix/server`, and npm publishing standards.
- [kinetix_tauri_v2_client_ui_sdk_context.md](./kinetix_tauri_v2_client_ui_sdk_context.md) — `@kinetix/react`, `@kinetix/ui`, Tauri v2 native capabilities, offline queue, and reference apps.

## Status Legend

- `[x]` Completed & verified
- `[-]` In progress
- `[ ]` Planned

---

## Backend & NPM Framework Track

### [x] Milestone 1: Monorepo Scaffold & `@kinetix/core` Foundation
- [x] Initialize `pnpm` workspaces, Turborepo v2 (`turbo.json`), strict `tsconfig.base.json`, Biome (`biome.json`), and `@changesets/cli` (public scoped `@kinetix/*`).
- [x] Scaffold `packages/core` (`@kinetix/core`) with dual ESM + CJS `tsup` builds, `.d.ts`/`.d.cts` declarations, `sideEffects: false`, `types: []`, and `zod` as the sole runtime dependency.
- [x] Implement money rounding primitives (`half_even`, `half_up`, `floor`, `ceil`), geospatial helpers (haversine, ray-casting polygon, radius), and recursive JSON Schema validator.
- [x] Implement `Product` schemas & validators (`physical`, `on_demand_service`, `time_slot_resource`, `digital`) plus runtime input validation.
- [x] Implement deterministic 4-phase pricing & rules engine (`eligibility` → `base_rate` → `modifiers` → `fees_and_taxes`) with itemized quote traces and prototype-pollution guards.
- [x] Implement declarative checkout workflow state machine with 8-rule structural graph validation, actor authorization, guards, payload schemas, idempotency replay, and ordered effect emission.
- [x] Build MetroRide tenant fixture (Standard/XL tiers, geofence, 1.35x peak surge, 5-stage flow) + linear retail & time-slot fixtures and unit tests (28/28 passing).

### [x] Milestone 2: Adapter Contracts, `@kinetix/adapter-memory`, and `@kinetix/server`
- [x] Define pure adapter contracts in `@kinetix/core` (`StorageAdapter`, `PaymentAdapter`, `EventBusAdapter`, `StoredQuote`, `IdempotencyRecord`, `PaymentIntentRecord`, `KinetixStreamEvent`).
- [x] Build `@kinetix/adapter-memory` with tenant-isolated deep-cloned storage, simulated payment holds/captures/releases/refunds (with idempotency & failure hooks), and isolated per-session pub/sub event bus (5/5 tests passing).
- [x] Build `@kinetix/server` on Hono (Web-Standard `Request`/`Response`/`ReadableStream`, `types: []`) with auth & `X-Kinetix-Tenant` middleware, admin config routes, catalog lookup, quote evaluation, session lifecycle, `Idempotency-Key` replay, live telemetry ingest, SSE streaming, and sequential side-effect execution.
- [x] Verify end-to-end MetroRide 5-stage lifecycle, cancellation hold release, expired quote rejection, live SSE event frames, and linear retail immediate capture (3/3 E2E tests passing).

### [x] Milestone 3: `@kinetix/client` SDK & `examples/rideshare-reference`
- [x] Scaffold `packages/client` (`@kinetix/client`) with dual ESM/CJS builds, `types: []`, `lib: ["ES2022", "DOM"]`, and zero Node-only runtime dependencies (Tauri v2 WebView ready).
- [x] Implement `KinetixClientError`, typed `/v1/*` request/response contracts, and `KinetixClient` (`health`, `admin.*`, `getProduct`, `createQuote`, `createSession`, `getSession`, `dispatchEvent`, `publishTelemetry`, `subscribeSession`) with automatic UUID `Idempotency-Key` generation.
- [x] Implement Web-Standard `fetch` SSE parser and auto-reconnecting subscription helper with exponential backoff and `Last-Event-ID` propagation.
- [x] Add `@kinetix/client` unit & integration tests covering full HTTP lifecycle against `@kinetix/server`, idempotency replay, and simulated SSE stream drop/reconnect (4/4 tests passing).
- [x] Scaffold `examples/rideshare-reference` (`@kinetix/example-rideshare`) with MetroRide Standard & XL configs, `createMetroRideApp()`, runnable Node server (`@hono/node-server`), and runnable two-sided `demo` script (`riderClient` + `driverClient`).
- [x] Add integration test verifying both Standard & XL two-sided flows in `examples/rideshare-reference` (1/1 test passing; demo ran end-to-end capturing `$47.78` with 10 SSE events).

### [ ] Milestone 4: Production Adapters
- [ ] Scaffold `packages/adapter-postgres` (`@kinetix/adapter-postgres`) with Drizzle ORM + PostgreSQL schema migrations, tenant row scoping, PostGIS geofence query helpers, and idempotency table constraints.
- [ ] Scaffold `packages/payment-stripe` (`@kinetix/payment-stripe`) implementing `PaymentAdapter` over Stripe PaymentIntents (manual-capture pre-auth holds, adjusted final capture, cancellation release, partial/full refunds, webhook signature verification helper).
- [ ] Add contract test suite reusable across `adapter-memory` and `adapter-postgres`.

---

## Client SDK & Tauri v2 Ecosystem Track

### [ ] Client Milestone 1: `@kinetix/react` & `@kinetix/ui`
- [ ] Scaffold `packages/react` and `packages/ui` with `tsup`, dual ESM/CJS exports, `peerDependencies` (`react`, `react-dom`), and Vitest + React Testing Library.
- [ ] Implement `<KinetixProvider />`, `useProduct`, `useQuote` (debounced live breakdowns), and `useCheckoutSession` (SSE auto-reconnect + idempotency key dispatch).
- [ ] Implement `<DynamicProductConfigurator />`, `<QuoteReceiptCard />`, and `<CheckoutOrchestrator />` with custom step overrides.

### [ ] Client Milestone 2: Tauri v2 Customer App (`apps/customer-app`)
- [ ] Initialize Tauri v2 app targeting macOS/Windows/Linux/iOS/Android.
- [ ] Scope `src-tauri/capabilities/` cleanly (`default.json`, `mobile.json`, `desktop.json`) and wrap plugins behind `PlatformBridge`.
- [ ] Build responsive Ride-Share + Retail storefront (mobile bottom-sheet + desktop split-pane) wired to `examples/rideshare-reference`.

### [ ] Client Milestone 3: Tauri v2 Operator App (`apps/operator-app`) & Offline Queue
- [ ] Scaffold `crates/tauri-plugin-kinetix` (persistent Rust command queue for idempotent offline transitions & telemetry replay).
- [ ] Scaffold `apps/operator-app` with watch geolocation, dispatch offer alerts, and status transition controls completing the two-sided ride-share loop.

### [ ] Client Milestone 4: Kinetix Studio Desktop App (`apps/studio-app`)
- [ ] Build Tauri v2 desktop studio for visually authoring `ProductDefinition`, `CommerceRule`, and `CheckoutWorkflow` configs.
- [ ] Integrate real-time local quote sandbox powered by `@kinetix/core` and embedded live `<CheckoutOrchestrator />` preview.

---

## Verification Gates

| Milestone | Build | Typecheck | Lint | Tests | Pack Dry-Run |
| --- | --- | --- | --- | --- | --- |
| Milestone 1 (`@kinetix/core`) | Pass | Pass | Pass | 28/28 | Pass |
| Milestone 2 (`@kinetix/core`, `@kinetix/adapter-memory`, `@kinetix/server`) | Pass | Pass | Pass | 36/36 | Pass (3/3) |
| Milestone 3 (`@kinetix/client`, `examples/rideshare-reference`) | Pass (5/5) | Pass (5/5) | Pass | 41/41 | Pass (4/4) |
| Milestone 4 (`adapter-postgres`, `payment-stripe`) | Planned | Planned | Planned | Planned | Planned |
