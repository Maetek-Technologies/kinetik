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

### [x] Milestone 4: Production Adapters
- [x] Scaffold `packages/adapter-postgres` (`@kinetix/adapter-postgres`) with Drizzle ORM + PostgreSQL schema migrations, tenant row scoping, PostGIS geofence query helpers, and idempotency table constraints.
- [x] Scaffold `packages/payment-stripe` (`@kinetix/payment-stripe`) implementing `PaymentAdapter` over Stripe PaymentIntents (manual-capture pre-auth holds, adjusted final capture with auto `incrementAuthorization`, cancellation release, partial/full refunds, webhook signature verification helper).
- [x] Add contract test suite reusable across `adapter-memory` and `adapter-postgres` backed by real in-process PostgreSQL (PGlite) plus `@kinetix/server` integration tests (7/7 new tests passing).

---

## Client SDK & Tauri v2 Ecosystem Track

### [x] Client Milestone 1: `@kinetix/react` & `@kinetix/ui`
- [x] Scaffold `packages/react` and `packages/ui` with `tsup`, dual ESM/CJS exports, `peerDependencies` (`react`, `react-dom`), and Vitest + React Testing Library.
- [x] Implement `<KinetixProvider />`, `useProduct`, `useQuote` (debounced live breakdowns + rejection extraction), and `useCheckoutSession` (SSE auto-reconnect + idempotency key dispatch + optimistic transition lock) (3/3 tests passing).
- [x] Implement `<DynamicProductConfigurator />`, `<QuoteReceiptCard />`, and `<CheckoutOrchestrator />` with `customStepComponents` overrides and minor-unit currency formatting (4/4 tests passing).

### [x] Client Milestone 2: Tauri v2 Customer App (`apps/customer-app`)
- [x] Initialize Tauri v2 app (`src-tauri/`, `Cargo.toml`, `build.rs`, `tauri.conf.json`, RGBA icon) targeting macOS/Windows/Linux/iOS/Android (`cargo check` passing cleanly).
- [x] Scope `src-tauri/capabilities/` cleanly (`default.json`, `mobile.json`, `desktop.json`) and wrap plugins behind `PlatformBridge` (`location`, `vault`, `payments` with web fallbacks).
- [x] Build responsive Ride-Share storefront (mobile stacked bottom-sheet + desktop split-pane) with `RouteCanvas`, Demo Mode embedded MetroRide server, Driver Simulator bar, and Live Server Mode wired to `@kinetix/react` & `@kinetix/ui` (2/2 tests passing).

### [x] Client Milestone 3: Tauri v2 Operator App (`apps/operator-app`) & Offline Queue
- [x] Scaffold `crates/tauri-plugin-kinetix` (atomic JSON-persisted FIFO Rust command queue for idempotent offline transitions & telemetry replay; `cargo test` passing).
- [x] Scaffold `apps/operator-app` (React 19 + Vite 6 + Tauri v2 shell linked to `tauri-plugin-kinetix`; `cargo check` passing cleanly) with watch geolocation, dispatch offer alerts, tunnel offline simulation, and auto-flush reconciliation (2/2 tests passing).

### [x] Client Milestone 4: Kinetix Studio Desktop App (`apps/studio-app`)
- [x] Build Tauri v2 desktop & web studio (`build.kinetik.studio`, `cargo check` passing cleanly) allowing tenants to visually author `ProductDefinition`, `CommerceRule`, and `CheckoutWorkflow` JSON configs.
- [x] Integrate real-time local quote sandbox powered by `@kinetix/core`, live SVG workflow graph validator (`validateWorkflowGraph`), embedded `<CheckoutOrchestrator />` mobile simulator, JSON export, and server publish (`localhost:4000` & `https://api.kinetik.build`) (4/4 tests passing).

---

## Launch, Web Presence & Distribution Track (`kinetik.build`)

### [-] Phase 5: `kinetik.build` Domain & Public Distribution
- [x] **`apps/web` (`kinetik.build` Landing, Live Playground & Docs Portal)** — Built React 19 + Vite 6 static site with `public/CNAME`, copyable install bar, browser-side `@kinetix/core` pricing playground, and searchable documentation (2/2 tests passing).
- [x] **CI/CD & Packaging Metadata** — Added `.github/workflows/ci.yml` (JS + Rust checks), `.github/workflows/release.yml` (Changesets npm publish), `examples/rideshare-reference/Dockerfile` for `api.kinetik.build`, and standardized `homepage`/`repository`/`bugs` (`https://kinetik.build`) across all 8 `@kinetix/*` packages.
- [x] **Tauri v2 Bundle Identifiers** — Aligned all three Tauri apps under reverse-domain `build.kinetik.*` (`build.kinetik.customer`, `build.kinetik.operator`, `build.kinetik.studio`).
- [ ] **Live DNS & Hosting Deployment** — Point `kinetik.build` / `docs.kinetik.build` to `apps/web/dist`, `studio.kinetik.build` to `apps/studio-app/dist`, and `api.kinetik.build` to the containerized `examples/rideshare-reference` server.
- [ ] **First Public npm Release** — Add `NPM_TOKEN` repository secret in GitHub and run `pnpm changeset` → `release.yml` to publish all 8 `@kinetix/*` packages.

---

## Verification Gates

| Milestone | Build | Typecheck | Lint | Tests | Pack Dry-Run |
| --- | --- | --- | --- | --- | --- |
| Milestone 1 (`@kinetix/core`) | Pass | Pass | Pass | 28/28 | Pass |
| Milestone 2 (`@kinetix/core`, `@kinetix/adapter-memory`, `@kinetix/server`) | Pass | Pass | Pass | 36/36 | Pass (3/3) |
| Milestone 3 (`@kinetix/client`, `examples/rideshare-reference`) | Pass (5/5) | Pass (5/5) | Pass | 41/41 | Pass (4/4) |
| Milestone 4 (`@kinetix/adapter-postgres`, `@kinetix/payment-stripe`) | Pass (7/7) | Pass (7/7) | Pass | 48/48 | Pass (6/6) |
| Client Milestone 1 (`@kinetix/react`, `@kinetix/ui`) | Pass (9/9) | Pass (9/9) | Pass | 55/55 | Pass (8/8) |
| Client Milestone 2 (`apps/customer-app` + Tauri v2 Rust) | Pass (10/10 + `cargo check`) | Pass (10/10) | Pass | 57/57 | N/A (app) |
| Client Milestone 3 (`crates/tauri-plugin-kinetix`, `apps/operator-app`) | Pass (11/11 + `cargo check`) | Pass (11/11) | Pass | 59/59 + Rust tests | N/A (app/crate) |
| Client Milestone 4 (`apps/studio-app` + Tauri v2 Rust) | Pass (12/12 + `cargo check`) | Pass (12/12) | Pass | 63/63 + Rust tests | N/A (app) |
| Phase 5 Prep (`apps/web`, CI/CD, Dockerfile, `build.kinetik.*`) | Pass (13/13 + `cargo check`) | Pass (13/13) | Pass | 65/65 + Rust tests | Ready (8/8 metadata complete) |
