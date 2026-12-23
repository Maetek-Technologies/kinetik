# Project Context: Kinetik Tauri v2 Client Ecosystem (`@maetek/kinetik-ui` & `apps/*`)

## 1. Executive Summary & Vision
This document defines the client-side architecture for **Kinetik**, pairing directly with the `@maetek/kinetik-*` backend and NPM framework (`kinetik_backend_npm_framework_context.md`).

Using **Tauri v2**, Kinetik delivers native **Desktop (macOS, Windows, Linux)** and **Mobile (iOS, Android)** applications from a unified TypeScript/React + Rust workspace. Because Kinetik tenants can dynamically configure products, pricing rules, and multi-stage checkout state machines on the backend, the client applications must be **schema-driven**: capable of rendering product input forms, live pricing breakdowns, and stateful checkout screens dynamically without requiring binary recompilation or App Store re-reviews when a tenant updates their business rules.

---

## 2. Goals for the AI Coding Agent (Antigravity)
When building the client packages and Tauri v2 applications, optimize for:
1. **Publishable React UI & Hooks SDKs:** Package the dynamic checkout orchestrator, schema form renderers, and state hooks into publishable npm libraries (`@maetek/kinetik-react` and `@maetek/kinetik-ui`) so external developers can build custom Tauri or web storefronts on top of Kinetik.
2. **Unified Tauri v2 Mobile & Desktop Targets:** Maintain clean capability permissions (`src-tauri/capabilities/`), adaptive responsive layouts (mobile bottom-sheets vs. desktop split-panes), and safe platform abstraction so components gracefully degrade if a native mobile plugin (e.g., biometrics or background GPS) isn't present on desktop.
3. **Resilient Real-Time UX:** Mobile commerce (especially ride-sharing and delivery) operates over unreliable cellular connections. All state transitions must use idempotency keys, optimistic UI locks, and automatic SSE/WebSocket reconnection with state reconciliation.

---

## 3. Recommended Client Tech Stack
- **App Runtime:** **Tauri v2** (`@tauri-apps/cli@^2`, `@tauri-apps/api@^2`) targeting macOS, Windows, Linux, iOS, and Android.
- **Frontend Framework:** React 19 + TypeScript 5.x + Vite 6.
- **Styling & Primitives:** Tailwind CSS + Radix UI / shadcn-style accessible headless primitives (bundled cleanly inside `@maetek/kinetik-ui`).
- **State & Server Sync:** `@tanstack/react-query` paired with `@maetek/kinetik-client` SSE live-stream subscriptions.
- **Forms & Schema Validation:** `react-hook-form` + `zod` (dynamically hydrated from the `ProductDefinition.inputSchema` and `CheckoutWorkflow` step schemas).
- **Maps & Geospatial UI (for On-Demand/Ride-Share Archetypes):** `maplibre-gl` / `react-map-gl` (open-source, vector-tile friendly, zero vendor lock-in inside Tauri WebViews).
- **Native Tauri v2 Plugins:**
  - `@tauri-apps/plugin-geolocation` (rider pickup pin & operator live telemetry)
  - `@tauri-apps/plugin-notification` (dispatch alerts & order state changes)
  - `@tauri-apps/plugin-store` / Stronghold (secure auth & session token persistence)
  - `@tauri-apps/plugin-deep-link` (payment return callbacks & magic links)
  - `@tauri-apps/plugin-biometric` (one-tap checkout confirmation on iOS/Android)

---

## 4. Workspace Structure (Extending the Kinetik Monorepo)

These packages and apps integrate directly into the `kinetik/` `pnpm` + `Turborepo` workspace:

```text
kinetik/
├── packages/
│   ├── core/                    # @maetek/kinetik-core (Shared Zod schemas, types & local rule preview)
│   ├── client/                  # @maetek/kinetik-client (Framework-agnostic fetch + SSE TypeScript SDK)
│   ├── react/                   # @maetek/kinetik-react (Publishable headless hooks, providers & CheckoutOrchestrator)
│   └── ui/                      # @maetek/kinetik-ui (Publishable pre-styled dynamic form, quote & checkout components)
├── crates/
│   └── tauri-plugin-kinetik/    # Optional shared Rust Tauri v2 plugin (offline queue, secure hardware bridges)
└── apps/
    ├── customer-app/            # Tauri v2 (iOS, Android, macOS, Windows) — Buyer / Rider experience
    ├── operator-app/            # Tauri v2 (iOS, Android, Tablet) — Driver / Courier / Fulfillment staff app
    └── studio-app/              # Tauri v2 (Desktop + Web) — Visual builder for products, rules & workflows
```

