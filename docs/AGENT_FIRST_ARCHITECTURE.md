# Kinetik Agent-First Platform Architecture (Phase 6 Blueprint)

This blueprint defines how the **Kinetik (`@maetek/kinetik-*`)** monorepo evolves into an **agent-native multi-platform framework** covering Web, Desktop, and Mobile without rewriting business logic or losing deterministic safety guarantees.

It builds directly on the existing zero-IO core (`@maetek/kinetik-core`), Web-Standard HTTP/SSE server (`@maetek/kinetik-server`), client/React/UI SDKs (`@maetek/kinetik-client`, `@maetek/kinetik-react`, `@maetek/kinetik-ui`), and Tauri v2 runtime (`apps/customer-app`, `apps/operator-app`, `apps/studio-app`, `apps/web`).

---

## 1. Visual Identity & Brand Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../images/kinetik-logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="../images/kinetik-logo-light.png" />
    <img alt="Kinetik Master Brand Lockup" src="../images/kinetik.jpeg" width="200" />
  </picture>
</p>

The Kinetik brand ecosystem evolves the initial **K** mark (`images/kinetik.jpeg` and transparent derivatives `images/kinetik-mark.png`, `images/kinetik-logo-light.png`, `images/kinetik-logo-dark.png`) into a unified platform family anchored by an agent-driven connector node at its pivot point—symbolizing autonomous orchestration linking shared commerce logic to multiple runtimes.

### Core Master Mark & Platform Sub-Marks

| Sub-Mark | Color Token | Hex | Target Surface |
| --- | --- | --- | --- |
| **Kinetik Web** | `color.brand.web` | `#00C6FF` | Browser SPAs, responsive dashboards, SSR/SEO marketing & docs (`apps/web`) |
| **Kinetik Desktop** | `color.brand.desktop` | `#0052FF` | Native administrative apps, multi-pane windows, high-density data (`apps/studio-app`) |
| **Kinetik Mobile** | `color.brand.mobile` | `#FF5500` | Touch-first native client & operator apps, offline-first flows (`apps/customer-app`, `apps/operator-app`) |
| **Kinetik Agent** | `color.brand.agent` | `#7B2CBF` | Orchestration engine, CLI tooling, MCP server, and autonomous codegen identifiers |

### Scalability Requirements

- **Ultra-compact assets:** `16×16` and `32×32` favicons, crisp monochrome marks, and terminal/ANSI badge identifiers so CLI output and app icons remain legible at every size.
- **Automated bundle targets:** Generate icons directly for `apps/*/src-tauri/icons/` (desktop/mobile bundles) and `apps/web/public/` (favicons, Open Graph cards) from canonical SVG sources.

---

## 2. Pillar A — Multi-Platform Design Tokens (`@maetek/kinetik-tokens`)

Agents produce inconsistent UI when styling rules differ across Web CSS, Desktop shells, and Mobile platforms. `@maetek/kinetik-tokens` establishes a single, zero-IO **W3C Design Tokens** JSON + TypeScript source of truth.

### Token Categories

- **Brand & platform accents:** `color.brand.primary`, `color.brand.web`, `color.brand.desktop`, `color.brand.mobile`, `color.brand.agent`.
- **Semantic surfaces & states:** `color.surface.*`, `color.text.*`, `color.border.*`, `color.status.{success,warning,error,info}`.
- **Typography & spacing:** `typography.heading.{sm,md,lg}`, `typography.body.{sm,md}`, `typography.mono`, `spacing.{xs,sm,md,lg,xl}`.
- **Runtime density & ergonomics:** `density.{compact,comfortable,touch}`, `touch.minTarget` (`48px` / `48dp` minimum for mobile), `radius.*`, `elevation.*`.

### Automated Emitters

