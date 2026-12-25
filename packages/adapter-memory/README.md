# `@maetek/kinetik-adapter-memory`

Zero-setup in-memory storage, payment, and event bus adapters implementing `@maetek/kinetik-core` contracts for local prototyping and automated tests.

## Exports

- `MemoryStorageAdapter` — tenant-isolated in-memory store with deep-clone immutability, slug uniqueness, keyset cursor pagination (`listSessionsPage`, `listCustomersPage`), `dueTimeoutBefore` queries, optimistic definition concurrency (`expectedVersion`, `allowAutoIncrement`), and ruleset/workflow version history.
- `MemoryPaymentAdapter` — simulated payment provider supporting pre-auth holds, `ensureCustomer`, opt-in `autoIncrementAuthorization` (default `false`, `onExceededHold: 'capture_authorized'`), adjusted/immediate captures, releases, refunds, idempotency keys, and injectable failure hooks.
- `MemoryEventBusAdapter` — in-process session and tenant (`subscribeTenant`) pub/sub event bus with subscriber error isolation and event recording.

## License

MIT
