use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
struct VaultState(Mutex<HashMap<String, String>>);

#[derive(Serialize)]
struct PlatformInfo {
    os: &'static str,
    arch: &'static str,
    app: &'static str,
}

#[tauri::command]
fn get_platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        app: "kinetik-customer-app",
    }
}

#[tauri::command]
fn vault_get(state: State<'_, VaultState>, key: String) -> Result<Option<String>, String> {
    let guard = state.0.lock().map_err(|_| "vault mutex poisoned".to_string())?;
    Ok(guard.get(&key).cloned())
}

#[tauri::command]
fn vault_set(state: State<'_, VaultState>, key: String, value: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "vault mutex poisoned".to_string())?;
    guard.insert(key, value);
    Ok(())
}

#[tauri::command]
fn vault_remove(state: State<'_, VaultState>, key: String) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|_| "vault mutex poisoned".to_string())?;
    guard.remove(&key);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(VaultState::default())
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            vault_get,
            vault_set,
            vault_remove,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kinetik Customer application");
}
