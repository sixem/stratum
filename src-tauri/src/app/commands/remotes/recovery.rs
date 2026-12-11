// Reviewing and resolving interrupted remote moves and deletes.
use super::manager;
use crate::services::remotes::{
    recovery::{
        check_interrupted, cleanup_destination, delete_original, restore, ActiveMove,
        DestinationStage, RecoveredTransfers, RecoveryEntry, RecoveryJournal,
    },
    recovery_review::RecoveryDetail,
};
use tauri::Webview;

#[tauri::command]
pub(crate) async fn remote_move_recovery_list(
    webview: Webview,
) -> Result<Vec<RecoveryEntry>, String> {
    manager(&webview)?;
    RecoveryJournal::for_webview(&webview)?.list()
}

#[tauri::command]
pub(crate) async fn remote_move_destination_stages(
    webview: Webview,
) -> Result<Vec<DestinationStage>, String> {
    manager(&webview)?;
    RecoveryJournal::for_webview(&webview)?.destination_stages()
}

#[tauri::command]
pub(crate) async fn remote_move_recovery_delete(
    webview: Webview,
    id: String,
    profile_id: String,
    session_id: u32,
) -> Result<(), String> {
    delete_original(
        &manager(&webview)?,
        &RecoveryJournal::for_webview(&webview)?,
        &id,
        &profile_id,
        session_id,
    )
    .await
}

#[tauri::command]
pub(crate) async fn remote_move_destination_cleanup(
    webview: Webview,
    id: String,
    profile_id: Option<String>,
    session_id: Option<u32>,
) -> Result<(), String> {
    cleanup_destination(
        &manager(&webview)?,
        &RecoveryJournal::for_webview(&webview)?,
        &id,
        profile_id.as_deref(),
        session_id,
    )
    .await
}

// On reconnect, restore interrupted originals and report remaining copies.
#[tauri::command]
pub(crate) async fn remote_finish_interrupted_transfers(
    webview: Webview,
    profile_id: String,
    session_id: u32,
) -> Result<RecoveredTransfers, String> {
    let remotes = manager(&webview)?;
    let journal = RecoveryJournal::for_webview(&webview)?;
    check_interrupted(&remotes, &journal, &profile_id, session_id).await
}

#[tauri::command]
pub(crate) async fn remote_move_recovery_forget(
    webview: Webview,
    id: String,
) -> Result<(), String> {
    manager(&webview)?;
    let _active = ActiveMove::start(&id)?;
    RecoveryJournal::for_webview(&webview)?.remove(&id)
}

#[tauri::command]
pub(crate) async fn remote_move_recovery_restore(
    webview: Webview,
    id: String,
    profile_id: String,
    session_id: u32,
) -> Result<(), String> {
    restore(
        &manager(&webview)?,
        &RecoveryJournal::for_webview(&webview)?,
        &id,
        &profile_id,
        session_id,
    )
    .await
}

#[tauri::command]
pub(crate) async fn remote_recovery_details(
    webview: Webview,
) -> Result<Vec<RecoveryDetail>, String> {
    manager(&webview)?;
    RecoveryJournal::for_webview(&webview)?.details()
}

#[tauri::command]
pub(crate) async fn remote_recovery_acknowledge(
    webview: Webview,
    kind: String,
    id: String,
    host: String,
    state: String,
) -> Result<(), String> {
    manager(&webview)?;
    RecoveryJournal::for_webview(&webview)?.acknowledge(&kind, &id, &host, &state)
}
