# `@maetek/kinetik-client`

Isomorphic TypeScript SDK for **Kinetik** (`@maetek/kinetik-server`), designed for **Tauri v2** desktop/mobile apps, web apps, and server-to-server callers.

Uses only Web-Standard APIs (`fetch`, `ReadableStream`, `TextDecoder`, `AbortController`, `crypto.randomUUID`).

## Features

- Typed methods for health, admin config (`products`, `rulesets`, `workflows` with `If-Match`/ETag optimistic concurrency & version history listing, `sweep()`, inventory `listStock`/`getStock`/`setStock`/`adjustStock`, plus customer search/pagination & identity linking `listCustomers`/`getCustomer`/`upsertCustomer`/`updateCustomer`/`linkCustomerIdentity`/`unlinkCustomerIdentity`/`ensurePaymentCustomer`), self-service customer profile (`getMe`, `updateMe`, `ensurePaymentCustomer`), catalog discovery, quotes (`createQuote`, `estimateQuote`, `getQuote`), checkout sessions (`createSession`, `getSession`, `listSessions` with cursor pagination), transitions (`dispatchEvent`), 3-D Secure completion (`confirmPayment`), and operator telemetry.
- Automatic UUID `Idempotency-Key` generation on `createSession` and `dispatchEvent`.
- Auto-reconnecting `fetch`-based SSE stream subscriptions (`subscribeSession`, `subscribeTenantEvents`) with exponential backoff, `Last-Event-ID` propagation, and `idleTimeoutMs` watchdog (default `45_000`ms, resetting on `: keep-alive` comments).
- Reusable offline sync primitives (`createOfflineCommandQueue`, `flushOfflineQueue`, `classifyOfflineSyncError`) separating permanent vs. transient sync failures for Tauri v2 and mobile clients.
- Structured `KinetikClientError` preserving HTTP status, error `code`, `details`, and validation `issues`.

## License

MIT
