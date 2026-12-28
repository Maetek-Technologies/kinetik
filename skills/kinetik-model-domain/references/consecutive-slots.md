# Bookings that cover several slots

Use this for courts, rooms and equipment, where someone books 9:00-11:00 and that must block 10:00 for everyone else. Kinetik's own reservation takes **one** slot per order, so the rest need custom effects.

Two shortcuts that look right and double-book:

- **A separate product for the longer block.** Stock is counted per product, so both products can sell the same hour.
- **One order per hour.** The orders are not made together. The second can fail after the first is paid.

## Steps

1. **Copy [consecutive-slots.ts](../assets/consecutive-slots.ts)** into the backend and register both handlers:

   ```ts
   import type { CustomEffectHandler } from '@maetek/kinetik-server';

   declare const reserveFollowingSlots: CustomEffectHandler; // from consecutive-slots.ts
   declare const releaseFollowingSlots: CustomEffectHandler;

   export const customEffectHandlers = {
     reserve_following_slots: reserveFollowingSlots,
     release_following_slots: releaseFollowingSlots,
   };
   ```

2. **Product.** One product per court, with `capacityPerSlot: 1`. Set `slotDurationMinutes` to the grid, for example 60. Add `slotCount` to `inputSchema` as a required integer, and set `minBookingSlots` and `maxBookingSlots`.

3. **Workflow.** Reserve in a step of its own, before payment:

   ```json
   {
     "event": "HOLD_SLOTS",
     "target": "AwaitingPayment",
     "allowedActors": ["customer"],
     "effects": [
       { "type": "RESERVE_INVENTORY", "params": { "ttlSeconds": 900 } },
       { "type": "CUSTOM", "params": { "name": "reserve_following_slots" } }
     ]
   }
   ```

   Do not combine it with the payment. After a custom effect has run, a declined card locks the order until payment is tried again.

4. **Every way out needs both** `RELEASE_INVENTORY` and `{ "type": "CUSTOM", "params": { "name": "release_following_slots" } }`: the timeout of `AwaitingPayment`, cancelling before payment, and cancelling after it. The extra slots have no expiry of their own, so without the timeout and a sweeper they stay blocked. Give `AwaitingPayment` a timeout of 900 seconds, the same as `ttlSeconds`.

5. **Price** with `add_per_unit` on `inputs.slotCount`. If the rate changes during a booking, for example at 5pm, have `resolvePricingContext` count `metrics.offPeakSlots` and `metrics.peakSlots`, and add one line for each.

6. **Timetable.** `metrics.slotIsOpen` must be true only if **every** covered slot is open. `slotStart` needs a time zone (`Z` or an offset), so keep its `"format": "date-time"`. The handler also refuses a time without one, because the first and following slots would not share stock.

## Test

`simulate --chaos` cannot run custom effects. Test with the memory adapters:

- 9:00 for two hours, then 10:00 for one hour: the second is refused.
- 10:00 for one hour, then 9:00 for two hours: refused, and 9:00 is free again.
- After expiry and after cancellation, every hour is free.
- Both requests at the same moment: exactly one wins.
