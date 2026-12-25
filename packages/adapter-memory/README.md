# `@maetek/kinetik-adapter-memory`

Zero-setup in-memory storage, payment, and event bus adapters implementing `@maetek/kinetik-core` contracts for local prototyping and automated tests.

## Exports

- `MemoryStorageAdapter` — tenant-isolated in-memory store with deep-clone immutability, slug uniqueness, atomic `operatorClaim` capacity checks in `compareAndSaveSession` (`OPERATOR_AT_CAPACITY`), `getQuotesByIds`, `summarizeSessions`, keyset cursor pagination (`listSessionsPage` with `states`, `productId`, date bounds, and `sortBy: 'updatedAt' | 'createdAt'`; `listCustomersPage`), `dueTimeoutBefore` queries, optimistic definition concurrency (`expectedVersion`, `allowAutoIncrement`), and ruleset/workflow version history.
- `MemoryPaymentAdapter` — simulated payment provider supporting pre-auth holds, `ensureCustomer`, opt-in `autoIncrementAuthorization` (default `false`, `onExceededHold: 'capture_authorized'`), adjusted/immediate captures, releases (`releaseHold` cancels `authorized`, `requires_action` — clearing `clientSecret` — and `failed` intents while preserving `'captured'`), refunds, idempotency keys, and injectable failure hooks.
- `MemoryEventBusAdapter` — in-process session and tenant (`subscribeTenant`) pub/sub event bus with subscriber error isolation, event recording, bounded per-tenant retention (`maxRetainedEvents`, default `2000`), and `listTenantEventsAfter` replay (returning `{ events: [], truncated: true }` when disabled, evicted, or cut off by `limit`).

## License

MIT
