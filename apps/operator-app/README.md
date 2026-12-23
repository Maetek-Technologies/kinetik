<img src="../../images/kinetik-mark.png" alt="Kinetik Mark" width="56" />

# `@maetek/kinetik-operator-app` (Tauri v2 Operator / Driver App)

Mobile- and tablet-first Tauri v2 fulfillment app wired to `crates/tauri-plugin-kinetik` for offline-resilient, idempotent state transitions and GPS telemetry streaming.

## Commands

```bash
pnpm --filter @maetek/kinetik-operator-app dev         # Vite dev server (port 1421)
pnpm --filter @maetek/kinetik-operator-app build       # Production Vite bundle
pnpm --filter @maetek/kinetik-operator-app test        # Vitest + RTL tests
pnpm --filter @maetek/kinetik-operator-app tauri dev   # Launch Tauri v2 window
```
