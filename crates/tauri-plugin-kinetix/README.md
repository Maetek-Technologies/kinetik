# `tauri-plugin-kinetix`

Shared Tauri v2 Rust plugin providing an atomic JSON-persisted, idempotency-key deduplicated FIFO offline command queue for Kinetix operator apps.

## Commands

- `plugin:kinetix|enqueue_command` — Enqueue a `Transition` or `Telemetry` command (deduplicated by `idempotencyKey`).
- `plugin:kinetix|list_commands` — List queued commands in FIFO order.
- `plugin:kinetix|ack_command` — Acknowledge and remove a successfully flushed command.
- `plugin:kinetix|clear_commands` — Clear all pending commands.

## Tests

```bash
cargo test --manifest-path crates/tauri-plugin-kinetix/Cargo.toml
```
