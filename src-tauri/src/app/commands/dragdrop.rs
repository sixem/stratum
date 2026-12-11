// Drag and drop commands: outgoing Shell drags and the staging of incoming drops.
use super::workers::run_blocking_value;
use crate::platform::drag;

#[tauri::command]
pub async fn start_drag(
    window: tauri::Window,
    paths: Vec<String>,
    id: Option<u64>,
    can_open_folder_tab: Option<bool>,
) -> Result<drag::DragOutcome, String> {
    #[cfg(target_os = "windows")]
    {
        if drag::start_was_canceled(id) {
            return Ok(drag::DragOutcome::None);
        }
        // Shell path resolution may wait on a drive or a network share. The
        // modal OLE gesture itself belongs to the window's STA.
        let single_folder = can_open_folder_tab == Some(true) && paths.len() == 1;
        let prepared = run_blocking_value(move || drag::prepare_drag(paths)).await?;
        if drag::start_was_canceled(id) {
            return Ok(drag::DragOutcome::None);
        }
        let prepared = prepared?;
        let source = window.clone();
        super::workers::run_on_ui_thread(&window, "Drag canceled", move || {
            drag::start_drag(prepared, source.hwnd().ok(), id, single_folder)
        })
        .await
    }
}

#[tauri::command]
pub async fn cancel_drag_start(id: u64) {
    #[cfg(target_os = "windows")]
    drag::cancel_drag_start(id);
}

#[tauri::command]
pub fn file_drop_listener_ready(webview: tauri::Webview) {
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        // Native drop targets are registered to the main WebView of a window.
        if webview.label() == webview.window().label() {
            webview
                .state::<crate::platform::windows::dragdrop::IncomingDrops>()
                .subscribe(webview.label());
        }
    }
}

#[tauri::command]
pub async fn release_drop_stage(webview: tauri::Webview, id: u64) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    run_blocking_value(move || {
        use tauri::Manager;
        webview
            .state::<crate::platform::windows::dragdrop::IncomingDrops>()
            .release(webview.label(), id);
    })
    .await?;
    Ok(())
}
