---
name: kinetik-backend
description: Build or extend the server side of a Kinetik app with @maetek/kinetik-server - createKinetikServer configuration, authentication and roles (Clerk, Auth0, OIDC/JWKS, static tokens), tenants, access rules, resolvePricingContext, custom effect handlers, public price estimates, seeding definitions, Next.js/Hono/Bun/Workers mounting, and backend tests with the memory adapters. Use this whenever server code imports an @maetek/kinetik package, or someone asks how to authenticate users, run their own code during an order, or integrate email, dispatch or other services with Kinetik.
---

# Kinetik backend

`createKinetikServer(config)` returns a server with a standard `fetch(request)` method. It reads no environment variables, so pass everything in. Before writing a route, check whether a workflow event or a configuration hook already does the job.

## A complete local server

```ts
import { serve } from '@hono/node-server';
import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import type { CheckoutWorkflow, Product, RuleSet } from '@maetek/kinetik-core';
import {
  createKinetikServer,
  createMultiIdpAuth,
  createStaticTokenVerifier,
} from '@maetek/kinetik-server';

const TENANT = 'tnt_demo';
declare const product: Product; // load these from config/*.json
declare const ruleSet: RuleSet;
declare const workflow: CheckoutWorkflow;

const storage = new MemoryStorageAdapter();
// Seeding on every start is safe: identical content is not published again.
await storage.saveProduct(TENANT, product);
await storage.saveRuleSet(TENANT, ruleSet);
await storage.saveWorkflow(TENANT, workflow);

export const kinetik = createKinetikServer({
  storage,
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  cors: { origins: ['http://localhost:5173'] },
  auth: createMultiIdpAuth({
    storage,
    providers: [
      createStaticTokenVerifier({
        tokens: {
          customer_token: { tenantId: TENANT, role: 'customer', subject: 'usr_customer' },
          operator_token: { tenantId: TENANT, role: 'operator', subject: 'usr_operator' },
          admin_token: { tenantId: TENANT, role: 'admin', subject: 'usr_admin' },
          system_token: { tenantId: TENANT, role: 'system', subject: 'worker' },
        },
      }),
    ],
  }),
  resolvePricingContext: async () => ({ metrics: { distanceMiles: 4, durationMinutes: 12 } }),
  sweeper: { intervalMs: 5_000, tenantIds: [TENANT] },
  onError: (error, context) => console.error(context.method, context.path, error),
});

kinetik.startSweeper(); // the sweeper option alone starts nothing
serve({ fetch: kinetik.fetch, port: 4000 });
```

These tokens are for local use only. Set `onError` from the start: clients get a generic message for a 500, and the real error goes only there.

Bun, Deno and Workers can export `{ fetch: kinetik.fetch }`. In Next.js, use one catch-all route and remove the prefix:

```ts
declare const kinetik: { fetch(request: Request): Response | Promise<Response> };

// app/api/kinetik/[...route]/route.ts, with the client's baseUrl set to '/api/kinetik'
async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = url.pathname.replace(/^\/api\/kinetik/, '') || '/';
  return kinetik.fetch(new Request(url, request));
}

export { handle as DELETE, handle as GET, handle as OPTIONS, handle as PATCH, handle as POST, handle as PUT };
```

On serverless platforms a timer does not survive between requests. Leave out `startSweeper()` and call `POST /v1/admin/sweep` from a scheduled job. Live streams also need a runtime that allows long responses.

## Authentication

The auth layer turns a request into `{ userId, role, tenantId }`. For a real identity provider:

```ts
import { createOidcJwksVerifier } from '@maetek/kinetik-server';

export const verifier = createOidcJwksVerifier({
  provider: 'clerk',
  issuer: 'https://your-app.clerk.accounts.dev',
  jwksUri: 'https://your-app.clerk.accounts.dev/.well-known/jwks.json',
  mapClaims: (claims) => {
    // Read the role from a claim that only your backend can set.
    const role = claims.kinetik_role;
    return {
      tenantId: 'tnt_demo',
      role: role === 'admin' || role === 'operator' ? role : 'customer',
    };
  },
});
```

- Without `mapClaims`, set `defaultTenantId`. Everyone is then a `customer`.
- Never take the role or tenant from something the user can edit, such as a request header or a public profile field.
- `createMultiIdpAuth` with `storage` creates a customer record at first sign-in and links identities. Set `audience` if your provider issues tokens for several apps.
- Give reporting tools the read-only `auditor` role, not `admin`.
- To end live streams when someone loses a role, set both `revalidateStreamAuth` and `streamAuthRecheckSeconds`.

## What the server already protects

Do not build these again, and do not turn them off to make an error go away:

- Customers see only their own orders. Others answer `404`, not `403`, so IDs cannot be probed.
- Operators see orders assigned to them, and open ones they could claim.
- Customers and operators cannot send `metrics`, `environment` or `customer` facts. Without a resolver this answers `403 UNTRUSTED_PRICING_INPUT`; with one, what they send is ignored. The fix is a resolver. `allowClientPricingContext: true` lets customers choose their own price and is only for tests.
- Payment and operator fields cannot be written from payloads or `initialContext`.

## Hooks

