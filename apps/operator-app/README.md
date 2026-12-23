# `@kinetix/operator-app` (Tauri v2 Operator / Driver App)

Mobile- and tablet-first Tauri v2 fulfillment app wired to `crates/tauri-plugin-kinetix` for offline-resilient, idempotent state transitions and GPS telemetry streaming.

## Commands

```bash
pnpm --filter @kinetix/operator-app dev         # Vite dev server (port 1421)
pnpm --filter @kinetix/operator-app build       # Production Vite bundle
pnpm --filter @kinetix/operator-app test        # Vitest + RTL tests
pnpm --filter @kinetix/operator-app tauri dev   # Launch Tauri v2 window
```
