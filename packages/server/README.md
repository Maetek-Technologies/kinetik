# `@maetek/kinetik-server`

Web-Standard Hono HTTP and SSE server for the Kinetik commerce framework. Runs on Node.js, Bun, Deno, and Cloudflare Workers via standard `Request`/`Response` handlers.

## Highlights

- **REST & SSE Endpoints:** Admin CRUD (`products`, `rulesets`, `workflows`, version history, `inventory`, `customers` with substring `query` & cursor pagination), optimistic concurrency (`If-Match`/`ETag`, CORS `Access-Control-Expose-Headers`), self-service customer profile & PSP provisioning (`GET/PATCH /v1/customers/me`, `POST /v1/customers/me/payment-customer`), anonymous estimates (`POST /v1/quotes/estimate`), quote retrieval (`GET /v1/quotes/:quoteId`), session listing with cursor pagination (`GET /v1/checkout/sessions`), `payment/confirm`, `webhooks/payments` (`200 already_in_progress`), `POST /v1/admin/sweep`, live GPS telemetry, and keep-alive SSE streams (`/stream`, `/v1/admin/events/stream`).
- **Trust Model, Customer Profiles & Multi-IdP Auth:** Zero-dependency Web Crypto `createOidcJwksVerifier` (`RS256`/`ES256`, `requireExpiration: true` default, JWKS caching & rotation refresh), `createMultiIdpAuth` (JIT provisioning + canonical cross-IdP `customerId`), and `createStaticTokenVerifier`. Default `operatorSessionAccess: 'assigned_only'` isolates operators to assigned or claimable sessions (telemetry requires assignment). Sanitized 500 errors with guarded `onError` hook. `PATCH /v1/customers/me` allows updating only `profile` and `savedAddresses` (`403 FORBIDDEN_FIELD` on server-managed fields). Stored `customer.attributes` hydrate `POST /v1/quotes` automatically, and `paymentCustomers.stripe` auto-provisions/forwards as `paymentCustomerId`.
- **Payment Safety, Shortfalls, Refunds & Timeouts:** Compare-and-swap transition leases, post-commit event buffering, multi-intent `context.paymentIntents` ledger, composable `COLLECT_PAYMENT_SHORTFALL` (3-D Secure resumable + `onFailure: 'record_shortfall'`), multi-charge LIFO `REFUND_PAYMENT` with CAS checkpoints, `RECALCULATE_FINAL_QUOTE` (`resolveFinalMetrics` + `allowOperatorMetrics`), `Idempotency-Key` replay, `402 PAYMENT_ACTION_REQUIRED` handling with `pendingPayment`, `502 PAYMENT_CONFIGURATION_ERROR`, declarative state timeouts + `sweepTenant()`/`startSweeper()`, and signature-verified webhook reconciliation.
- **Inventory & Version Pinning:** Atomic `RESERVE_INVENTORY` / `COMMIT_INVENTORY` / `RELEASE_INVENTORY` effects plus immutable workflow and ruleset version pinning.
- **Custom Side Effects:** Register idempotent domain handlers via `customEffectHandlers` (missing handlers return HTTP `500 MISSING_CUSTOM_EFFECT_HANDLER`).

## Usage

```ts
import { MemoryEventBusAdapter, MemoryPaymentAdapter, MemoryStorageAdapter } from '@maetek/kinetik-adapter-memory';
import { Kinetik } from '@maetek/kinetik-server';

const kinetik = new Kinetik({
  storage: new MemoryStorageAdapter(),
  payments: new MemoryPaymentAdapter(),
  eventBus: new MemoryEventBusAdapter(),
  auth: {
    verifyRequest: async () => ({
      userId: 'usr_123',
      role: 'customer',
      tenantId: 'tnt_default',
    }),
  },
});

export default {
  port: 4000,
  fetch: kinetik.fetch,
};
```

## License

MIT
