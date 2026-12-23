# Project Context: Kinetik (`@maetek/kinetik-*`)

## 1. Executive Summary & Vision
**Kinetik** is a modular, developer-first commerce and fulfillment framework designed for **dynamic, stateful, and service-based e-commerce** (such as ride-sharing, on-demand delivery, equipment rentals, bookings, and traditional retail). 

Unlike traditional e-commerce platforms built strictly around static SKUs and linear shopping carts, Kinetik treats commerce as **commerce in motion**:
1. **Configurable Products & Resources:** Items can be static physical goods, ephemeral on-demand services (e.g., a ride from Point A to Point B), or time-slotted assets.
2. **Deterministic Rules & Pricing Engine:** Tenant-configurable rule pipelines calculate eligibility, geofencing, dynamic base fares, distance/time metering, surge multipliers, and fees.
3. **Stateful Checkout Routines:** Checkout is modeled as a configurable, directed state machine (e.g., `Quote -> Pre-Auth Hold -> Dispatch/Match -> Active Metering -> Final Capture & Tip`) rather than a hardcoded one-step form.
4. **Publishable NPM Framework + Tauri v2 Ecosystem:** The backend core and SDKs must be architected so they can be **packaged, versioned, and published to npm** (e.g., `@maetek/kinetik-core`, `@maetek/kinetik-server`, `@maetek/kinetik-client`), allowing developers to embed Kinetik into their own Node/Bun/TypeScript backends and connect seamlessly with **Tauri v2** desktop and mobile (iOS/Android) clients.

---

## 2. Goals for the AI Coding Agent (Antigravity)
When working on this codebase, optimize every architectural and implementation decision for:
- **NPM Publishability First:** Clean ESM + CJS dual builds (or modern ESM-first with `.d.ts` type declarations), zero leaky global state, tree-shakeable exports, strict TypeScript (`strict: true`), and dependency injection for database/payment adapters.
- **Schema-Driven Extensibility:** Tenants configure products, rules, and checkout flows via JSON/TypeScript schemas validated with **Zod**.
- **Client-Agnostic APIs for Tauri v2:** Expose strongly typed REST/RPC endpoints and WebSocket/SSE real-time streams consumable by Tauri v2 desktop and mobile apps via `@maetek/kinetik-client`.

---

## 3. Recommended Tech Stack & Tooling
- **Language:** TypeScript 5.x (`strict` mode enabled across all packages)
- **Monorepo & Build System:** `pnpm` workspaces + ` Turborepo` + `tsup` (for building clean, publishable npm bundles with `.d.ts` sourcemaps)
- **Versioning & Publishing:** `@changesets/cli` for automated semantic versioning, changelogs, and `npm publish` workflows
- **Schema & Validation:** `zod` (single source of truth for runtime validation, JSON Schema generation, and TypeScript inference)
- **HTTP & RPC Layer (`@maetek/kinetik-server`):** **Hono** (lightweight, Web-Standard `Request`/`Response` based—runs on Node.js, Bun, Cloudflare Workers, or Express adapters, and provides end-to-end RPC type safety for Tauri clients)
- **Database & Geospatial Layer:**Adapter-based repository pattern with a first-party **Drizzle ORM + PostgreSQL (with PostGIS support)** adapter (`@maetek/kinetik-adapter-postgres`) and an in-memory adapter (`@maetek/kinetik-adapter-memory`) for unit testing and quick local prototyping.
- **Payment Abstraction:** Pluggable `PaymentProvider` interface supporting immediate capture, manual-capture pre-authorization holds, incremental authorizations, and refunds (first-party `@maetek/kinetik-payment-stripe` adapter).
- **Testing:** `vitest` across all workspace packages.

---

## 4. Monorepo & NPM Package Architecture

Structure the repository so each domain concern is cleanly isolated and independently publishable under the `@maetek` scope (`@maetek/kinetik-*`):

