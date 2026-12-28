---
name: kinetik-pricing-rules
description: Write, change, test and explain Kinetik pricing rules (RuleSet JSON) - base rates, per-mile or per-unit charges, surge and peak hours, discounts, promo codes, loyalty tiers, minimum fares, fees, taxes, geofences and eligibility. Use this whenever a Kinetik price needs to be added, adjusted, debugged or compared with a proposed change, when evaluatePricing, resolvePricingContext, quote.trace or a file in config/rulesets is involved, or when someone asks why a quote came out as it did or was rejected.
---

# Kinetik pricing rules

A ruleset turns facts into an itemized quote. It is pure: the same product, facts and rules always give the same result, so every change can be tested offline.

## How a quote is built

Phases always run in this order. Inside a phase, rules run by ascending `priority`.

| Phase | Allowed actions | Use for |
| --- | --- | --- |
| `eligibility` | only `reject` | Service area, capacity, opening hours. All reasons are collected, then pricing stops |
| `base_rate` | the pricing actions | What the thing costs |
| `modifiers` | the pricing actions | Surge, discounts, minimum and maximum |
| `fees_and_taxes` | the pricing actions | Booking fees, then taxes |

| Action | Fields | Note |
| --- | --- | --- |
| `reject` | `code`, `message` | The customer sees the message |
| `add_fixed` | `code`, `label`, `amountMinor` | Negative amounts are allowed, for fixed discounts |
| `add_per_unit` | `code`, `label`, `fact`, `rateMinor`, `minUnits?`, `maxUnits?` | **Fails if the fact is missing or not a number** |
| `multiply_subtotal` | `code`, `label`, `factor` | Applies to everything so far. `0.9` is 10% off |
| `add_percentage` | `code`, `label`, `rate`, `basis?` | `rate: 0.08` is 8%. `basis: "subtotal"` leaves fees out of the tax base |
| `enforce_minimum`, `enforce_maximum` | `code`, `label`, `minAmountMinor` / `maxAmountMinor` | Give it the highest `priority` number in `modifiers` |

Amounts are integers in minor units. Kinetik guarantees that line items add up to `totalMinor`.

## Facts a rule can read

| Path | Set by |
| --- | --- |
| `inputs.*` | The customer |
| `quantity` | The customer |
| `promoCodes.0` | The customer. It is an array, so read positions |
| `metrics.*` | Your server (`resolvePricingContext`) |
| `env.hourOfDay` (0-23), `env.dayOfWeek` (0-6), `env.demandRatio`, `env.region`, `env.geofences.*`, `env.timestamp` | Your server; `timestamp` is automatic |
| `customer.*` | The stored customer record's `attributes`, plus your server |
| `product.*` | The current product record |

Anything the customer sets must not lower the price unless you check it. Put distance, age, membership and discounts in `metrics` or `customer`.

The environment uses the prefix `env.` in rules but the key `environment` in simulation input and in the resolver.

**Rules cannot read the running total.** "Free shipping over $100" or "10% off orders above $50" cannot be a condition. Compute the threshold on the server as a metric.

## Conditions

Combine with `all`, `any` and `not`. An empty object `{}` at the top level always matches.

**The top level must be `all`, `any`, `not` or `{}`.** Anything Kinetik would misread fails with `MALFORMED_CONDITION`: a bare condition such as `{ "fact": ..., "operator": ... }`, an unknown operator, `{}` inside a group, or any extra key, comments included.

```json
{
  "all": [
    { "fact": "inputs.vehicleTier", "operator": "eq", "value": "xl" },
    { "any": [
      { "fact": "env.hourOfDay", "operator": "between", "value": [7, 8] },
      { "fact": "env.hourOfDay", "operator": "between", "value": [17, 18] }
    ] },
    { "not": { "fact": "customer.loyaltyTier", "operator": "eq", "value": "platinum" } }
  ]
}
```

Operators: `eq` `neq` `gt` `gte` `lt` `lte` `in` `not_in` `between` `exists` `within_polygon` `within_radius_km`. Compare two facts with `valueFromFact` in place of `value`.

Mistakes that pass validation but price wrongly:

