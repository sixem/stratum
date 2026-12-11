// The WebView provides physical client coordinates for either a mouse or keyboard anchor.
use super::workers::run_blocking;
use crate::platform::ShellMenuOutcome;

#[tauri::command]
pub async fn warm_shell_context_menu(app: tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        use crate::platform::windows::menu_host::MenuHost;
        use tauri::Manager;
        let _ = tauri::async_runtime::spawn_blocking(move || app.state::<MenuHost>().warm()).await;
    }
}

#[tauri::command]
pub async fn show_shell_context_menu(
    window: tauri::Window,
    paths: Vec<String>,
    x: i32,
    y: i32,
    background_path: Option<String>,
    extended: Option<bool>,
    offer_gallery: Option<bool>,
) -> Result<ShellMenuOutcome, String> {
    #[cfg(target_os = "windows")]
    {
        use crate::platform::windows::menu_host::MenuHost;
        use tauri::Manager;
        use windows::Win32::Foundation::POINT;
        run_blocking(move || {
            let hwnd = window.hwnd().map_err(|error| error.to_string())?;
            window.state::<MenuHost>().show(
                hwnd,
                paths,
                background_path,
                POINT { x, y },
                extended.unwrap_or(false),
                offer_gallery.unwrap_or(false),
            )
        })
        .await
    }
}
