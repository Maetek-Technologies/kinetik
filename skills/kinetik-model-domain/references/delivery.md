# Delivery (fixed price, courier)

Starter: `assets/starters/delivery`

```text
Quote -> FindingCourier -> CourierAssigned -> InTransit -> Delivered -> Refunded
             |  ^_______________|  |              |
             v       GIVE_UP       v              v
          Cancelled            Cancelled      Returning -> ReturnedToSender -> Refunded
```

## Decisions in the starter

- **The quoted price is final.** `supportsLiveMetering` is `false`, there is no buffer on the hold, and nothing recalculates. A courier's detour is not the customer's cost.
- **Capture on delivery**, with proof required in the payload (`proofUrl`). The proof stays in the order's history.
- **A failed delivery goes through `Returning`** and is still charged, because the courier did the work. Change the effect on `RETURN_TO_SENDER` to `RELEASE_PAYMENT_HOLD` if the business does not charge for it.
- **No cancellation after pickup.** The parcel is in the van, so the way out is `DELIVERY_FAILED`.
- **Cancellation is free for 5 minutes after the hold**, then costs the `cancellationPolicy.feeMinor` once a courier is assigned.

## What the app must add

- **A sweeper**, or `DISPATCH_TIMEOUT` never releases the hold when no courier accepts.
- **`resolvePricingContext`** returning `metrics.distanceMiles` and `environment.geofences.service_area`.
- **Photo upload.** Kinetik stores the URL, not the file.

## Common changes

| Change | How |
| --- | --- |
| Delivery next week | Card holds last about 7 days. Capture at booking and refund on cancellation instead |
| Several stops | One product cannot hold a list of prices per stop. Compute `metrics.stops` on the server and use `add_per_unit` on it |
| Goods plus delivery | Compute the basket total on the server as a metric in minor units and add it with `add_per_unit` at `rateMinor: 1`. Then exclude it from distance multipliers by rule order |
| Heavier parcels | Add a tier, and a `modifiers` rule on `inputs.serviceTier` |
