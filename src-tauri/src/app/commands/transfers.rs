// Copy, move, delete and trash commands, the transfer queue, and the checks
// that the frontend runs before it starts a transfer.
use super::index_reconcile::run_then_reconcile;
use super::workers::run_blocking;
use crate::domain::filesystem as fs;
use crate::services::indexed_search;
use crate::services::transfer_manager;
use std::path::Path;
use tauri::Manager;

// A move changes both its sources and the entries it creates in the destination.
fn moved_entry_paths(sources: &[String], destination: &str) -> Vec<String> {
    let mut paths = sources.to_vec();
    paths.extend(build_expected_destination_paths(sources, destination));
    paths
}

fn build_expected_destination_paths(paths: &[String], destination: &str) -> Vec<String> {
    let destination_path = Path::new(destination);
    paths
        .iter()
        .filter_map(|path| {
            let source_path = Path::new(path);
            let name = source_path.file_name()?;
            Some(destination_path.join(name).to_string_lossy().to_string())
        })
        .collect()
}

#[tauri::command]
pub async fn matching_drop_paths(
    destination: std::path::PathBuf,
    paths: Vec<std::path::PathBuf>,
    allow_missing: Option<bool>,
) -> Result<Vec<std::path::PathBuf>, String> {
    run_blocking(move || {
        fs::file_identity::matching_drop_paths(&destination, paths, allow_missing.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub(crate) async fn equivalent_drop_names(
    directory: std::path::PathBuf,
    names: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs::transfer::drop_names::equivalent(&directory, names)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_overwrite_recovery(
    journal: tauri::State<'_, fs::transfer::recovery::OverwriteJournal>,
) -> Result<Vec<fs::transfer::recovery::OverwriteNotice>, String> {
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || journal.recover())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn acknowledge_local_overwrite(
    journal: tauri::State<'_, fs::transfer::recovery::OverwriteJournal>,
    id: String,
) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(&id).map_err(|e| e.to_string())?;
    let journal = journal.inner().clone();
    tauri::async_runtime::spawn_blocking(move || journal.acknowledge(id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn inspect_overwrite_targets(
    paths: Vec<std::path::PathBuf>,
) -> Result<fs::transfer::OverwriteTargets, String> {
    run_blocking(move || fs::transfer::inspect_overwrite_targets(paths)).await
}

#[tauri::command]
pub async fn plain_directories(paths: Vec<std::path::PathBuf>) -> Result<Vec<bool>, String> {
    run_blocking(move || Ok(fs::transfer::plain_directories(paths))).await
}

#[tauri::command]
pub async fn plan_copy_entries(
    paths: Vec<String>,
    destination: String,
) -> Result<fs::CopyPlan, String> {
    run_blocking(move || fs::plan_copy_entries(paths, destination)).await
}

#[tauri::command]
pub async fn copy_entries(
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    window: tauri::Window,
    paths: Vec<String>,
    destination: String,
    options: Option<fs::CopyOptions>,
    transfer_id: Option<String>,
) -> Result<fs::CopyReport, String> {
    let manager = transfer_manager.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    let reconcile_paths = build_expected_destination_paths(&paths, &destination);
    run_then_reconcile(indexed_search, reconcile_paths, "copy_entries", move || {
        manager.copy_entries(window, paths, destination, options, transfer_id)
    })
    .await
}

// The index handle comes from the webview's app state rather than its own
// `State` argument, which keeps the command within Clippy's argument limit.
#[tauri::command]
pub async fn transfer_entries(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    webview: tauri::Webview,
    paths: Vec<String>,
    destination: String,
    options: Option<fs::TransferOptions>,
    transfer_id: Option<String>,
    drop_stage: Option<u64>,
) -> Result<fs::TransferReport, String> {
    let window = webview.window();
    #[cfg(windows)]
    let stage = drop_stage
        .map(|id| {
            use crate::platform::windows::{
                dragdrop::IncomingDrops, file_names::has_ambiguous_trailing_space,
            };

            if !matches!(
                options.as_ref().and_then(|options| options.mode),
                Some(fs::TransferMode::Copy)
            ) {
                return Err("Temporary dropped files must be copied.".into());
            }
            if has_ambiguous_trailing_space(&destination) {
                return Err(
                    "Windows cannot preserve the space at the end of this destination path.".into(),
                );
            }
            webview
                .state::<IncomingDrops>()
                .take_for_transfer(webview.label(), id, &paths)
        })
        .transpose()?;

    let manager = transfer_manager.inner().clone();
    let indexed_search = webview
        .state::<indexed_search::IndexedSearchHandle>()
        .inner()
        .clone();
    let reconcile_paths = moved_entry_paths(&paths, &destination);
    run_then_reconcile(
        indexed_search,
        reconcile_paths,
        "transfer_entries",
        move || {
            manager.transfer_entries(
                window,
                paths,
                destination,
                options,
                transfer_id,
                #[cfg(windows)]
                stage,
            )
        },
    )
    .await
}

#[tauri::command]
pub fn list_transfer_jobs(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
) -> fs::TransferQueueSnapshot {
    transfer_manager.inner().snapshot()
}

#[tauri::command]
pub fn pause_transfer_job(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    job_id: String,
) -> Result<bool, String> {
    transfer_manager.inner().pause_job(job_id.trim())
}

#[tauri::command]
pub fn resume_transfer_job(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    job_id: String,
) -> Result<bool, String> {
    transfer_manager.inner().resume_job(job_id.trim())
}

#[tauri::command]
pub async fn cancel_transfer_job(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    job_id: String,
) -> Result<bool, String> {
    let manager = transfer_manager.inner().clone();
    // Canceling a queued drop may release its staged files.
    run_blocking(move || manager.cancel_job(job_id.trim())).await
}

#[tauri::command]
pub async fn delete_entries(
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    window: tauri::Window,
    paths: Vec<String>,
    transfer_id: Option<String>,
    expected_identities: Option<fs::DeleteIdentities>,
) -> Result<fs::DeleteReport, String> {
    let manager = transfer_manager.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    run_then_reconcile(indexed_search, paths.clone(), "delete_entries", move || {
        manager.delete_entries(window, paths, transfer_id, expected_identities)
    })
    .await
}

#[tauri::command]
pub async fn trash_entries(
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    window: tauri::Window,
    paths: Vec<String>,
    transfer_id: Option<String>,
) -> Result<fs::TrashReport, String> {
    let manager = transfer_manager.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    run_then_reconcile(indexed_search, paths.clone(), "trash_entries", move || {
        manager.trash_entries(window, paths, transfer_id)
    })
    .await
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
