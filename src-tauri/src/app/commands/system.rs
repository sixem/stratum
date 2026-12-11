// System-level command handlers (clipboard, shell, drag, open).
use super::workers::{run_blocking, run_blocking_value};
use crate::platform::drag;
use crate::services::{clipboard, ffmpeg_setup, opener, shells, transfer_manager};
use serde::{Deserialize, Serialize};
use std::fs;
use tauri::Manager;
#[cfg(target_os = "windows")]
use windows::core::w;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::WIN32_ERROR;
#[cfg(target_os = "windows")]
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexingLaunchPreferences {
    pub indexed_search_enabled: bool,
}

#[tauri::command]
pub fn begin_transfer_shutdown(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    mode: transfer_manager::TransferShutdownMode,
) -> Result<Option<u64>, String> {
    transfer_manager.begin_shutdown(mode)
}

#[tauri::command]
pub async fn wait_for_transfer_shutdown(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    ticket: u64,
) -> Result<bool, String> {
    let manager = transfer_manager.inner().clone();
    run_blocking(move || manager.wait_for_shutdown(ticket)).await
}

#[tauri::command]
pub fn reopen_transfer_queue(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    ticket: u64,
) -> Result<bool, String> {
    transfer_manager.reopen_queue(ticket)
}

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
    #[cfg(not(target_os = "windows"))]
    {
        let _ = webview;
        Ok(None)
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
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("File clipboard integration requires Windows.".into())
    }
}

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

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (paths, window, id, can_open_folder_tab);
        Err("Drag is only supported on Windows".into())
    }
}

#[tauri::command]
pub async fn cancel_drag_start(id: u64) {
    #[cfg(target_os = "windows")]
    drag::cancel_drag_start(id);
    #[cfg(not(target_os = "windows"))]
    let _ = id;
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
    #[cfg(not(target_os = "windows"))]
    let _ = webview;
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
    #[cfg(not(target_os = "windows"))]
    let _ = (webview, id);
    Ok(())
}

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

// Runs FFmpeg to verify it, so the frontend calls this only when a feature needs it.
#[tauri::command]
pub async fn get_ffmpeg_status(ffmpeg_path: Option<String>) -> ffmpeg_setup::FfmpegStatus {
    tauri::async_runtime::spawn_blocking(move || {
        ffmpeg_setup::ffmpeg_status(ffmpeg_path.as_deref())
    })
    .await
    .unwrap_or_else(|_| ffmpeg_setup::FfmpegStatus {
        message: Some("Couldn't check FFmpeg on this computer.".into()),
        ..Default::default()
    })
}

// Installs FFmpeg for the current user with winget. Can take a few minutes.
#[tauri::command]
pub async fn install_ffmpeg() -> Result<(), String> {
    ffmpeg_setup::install_with_winget().await
}

#[tauri::command]
pub async fn open_shell(kind: String, path: String) -> Result<(), String> {
    run_blocking(move || shells::open_shell(kind, path)).await
}

#[tauri::command]
pub fn is_windows_11() -> bool {
    #[cfg(target_os = "windows")]
    {
        query_windows_build_number().is_some_and(|build| build >= 22000)
    }

    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

// Also used for the startup line in the error log.
#[cfg(target_os = "windows")]
pub(crate) fn query_windows_build_number() -> Option<u32> {
    let mut buffer = [0u16; 32];
    let mut buffer_size = std::mem::size_of_val(&buffer) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            w!("CurrentBuildNumber"),
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut buffer_size),
        )
    };
    if status != WIN32_ERROR(0) {
        return None;
    }

    let value_len = (buffer_size as usize / std::mem::size_of::<u16>()).saturating_sub(1);
    String::from_utf16(&buffer[..value_len])
        .ok()?
        .parse::<u32>()
        .ok()
}

// Read the old preference for profiles that do not have an explicit saved setting yet.
#[tauri::command]
pub fn get_indexing_launch_preferences(
    app: tauri::AppHandle,
) -> Result<Option<IndexingLaunchPreferences>, String> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Failed to resolve the app data directory: {error}"))?
        .join("settings")
        .join("indexing-launch.json");
    let raw = match fs::read_to_string(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Failed to read indexing launch preferences {}: {error}",
                path.display()
            ))
        }
    };

    serde_json::from_str(&raw).map(Some).map_err(|error| {
        format!(
            "Failed to parse indexing launch preferences {}: {error}",
            path.display()
        )
    })
}
