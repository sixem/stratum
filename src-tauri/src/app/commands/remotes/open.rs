// Opening remote files through a local copy.
use super::manager;
use crate::services::remotes::{
    open::{self, LocalCopy, OpenJobs},
    ProfileSession,
};
use tauri::{Manager, Webview};

#[tauri::command]
pub(crate) fn remote_start_open(
    webview: Webview,
    id: String,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<(), String> {
    let remotes = manager(&webview)?;
    webview.state::<OpenJobs>().start(
        webview.app_handle().clone(),
        ProfileSession::new(&remotes, &profile_id, session_id),
        id,
        path,
    )
}

#[tauri::command]
pub(crate) async fn remote_local_copies(webview: Webview) -> Result<Vec<LocalCopy>, String> {
    manager(&webview)?;
    open::local_copies(webview.app_handle()).await
}

#[tauri::command]
pub(crate) fn remote_cancel_open(webview: Webview, id: String) -> Result<(), String> {
    manager(&webview)?;
    webview.state::<OpenJobs>().cancel(&id)
}