```text
kinetik/
├── package.json                 # Root workspace config (private: true)
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── .changeset/                  # Changesets config for npm publishing
├── packages/
│   ├── core/                    # @maetek/kinetik-core (Zero-IO domain engine: schemas, rule evaluator, state machine)
│   ├── server/                  # @maetek/kinetik-server (Hono HTTP/WebSocket router, service orchestrators, auth hooks)
│   ├── client/                  # @maetek/kinetik-client (Isomorphic TS SDK for Tauri v2 Desktop/Mobile & Web apps)
│   ├── adapter-memory/          # @maetek/kinetik-adapter-memory (Zero-setup in-memory storage & mock payment adapter)
│   ├── adapter-postgres/        # @maetek/kinetik-adapter-postgres (Drizzle + Postgres/PostGIS storage adapter)
│   └── payment-stripe/          # @maetek/kinetik-payment-stripe (Stripe PaymentIntents manual/auto capture adapter)
└── examples/
    └── rideshare-reference/     # Reference server implementation demonstrating ride-share products, rules & flows
```

### Package Responsibilities
1. **`@maetek/kinetik-core` (Zero external runtime I/O dependencies except `zod`)**
   - Defines all core primitives, Zod schemas, TypeScript interfaces, and error classes.
   - Contains the **Rule & Pricing Engine** (pure deterministic functions).
   - Contains the **Checkout State Machine Engine** (validates transitions, guards, and emitted side-effect commands).
   - *Note:* Because `@maetek/kinetik-core` is pure TypeScript with zero Node-only APIs, it can run equally well on the backend server *and* inside Tauri v2 frontends for optimistic UI validation and price previews.

2. **`@maetek/kinetik-server`**
   - Instantiates a `createKinetikServer(config)` instance accepting a `StorageAdapter`, `PaymentAdapter`, and `RealtimeBus`.
   - Mounts REST/RPC routes for Catalog, Quotes, Rules Management, Checkout Sessions, Webhooks, and Fulfillment Events.
   - Manages real-time event broadcasting (SSE / WebSockets) for live order/ride tracking in Tauri clients.

3. **`@maetek/kinetik-client`**
   - Lightweight client SDK tailored for Tauri v2 apps (`fetch` + WebSocket/EventSource compatible).
   - Provides typed methods for fetching tenant UI/checkout schemas, requesting real-time quotes, advancing checkout steps, and subscribing to live session state updates.

---

## 5. Core Domain Primitives (`@maetek/kinetik-core`)

### A. Configurable Products (`ProductDefinition`)
Instead of rigid SKUs, every offering is a `ProductDefinition` categorized by fulfillment archetype:
- **`archetype`**: `'physical' | 'on_demand_service' | 'scheduled_resource' | 'digital'`
- **`attributesSchema`**: JSON Schema / Zod definition specifying required booking/cart inputs.
  - *Ride-share example:* `origin: { lat, lng }`, `destination: { lat, lng }`, `vehicleTier: 'standard' | 'xl' | 'lux'`, `passengerCount: number`.
- **`fulfillmentConfig`**: Defines whether an operator/driver match is required, capacity tracking rules, and cancellation windows.

```typescript
export interface ProductDefinition {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  archetype: 'physical' | 'on_demand_service' | 'scheduled_resource' | 'digital';
  baseCurrency: string; // ISO 4217, e.g., 'USD'
  inputSchema: Record<string, unknown>; // JSON Schema for dynamic Tauri client form rendering
  metadata?: Record<string, unknown>;
  active: boolean;
}
```

### B. Deterministic Rules & Pricing Pipeline (`RuleSet`)
Rules evaluate an incoming `EvaluationContext` (product inputs, customer profile, geo-metrics like distance/duration, current timestamp, demand metrics) in ordered phases:
1. **`eligibility` rules**: Guard conditions (e.g., `distance_km <= 100`, `within_geofence == true`). Fails fast with structured reason codes if violated.
2. **`base_rate` rules**: Establishes starting price items (e.g., `$3.50` base flag-drop + `$1.75 * distance_miles` + `$0.35 * duration_minutes`).
3. **`modifiers` rules**: Conditional multipliers or discounts (e.g., `1.4x` peak-hour surge, promo codes, loyalty tier discount, minimum fare floor of `$8.00`).
4. **`fees_and_taxes` rules**: Platform service fee, municipal transit surcharge, percentage tax.

**Output (`QuoteBreakdown`):** Always produces an immutable, auditable list of `LineItem` objects (`code`, `label`, `amountMinorUnits`, `ruleId`, `phase`) plus `totalMinorUnits` (integers in cents to avoid floating-point errors).

