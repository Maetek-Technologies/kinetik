# `@kinetix/customer-app` (Tauri v2 Customer / Rider App)

Responsive desktop & mobile Tauri v2 client built with React 19, Vite 6, `@kinetix/react`, and `@kinetix/ui`.

## Modes

- **Demo Mode (default):** Runs an embedded in-process MetroRide server via `@kinetix/example-rideshare` and includes a **Driver Simulator** bar so you can walk through the entire 5-stage ride-share flow (`Quote → PreAuthHold → DispatchMatch → InProgressMetering → FinalCaptureAndTip`) with live SSE telemetry right in the UI.
- **Live Server Mode:** Connects to an external `@kinetix/server` instance (default `http://localhost:4000`) with auth tokens persisted via `PlatformBridge.vault`.

## Commands

```bash
pnpm --filter @kinetix/customer-app dev     # Start Vite dev server (port 1420)
pnpm --filter @kinetix/customer-app build   # Build production web bundle
pnpm --filter @kinetix/customer-app test    # Run Vitest + RTL tests
pnpm --filter @kinetix/customer-app tauri dev   # Launch Tauri v2 desktop window
```

## Tauri v2 Capabilities

Platform-scoped capability files live under `src-tauri/capabilities/`:
- `default.json` — core IPC
- `mobile.json` — `iOS` and `android`
- `desktop.json` — `macOS`, `windows`, and `linux`
