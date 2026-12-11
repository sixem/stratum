// Terminal pane commands. Only the main window may open or drive a shell; the
// sessions themselves live in platform::windows::terminal.
use crate::platform::windows::terminal::{fonts, Location, OpenedTerminal, Terminals};
use tauri::{
    ipc::{Channel, Response},
    State, Webview,
};

use super::workers::run_blocking;

fn main_window_only(webview: &Webview) -> Result<(), String> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("Unavailable in this window.".into())
    }
}

#[tauri::command]
pub(crate) async fn terminal_open(
    webview: Webview,
    state: State<'_, Terminals>,
    directory: String,
    cols: u16,
    rows: u16,
    location: Channel<Location>,
) -> Result<OpenedTerminal, String> {
    main_window_only(&webview)?;
    state
        .open(directory, cols, rows, move |report| {
            let _ = location.send(report);
        })
        .await
}

#[tauri::command]
pub(crate) async fn terminal_link_directory(
    webview: Webview,
    state: State<'_, Terminals>,
    id: u32,
    version: u32,
    path: Option<String>,
) -> Result<(), String> {
    main_window_only(&webview)?;
    state.link_directory(id, version, path).await
}

#[tauri::command]
pub(crate) async fn terminal_read(
    webview: Webview,
    state: State<'_, Terminals>,
    id: u32,
) -> Result<Response, String> {
    main_window_only(&webview)?;
    Ok(Response::new(state.read(id).await?))
}

// Keystrokes arrive as text; pasted or encoded input as raw bytes.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub(crate) enum TerminalInput {
    Text(String),
    Bytes(Vec<u8>),
}

#[tauri::command]
pub(crate) async fn terminal_write(
    webview: Webview,
    state: State<'_, Terminals>,
    id: u32,
    data: TerminalInput,
) -> Result<(), String> {
    main_window_only(&webview)?;
    let data = match data {
        TerminalInput::Text(text) => text.into_bytes(),
        TerminalInput::Bytes(bytes) => bytes,
    };
    state.write(id, data).await
}

#[tauri::command]
pub(crate) async fn terminal_resize(
    webview: Webview,
    state: State<'_, Terminals>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    main_window_only(&webview)?;
    state.resize(id, cols, rows).await
}

#[tauri::command]
pub(crate) fn terminal_close(
    webview: Webview,
    state: State<Terminals>,
    id: u32,
) -> Result<(), String> {
    main_window_only(&webview)?;
    state.close(id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn list_terminal_fonts() -> Result<Vec<String>, String> {
    run_blocking(fonts::monospace_families).await
}