| Emitter Target | Output | Consumers |
| --- | --- | --- |
| **CSS Custom Properties** | `tokens.css` (`:root`, `[data-kinetik-theme="dark"]`, and `[data-kinetik-target="web\|desktop\|mobile"]:not([data-kinetik-component])`) | `apps/web`, all Tauri v2 Desktop & Mobile WebViews |
| **TypeScript Constants** | Typed `tokens` object + semantic token path union | `@maetek/kinetik-ui`, Studio previews, agent validation |
| **Terminal / ANSI Helpers** | Compact branded badges & status colors | `@maetek/kinetik-cli` |
| **Icon / Favicon Pipeline** | `16×16` → `1024×1024` raster & SVG sets | `apps/*/src-tauri/icons/`, `apps/web/public/` |
| **Native Extensions (Optional)** | SwiftUI (`Color`/`CGFloat`) & Jetpack Compose (`Color`/`Dp`) | Native mobile plugin UIs when stepping outside the WebView |

---

## 3. Pillar B — Unified Component Taxonomy (`@maetek/kinetik-ui` v0.2)

Because Tauri v2 shares one React runtime across Desktop and Mobile alongside Web, Kinetik can expose a single, agent-friendly component API whose runtime presentation adapts automatically without three separate rewrites.

### Target Provider

`<KinetikTargetProvider target="web" | "desktop" | "mobile" theme="light" | "dark" brand={{ primary, foreground }}>` resolves the active target (auto-detected from Tauri runtime, pointer coarseness, and viewport width, or explicitly pinned for tests and simulators) and sets `data-kinetik-target` so `@maetek/kinetik-tokens` density and accent variables cascade automatically without overriding explicit `brand` presets on nested components.

### Adaptive Primitives

```tsx
// The agent writes once:
<Kinetik.Page title="Dashboard">
  <Kinetik.DataGrid data={records} onRowSelect={handleSelect} />
  <Kinetik.Action fab label="New Record" icon="plus" />
</Kinetik.Page>
```

| Primitive | Web (`#00C6FF`) | Desktop (`#0052FF`) | Mobile (`#FF5500`) |
| --- | --- | --- | --- |
| `Kinetik.Page` | Responsive container, progressive disclosure, SEO landmark semantics | Multi-pane split layout, collapsible sidebar (customizable labels), window titlebar actions | Single-column header, safe-area padding, bottom-sheet slot |
| `Kinetik.DataGrid` | Responsive HTML grid with pagination / infinite scroll | High-density multi-sort table with keyboard navigation & export hooks | Thumb-friendly stacked list with swipe actions & tap detail |
| `Kinetik.Action` | Standard button / toolbar action | Compact toolbar action with keyboard shortcut tooltip | Floating Action Button (FAB) / sticky bottom CTA (`>= 48px` target) |
| `Kinetik.Sheet` | Accessible native `<dialog>` modal (`showModal()`, customizable `closeLabel`) | Docked inspector pane / resizable drawer | Gesture-friendly bottom-sheet drawer |
| `Kinetik.StatusBanner` | Non-blocking toast / inline alert | Persistent footer status strip | Offline-first banner (`queuedLabel`) bound to `tauri-plugin-kinetik` queue state |

These primitives complement the existing commerce-domain components: `<DynamicProductConfigurator />`, `<QuoteReceiptCard />`, and `<CheckoutOrchestrator />`.

---

## 4. Pillar C — Enforceable Layout Archetypes

Agents frequently leak mobile patterns into desktop views (or dense multi-pane tables onto small touch screens). Each target environment is mapped to a strict blueprint enforced via **Zod layout archetype contracts**:

| Archetype | Existing Reference App | Required Patterns | Disallowed Patterns |
| --- | --- | --- | --- |
| **Administrative Desktop** | `apps/studio-app` | Multi-pane split views, collapsible navigation sidebar, persistent filter panels, keyboard shortcuts, export actions | Bottom-sheet primary navigation, mandatory swipe gestures, oversized touch-only spacing |
| **Client-Facing Mobile** | `apps/customer-app`, `apps/operator-app` | Bottom-sheet drawers, swipe actions, `>= 48px` touch targets, `PlatformBridge` biometrics/location, offline-first status banner (`tauri-plugin-kinetik`) | Persistent multi-column filter sidebars, hover-only interactions, dense horizontal multi-sort grids |
| **Web Application** | `apps/web` | Progressive disclosure, responsive breakpoints, semantic headings/SEO, fast onboarding & live sandbox | OS-only window chrome, native-only plugin calls without web fallback |

Validating screen definitions against these Zod contracts lets both humans and CI/agents catch platform mismatches before build time.

