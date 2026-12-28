---
name: kinetik-production
description: Take a Kinetik app to production and keep it healthy - Postgres adapter and schema bootstrap, Stripe keys and webhooks, Redis event bus for several instances, the sweeper for timeouts and stuck payments, health probes, publishing price and workflow changes safely, upgrades, rollbacks, CI checks and a go-live checklist. Use this whenever someone deploys, scales, upgrades or releases a Kinetik app, changes prices or workflows on a live system, or asks why timeouts do not fire, live updates are missing between instances, or a publish answers VERSION_CONFLICT.
---

# Kinetik in production

## Server wiring

```ts
import { serve } from '@hono/node-server';
import {
  PostgresStorageAdapter,
  bootstrapKinetikSchema,
  kinetikSchema,
} from '@maetek/kinetik-adapter-postgres';
import { RedisEventBusAdapter } from '@maetek/kinetik-eventbus-redis';
import { StripePaymentAdapter } from '@maetek/kinetik-payment-stripe';
import { type KinetikAuthConfig, createKinetikServer } from '@maetek/kinetik-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import Redis from 'ioredis';

declare const auth: KinetikAuthConfig; // see kinetik-backend

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const db = drizzle(required('DATABASE_URL'), { schema: kinetikSchema });
await bootstrapKinetikSchema(db); // only adds what is missing; safe on every start

const publisher = new Redis(required('REDIS_URL'));

const kinetik = createKinetikServer({
  storage: new PostgresStorageAdapter({ db }),
  payments: new StripePaymentAdapter({
    apiKey: required('STRIPE_SECRET_KEY'),
    webhookSecret: required('STRIPE_WEBHOOK_SECRET'),
  }),
  eventBus: new RedisEventBusAdapter({ publisher, subscriber: publisher.duplicate() }),
  auth,
  cors: { origins: [required('APP_ORIGIN')] },
  sweeper: { intervalMs: 30_000, tenantIds: [required('TENANT_ID')] },
  onError: (error, context) => console.error('kinetik', context, error),
});

kinetik.startSweeper();
const server = serve({ fetch: kinetik.fetch, port: Number(process.env.PORT ?? 4000) });

process.on('SIGTERM', () => {
  kinetik.stopSweeper();
  server.close();
});
```

| Part | Know this |
| --- | --- |
| Postgres | Use a driver with interactive transactions. For Neon, `neon-serverless` over WebSocket, not `neon-http` |
| Redis | Needed as soon as there are two instances. With the memory bus, people connected to another instance see no live updates |
| Sweeper | Safe on every instance. It covers only the tenants listed |
| Stripe | Leave `autoIncrementAuthorization` and `allowOvercapture` off unless Stripe has approved your account |
| Proxy | Do not buffer `text/event-stream`, and allow idle connections longer than the 15-second keep-alive |

## Stripe webhook

1. Add the endpoint `https://<your-server>/v1/webhooks/payments` with the events `payment_intent.amount_capturable_updated`, `payment_intent.succeeded`, `payment_intent.payment_failed` and `payment_intent.canceled`.
2. Pass its signing secret as `webhookSecret`.
3. Let the raw body through unchanged. Body parsers and proxies that rewrite JSON break the signature.

Refunds and disputes made in the Stripe dashboard are not copied into Kinetik. Refund through the workflow.

## The sweeper is not optional

It fires state timeouts and finishes interrupted payments. Without it, holds stay open, tips never settle and stuck orders stay stuck. Where timers do not survive, such as on serverless, call `POST /v1/admin/sweep` with an admin token every minute.

It does not decide everything. Look at this report daily, or alert on it:

```bash
npx kinetik reconcile --url https://api.example.com --token "$KINETIK_ADMIN_TOKEN" --dry-run --json
```

| In the report | Do |
| --- | --- |
| `requires_manual_reconciliation` | Too old to retry safely. Look the payment up in Stripe first |
| `expiringHolds` | Capture or release before the card hold ends |
| `shortfalls` | Work was done but not fully paid. Contact the customer |

