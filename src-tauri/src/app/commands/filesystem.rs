// Filesystem-centric command handlers.
use super::workers::{run_blocking, run_blocking_value};
use crate::domain::filesystem as fs;
use crate::services::indexed_search;
use crate::services::operation_events::{EntryKind, OperationEvents};
use crate::services::transfer_manager;
use crate::services::watch;
use std::path::Path;
use tauri::Manager;

// Asks the search index to recheck paths a command changed. A failure only
// delays the index, so it is logged instead of failing the command.
fn queue_index_reconcile(
    indexed_search: indexed_search::IndexedSearchHandle,
    paths: Vec<String>,
    context: &'static str,
) {
    if let Err(error) = indexed_search.queue_reconcile_paths(paths) {
        crate::app_log!("Indexed-search queue failed after {context}: {error}");
    }
}

// Runs a filesystem command on a blocking worker and, when it succeeds, queues
// `reconcile_paths` for the search index.
async fn run_then_reconcile<T, F>(
    indexed_search: indexed_search::IndexedSearchHandle,
    reconcile_paths: Vec<String>,
    context: &'static str,
    command: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let result = run_blocking(command).await?;
    queue_index_reconcile(indexed_search, reconcile_paths, context);
    Ok(result)
}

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
pub async fn get_home() -> Option<String> {
    tauri::async_runtime::spawn_blocking(fs::get_home)
        .await
        .unwrap_or(None)
}

