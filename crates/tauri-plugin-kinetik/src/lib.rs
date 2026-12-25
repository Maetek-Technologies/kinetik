pub mod queue;

pub use queue::{OfflineQueue, QueuedCommand, QueuedCommandKind};

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime, State,
};

pub struct QueueState(pub Mutex<OfflineQueue>);

#[tauri::command]
fn enqueue_command(
    state: State<'_, QueueState>,
    command: QueuedCommand,
) -> Result<QueuedCommand, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.enqueue(command)
}

#[tauri::command]
fn list_commands(state: State<'_, QueueState>) -> Result<Vec<QueuedCommand>, String> {
    let guard = state
        .0
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    Ok(guard.list())
}

#[tauri::command]
fn ack_command(state: State<'_, QueueState>, idempotency_key: String) -> Result<bool, String> {
    let mut guard = state
        .0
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
        .0
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.record_attempt(&idempotency_key, last_error)
}

#[tauri::command]
fn clear_commands(state: State<'_, QueueState>) -> Result<usize, String> {
    let mut guard = state
        .0
        .lock()
        .map_err(|_| "offline queue mutex poisoned".to_string())?;
    guard.clear()
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("kinetik")
        .invoke_handler(tauri::generate_handler![
            enqueue_command,
            list_commands,
            ack_command,
            record_command_attempt,
            clear_commands,
        ])
        .setup(|app, _api| {
            let queue = match app.path().app_data_dir() {
                Ok(dir) => OfflineQueue::open(dir.join("kinetik_offline_queue.json"))
                    .unwrap_or_else(|_| OfflineQueue::in_memory()),
                Err(_) => OfflineQueue::in_memory(),
            };
            app.manage(QueueState(Mutex::new(queue)));
            Ok(())
        })
        .build()
}

pub fn init_with_path<R: Runtime>(path: PathBuf) -> TauriPlugin<R> {
    Builder::new("kinetik")
        .invoke_handler(tauri::generate_handler![
            enqueue_command,
            list_commands,
            ack_command,
            record_command_attempt,
            clear_commands,
        ])
        .setup(move |app, _api| {
            let queue = OfflineQueue::open(path.clone())
                .map_err(|err| Box::new(std::io::Error::new(std::io::ErrorKind::Other, err)))?;
            app.manage(QueueState(Mutex::new(queue)));
            Ok(())
        })
        .build()
}
