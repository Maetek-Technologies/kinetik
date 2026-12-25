<img src="../../images/kinetik-mark.png" alt="Kinetik Mark" width="56" />

# `@maetek/kinetik-studio-app` (Kinetik Studio · `studio.kinetik.build`)

Desktop-first Tauri v2 & web authoring workspace for visually configuring Kinetik commerce schemas:

- **Product Builder:** Edit `Product` metadata and custom `inputSchema` fields with live `<DynamicProductConfigurator />` preview.
- **Rule Sandbox:** Toggle rules, adjust peak surge factors, test geofences/tiers locally in real time via `@maetek/kinetik-core`'s `evaluatePricing()`, and inspect the full execution trace.
- **Workflow Graph Editor:** Visual SVG state graph with live structural diagnostics from `validateWorkflowGraph()`.
- **Mobile Simulator:** Embedded ephemeral `@maetek/kinetik-server` phone preview running `<CheckoutOrchestrator />`.
- **Export & Publish:** Export the complete JSON bundle or publish directly to `http://localhost:4000` / `https://api.kinetik.build` with `allowAutoIncrement` version syncing across `If-Match`/`ETag` optimistic concurrency.

## Commands

```bash
pnpm --filter @maetek/kinetik-studio-app dev         # Start Vite dev server (port 1422)
pnpm --filter @maetek/kinetik-studio-app build       # Build web bundle for studio.kinetik.build
pnpm --filter @maetek/kinetik-studio-app test        # Run Vitest + RTL tests
pnpm --filter @maetek/kinetik-studio-app tauri dev   # Launch Tauri v2 desktop window
```
