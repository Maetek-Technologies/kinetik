# `@maetek/kinetik-client`

Isomorphic TypeScript SDK for **Kinetik** (`@maetek/kinetik-server`), designed for **Tauri v2** desktop/mobile apps, web apps, and server-to-server callers.

Uses only Web-Standard APIs (`fetch`, `ReadableStream`, `TextDecoder`, `AbortController`, `crypto.randomUUID`).

## Features

- Typed methods for health, admin config (`products`, `rulesets`, `workflows` with `If-Match`/ETag optimistic concurrency & version history listing, `sweep()`, `getSessionReport()`, `getReconciliationReport()`/`runReconciliation()`, `replaySession()`, inventory `listStock`/`getStock`/`setStock`/`adjustStock`, plus customer search/pagination & identity linking `listCustomers`/`getCustomer`/`upsertCustomer`/`updateCustomer`/`linkCustomerIdentity`/`unlinkCustomerIdentity`/`ensurePaymentCustomer`), self-service customer profile (`getMe`, `updateMe`, `ensurePaymentCustomer`), catalog discovery, quotes (`createQuote`, `estimateQuote`, `getQuote`), checkout sessions (`createSession`, `getSession`, `listSessions` with cursor pagination, filters `state`/`states`/`status`/`customerId`/`operatorId`/`productId`/`hasPendingTransition`/`paymentStatus`/`createdAfter`/`createdBefore`/`updatedAfter`/`updatedBefore`, and `sortBy: 'updatedAt' | 'createdAt'`), transitions (`dispatchEvent`), 3-D Secure completion (`confirmPayment`), and operator telemetry.
- Automatic UUID `Idempotency-Key` generation on `createSession` and `dispatchEvent`.
- Auto-reconnecting `fetch`-based SSE stream subscriptions (`subscribeSession`, `subscribeTenantEvents`, `subscribeOperatorEvents`) with exponential backoff, `Last-Event-ID` propagation, and `idleTimeoutMs` watchdog (default `45_000`ms, resetting on `: keep-alive` comments).
- Reusable offline sync primitives (`createOfflineCommandQueue`, `createTauriOfflineQueueBridge`, `isTauriRuntime`, `TauriInvokeFn`, `TauriOfflineQueueBridge`, `QueueStatus`, `QueueRecoveryNotice` with `null` when no recovery occurred, `flushOfflineQueue`, `FlushResult`, `classifyOfflineSyncError`) for Tauri v2 and mobile clients. `flushOfflineQueue` forwards `command.createdAt` as `clientTimestamp` on both `dispatchEvent` and `publishTelemetry` and returns `flushedCommands` (cloned in FIFO order) alongside `flushed`, `remaining`, and `dropped`. `classifyOfflineSyncError` treats `INVALID_RESPONSE` and `REQUEST_FAILED` (alongside non-`KinetikClientError` errors and transient `409` conflict codes) as transient; permanent errors on `transition` commands drop remaining queued commands for that `sessionId` by default (`dropSessionOnPermanentError`), whereas permanent errors on `telemetry` commands drop only that telemetry command. When using the Tauri plugin, `kinetik://offline-queue-recovered` emits during plugin `setup()` before WebView JS listeners exist (Rust-side listeners registered before plugin init can observe it), so frontend apps **MUST** call `bridge.getQueueStatus()` (or `invoke('plugin:kinetik|get_queue_status')`) on mount and inspect `status.recoveryNotice`.
- Structured `KinetikClientError` preserving HTTP status, error `code`, `details`, and validation `issues`. Response parsing enforces a strict error envelope (`payload.ok === false` with string `error.code` and `error.message`), otherwise throwing `REQUEST_FAILED` (or `INVALID_RESPONSE` for non-JSON bodies).

## License

MIT
