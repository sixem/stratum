// Clipboard commands: file paths, text, remote items and cut completion.
use super::workers::run_blocking;
use crate::services::clipboard;
use serde::Serialize;
use tauri::Manager;

#[tauri::command]
pub async fn set_clipboard_paths(
    window: tauri::Window,
    paths: Vec<String>,
    mode: Option<clipboard::ClipboardMode>,
) -> Result<(), String> {
    run_blocking(move || {
        clipboard::set_clipboard_paths(clipboard_owner(&window)?, paths, mode.unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn set_clipboard_text(window: tauri::Window, text: String) -> Result<(), String> {
    run_blocking(move || clipboard::set_clipboard_text(clipboard_owner(&window)?, text)).await
}

#[tauri::command]
pub async fn set_remote_clipboard(
    window: tauri::Window,
    text: String,
    token: String,
    expected_sequence: Option<u32>,
) -> Result<u32, String> {
    run_blocking(move || {
        clipboard::set_remote_clipboard(clipboard_owner(&window)?, text, token, expected_sequence)
    })
    .await
}

#[tauri::command]
pub async fn get_clipboard_paths() -> Result<Vec<String>, String> {
    Ok(get_file_clipboard().await?.paths)
}

#[tauri::command]
pub async fn get_file_clipboard() -> Result<clipboard::FileClipboard, String> {
    run_blocking(clipboard::get_file_clipboard).await
}

/// Clipboard items that were read into a temporary stage. The WebView copies
/// them with `transfer_entries` and `drop_stage`, or releases the stage.
#[derive(Serialize)]
pub struct StagedClipboardFiles {
    paths: Vec<String>,
    stage: u64,
}

// Paste uses this for items without filesystem paths, such as files copied
// from a phone in Explorer. `None` means the clipboard has no such items.
#[tauri::command]
pub async fn stage_clipboard_files(
    webview: tauri::Webview,
) -> Result<Option<StagedClipboardFiles>, String> {
    #[cfg(target_os = "windows")]
    {
        run_blocking(move || {
            use crate::platform::windows::dragdrop::{self, IncomingDrops};
            // The progress dialog belongs to the window that pasted.
            let owner = webview.window().hwnd().ok();
            let staged = dragdrop::stage_clipboard_files(
                &webview.state::<IncomingDrops>(),
                webview.label(),
                owner,
            )?;
            Ok(staged.map(|staged| StagedClipboardFiles {
                paths: staged.paths,
                stage: staged.stage,
            }))
        })
        .await
    }
}

#[tauri::command]
pub async fn finish_file_cut(
    window: tauri::Window,
    sequence: u32,
    moved: Vec<String>,
) -> Result<(), String> {
    run_blocking(move || clipboard::finish_file_cut(clipboard_owner(&window)?, sequence, moved))
        .await
}

fn clipboard_owner(window: &tauri::Window) -> Result<usize, String> {
    #[cfg(windows)]
    {
        window
            .hwnd()
            .map(|hwnd| hwnd.0 as usize)
            .map_err(|err| err.to_string())
    }
}