---

## 5. Publishable Frontend NPM Packages

### A. `@maetek/kinetik-react` (Headless Commerce & State Machine Hooks)
Provides zero-styling React primitives that connect any UI to `@maetek/kinetik-server`:
- **`<KinetikProvider client={client} tenantId="..." />`**: Configures the SDK, auth token injection, and network status listeners.
- **`useProduct(slug)`**: Fetches `ProductDefinition` and parses its JSON `inputSchema`.
- **`useQuote(productSlug, inputs, options)`**: Debounces user input changes (e.g., dragging a map pin or changing vehicle tier) and fetches a live itemized `QuoteBreakdown`.
- **`useCheckoutSession(sessionId)`**:
  - Subscribes to `/v1/checkout/sessions/:sessionId/stream` (SSE).
  - Exposes `{ session, currentStepSchema, availableTransitions, dispatchEvent, isTransitioning }`.
  - Automatically attaches UUID `Idempotency-Key` headers on every `dispatchEvent()` call.

### B. `@maetek/kinetik-ui` (Schema-Driven Component Kit)
Provides drop-in components capable of rendering arbitrary tenant configurations:
- **`<DynamicProductConfigurator />`**: Reads `ProductDefinition.inputSchema` and maps field types (`coordinates`, `tier_select`, `datetime_slot`, `stepper`, `text`, `boolean`) to rich interactive controls.
- **`<QuoteReceiptCard />`**: Renders auditable `LineItem` breakdowns (base fare, distance/time metering, surge badges, taxes, and minor-unit formatted currency totals).
- **`<CheckoutOrchestrator />`**: A declarative state-machine renderer. Maps the current `CheckoutSession.state` and its `uiStepSchema` to registered step views:
  - `step_type: 'collect_inputs'` $\rightarrow$ Dynamic form renderer
  - `step_type: 'payment_authorization'` $\rightarrow$ Payment sheet (Stripe Elements / Apple Pay / Google Pay bridge)
  - `step_type: 'awaiting_assignment'` $\rightarrow$ Animated radar / live matching view with cancel guard
  - `step_type: 'live_fulfillment'` $\rightarrow$ Real-time map telemetry + status timeline
  - `step_type: 'post_fulfillment'` $\rightarrow$ Final receipt, tip selector, and rating submission

Developer DX for external npm consumers:
```tsx
import { KinetikClient } from '@maetek/kinetik-client';
import { KinetikProvider } from '@maetek/kinetik-react';
import { CheckoutOrchestrator } from '@maetek/kinetik-ui';

const client = new KinetikClient({ baseUrl: 'https://api.example.com' });

export function RideBookingScreen({ sessionId }: { sessionId: string }) {
  return (
    <KinetikProvider client={client} tenantId="metro_rides">
      <CheckoutOrchestrator
        sessionId={sessionId}
        customStepComponents={{
          // Developers can override any step type with their own custom React UI
          live_fulfillment: CustomDriverMapTracker,
        }}
      />
    </KinetikProvider>
  );
}
```

---

## 6. Tauri v2 Native Capabilities & Rust Bridge Architecture

### A. Platform Capability Scoping (`src-tauri/capabilities/`)
Separate Tauri v2 capability files strictly by target OS so desktop builds do not request mobile-only permissions:
- `capabilities/default.json` — Core IPC, secure token store, deep-link, notifications.
- `capabilities/mobile.json` (`"platforms": ["iOS", "android"]`) — Geolocation (`allow-get-current-position`, `allow-watch-position`), biometric prompt, haptic feedback.
- `capabilities/desktop.json` (`"platforms": ["macOS", "windows", "linux"]`) — Window management, multi-window studio previews, native file export (for Studio JSON schema import/export).

