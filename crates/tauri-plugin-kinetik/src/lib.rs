pub mod queue;

pub use queue::{OfflineQueue, QueueRecoveryNotice, QueueStatus, QueuedCommand, QueuedCommandKind};

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Emitter, Manager, Runtime, State,
};

pub const OFFLINE_QUEUE_RECOVERED_EVENT: &str = "kinetik://offline-queue-recovered";

pub struct QueueState {
    pub queue: Mutex<OfflineQueue>,
    pub recovery_notice: Option<QueueRecoveryNotice>,
}

#[tauri::command]
fn enqueue_command(
    state: State<'_, QueueState>,
    command: QueuedCommand,
) -> Result<QueuedCommand, String> {
    let mut guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.enqueue(command)
}

#[tauri::command]
fn list_commands(state: State<'_, QueueState>) -> Result<Vec<QueuedCommand>, String> {
    let guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    Ok(guard.list())
}

#[tauri::command]
fn ack_command(state: State<'_, QueueState>, idempotency_key: String) -> Result<bool, String> {
    let mut guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.ack(&idempotency_key)
}

#[tauri::command]
fn record_command_attempt(
    state: State<'_, QueueState>,
    idempotency_key: String,
    last_error: Option<String>,
) -> Result<Option<QueuedCommand>, String> {
    let mut guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.record_attempt(&idempotency_key, last_error)
}

#[tauri::command]
fn clear_commands(state: State<'_, QueueState>) -> Result<usize, String> {
    let mut guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.clear()
}

#[tauri::command]
fn get_queue_status(state: State<'_, QueueState>) -> Result<QueueStatus, String> {
    let guard = state
        .queue
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    Ok(QueueStatus {
        persistent: guard.is_persistent(),
        recovery_notice: state.recovery_notice.clone(),
    })
}

fn plugin_builder<R: Runtime>() -> Builder<R> {
    Builder::new("kinetik").invoke_handler(tauri::generate_handler![
        enqueue_command,
        list_commands,
        ack_command,
        record_command_attempt,
        clear_commands,
        get_queue_status,
    ])
}

fn register_queue_state<R: Runtime>(
    app: &AppHandle<R>,
    queue: OfflineQueue,
    recovery_notice: Option<QueueRecoveryNotice>,
) {
    if let Some(ref notice) = recovery_notice {
        let _ = app.emit(OFFLINE_QUEUE_RECOVERED_EVENT, notice);
    }
    app.manage(QueueState {
        queue: Mutex::new(queue),
        recovery_notice,
    });
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    plugin_builder()
        .setup(|app, _api| {
            let (queue, recovery_notice) = match app.path().app_data_dir() {
                Ok(dir) => OfflineQueue::open_or_recover(dir.join("kinetik_offline_queue.json"))
                    .unwrap_or_else(|_| (OfflineQueue::in_memory(), None)),
                Err(_) => (OfflineQueue::in_memory(), None),
            };
            register_queue_state(app, queue, recovery_notice);
            Ok(())
        })
        .build()
}

pub fn init_with_path<R: Runtime>(path: PathBuf) -> TauriPlugin<R> {
    plugin_builder()
        .setup(move |app, _api| {
            let (queue, recovery_notice) = OfflineQueue::open_or_recover(path.clone())
                .map_err(|err| Box::new(std::io::Error::other(err)))?;
            register_queue_state(app, queue, recovery_notice);
            Ok(())
        })
        .build()
}
