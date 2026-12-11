// Transfers between local folders and remote hosts, run by the transfer manager.
use super::manager;
use crate::platform::windows::dragdrop::IncomingDrops;
use crate::services::indexed_search::IndexedSearchHandle;
use crate::services::remotes::{
    recovery::RecoveryJournal,
    transfer::{
        preflight::{self, Decision},
        requests::{changed_local_paths, rename_job},
        BatchRequestItem, BatchResult, TransferBatch, TransferRequest,
    },
    ProfileSession,
};
use crate::services::transfer_manager::TransferManagerHandle;
use tauri::{Manager, Webview};

// One queue job owns the whole selection, including its pause/cancel state.
#[tauri::command]
pub(crate) async fn remote_transfer_batch(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    items: Vec<BatchRequestItem>,
    transfer_id: String,
    moving: bool,
    drop_stage: Option<u64>,
) -> Result<BatchResult, String> {
    let remotes = manager(&webview)?;
    let take_stage = drop_stage.map(|id| {
        let webview = &webview;
        move |paths: &[String]| {
            webview
                .state::<IncomingDrops>()
                .take_for_transfer(webview.label(), id, paths)
        }
    });
    let batch = RecoveryJournal::for_webview(&webview)
        .and_then(|journal| {
            TransferBatch::prepare(
                webview.app_handle(),
                ProfileSession::new(&remotes, &profile_id, session_id),
                items,
                &transfer_id,
                moving,
                journal,
                take_stage,
            )
        })
        .inspect_err(|_| preflight::ended(&webview.state(), Some(&transfer_id), false))?;
    let indexed_search = webview.state::<IndexedSearchHandle>().inner().clone();
    let queue = webview.state::<TransferManagerHandle>().inner().clone();
    let window = webview.window();
    let reconcile_jobs = batch.items.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        queue.remote_batch(window, batch, Some(transfer_id))
    })
    .await
    .map_err(|_| "Could not run the remote transfer.".to_owned())??;
    let changed = changed_local_paths(&result, &reconcile_jobs, moving);
    if !changed.is_empty() {
        if let Err(error) = indexed_search.queue_reconcile_paths(changed) {
            crate::app_log!(
                "Could not queue indexed search reconciliation after remote transfer: {error}"
            );
        }
    }
    Ok(result)
}

// Jobs use the same Work queue, pause/cancel controls, and shutdown lifecycle
// as local transfers. The frontend decides when to offer this command.
#[tauri::command]
pub(crate) async fn remote_transfer_file(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    request: TransferRequest,
    transfer_id: Option<String>,
) -> Result<BatchResult, String> {
    let remotes = manager(&webview)?;
    let job = rename_job(
        webview.app_handle(),
        ProfileSession::new(&remotes, &profile_id, session_id),
        request,
    )
    .inspect_err(|_| preflight::ended(&webview.state(), transfer_id.as_deref(), false))?;
    let queue = webview.state::<TransferManagerHandle>().inner().clone();
    let window = webview.window();
    tauri::async_runtime::spawn_blocking(move || queue.remote_file(window, job, transfer_id))
        .await
        .map_err(|_| "Could not run the remote transfer.".to_owned())?
}

#[tauri::command]
pub(crate) fn remote_transfer_preflight_ended(
    webview: Webview,
    transfer_id: String,
    cancelled: bool,
) -> Result<(), String> {
    manager(&webview)?;
    preflight::ended(&webview.state(), Some(&transfer_id), cancelled);
    Ok(())
}

#[tauri::command]
pub(crate) fn remote_transfer_conflict_decision(
    transfer_id: String,
    decision: Decision,
) -> Result<(), String> {
    preflight::decide(&transfer_id, decision)
}
