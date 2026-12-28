---
name: kinetik-model-domain
description: Design the Kinetik product, ruleset and workflow definitions for a business - ride-share or taxi, courier and delivery, time-slot bookings (classes, appointments, courts, tours), retail with stock, and digital goods or licenses. Ships validated JSON starters to copy for each. Use this whenever someone is building or planning any of these on Kinetik, writes files in config/products, config/rulesets or config/workflows, asks which archetype or inputSchema to use, or asks whether Kinetik can handle their type of business, even if they only describe the business and not the JSON.
---

# Modeling a business in Kinetik

Start from a starter, not a blank file. Each one passes strict validation, simulation and payment-failure tests, and encodes decisions that are easy to get wrong.

## Pick the archetype

Choose by what is limited and what the final price depends on, not by the industry name.

| Archetype | Choose it when | Starter | Read |
| --- | --- | --- | --- |
| `on_demand_service` | Someone goes and does it: a driver, courier or technician. The price may change with usage | `rides`, `delivery` | [rides](references/rides.md), [delivery](references/delivery.md) |
| `time_slot_resource` | A time slot with limited places is sold | `bookings` | [bookings](references/bookings.md) |
| `physical` | Units of stock are sold | `retail` | [retail](references/retail.md) |
| `digital` | Something is granted: a key, a download, access | `digital` | [digital](references/digital.md) |

Read the reference for your vertical before editing the starter. It lists what the framework does not enforce.

Mixed cases:

- **Courts, rooms or equipment booked for one or more hours**: `time_slot_resource`, plus the recipe in [consecutive-slots.md](references/consecutive-slots.md). Kinetik alone reserves only the first hour.
- **A technician visit at a booked time**: `on_demand_service` with the time as an input, or `time_slot_resource` if places per slot matter more than who attends. One product cannot do both; pick the constraint that hurts most when broken.
- **Food delivery**: `delivery` for the trip. Kinetik has no cart of menu items, so price the basket elsewhere and pass its total as a server-computed metric.

## Copy a starter

Each folder in [assets/starters](assets/starters) has:

| File | Goes to |
| --- | --- |
| `product.json` | `config/products/` |
| `ruleset.json` | `config/rulesets/` |
| `workflow.json` | `config/workflows/` |
| `run.json` | keep with your tests: one order, start to finish |
| `scenarios.json` | keep with your tests: a price matrix |

Then:

1. Replace `tnt_demo`, the IDs, the slug, names, currency and amounts. The product's `defaultRuleSetId` and `defaultWorkflowId` must match the other two files, and customers can only use those defaults.
2. Rename states and events to the words the business uses. They appear in the UI, reports and history.
3. Update `run.json` and `scenarios.json` in the same change, so they keep describing the real business.
4. Check it:

   ```bash
   node scripts/compose-sim.mjs --product config/products/ride.json --ruleset config/rulesets/ride.json \
     --workflow config/workflows/ride.json --with tests/ride-run.json --out /tmp/sim.json
   npx kinetik validate --strict --json
   node <kinetik-pricing-rules skill>/scripts/check-conditions.mjs config/rulesets config/workflows
   npx kinetik simulate --input /tmp/sim.json --json
   npx kinetik simulate --input /tmp/sim.json --chaos --json
   ```

   Compose again with `scenarios.json` for `simulate --invariants`. The script is in this skill's [scripts](scripts/compose-sim.mjs) folder.

## Questions to settle with the user

The answers change the workflow, so ask before building:

1. Is the final price known at checkout? If not, what changes it, and who measures that?
2. When should money move: at checkout, or after the work? How long can the gap be? Card holds usually last about 7 days.
3. Who may cancel, until when, and what does it cost?
4. What happens when nobody accepts the job, the customer does not pay, or does not turn up?
5. Can work be refunded in part? Does stock come back?

## Designing the product

- `inputSchema` is what the customer fills in. Mark fields `required`, and set `additionalProperties: false` so typos fail.
- Everything in `inputs` is chosen by the customer. A price may depend on a choice such as a tier. It must not depend on a claim such as distance, age or membership; those are `metrics` or `customer` facts that the server computes.
- `requiresOriginDestination: true` needs `origin` and `destination` in `inputSchema.properties`.
- `serviceTiers` needs a `vehicleTier` or `serviceTier` input. Any other field name fails.
- `slug` is lowercase kebab-case and unique per tenant.
- Changing a product affects orders already under way, because products are not pinned. Put prices in the ruleset, which is pinned.
- One product per thing with its own stock or its own rules. Sizes with separate stock are separate products.

For the details of the other two definitions, use `kinetik-pricing-rules` and `kinetik-workflows`.