| Hook | Use for |
| --- | --- |
| `resolvePricingContext` | Facts for the quote: distance, city time, geofences, membership |
| `resolveFinalMetrics` | Measured usage at the end, for example from GPS. Overrides what the operator sent |
| `authorizeSession` | Narrow access further, for example a driver not approved for an event |
| `resolveSessionMetadata` | Tag new orders, for example with a zone, for filters and reports |
| `customEffectHandlers` | Your code as a workflow step |
| `onError` | Logging and alerts |

`authorizeSession` returning `false` answers `404`. To tell staff why, throw `new HttpError(422, 'DRIVER_NOT_APPROVED', '...')`; customers and operators still see `404`. Use a 4xx status only. A hook that throws anything else answers `500` to everyone and ends live streams, so catch failures of services it calls.

`metadata` is visible to the customer. Do not put fraud flags or internal notes there.

## Custom effects

```ts
import { KinetikError } from '@maetek/kinetik-core';
import type { CustomEffectHandler } from '@maetek/kinetik-server';

declare const loyalty: {
  award(input: { key: string; customerId: string; points: number }): Promise<'ok' | 'account_closed'>;
};

export const awardPoints: CustomEffectHandler = async ({ session, idempotencyKey }) => {
  const paidMinor = Number(session.context.capturedAmountMinor ?? 0);
  const outcome = await loyalty.award({
    key: idempotencyKey ?? session.id, // the handler may run again with the same key
    customerId: session.customerId ?? 'unknown',
    points: Math.floor(paidMinor / 100),
  });
  if (outcome === 'account_closed') {
    throw new KinetikError('LOYALTY_ACCOUNT_CLOSED', 'This loyalty account is closed.');
  }
  return { awarded: true };
};
```

**The type of error you throw decides what happens to the order:**

| Throw | Kinetik understands | Result |
| --- | --- | --- |
| `KinetikError` (answers 400) or `KinetikWorkflowError('GUARD_FAILED', ...)` (answers 422) | It certainly did not happen | The order goes back, and any event is accepted |
| Anything else, including `HttpError` | Unknown | The order is locked until the same event is sent again |

If an earlier effect in the same step already ran and cannot be undone, the order stays locked in both cases. That includes payment effects **and any `CUSTOM` effect that succeeded**. So with `CUSTOM` before `CAPTURE_PAYMENT`, a declined card leaves an order that accepts only the same event: the customer can try another card, but cancelling and timeouts answer `409 TRANSITION_PENDING`. Put custom work in its own step before the payment step, and follow-up work after the payment.

Prefer reacting to events over custom effects when the order does not need the result. Email, analytics and webhooks should not be able to block an order:

```ts
import type { EventBusAdapter } from '@maetek/kinetik-core';

declare const eventBus: EventBusAdapter;
declare function sendEmail(template: string, sessionId: string): Promise<void>;

eventBus.subscribeTenant('tnt_demo', (event) => {
  if (event.type !== 'notification.sent') return;
  const params = event.data.params as { template?: string };
  if (params.template) {
    sendEmail(params.template, event.sessionId).catch((error) => console.error(error));
  }
});
```

Delivery on the bus is best effort. With Redis and several servers, every server receives every event, so run this in one worker or remove duplicates by `event.id`. If something must happen, model it as a state that a worker polls for, as in the digital starter.

## Prices before sign-in

`POST /v1/quotes/estimate` is public by default and calls your resolver, so a paid maps API behind it can be called by anyone. Add rate limiting, or set `publicEstimates: false`. `publicCatalog: true` lets visitors read a reduced product, for showing the form.

## Test the backend

Use the memory adapters and a fixed clock. No network or containers are needed.

```ts
import {
  MemoryEventBusAdapter,
  MemoryPaymentAdapter,
  MemoryStorageAdapter,
} from '@maetek/kinetik-adapter-memory';
import { createKinetikClient } from '@maetek/kinetik-client';
import { createKinetikServer } from '@maetek/kinetik-server';

export function createTestApp() {
  let now = Date.parse('2026-03-02T12:00:00Z');
  const clock = () => new Date(now).toISOString();
  const storage = new MemoryStorageAdapter();
  const payments = new MemoryPaymentAdapter({ now: clock });
  const server = createKinetikServer({
    storage,
    payments,
    eventBus: new MemoryEventBusAdapter(),
    now: clock,
    auth: {
      verifyRequest: (request) => {
        // "customer:ana" and "customer:ben" are two people, so they can compete in a test.
        const token = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
        const [role, userId] = token.split(':');
        if (role !== 'customer' && role !== 'operator' && role !== 'admin') return null;
        return userId ? { userId, role, tenantId: 'tnt_demo' } : null;
      },
    },
  });
  const as = (role: 'customer' | 'operator' | 'admin', userId: string) =>
    createKinetikClient({
      baseUrl: 'http://test',
      tenantId: 'tnt_demo',
      getAuthToken: () => `${role}:${userId}`,
      fetch: async (input, init) => server.fetch(new Request(input, init)),
    });
  return {
    server,
    storage,
    payments,
    as,
    advanceSeconds: (seconds: number) => {
      now += seconds * 1000;
    },
  };
}
```

- For timeouts: `advanceSeconds(301)`, then `await server.sweep('tnt_demo')`.
- For failures: `payments.injectFault({ operation: 'capture', mode: 'indeterminate_after', times: 1 })`, then send the same event again. Kinetik continues the unfinished step, so the customer is charged once.
- Test at least: the wrong customer, the wrong operator, a price sent by the client, and a retry after an unknown payment result.
