# Kinetix (`@kinetix/*`)

**Kinetix** is a modular, schema-driven commerce and fulfillment framework for dynamic, stateful, and service-based e-commerce — covering ride-sharing, on-demand delivery, time-slotted bookings, equipment rentals, and traditional retail.

Track overall roadmap progress in **[docs/PROJECT_PLAN.md](./docs/PROJECT_PLAN.md)**.

Unlike static SKU + linear cart engines, Kinetix models commerce as:
1. **Configurable Products & Resources** (`physical`, `on_demand_service`, `time_slot_resource`, `digital`) with tenant-defined JSON Schema inputs.
2. **Deterministic Rules & Pricing Engine** (`eligibility` → `base_rate` → `modifiers` → `fees_and_taxes`) producing auditable itemized quote traces in integer minor units.
3. **Stateful Checkout Routines** modeled as declarative directed state graphs supporting both linear retail flows and multi-stage service fulfillment workflows.

## Workspace Structure

```text
kinetix/
├── package.json                 # Root workspace config (pnpm + Turborepo + Biome + Changesets)
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── biome.json
├── .changeset/                  # Changesets config for public @kinetix/* npm releases
├── docs/                        # Architecture docs & PROJECT_PLAN.md progress tracker
├── packages/
│   ├── core/                    # @kinetix/core — Zero-IO domain engine & adapter contracts
│   ├── adapter-memory/          # @kinetix/adapter-memory — In-memory storage, payment & event bus
│   ├── server/                  # @kinetix/server — Web-Standard Hono HTTP & SSE server
│   └── client/                  # @kinetix/client — Isomorphic fetch + SSE SDK for Tauri v2 & web
├── apps/                        # Planned Tauri v2 clients (customer-app, operator-app, studio-app)
└── examples/
    └── rideshare-reference/     # Runnable MetroRide two-sided server & demo script
```

### Packages & Examples

| Package | Status | Role |
| --- | --- | --- |
| [`@kinetix/core`](./packages/core) | **Implemented** | Zero-IO domain schemas (Zod), deterministic pricing & rules engine, checkout state machine engine, and adapter contracts. |
| [`@kinetix/adapter-memory`](./packages/adapter-memory) | **Implemented** | Zero-setup in-memory storage, simulated payment provider, and per-session pub/sub event bus. |
| [`@kinetix/server`](./packages/server) | **Implemented** | Hono-based Web-Standard HTTP/SSE server orchestrating core engines, idempotent transitions, declarative side effects, and pluggable adapters. |
| [`@kinetix/client`](./packages/client) | **Implemented** | Typed fetch + auto-reconnecting SSE SDK with automatic UUID `Idempotency-Key` headers for Tauri v2 and web apps. |
| [`examples/rideshare-reference`](./examples/rideshare-reference) | **Implemented** | Runnable MetroRide reference server and two-sided rider/driver demo walkthrough. |
| `@kinetix/adapter-postgres` | Planned | Drizzle ORM + PostgreSQL/PostGIS storage adapter. |
| `@kinetix/payment-stripe` | Planned | Stripe PaymentIntents adapter (manual/auto capture, pre-auth holds, refunds). |
| `@kinetix/react` | Planned | Headless React hooks (`useProduct`, `useQuote`, `useCheckoutSession`) and provider. |
| `@kinetix/ui` | Planned | Schema-driven React components (`DynamicProductConfigurator`, `QuoteReceiptCard`, `CheckoutOrchestrator`). |

## Common Commands

```bash
pnpm install       # Install workspace dependencies
pnpm build         # Build all packages via Turborepo (dual ESM + CJS + .d.ts)
pnpm typecheck     # Strict TypeScript type checking across source and tests
pnpm lint          # Lint & format check via Biome
pnpm format        # Format codebase via Biome
pnpm test          # Run Vitest unit & integration test suites across all packages
pnpm --filter @kinetix/example-rideshare demo   # Run two-sided MetroRide walkthrough
```

## Versioning & Publishing

This monorepo uses [`@changesets/cli`](https://github.com/changesets/changesets) configured for public scoped npm releases (`@kinetix/*`):

```bash
pnpm changeset         # Record a semver bump & changelog entry
pnpm version-packages  # Apply bumps and update CHANGELOG files
pnpm release           # Build all packages and publish to npm
```
