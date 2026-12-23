use serde::Serialize;

#[derive(Serialize)]
struct StudioInfo {
    name: &'static str,
    domain: &'static str,
    api_default: &'static str,
}

#[tauri::command]
fn get_studio_info() -> StudioInfo {
    StudioInfo {
        name: "Kinetix Studio",
        domain: "kinetik.build",
        api_default: "https://api.kinetik.build",
    }
}

#[tauri::command]
fn validate_bundle_json(raw: String) -> Result<bool, String> {
    serde_json::from_str::<serde_json::Value>(&raw)
        .map(|_| true)
        .map_err(|err| format!("invalid JSON bundle: {err}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_studio_info,
            validate_bundle_json,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kinetix Studio application");
}