Without `--dry-run`, the command resumes payments. Show the user the dry run first and get their approval.

## Health

- `GET /v1/health`: readiness. Answers `503 STORAGE_UNHEALTHY` and names missing tables or columns.
- `GET /v1/health/live`: liveness. Never touches the database, so a database outage does not restart every instance.

## Publish a price or workflow change

Treat it like a deployment: it affects money at once.

1. Raise `version` and run the check loop: `validate --strict`, `simulate`, `simulate --chaos`, `simulate --invariants`.
2. For prices, compare old and new with `simulate --candidate` and show the user the differences.
3. Publish what belongs together in one call, stating the version you started from:

   ```ts
   import type { KinetikClient } from '@maetek/kinetik-client';
   import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';

   export async function publish(
     admin: KinetikClient,
     next: { product: Product; ruleSet: RuleSet; workflow: CheckoutWorkflow },
     live: { product: number; ruleSet: number; workflow: number },
   ) {
     return admin.admin.publishDefinitions({
       products: [{ product: next.product, options: { expectedVersion: live.product } }],
       ruleSet: { ruleSet: next.ruleSet, options: { expectedVersion: live.ruleSet } },
       workflow: { workflow: next.workflow, options: { expectedVersion: live.workflow } },
     });
   }
   ```

4. `409 VERSION_CONFLICT` means someone published in between, and nothing was changed. Read the live version, merge, check again. Do not reach for `allowAutoIncrement`; it overwrites their change.

New orders use the new version. Orders and quotes under way keep the old one. To undo, publish the old content as a new version.

## Upgrade Kinetik

Upgrade all `@maetek/kinetik-*` packages together, and read the changelogs; before 1.0, minor versions can break things. Then, in this order:

1. Run `bootstrapKinetikSchema(db)` from the new version while old servers still run. It only adds.
2. Replace **every** server.
3. Only then publish definitions that use new features. Old servers refuse them.
4. Run `kinetik.auditStoredDefinitions(tenantId)` to list stored workflows and rulesets that today's rules would reject. They keep working.
   - Versions before core 0.14 stored a condition without its `all`/`any`/`not` as `{}`, which means "always". The audit reports such guards as `GUARD_ALWAYS_MATCHES`. Rules are listed only with `{ includeUnconditionalRules: true }`, because base fares often use `{}` on purpose. Run `kinetik validate` on the source files to tell them apart, then publish corrected versions.
   - A guard fixed this way does not reach orders under way. Refuse the event in `authorizeSession` until they finish.

When you come from an older version, also:

- From core 0.12: switch servers quickly, at a time with few pending holds. A 0.12 server that resumes a hold started by a newer one can make a second hold. Before rolling back, let pending transitions finish.
- From core 0.12: workflows with `COLLECT_PAYMENT_SHORTFALL` now save the customer's card. Check the consent text (`kinetik-payments`).
- From core 0.13: a custom storage adapter needs `mergeStockSpellings`, or slot places sold before core 0.14 stop counting.

Rolling back reverses this: first publish definitions the old version understands, then roll servers back.

## CI

```bash
npx kinetik validate --strict --json
npx kinetik simulate --input tests/scenarios.json --invariants --json
npx kinetik simulate --input tests/order.json --chaos --json
```

The commands exit with an error when a check fails. Check that `invariants.evaluated` is `true` in the chaos result, so a run that never reached a payment does not count as a pass.

## Before going live

- [ ] No memory adapters, static tokens or `allowClientPricingContext` in the production build
- [ ] `resolvePricingContext` uses the city's time zone and handles a failing maps API
- [ ] Stripe webhook verified with a 3-D Secure test card, closing the app before returning
- [ ] A test order left alone in every state with a timeout, to see the sweeper act
- [ ] Hold length covers the longest wait between payment and capture
- [ ] Full, partial and after-shortfall refunds tried in Stripe test mode
- [ ] `onError` reaches someone, and the reconciliation report is watched
- [ ] Rate limiting on `POST /v1/quotes/estimate`, or it is turned off
- [ ] Database backups restored once
