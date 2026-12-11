// Commands that open items with Windows: default apps, Open with, properties and shells.
use super::workers::run_blocking;
use crate::services::{opener, shells};
use tauri::Manager;

#[tauri::command]
pub async fn open_path(path: String) -> Result<(), String> {
    run_blocking(move || opener::open_path(path)).await
}

#[tauri::command]
pub async fn open_path_properties(paths: Vec<String>) -> Result<(), String> {
    run_blocking(move || opener::open_path_properties(paths)).await
}

#[tauri::command]
pub async fn list_open_with_handlers(
    app: tauri::AppHandle,
    path: String,
) -> Result<Vec<opener::OpenWithHandler>, String> {
    let app_local_data = app.path().app_local_data_dir().ok();
    run_blocking(move || opener::list_open_with_handlers(path, app_local_data.as_deref())).await
}

#[tauri::command]
pub async fn open_path_with_handler(path: String, handler_id: String) -> Result<(), String> {
    run_blocking(move || opener::open_path_with_handler(path, handler_id)).await
}

#[tauri::command]
pub async fn open_path_with_dialog(path: String) -> Result<(), String> {
    run_blocking(move || opener::open_path_with_dialog(path)).await
}

#[tauri::command]
pub async fn get_shell_availability() -> shells::ShellAvailability {
    tauri::async_runtime::spawn_blocking(shells::get_shell_availability)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn open_shell(kind: String, path: String) -> Result<(), String> {
    run_blocking(move || shells::open_shell(kind, path)).await
}
