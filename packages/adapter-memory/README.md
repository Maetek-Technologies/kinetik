# `@maetek/kinetik-adapter-memory`

Zero-setup in-memory storage, payment, and event bus adapters implementing `@maetek/kinetik-core` contracts for local prototyping and automated tests.

## Exports

- `MemoryStorageAdapter` — tenant-isolated in-memory store with deep-clone immutability and slug uniqueness enforcement.
- `MemoryPaymentAdapter` — simulated payment provider supporting pre-auth holds, adjusted/immediate captures, releases, refunds, idempotency keys, and injectable failure hooks.
- `MemoryEventBusAdapter` — in-process per-session pub/sub event bus with subscriber error isolation and event recording.

## License

MIT
