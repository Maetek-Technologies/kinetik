# Rides (metered, on demand)

Starter: `assets/starters/rides`

```text
Quote -> FindingDriver -> DriverEnRoute -> DriverArrived -> InProgress -> AwaitingTip -> Completed -> Refunded
             |  ^______________|  |            |  \
             v      GIVE_UP       v            v   NoShow
          Cancelled           Cancelled    Cancelled
```

## Decisions in the starter

- **Hold with a 20% buffer, capture later.** The final fare is unknown at booking. The buffer absorbs small overruns, and `COLLECT_PAYMENT_SHORTFALL` charges the rest as a second payment. Tell customers the hold is larger than the quote, and that their card is saved for that second payment.
- **`COMPLETE_TRIP` recalculates but does not capture.** The payment is captured when the rider submits a tip, or by `TIP_TIMEOUT` after 10 minutes. Capturing at drop-off would leave no way to add the tip to the same payment.
- **The rider sends the tip, not the driver.** Any actor allowed on the transition can set `tipMinor`, so keep it off driver events.
- **Free cancellation counts from when a driver accepted** (`referenceState: "DriverEnRoute"`). Without `referenceState` it counts from the payment hold, which punishes riders for a slow match. If a driver gives up and another accepts, the free window starts again.
- **An early no-show is refused** (`onEarlyNoShow: "reject"`). The default, `release`, ends the ride and drops the hold, so one early tap costs everyone the ride.
- **Peak rules use `[7, 8]` and `[17, 18]`.** `between` includes both ends and `hourOfDay` is a whole hour, so this covers 7:00-8:59 and 17:00-18:59.

## What the app must add

- **A sweeper.** Nothing fires `DISPATCH_TIMEOUT` or `TIP_TIMEOUT` without one. Without a sweeper, a rider who ignores the tip screen is never charged.
- **`resolvePricingContext`** returning `metrics.distanceMiles`, `metrics.durationMinutes`, `environment.hourOfDay` in the **city's** time zone, and `environment.geofences.service_area`. If the geofence is missing, every quote is rejected.
- **Matching.** `EMIT_DISPATCH_EVENT` only announces the ride. Either drivers claim it from their feed, or your dispatcher sends `CLAIM` as `system` with `operatorId`.
- **One ride at a time**: `maxActiveSessionsPerOperator: 1` with `operatorCapacityExcludeStates: ['AwaitingTip']`. Without the exclusion a driver waits for the rider's tip before taking the next ride.
- **Trust in the meter.** `COMPLETE_TRIP` accepts the driver's distance and time. To compute them from GPS instead, use `resolveFinalMetrics` on the server, whose values win over the driver's.

## Common changes

| Change | How |
| --- | --- |
| Fixed fare, no meter | Remove `RECALCULATE_FINAL_QUOTE` and the payload. Capture at `COMPLETE_TRIP` |
| No tips | Point `COMPLETE_TRIP` at `Completed` with recalculate, capture and shortfall effects. Delete `AwaitingTip` |
| Scheduled rides | Card holds last about 7 days, so take the hold near pickup, not at booking |
| Kilometers | Rules can use any metric name, but a driver's reading is only read from `actualDistanceMiles`, `actualDurationMinutes` or `actualMetrics`. Send `actualMetrics: { "distanceKm": 9.8 }`, and change the `payloadSchema` of `COMPLETE_TRIP` to match: `actualMetrics` as an object with `required` and `additionalProperties: false`, so a misspelled metric is refused |