#[tauri::command]
pub async fn get_places() -> Vec<fs::Place> {
    tauri::async_runtime::spawn_blocking(fs::get_places)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn list_drives() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(fs::list_drives)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn drive_info(path: String) -> Result<fs::DriveInfo, String> {
    run_blocking(move || fs::drive_info(path)).await
}

#[tauri::command]
pub async fn ensure_dir(
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    path: String,
) -> Result<(), String> {
    let indexed_search = indexed_search.inner().clone();
    run_then_reconcile(
        indexed_search,
        vec![path.clone()],
        "ensure_dir",
        move || fs::ensure_dir(path),
    )
    .await
}

#[tauri::command]
pub async fn create_folder(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    path: String,
) -> Result<(), String> {
    let events = events.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    run_then_reconcile(
        indexed_search,
        vec![path.clone()],
        "create_folder",
        move || events.create_entry(path, EntryKind::Directory),
    )
    .await
}

#[tauri::command]
pub async fn create_tracked_folder(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    parent: String,
    name: String,
) -> Result<fs::CreatedFolder, String> {
    let events = events.inner().clone();
    let path = std::path::Path::new(&parent)
        .join(&name)
        .to_string_lossy()
        .into_owned();
    run_then_reconcile(
        indexed_search.inner().clone(),
        vec![path],
        "create_tracked_folder",
        move || events.create_tracked_folder(parent, name),
    )
    .await
}

#[tauri::command]
pub async fn remove_created_folder_if_empty(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    folder: fs::CreatedFolder,
) -> Result<bool, String> {
    let events = events.inner().clone();
    run_then_reconcile(
        indexed_search.inner().clone(),
        vec![folder.path.clone()],
        "remove_created_folder_if_empty",
        move || events.remove_created_folder(folder),
    )
    .await
}

#[tauri::command]
pub async fn create_file(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    path: String,
) -> Result<(), String> {
    let events = events.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    run_then_reconcile(
        indexed_search,
        vec![path.clone()],
        "create_file",
        move || events.create_entry(path, EntryKind::File),
    )
    .await
}

#[tauri::command]
pub async fn list_dir(
    path: String,
    options: Option<fs::ListDirOptions>,
) -> Result<fs::ListDirResult, String> {
    run_blocking(move || fs::list_dir(path, options)).await
}

#[tauri::command]
pub async fn list_dir_with_parent(
    path: String,
    options: Option<fs::ListDirOptions>,
) -> Result<fs::ListDirWithParentResult, String> {
    run_blocking(move || fs::list_dir_with_parent(path, options)).await
}

#[tauri::command]
pub async fn stat_entries(paths: Vec<String>) -> Vec<fs::EntryMeta> {
    tauri::async_runtime::spawn_blocking(move || fs::stat_entries(paths))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn stat_dir_children(
    folder: String,
    paths: Vec<String>,
    show_hidden: Option<bool>,
) -> Result<fs::DirChildrenResult, String> {
    run_blocking_value(move || fs::stat_dir_children(folder, paths, show_hidden.unwrap_or(true)))
        .await
}

#[tauri::command]
pub async fn list_folder_thumb_samples_batch(
    folder_paths: Vec<String>,
    options: Option<fs::FolderThumbSampleBatchOptions>,
) -> Vec<fs::FolderThumbSampleBatchResult> {
    tauri::async_runtime::spawn_blocking(move || {
        fs::list_folder_thumb_samples_batch(folder_paths, options)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn parent_dir(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || fs::parent_dir(path))
        .await
        .unwrap_or(None)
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
pub async fn restore_recycle_items(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    receipt_id: String,
) -> Result<fs::RestoreRecycleReport, String> {
    let events = events.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    let report = run_blocking(move || events.restore_recycle_items(receipt_id)).await?;
    queue_index_reconcile(
        indexed_search,
        report.restored_paths.clone(),
        "restore_recycle_items",
    );
    Ok(report)
}

#[tauri::command]
pub async fn validate_batch_rename(
    requests: Vec<fs::BatchRenameRequest>,
) -> Result<Vec<Option<String>>, String> {
    run_blocking_value(move || fs::validate_batch_rename(requests)).await
}

#[tauri::command]
pub async fn rename_entry(
    events: tauri::State<'_, OperationEvents>,
    indexed_search: tauri::State<'_, indexed_search::IndexedSearchHandle>,
    path: String,
    new_name: String,
    expected_identity: Option<fs::EntryIdentity>,
    operation_id: Option<String>,
) -> Result<fs::RenamedEntry, String> {
    let events = events.inner().clone();
    let indexed_search = indexed_search.inner().clone();
    let reconcile_source = path.clone();
    let renamed = run_blocking(move || {
        events.rename(operation_id.as_deref(), path, new_name, expected_identity)
    })
    .await?;
    queue_index_reconcile(
        indexed_search,
        vec![reconcile_source, renamed.path.clone()],
        "rename_entry",
    );
    Ok(renamed)
}

#[tauri::command]
pub async fn start_dir_watch(
    app: tauri::AppHandle,
    path: String,
    pane: Option<fs::FilePane>,
    generation: Option<u64>,
    restart: Option<bool>,
    state: tauri::State<'_, watch::DirWatchHandle>,
) -> Result<(), String> {
    let target = (!path.trim().is_empty()).then_some(path);
    update_dir_watch(
        app,
        state.inner().clone(),
        target,
        pane,
        generation,
        restart.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn stop_dir_watch(
    app: tauri::AppHandle,
    pane: Option<fs::FilePane>,
    generation: Option<u64>,
    state: tauri::State<'_, watch::DirWatchHandle>,
) -> Result<(), String> {
    update_dir_watch(app, state.inner().clone(), None, pane, generation, false).await
}

async fn update_dir_watch(
    app: tauri::AppHandle,
    state: watch::DirWatchHandle,
    target: Option<String>,
    pane: Option<fs::FilePane>,
    generation: Option<u64>,
    restart: bool,
) -> Result<(), String> {
    run_blocking(move || {
        let target = target.as_deref();
        let installed = state.set_target(
            pane.unwrap_or_default(),
            target,
            generation,
            restart,
            |path, active| watch::open_dir_watch(app.clone(), path, active),
        )?;
        if let Some(path) = target.filter(|_| installed) {
            if let Some(index) = app.try_state::<indexed_search::IndexedSearchHandle>() {
                if let Err(error) = index.queue_visited_folder(path) {
                    crate::app_log!("[indexed-search] Could not queue a visited folder: {error}");
                }
            }
        }
        Ok(())
    })
    .await
}
