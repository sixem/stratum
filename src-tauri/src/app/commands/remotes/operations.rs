// Create, rename, move and delete on a remote host.
use super::manager;
use crate::domain::filesystem::DeleteReport;
use crate::services::operation_events::OperationEvents;
use crate::services::remotes::{
    delete_recovery, directory_change_notifier,
    operations::{create::create, relocate, RemoteDelete, SelectedEntry},
    recovery::RecoveryJournal,
    ProfileSession,
};
use crate::services::transfer_manager::TransferManagerHandle;
use tauri::{Manager, Webview};

#[tauri::command]
pub(crate) async fn remote_create_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    name: String,
    directory: bool,
) -> Result<(), String> {
    create(
        &webview.state::<OperationEvents>(),
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &name,
        directory,
    )
    .await
}

#[tauri::command]
pub(crate) async fn remote_rename_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    entry: SelectedEntry,
    name: String,
    operation_id: Option<String>,
) -> Result<(), String> {
    relocate::rename_entry(
        &webview.state::<OperationEvents>(),
        operation_id.as_deref(),
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &entry,
        &name,
    )
    .await
}

// SFTP rename is a same-server move. Both parents must still resolve to the
// directories the user saw, and an occupied destination is never replaced.
#[tauri::command]
pub(crate) async fn remote_move_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    destination: String,
    entry: SelectedEntry,
) -> Result<(), String> {
    relocate::move_entry_reported(
        &webview.state::<OperationEvents>(),
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &destination,
        &entry,
    )
    .await
}

// The transfer manager owns admission, cancellation and shutdown for the entire selection.
#[tauri::command]
pub(crate) async fn remote_delete_entries(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    entries: Vec<SelectedEntry>,
    transfer_id: Option<String>,
) -> Result<DeleteReport, String> {
    let remotes = manager(&webview)?;
    let source_changed =
        directory_change_notifier(webview.app_handle().clone(), profile_id.clone(), session_id);
    let job = RemoteDelete::new(
        ProfileSession::new(&remotes, &profile_id, session_id),
        parent,
        entries,
        RecoveryJournal::for_webview(&webview)?,
        source_changed,
    )?;
    let queue = webview.state::<TransferManagerHandle>().inner().clone();
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || queue.remote_delete(window, job, transfer_id))
        .await
        .map_err(|_| "Could not run the remote deletion.".to_string())?
}

#[tauri::command]
pub(crate) async fn remote_acknowledge_delete_recovery(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    ids: Vec<String>,
) -> Result<(), String> {
    let remotes = manager(&webview)?;
    delete_recovery::acknowledge(
        ProfileSession::new(&remotes, &profile_id, session_id),
        &RecoveryJournal::for_webview(&webview)?,
        &ids,
    )
}