### B. Native Hardware Abstraction Layer (`PlatformBridge`)
Wrap Tauri v2 plugins behind a clean TypeScript interface inside `apps/*` so the React layer stays testable in standard browsers during `vite dev`:
- **`LocationProvider`**: Uses `@tauri-apps/plugin-geolocation` inside Tauri mobile; falls back to `navigator.geolocation` or simulated dev coordinates in desktop/browser dev mode.
- **`SecureVault`**: Persists JWTs, refresh tokens, and pending offline idempotency queues in encrypted native storage.
- **`PaymentSheetBridge`**:
  - On Desktop/Web: Mounts embedded Stripe Payment Element inside the WebView.
  - On Mobile (iOS/Android): Supports native return URLs via `@tauri-apps/plugin-deep-link` (`kinetik://checkout/callback`) or native mobile payment sheet invocation for smooth 3DS2, Apple Pay, and Google Pay verification.

### C. Shared Rust Offline Queue (`crates/tauri-plugin-kinetik`)
For `apps/operator-app` (e.g., a ride-share driver entering a tunnel when tapping *"End Trip"*):
- Maintain a lightweight SQLite or persistent JSON command queue in the Tauri Rust core.
- Queue critical state transition events (`TRIP_STARTED`, `TRIP_ENDED`, telemetry pings) with client-generated timestamps and `Idempotency-Key` UUIDs, flushing automatically as soon as connectivity resumes.

---

## 7. The Three Tauri v2 Reference Applications

1. **`apps/customer-app` (Desktop & Mobile)**
   - **Mobile layout:** Map/Catalog canvas with a gesture-driven bottom sheet hosting `<DynamicProductConfigurator />` and `<CheckoutOrchestrator />`.
   - **Desktop layout:** Persistent sidebar navigation with split-pane product configurator, live quote breakdown, and active order drawer.
2. **`apps/operator-app` (Mobile & Tablet First)**
   - Connects to `@maetek/kinetik-server` with `role: 'operator'`.
   - Streams current GPS telemetry, receives incoming dispatch offers via SSE + push notifications, and triggers operator-authorized workflow transitions (`OPERATOR_ACCEPTED`, `ARRIVED_AT_PICKUP`, `TRIP_STARTED`, `TRIP_COMPLETED`).
3. **`apps/studio-app` (Desktop First)**
   - Visual configuration workspace for business owners/developers.
   - **Product Builder:** Visual editor to define custom `inputSchema` fields.
   - **Rule Sandbox:** Interactive form to build `CommerceRule` phases and test simulated inputs against `@maetek/kinetik-core` locally in real time, showing exact line-item math.
   - **Workflow Graph Editor:** Node-based canvas to wire `CheckoutWorkflow` states, transitions, and payment side effects, complete with an embedded mobile simulator previewing `<CheckoutOrchestrator />` live.

---

## 8. Step-by-Step Build Plan for Antigravity (Client Track)

Execute these milestones after (or in parallel with) Backend Milestones 1–4:

### Client Milestone 1: `@maetek/kinetik-react` & `@maetek/kinetik-ui` NPM Packages
- Scaffold `packages/react` and `packages/ui` with `tsup`, dual ESM/CJS exports, `peerDependencies` (`react`, `react-dom`), and Vitest + React Testing Library.
- Implement `<KinetikProvider />`, `useProduct`, `useQuote`, and `useCheckoutSession` (with SSE auto-reconnect and idempotency key generation).
- Build `<DynamicProductConfigurator />`, `<QuoteReceiptCard />`, and `<CheckoutOrchestrator />`.

### Client Milestone 2: Tauri v2 Customer App (`apps/customer-app`)
- Initialize a Tauri v2 project (`pnpm create tauri-app`) configured for desktop (`tauri dev`) and mobile (`tauri ios init` / `tauri android init`).
- Configure `src-tauri/capabilities/` for desktop and mobile plugins (`geolocation`, `notification`, `store`, `deep-link`).
- Wire the responsive Ride-Share + Retail storefront using `@maetek/kinetik-react` and `@maetek/kinetik-ui` against `examples/rideshare-reference`.

### Client Milestone 3: Tauri v2 Operator App (`apps/operator-app`)
- Scaffold the operator Tauri v2 app with background/watch geolocation hooks and offline-resilient event dispatch.
- Build the live dispatch acceptance modal and active fulfillment status controller to complete the two-sided ride-share loop with `customer-app`.

### Client Milestone 4: Kinetik Studio Desktop App (`apps/studio-app`)
- Build the Tauri v2 desktop configuration studio allowing tenants to visually author `ProductDefinition`, `CommerceRule`, and `CheckoutWorkflow` JSON configs, test quotes locally via `@maetek/kinetik-core`, and publish directly to `@maetek/kinetik-server`.