---

## 5. Pillar D — Agent-First CLI, Config & MCP (`@maetek/kinetik-cli`)

### Declarative Workspace Manifest (`kinetik.config.json`)

```json
{
  "$schema": "https://kinetik.build/schemas/kinetik.config.v1.json",
  "name": "metroride",
  "namespace": "@maetek/kinetik",
  "targets": {
    "web": "apps/web",
    "desktop": "apps/studio-app",
    "mobile": ["apps/customer-app", "apps/operator-app"]
  },
  "shared": {
    "core": "packages/core",
    "tokens": "packages/tokens",
    "ui": "packages/ui"
  },
  "domain": {
    "productsDir": "config/products",
    "ruleSetsDir": "config/rulesets",
    "workflowsDir": "config/workflows"
  }
}
```

### Scaffolding, Validation & Simulation Commands

- `kinetik init` — Generates `kinetik.config.json` and connects tokens/targets.
- `kinetik generate screen <name> --targets web,desktop,mobile` — Scaffolds shared domain logic once alongside target-appropriate UI templates validated against each layout archetype.
- `kinetik validate --json` — Validates products, rulesets, workflows, tokens, and screen archetypes with structured machine-readable error paths for autonomous self-repair.
- `kinetik simulate --json` — Runs `@maetek/kinetik-core` pricing (including `serviceTiers` input validation) and state-machine transitions (including `ASSIGN_OPERATOR`/`UNASSIGN_OPERATOR`) in-process (zero server startup) so agents can verify business rules in milliseconds during code generation.
- `kinetik replay` / `kinetik reconcile` — Deterministically replays pinned rulesets and previews reconciliation reports from the terminal.
- `kinetik tokens build` — Compiles W3C token definitions into CSS, TS, ANSI terminal helpers, icons, and optional SwiftUI/Compose outputs.

### Agent Tooling (`kinetik mcp` & Bundled Skill)

- Every CLI command supports `--json` output so coding agents never need to scrape ANSI terminal formatting.
- A built-in `kinetik mcp` server (and optional companion Agent Skill) exposes 13 tools (9 design-time: `@maetek/kinetik-tokens` catalog, compile-time exhaustive `@maetek/kinetik-ui` component taxonomy, layout archetype rules, domain validators, pricing/workflow simulation, replay, and invariants; plus 4 read-only `kinetik_live_*` tools including compact session listing, `GET /v1/admin/reconciliation` preview, and `MCP_LIVE_API_UNREACHABLE` redacted URL diagnostics) directly to AI developer agents—eliminating prop, token, and workflow hallucinations.

---

## 6. Sequencing & Dependencies

To protect momentum on the initial npm launch, work proceeds strictly in this order:

1. **Priority 1 — Public `0.1.0` npm Release:** Merge PR #1 (with payment audit fixes), rebase `chore/maetek-kinetik-namespace-0.1.0`, and publish all 8 existing `@maetek/kinetik-*` packages at `0.1.0`.
2. **Priority 2 — Post-Release Infrastructure (Item 3):** Add `@maetek/kinetik-eventbus-redis` (distributed multi-instance SSE fan-out) and `.github/workflows/tauri-release.yml` (tag-triggered cross-platform Tauri v2 desktop builds).
3. **Priority 3 — Phase 6 (Agent-First Platform Evolution):**
   - **6A:** `@maetek/kinetik-tokens` — Brand marks, hex palette, W3C JSON/TS tokens, CSS/TS/ANSI/icon emitters (optional SwiftUI/Compose outputs).
   - **6B:** `@maetek/kinetik-ui` v0.2 — `<KinetikTargetProvider />`, adaptive primitives (`Page`, `DataGrid`, `Action`, `Sheet`, `StatusBanner`), and Zod layout archetype contracts.
   - **6C:** `@maetek/kinetik-cli` — `kinetik.config.json` schema, `generate`, `validate --json`, `simulate --json`, `tokens build`, and `kinetik mcp` server / Agent Skill.
4. **Deferred to Last:** Public site hosting & DNS deployment (`kinetik.build`, `docs.kinetik.build`, `studio.kinetik.build`, `api.kinetik.build`).
