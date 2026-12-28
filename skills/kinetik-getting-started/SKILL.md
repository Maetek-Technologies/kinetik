---
name: kinetik-getting-started
description: Start or plan an app on Kinetik (@maetek/kinetik-* npm packages) - decide whether Kinetik fits, choose packages, scaffold kinetik.config.json, connect the kinetik MCP server, and take a first order from quote to payment. Use this whenever someone mentions Kinetik without a narrower task, asks "how do I use Kinetik", wants to build a ride-share, delivery, booking, rental or fulfillment checkout with it, or when kinetik.config.json or an @maetek/kinetik-* dependency is present and you are unsure which Kinetik skill applies.
---

# Getting started with Kinetik

Kinetik handles orders whose price is not final at checkout. It quotes by rules, holds the payment, tracks the work through a workflow, and charges the final amount.

## Does it fit?

| Situation | Use |
| --- | --- |
| The price depends on distance, time, slot, tier or usage, or work happens between payment and completion | Kinetik |
| A standard online store with carts of many products, promotions and an admin | Shopify or Medusa |
| One fixed price and one charge | Stripe alone |

Say so early if it does not fit. Kinetik also does not do driver matching, route planning, driver payouts, or sending email and push messages. The app supplies those.

One session sells one product with a `quantity`. There is no multi-product cart.

## Three definitions drive everything

1. **Product**: what is sold, the inputs the customer fills in, and how it is fulfilled.
2. **RuleSet**: how a quote is calculated.
3. **CheckoutWorkflow**: states, who may move between them, and the effects (hold, capture, refund) each step runs.

These are plain JSON. Keep them in files, validate them, and publish them to the server. Most work on a Kinetik app is changing one of these three, not writing server code.

## Order of work

1. **Scaffold.**

   ```bash
   npx -y @maetek/kinetik-cli init --json
   ```

   This writes `kinetik.config.json` and creates `config/products`, `config/rulesets`, `config/workflows` and `config/screens`.
2. **Model the domain.** Copy the closest starter from the `kinetik-model-domain` skill. It has validated definitions for rides, delivery, bookings, retail and digital goods.
3. **Prove it offline**, before any server exists: `validate --strict`, `simulate`, `simulate --chaos` and `simulate --invariants`. See "The check loop" below.
4. **Run a server** on the memory adapters (`kinetik-backend`).
5. **Build the UI** (`kinetik-frontend`, `kinetik-operator-apps`).
6. **Go to production** with Postgres, Stripe, Redis and a sweeper (`kinetik-production`).

## Packages

These skills describe `@maetek/kinetik-core` 0.14, `-server` 0.15 and `-cli` 0.9 or later. Older versions accept a condition or guard that is not wrapped in `all`, `any` or `not` and treat it as "always", and count each spelling of a slot's time as a separate slot. Upgrade before relying on either.

| Need | Install |
| --- | --- |
| Backend, local | `@maetek/kinetik-core` `@maetek/kinetik-server` `@maetek/kinetik-adapter-memory` `@hono/node-server`, and `@maetek/kinetik-client` for tests |
| Backend, production | also `@maetek/kinetik-adapter-postgres` `@maetek/kinetik-payment-stripe`, and `@maetek/kinetik-eventbus-redis` with more than one instance |
| Any client or script | `@maetek/kinetik-client` |
| React | `@maetek/kinetik-react`, and `@maetek/kinetik-ui` `@maetek/kinetik-tokens` for components |
| Tooling (dev dependency) | `@maetek/kinetik-cli`, command `kinetik` |

Kinetik is pre-1.0 and its packages are released together. Upgrade all `@maetek/kinetik-*` packages at the same time, and read the changelog.

## The check loop

Run this after every change to a definition. It needs no server, network or payment account.

```bash
npx kinetik validate --strict --json
npx kinetik simulate --input sim.json --json
npx kinetik simulate --input sim.json --chaos --json
npx kinetik simulate --input scenarios.json --invariants --json
```

- `simulate` checks prices, roles, guards and state changes. It does **not** run payment, inventory or custom effects.
- `--chaos` runs the real server in memory and injects payment timeouts, then checks that the customer is charged once. It is the one that exercises effects.
- `ok: true` from `--chaos` only means something when `invariants.evaluated` is also `true`.
- Always pass `--json`, so stdout is only JSON.

The `kinetik-model-domain` skill includes `scripts/compose-sim.mjs`, which builds `sim.json` from separate definition files.

## Connect the MCP server

If your agent supports MCP, connect it. The tools return real component props and rule results, so there is no need to guess.

```bash
claude mcp add kinetik -- npx -y @maetek/kinetik-cli mcp
```

Prefer the `*Path` arguments (`productPath`, `ruleSetPath`, `workflowPath`) over pasting JSON. Four `kinetik_live_*` tools read a running server; see `kinetik-diagnose`.

## Which skill next

| Task | Skill |
| --- | --- |
| Design products, choose a vertical, copy a starter | `kinetik-model-domain` |
| Prices, surge, discounts, fees, taxes, service areas | `kinetik-pricing-rules` |
| States, roles, guards, timeouts | `kinetik-workflows` |
| Holds, capture, tips, refunds, cancellation fees, 3-D Secure | `kinetik-payments` |
| Server setup, auth, trust, hooks, Next.js | `kinetik-backend` |
| Customer or admin UI, hooks, components, live updates | `kinetik-frontend` |
| Driver or courier apps, GPS, offline queue, Tauri | `kinetik-operator-apps` |
| Postgres, Stripe, Redis, sweeper, upgrades, publishing | `kinetik-production` |
| An error code, a stuck order, a wrong price | `kinetik-diagnose` |

## Rules that hold everywhere

- Money is an integer in minor units: `$23.68` is `2368`. Never use floats.
- The server decides prices. Customers send `inputs`, never distances, totals or discounts.
- Every record belongs to a tenant. IDs in definitions carry the same `tenantId` the auth layer returns.
- A published workflow or ruleset version never changes. An order finishes on the version it started with.
