# `@maetek/kinetik-server`

Web-Standard Hono HTTP and SSE server for the Kinetik commerce framework. Runs on Node.js, Bun, Deno, and Cloudflare Workers via standard `Request`/`Response` handlers.

## Highlights

- **REST & SSE Endpoints:** Admin CRUD (`products`, `rulesets`, `workflows`, `inventory`), catalog lookup, quotes, session listing (`GET /v1/checkout/sessions`, tenant- & actor-scoped), session lifecycle, `payment/confirm`, `webhooks/payments`, live GPS telemetry, and SSE streaming (`/stream`).
- **Payment Safety & 3-D Secure:** Compare-and-swap transition leases, `Idempotency-Key` replay, `402 PAYMENT_ACTION_REQUIRED` handling with `pendingPayment`, and signature-verified webhook reconciliation.
- **Inventory & Version Pinning:** Atomic `RESERVE_INVENTORY` / `COMMIT_INVENTORY` / `RELEASE_INVENTORY` effects plus immutable workflow and ruleset version pinning.
- **Custom Side Effects:** Register idempotent domain handlers via `customEffectHandlers`.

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
