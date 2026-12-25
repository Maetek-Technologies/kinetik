# `tauri-plugin-kinetik`

Shared Tauri v2 Rust plugin providing an atomic JSON-persisted, idempotency-key deduplicated FIFO offline command queue for Kinetik operator apps.

## Commands

- `plugin:kinetik|enqueue_command` — Enqueue a `Transition` or `Telemetry` command (deduplicated by `idempotencyKey`).
- `plugin:kinetik|list_commands` — List queued commands in FIFO order.
- `plugin:kinetik|ack_command` — Acknowledge and remove a successfully flushed command.
- `plugin:kinetik|record_command_attempt` — Increment attempt count and persist `lastError` for a queued command.
- `plugin:kinetik|clear_commands` — Clear all pending commands.

## Tests

```bash
cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml
```