- **An empty list, `{ "all": [] }` or `{ "any": [] }`, always matches.** Watch for this when code builds the list.
- **`evaluatePricing` does not check conditions**, because it also prices old stored versions. In a test, call `validateRuleSet` on the ruleset first.
- **`between` includes both ends.** For 7:00-8:59 use `[7, 8]`. `[7, 9]` also covers 9:00-9:59.
- **A missing fact makes a condition false, silently.** A surge rule on a misspelled fact never fires. A rule that rejects `metrics.distanceMiles > 50` lets everyone through when the metric is missing. Write safety rules so that missing data rejects: `not` + `within_polygon`, or `not` + `eq true`.
- **`neq` and `not_in` match when the fact is missing.**
- **Order matters.** A 10% discount before surge and after surge give the same number, but a fixed amount does not. Set priorities on purpose, in steps of 10.
- **A minimum fare before a discount** lets the discount go below the minimum.

The examples below are single conditions. Put them inside a group.

Geofences: `value` is a fact path, `{ "fact": "inputs.origin", "operator": "within_polygon", "value": "env.geofences.downtown" }`, or a list of points. Radius: `{ "center": { "lat": 37.77, "lng": -122.42 }, "radiusKm": 5 }`.

Promo code: `{ "all": [{ "fact": "promoCodes.0", "operator": "in", "value": ["SPRING10"] }] }`. Kinetik does not limit how often a code is used. For single-use codes, check them on the server and set a metric.

Members: `{ "all": [{ "fact": "customer.membership", "operator": "eq", "value": "gold" }] }`. The value comes from the stored customer's `attributes`, which only staff can set: `client.admin.updateCustomer(id, { attributes: { membership: 'gold' } })`. A customer who sends it themselves is refused or ignored.

Taxes: `add_percentage` in `fees_and_taxes` adds tax **on top**. Kinetik has no tax-inclusive mode. If the advertised price must include VAT, enter net rates and check the rounded totals. A tip is added after tax and is not taxed.

## Supply the server facts

```ts
import type { PricingContextResolver } from '@maetek/kinetik-server';

declare const maps: {
  route(from: unknown, to: unknown): Promise<{ miles: number; minutes: number }>;
};
const CITY_TIME_ZONE = 'America/Los_Angeles';
const downtown = [
  { lat: 37.7, lng: -122.52 },
  { lat: 37.7, lng: -122.36 },
  { lat: 37.82, lng: -122.36 },
  { lat: 37.82, lng: -122.52 },
];

function cityClock(timestamp: string): { hourOfDay: number; dayOfWeek: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CITY_TIME_ZONE,
    hour: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(timestamp));
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    hourOfDay: Number(read('hour')),
    dayOfWeek: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(read('weekday')),
  };
}

export const resolvePricingContext: PricingContextResolver = async ({ inputs, timestamp }) => {
  const route = await maps.route(inputs.origin, inputs.destination);
  return {
    metrics: { distanceMiles: route.miles, durationMinutes: route.minutes },
    environment: { ...cityClock(timestamp), geofences: { downtown } },
  };
};
```

Pass it to `createKinetikServer`. It runs for estimates as well as quotes, so it must handle visitors who are not signed in. Do not use the server's local hour: servers usually run in UTC.

## Test a change

1. **One price.** `npx kinetik simulate --input sim.json --json`, or the MCP tool `kinetik_simulate_pricing`. Read `quote.trace`: each entry says whether a rule matched and the subtotal before and after.
2. **A matrix.** `npx kinetik simulate --input scenarios.json --invariants --json`. Each scenario may set `expectEligible`, `minTotalMinor` and `maxTotalMinor`. `options.monotonicity` checks that one scenario costs more than another.
3. **Old against new**, before publishing:

   ```bash
   npx kinetik simulate --input scenarios.json --candidate rules-v2.json --max-delta-percent 15 --json
   ```

   Here `scenarios.json` holds the current ruleset. Report which scenarios changed and by how much.
4. **Real orders.** `npx kinetik replay --url <api> --token <admin token> --session <id> --candidate rules-v2.json --json` prices a past order with the new rules.

Give every scenario an exact total (`minTotalMinor` equal to `maxTotalMinor`), worked out by hand. A rule that always or never matches still gives a plausible price, and only an exact total exposes it.

Cover at least: the cheapest order, a typical one, each tier, both edges of every time window, and every rejection. Keep the scenario file in the repository and run it in CI.

## Publishing

- Changed content needs a new `version`. Publishing identical content again does nothing, so seeding on every start is safe.
- Quotes already given keep their ruleset version, including the final price of a metered order. A new price applies to new quotes only.
- When a metered order is recalculated, it reuses the quoted hour, weekday, demand and geofences. A ride quoted at 16:55 never picks up the 17:00 surge.
- To undo a change, publish the old rules again as the newest version.

See `kinetik-production` for publishing without overwriting a colleague's change.
