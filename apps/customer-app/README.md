<img src="../../images/kinetik-mark.png" alt="Kinetik Mark" width="56" />

# `@maetek/kinetik-customer-app` (Tauri v2 Customer / Rider App)

Responsive desktop & mobile Tauri v2 client built with React 19, Vite 6, `@maetek/kinetik-react`, and `@maetek/kinetik-ui`.

## Modes

- **Demo Mode (default):** Runs an embedded in-process MetroRide server via `@maetek/kinetik-example-rideshare` and includes a **Driver Simulator** bar so you can walk through the entire 5-stage ride-share flow (`Quote → PreAuthHold → DispatchMatch → InProgressMetering → FinalCaptureAndTip`) with live SSE telemetry right in the UI.
- **Live Server Mode:** Connects to an external `@maetek/kinetik-server` instance (default `http://localhost:4000`) with auth tokens persisted via `PlatformBridge.vault`.

## Commands

```bash
pnpm --filter @maetek/kinetik-customer-app dev     # Start Vite dev server (port 1420)
pnpm --filter @maetek/kinetik-customer-app build   # Build production web bundle
pnpm --filter @maetek/kinetik-customer-app test    # Run Vitest + RTL tests
pnpm --filter @maetek/kinetik-customer-app tauri dev   # Launch Tauri v2 desktop window
```

## Tauri v2 Capabilities

Platform-scoped capability files live under `src-tauri/capabilities/`:
- `default.json` — core IPC
- `mobile.json` — `iOS` and `android`
- `desktop.json` — `macOS`, `windows`, and `linux`
