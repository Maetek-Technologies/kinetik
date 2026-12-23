# `@maetek/kinetik-example-rideshare` (MetroRide Reference)

Runnable two-sided ride-share reference implementation showcasing:
- **Standard** and **XL** `on_demand_service` product definitions with custom JSON Schema inputs (`origin`, `destination`, `vehicleTier`, `passengerCount`).
- Deterministic 4-phase pricing rules: downtown geofence eligibility, passenger capacity checks, base + per-mile + per-minute rates, peak-hour `1.35x` surge, minimum fare floors, platform fee, and municipal transit tax.
- 5-stage stateful checkout workflow: `Quote → PreAuthHold → DispatchMatch → InProgressMetering → FinalCaptureAndTip` (with cancellation hold release).
- Live SSE session streaming and operator GPS telemetry via `@maetek/kinetik-client`.

## Commands

```bash
pnpm --filter @maetek/kinetik-example-rideshare build   # Build server, demo, and library bundles
pnpm --filter @maetek/kinetik-example-rideshare demo    # Run the in-process two-sided XL walkthrough
pnpm --filter @maetek/kinetik-example-rideshare start   # Start HTTP/SSE server on http://localhost:4000
pnpm --filter @maetek/kinetik-example-rideshare test    # Run Standard & XL integration tests
```

## Demo Bearer Tokens

| Role | Token |
| --- | --- |
| Admin | `Bearer metroride_admin` |
| Rider (Customer) | `Bearer metroride_rider` |
| Driver (Operator) | `Bearer metroride_driver` |
