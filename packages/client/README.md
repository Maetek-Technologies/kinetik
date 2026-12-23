# `@maetek/kinetik-client`

Isomorphic TypeScript SDK for **Kinetix** (`@maetek/kinetik-server`), designed for **Tauri v2** desktop/mobile apps, web apps, and server-to-server callers.

Uses only Web-Standard APIs (`fetch`, `ReadableStream`, `TextDecoder`, `AbortController`, `crypto.randomUUID`).

## Features

- Typed methods for health, admin config (`products`, `rulesets`, `workflows`), catalog discovery, quotes, checkout sessions, transitions, and operator telemetry.
- Automatic UUID `Idempotency-Key` generation on `createSession` and `dispatchEvent`.
- Auto-reconnecting `fetch`-based SSE stream subscription (`subscribeSession`) with exponential backoff and `Last-Event-ID` propagation.
- Structured `KinetixClientError` preserving HTTP status, error `code`, `details`, and validation `issues`.

## License

MIT