```typescript
export type ConditionOperator =
  | 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'in' | 'not_in' | 'between' | 'exists';

export interface RuleCondition {
  fact: string; // Dot-path into EvaluationContext, e.g., "metrics.distanceKm" or "env.hourOfDay"
  operator: ConditionOperator;
  value: unknown;
}

export type PricingAction =
  | { type: 'reject'; code: string; message: string }
  | { type: 'add_fixed'; code: string; label: string; amountMinor: number }
  | { type: 'add_per_unit'; code: string; label: string; fact: string; rateMinor: number }
  | { type: 'multiply_subtotal'; code: string; label: string; factor: number }
  | { type: 'enforce_minimum'; code: string; label: string; minAmountMinor: number };

export interface CommerceRule {
  id: string;
  name: string;
  phase: 'eligibility' | 'base_rate' | 'modifiers' | 'fees_and_taxes';
  priority: number;
  conditions: {
    all?: RuleCondition[];
    any?: RuleCondition[];
  };
  actions: PricingAction[];
}
```

### C. Configurable Checkout Routine (`CheckoutWorkflow`)
Tenants define how a transaction progresses from quote to completion via a **Declarative State Machine**:

- **Example Retail Flow:**
  `draft` $\rightarrow$ `collect_shipping` $\rightarrow$ `capture_payment` $\rightarrow$ `completed`
- **Example Ride-Share Flow:**
  `quoted` $\rightarrow$ `payment_preauthorized` $\rightarrow$ `dispatching_operator` $\rightarrow$ `operator_en_route` $\rightarrow$ `in_progress` $\rightarrow$ `final_recalculation_and_capture` $\rightarrow$ `completed` (with branches for `cancelled_with_fee` or `cancelled_free`).

Each state node defines:
- **`uiStepSchema`**: Hints/fields for the Tauri client to render (e.g., map picker, payment method sheet, live driver tracker, rating/tip prompt).
- **`onEnterEffects`**: Declarative side effects executed by `@maetek/kinetik-server` (`CREATE_PAYMENT_HOLD`, `EMIT_DISPATCH_EVENT`, `RECALCULATE_FINAL_QUOTE`, `CAPTURE_PAYMENT`, `RELEASE_PAYMENT_HOLD`).
- **`transitions`**: Allowed event triggers (`SUBMIT_PAYMENT`, `OPERATOR_ASSIGNED`, `TRIP_STARTED`, `TRIP_ENDED`, `CANCEL`), required actor role (`customer` | `operator` | `system`), and guard conditions.

---

## 6. Public Developer API Design (Target DX for NPM Consumers)

Design the framework so an external developer installing `@maetek/kinetik-core` and `@maetek/kinetik-server` from npm has a clean, intuitive experience:

```typescript
import { Kinetik } from '@maetek/kinetik-server';
import { MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { StripePaymentAdapter } from '@maetek/kinetik-payment-stripe';

const kinetik = new Kinetik({
  storage: new MemoryStorageAdapter(),
  payments: new StripePaymentAdapter({ apiKey: process.env.STRIPE_SECRET_KEY! }),
  auth: {
    verifyRequest: async (req) => ({ userId: 'usr_123', role: 'customer', tenantId: 'tnt_default' }),
  },
});

// Mount directly as a standard Fetch handler (Bun, Deno, Node, Cloudflare, etc.)
export default {
  port: 4000,
  fetch: kinetik.app.fetch,
};
```

---

## 7. REST & Real-Time API Surface (`@maetek/kinetik-server`)

All endpoints should be scoped by tenant (`X-Kinetik-Tenant` header or path prefix `/v1/:tenantId/...`) and return consistent JSON envelopes:

### Admin / Configuration Endpoints
- `POST   /v1/admin/products` — Register or update a `ProductDefinition`
- `GET    /v1/admin/products` — List product definitions
- `POST   /v1/admin/rulesets` — Create/update a pricing & eligibility `RuleSet`
- `POST   /v1/admin/workflows` — Register a `CheckoutWorkflow` state machine definition

### Customer & Operator Runtime Endpoints (Consumed by Tauri v2 Clients)
- `GET    /v1/catalog/products/:slug` — Fetch product schema & active workflow metadata so the Tauri client can dynamically render inputs
- `POST   /v1/quotes` — Evaluate inputs + context against the active `RuleSet` and return a signed/expiring `Quote` with full line-item breakdown
- `POST   /v1/checkout/sessions` — Initialize a `CheckoutSession` from a valid `Quote` and enter the workflow's initial state
- `GET    /v1/checkout/sessions/:sessionId` — Get current session state, required client UI step, and history
- `POST   /v1/checkout/sessions/:sessionId/events` — Dispatch a state transition event (e.g., `{ event: "AUTHORIZE_PAYMENT", payload: { paymentMethodId: "pm_..." } }` or `{ event: "TRIP_COMPLETED", payload: { actualDistanceKm: 12.4, actualDurationMin: 21 } }`)
- `GET    /v1/checkout/sessions/:sessionId/stream` — SSE (Server-Sent Events) stream pushing live state transitions and operator telemetry (e.g., driver coordinates) to Tauri desktop and mobile clients

