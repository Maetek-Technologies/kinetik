# Time-slot bookings

Starter: `assets/starters/bookings`

```text
Review -> Confirmed -> Attended | NoShow -> Refunded
   |          |
   v          v
Expired   Cancelled (refunded, place freed)
```

## Read this first: what is and is not enforced

Kinetik keeps an atomic count per slot, so two people cannot take the last place. All spellings of one moment share that count: `2026-03-07T18:00:00Z` and `2026-03-07T10:00:00-08:00` are the same slot.

But Kinetik does not know your timetable. **Any slot it has not seen gets full capacity**, including a time in the past or between two slots, even one millisecond off.

Keep `"format": "date-time"` on `slotStart` in the `inputSchema`. It refuses made-up text and times without a zone, such as `2026-03-07T10:00:00`, which would count as a different slot from the same time with a zone.

The starter closes this with the `elig_slot` rule. It rejects the quote unless the server set `metrics.slotIsOpen` to `true`. The rule fails closed: forget the resolver and nothing can be booked.

```ts
import type { PricingContextResolver } from '@maetek/kinetik-server';

/** Your timetable: every open slot, keyed by the string the app sends. */
declare const timetable: {
  find(productId: string, slotStart: string): Promise<{ localDayOfWeek: number } | null>;
};

export const resolveSlotPricing: PricingContextResolver = async ({ product, inputs, timestamp }) => {
  const slotStart = String(inputs.slotStart);
  const slot = await timetable.find(product.id, slotStart);
  const isFuture = Date.parse(slotStart) > Date.parse(timestamp);
  return {
    metrics: {
      slotIsOpen: slot !== null && isFuture,
      slotDayOfWeek: slot?.localDayOfWeek ?? -1,
    },
  };
};
```

Also not enforced:

| Setting or idea | Reality |
| --- | --- |
| `advanceBookingMinMinutes`, `advanceBookingMaxDays` | Descriptive only. Check them in the resolver, through `slotIsOpen` |
| `timezone` | Descriptive only. Convert in the resolver |
| `slotDurationMinutes` | Descriptive only. A 9:00 booking does not block 9:30 |
| Several consecutive slots | `quantity` means places in **one** slot. Booking 9:00 with quantity 3 does not take 10:00 and 11:00. For courts, rooms and equipment, follow [consecutive-slots.md](consecutive-slots.md) |
| `inputs.slotCount` | Range-checked, but does not change the price or the places taken. Use `quantity`, or the recipe above |

## Decisions in the starter

- **`quantity` is the number of places.** `minBookingSlots` and `maxBookingSlots` limit it when the place is reserved, not when the quote is made.
- **Reserve and capture in one step.** A declined card gives the place back. There is no hold, because bookings are often made more than 7 days ahead, longer than a card hold lasts.
- **Weekend prices use the slot's day**, a metric from the resolver. `env.dayOfWeek` is the day the customer is booking on, not the day of the class.
- **Customers can cancel for 24 hours after booking.** After that, staff cancel with `CANCEL_BY_STAFF` and choose the amount.

## "Free cancellation until 24 hours before"

A guard cannot do this, because guards only know the time since the order entered a state. Use a `CUSTOM` effect placed **before** the refund, and throw a `KinetikWorkflowError`:

```ts
import { KinetikWorkflowError } from '@maetek/kinetik-core';
import type { CustomEffectHandler } from '@maetek/kinetik-server';

/** Workflow: effects: [{ type: 'CUSTOM', params: { name: 'require_notice', hours: 24 } }, REFUND_PAYMENT, RELEASE_INVENTORY] */
export const requireNotice: CustomEffectHandler = async ({ tenantId, session, effect, storage, timestamp }) => {
  const quote = session.quoteId ? await storage.getQuoteById(tenantId, session.quoteId) : null;
  const slotStart = Date.parse(String(quote?.cartContext.inputs.slotStart));
  const noticeMs = Number(effect.params?.hours ?? 24) * 3_600_000;
  if (!(slotStart - Date.parse(timestamp) >= noticeMs)) {
    throw new KinetikWorkflowError('GUARD_FAILED', 'It is too late to cancel this booking online.');
  }
  return { allowed: true };
};
```

The check must come before the refund, and must not share a step with a card payment.

Throw a `KinetikError` type here, not `HttpError` or `Error`. Kinetik reads any other error as "outcome unknown" and locks the booking until the same event is retried.

## Showing availability

`GET /v1/catalog/products/:slug?slotStart=<iso>` returns `inventory: { inStock, available, capacity, sku }` to signed-in callers. The typed client's `getProduct(slug)` has no `slotStart` option, so call the endpoint with `fetch`. Ask only for slots on your timetable.

To close or shrink one slot, set its stock: `client.admin.setStock('slot:<productId>:<slotStart>', 0)`. Any spelling of the time works. In your own code, build the key with `formatSlotSku(productId, slotStart)`; the stored one is UTC with milliseconds.
