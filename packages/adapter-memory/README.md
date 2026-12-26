# `@maetek/kinetik-adapter-memory`

Zero-setup in-memory storage, payment, and event bus adapters implementing `@maetek/kinetik-core` contracts for local prototyping and automated tests.

## Exports

- `MemoryStorageAdapter` — tenant-isolated in-memory store with deep-clone immutability, slug uniqueness, atomic state-filtered `operatorClaim` capacity checks in `compareAndSaveSession` (`includeStates`/`excludeStates`, `OPERATOR_AT_CAPACITY`), isolated monotonic `saveSessionTelemetry` (never bumps `session.revision`, enforces `requireAssignedOperator`) and `clearSessionTelemetry`, `checkHealth`, atomic snapshot-rollback `publishDefinitions`, `getQuotesByIds`, `summarizeSessions` (`tipMinor`, `groupBy: 'operatorId' | 'productId' | 'status' | 'state' | 'day'`, IANA `timeZone` bucketing for `groupBy: 'day'`), keyset cursor pagination (`listSessionsPage` with `states`, `productId`, date bounds, `metadata`/`excludeMetadata`, and `sortBy: 'updatedAt' | 'createdAt'`; `listCustomersPage`), `dueTimeoutBefore` queries, optimistic definition concurrency (`expectedVersion`, `allowAutoIncrement`), and ruleset/workflow version history.
- `MemoryPaymentAdapter` — simulated payment provider supporting pre-auth holds, `ensureCustomer`, opt-in `autoIncrementAuthorization` (default `false`, `onExceededHold: 'capture_authorized'`), adjusted/immediate captures, releases (`releaseHold` cancels `authorized`, `requires_action` — clearing `clientSecret` — and `failed` intents while preserving `'captured'`), refunds, idempotency keys, and injectable failure hooks.
- `MemoryEventBusAdapter` — in-process session and tenant (`subscribeTenant`) pub/sub event bus with subscriber error isolation, event recording, bounded per-tenant retention (`maxRetainedEvents`, default `2000`), and `listTenantEventsAfter` replay (returning `{ events: [], truncated: true }` when disabled, evicted, or cut off by `limit`).

## License

MIT