---

## 8. NPM Packaging Standards & Checklist

Every publishable package under `packages/*` must adhere to these rules:
1. **`package.json` Exports Map:**
   ```json
   {
     "name": "@maetek/kinetik-core",
     "version": "0.1.0",
     "type": "module",
     "main": "./dist/index.cjs",
     "module": "./dist/index.js",
     "types": "./dist/index.d.ts",
     "exports": {
       ".": {
         "types": "./dist/index.d.ts",
         "import": "./dist/index.js",
         "require": "./dist/index.cjs"
       }
     },
     "files": ["dist", "README.md", "LICENSE"],
     "sideEffects": false
   }
   ```
2. **Zero Implicit Environment Coupling:** Never read `process.env` directly inside `@maetek/kinetik-core` or `@maetek/kinetik-server`; always accept configuration objects injected into constructors/factories.
3. **Money & Precision:** All monetary values must be represented in **integer minor units** (e.g., cents) paired with an ISO 4217 currency code. Intermediate multiplication steps in the rule engine must use deterministic rounding policies (`half_even` or `half_up` configurable per tenant).
4. **Idempotency:** All state transitions and payment side effects on `CheckoutSession` must support an `Idempotency-Key` header so mobile Tauri clients on spotty cellular networks can safely retry requests without double-charging or corrupting state.

---

## 9. Step-by-Step Build Plan for Antigravity

Execute the implementation in the following milestones, ensuring `pnpm build` and `pnpm test` pass at the end of every milestone:

### Milestone 1: Monorepo & NPM Build Pipeline
- Initialize `pnpm` workspace, `turbo.json`, `tsconfig.base.json`, `tsup` build configs, `vitest`, and `@changesets/cli`.
- Scaffold `@maetek/kinetik-core`, `@maetek/kinetik-server`, `@maetek/kinetik-client`, and `@maetek/kinetik-adapter-memory` with proper `exports` maps and dual ESM/CJS builds.

### Milestone 2: `@maetek/kinetik-core` — Domain Schemas, Rule Engine & State Machine
- Implement Zod schemas and TypeScript types for `ProductDefinition`, `CommerceRule`, `Quote`, `CheckoutWorkflow`, and `CheckoutSession`.
- Implement the deterministic `RuleEngine.evaluate(ruleSet, context)` supporting all 4 phases (`eligibility`, `base_rate`, `modifiers`, `fees_and_taxes`) and comprehensive unit tests (including a full ride-share surge + distance + time pricing test suite).
- Implement `WorkflowEngine.transition(workflow, session, event, actor)` with guard evaluation and declarative side-effect emission.

### Milestone 3: Adapter Interfaces & `@maetek/kinetik-adapter-memory`
- Define clean `StorageAdapter`, `PaymentAdapter`, and `EventBusAdapter` interfaces in `@maetek/kinetik-core` (or `@maetek/kinetik-server`).
- Build `@maetek/kinetik-adapter-memory` implementing full CRUD for products, rules, workflows, quotes, sessions,idempotency keys, and simulated pre-auth/capture payment flows.

### Milestone 4: `@maetek/kinetik-server` & `@maetek/kinetik-client`
- Build the Hono-based `Kinetik` server class wiring HTTP routes + SSE streaming to the core engines and adapters.
- Build `@maetek/kinetik-client` providing a typed SDK ready to drop into a Tauri v2 frontend.

### Milestone 5: Ride-Share Reference App & Production Adapters
- Build `examples/rideshare-reference` demonstrating a complete end-to-end ride-share lifecycle: configuring vehicle tiers, distance/minute + peak surge rules, pre-authorization hold, driver match, trip metering recalculation, and final capture.
- Scaffold `@maetek/kinetik-adapter-postgres` (Drizzle ORM) and `@maetek/kinetik-payment-stripe` (Stripe SDK).