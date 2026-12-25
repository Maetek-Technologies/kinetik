<img src="../../images/kinetik-mark.png" alt="Kinetik Mark" width="56" />

# `@maetek/kinetik-customer-app` (Tauri v2 Customer / Rider App)

Responsive desktop & mobile Tauri v2 client built with React 19, Vite 6, `@maetek/kinetik-react`, and `@maetek/kinetik-ui`.

## Modes & Features

- **Demo Mode (default):** Runs an embedded in-process MetroRide server via `@maetek/kinetik-example-rideshare` (seeded with `metrorideDemoCustomer`) and includes a **Driver Simulator** bar to walk through the 5-stage ride-share flow (`Quote → PreAuthHold → DispatchMatch → InProgressMetering → FinalCaptureAndTip`) with live SSE telemetry right in the UI.
- **Live Server Mode:** Connects to an external `@maetek/kinetik-server` instance (default `https://api.kinetik.build`, quick preset for `http://localhost:4000`) with auth tokens persisted via `PlatformBridge.vault`.
- **Interactive Route Map & Presets:** Click-to-place pickup/dropoff pins on `RouteCanvas`, `Set Pickup Pin` / `Set Dropoff Pin` toggles, and SF route presets (*Downtown → Financial District*, *Mission → Ferry Building*, *SFO Airport (Outside Geofence)*).
- **Customer Profile & Saved Places:** Powered by `useCustomer()`, displaying profile info, loyalty tier, linked IdP badges, one-click saved address pins, and `Save Current Pickup` persistence via `PATCH /v1/customers/me`.
- **Trip History & Receipt Deltas:** Powered by `useCheckoutSessions()` (with cursor pagination), letting riders reopen active, completed, or `Refunded` trips with **Initial Quote vs. Final Captured** deltas, multi-intent shortfall captures, refund totals, and cancellation fee summaries.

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
