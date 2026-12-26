# `tauri-plugin-kinetik`

Shared Tauri v2 Rust plugin providing an atomic JSON-persisted, idempotency-key deduplicated FIFO offline command queue for Kinetik operator apps.

## Commands

- `plugin:kinetik|enqueue_command` — Enqueue a `Transition` or `Telemetry` command (deduplicated by `idempotencyKey`).
- `plugin:kinetik|list_commands` — List queued commands in FIFO order.
- `plugin:kinetik|ack_command` — Acknowledge and remove a successfully flushed command.
- `plugin:kinetik|record_command_attempt` — Increment attempt count and persist `lastError` for a queued command.
- `plugin:kinetik|clear_commands` — Clear all pending commands.
- `plugin:kinetik|get_queue_status` — Return `QueueStatus` (`{ persistent, recoveryNotice }`, camelCase with `null` for `None`; `QueueRecoveryNotice` contains `{ recoveredAtMs, backupPath, reason }`).

## Corrupt Queue Recovery & Events

On startup, `OfflineQueue::open_or_recover` detects corrupt or unreadable queue files, renames them to `<stem>.corrupt.<unix_ms>.json` (appending a numeric suffix if that name exists), resets the active queue file to `[]` while keeping persistence enabled, and emits the `kinetik://offline-queue-recovered` event with the `QueueRecoveryNotice` payload.

> **WebView Startup Timing:** `kinetik://offline-queue-recovered` is emitted during Tauri plugin `setup()` before WebView JS listeners exist. Rust-side listeners registered before plugin initialization can observe the event directly, whereas frontend apps **MUST** call `bridge.getQueueStatus()` (or `invoke('plugin:kinetik|get_queue_status')`) on mount and inspect `status.recoveryNotice` to handle recovery notices.

## Permissions & Client Bridge

The `default` permission set enables `allow-get-queue-status` alongside the other command permissions (`allow-enqueue-command`, `allow-list-commands`, `allow-ack-command`, `allow-record-command-attempt`, `allow-clear-commands`).

In JavaScript/TypeScript apps, `@maetek/kinetik-client` exports `createTauriOfflineQueueBridge` and `isTauriRuntime` to integrate this plugin with the client offline queue.

## Tests

```bash
cargo test --manifest-path crates/tauri-plugin-kinetik/Cargo.toml
```
