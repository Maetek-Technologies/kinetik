# `@maetek/kinetik-server`

Web-Standard Hono HTTP and SSE server for the Kinetik commerce framework. Runs on Node.js, Bun, Deno, and Cloudflare Workers via standard `Request`/`Response` handlers.

## Highlights

- **REST & SSE Endpoints:** Admin CRUD (`products`, `rulesets`, `workflows`, version history, `inventory`, `customers` with substring `query` & cursor pagination), reporting (`GET /v1/admin/reports/sessions` with per-currency totals and optional `groupBy=operatorId|productId`), optimistic concurrency (`If-Match`/`ETag`, CORS allowing `Last-Event-ID` and exposing `ETag`/`X-Idempotency-Replayed`), server-authored `createdAt`/`createdBy` on rulesets/workflows and `updatedAt`/`updatedBy` on products (client values stripped), self-service customer profile & PSP provisioning (`GET/PATCH /v1/customers/me`, `POST /v1/customers/me/payment-customer`), anonymous estimates (`POST /v1/quotes/estimate`), quote retrieval (`GET /v1/quotes/:quoteId`), session listing with cursor pagination (`GET /v1/checkout/sessions` with `states`, `productId`, date bounds, `sortBy`, and `quoteSummary` hydration via `getQuotesByIds`), `clientTimestamp` on `/events` and `/telemetry`, `payment/confirm`, `webhooks/payments` (`200 already_in_progress`), `POST /v1/admin/sweep`, live GPS telemetry, and keep-alive SSE streams (`/stream`, `/v1/admin/events/stream`, `GET /v1/operator/events/stream` emitting `session.unavailable` when sessions leave operator visibility) with `Last-Event-ID` replay and compact `tenant.snapshot` frames.
- **Trust Model, Roles, Customer Profiles & Multi-IdP Auth:** Zero-dependency Web Crypto `createOidcJwksVerifier` (`RS256`/`ES256`, `requireExpiration: true` default, JWKS caching & rotation refresh), `createMultiIdpAuth` (JIT provisioning + canonical cross-IdP `customerId`; skips customer lookup/auto-provisioning for `'auditor'`), and `createStaticTokenVerifier`. `KinetikAuthRole` adds read-only `'auditor'` (`isAuditReadRole`, `requireAdminRead` for admin reads/reports/SSE, `requireNotAuditor` returning `403 READ_ONLY_ROLE` on mutations; excluded from `isBackOfficeRole`). Default `operatorSessionAccess: 'assigned_only'` isolates operators to assigned or claimable sessions (telemetry requires assignment); optional `maxActiveSessionsPerOperator` (validated as a positive integer; throws `INVALID_CONFIG` otherwise) enforces atomic per-operator limits (`409 OPERATOR_AT_CAPACITY`). Sanitized 500 errors with guarded `onError` hook (also invoked for `PAYMENT_CONFIGURATION_ERROR`, `PAYMENT_INDETERMINATE`, and any `PAYMENT_*` or `WEBHOOK_SIGNATURE_INVALID` `KinetikError` with `cause`). `PATCH /v1/customers/me` allows updating only `profile` and `savedAddresses` (`403 FORBIDDEN_FIELD` on server-managed fields). Stored `customer.attributes` hydrate `POST /v1/quotes` automatically, and `paymentCustomers.stripe` auto-provisions/forwards as `paymentCustomerId`.
- **Payment Safety, Shortfalls, Refunds, Operator Assignment & Timeouts:** Compare-and-swap transition leases, post-commit event buffering, multi-intent `context.paymentIntents` ledger (mirrored during intermediate shortfall/refund checkpoints), composable `COLLECT_PAYMENT_SHORTFALL` (3-D Secure resumable, `onFailure: 'record_shortfall'`, `onRequiresAction: 'wait' | 'record_shortfall'`, `requiresActionTimeoutSeconds` defaulting to `900`s when `onRequiresAction` is `'wait'` and `onFailure: 'record_shortfall'`, and cancel-then-verify via `cancelWaitingPayment` during fallback and CAS-leased reconciliation), multi-charge LIFO `REFUND_PAYMENT` with CAS checkpoints, `APPLY_CANCELLATION_POLICY` (`mode: 'cancel' | 'no_show'`), `UNASSIGN_OPERATOR` and back-office reassignment (`ASSIGN_OPERATOR` `allowReassign`), `RECALCULATE_FINAL_QUOTE` (`resolveFinalMetrics` + `allowOperatorMetrics`), `Idempotency-Key` replay, `402 PAYMENT_ACTION_REQUIRED` handling with `pendingPayment`, `502 PAYMENT_CONFIGURATION_ERROR`, declarative state timeouts + `sweepTenant()`/`startSweeper()`, and signature-verified webhook reconciliation.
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
