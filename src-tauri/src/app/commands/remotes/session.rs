// Connecting, listing and inspecting remote folders.
use super::manager;
use crate::services::remotes::{
    browse::LinkTarget, properties::Properties, recovery::RecoveryJournal, Connected, Listing,
};
use std::sync::Arc;
use tauri::{Emitter, Manager, Webview};

#[tauri::command]
pub(crate) async fn remote_connect(
    webview: Webview,
    profile_id: String,
    host: String,
    start_path: String,
) -> Result<Connected, String> {
    let remotes = manager(&webview)?;
    let journal = RecoveryJournal::for_webview(&webview)?;
    let app = webview.app_handle().clone();
    let on_exit = Arc::new(move |event| {
        let _ = app.emit_to("main", "remote-disconnected", event);
    });
    remotes
        .open_session(&profile_id, &host, &start_path, on_exit, journal)
        .await
}

#[tauri::command]
pub(crate) async fn remote_disconnect(webview: Webview, profile_id: String) -> Result<(), String> {
    manager(&webview)?.close_session(&profile_id).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn remote_list(
    webview: Webview,
    profile_id: String,
    path: String,
    session_id: Option<u32>,
    listing_id: Option<String>,
) -> Result<Listing, String> {
    manager(&webview)?
        .listing(&profile_id, &path, session_id, listing_id.as_deref())
        .await
}

#[tauri::command]
pub(crate) fn remote_begin_listing(
    webview: Webview,
    profile_id: String,
    session_id: u32,
) -> Result<String, String> {
    manager(&webview)?.begin_listing(&profile_id, session_id)
}

#[tauri::command]
pub(crate) fn remote_cancel_listing(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    listing_id: String,
) -> Result<(), String> {
    manager(&webview)?.cancel_listing(&profile_id, session_id, &listing_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn remote_resolve_target(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<LinkTarget, String> {
    manager(&webview)?
        .resolve_target(&profile_id, session_id, &path)
        .await
}

#[tauri::command]
pub(crate) async fn remote_link_target(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<LinkTarget, String> {
    manager(&webview)?
        .link_target(&profile_id, session_id, &path)
        .await
}

#[tauri::command]
pub(crate) async fn remote_properties(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<Properties, String> {
    manager(&webview)?
        .properties(&profile_id, session_id, &path)
        .await
}
