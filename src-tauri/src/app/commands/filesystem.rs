// Folder listing, creation, renaming and directory watch commands.
use super::index_reconcile::{queue_index_reconcile, run_then_reconcile};
use super::workers::{run_blocking, run_blocking_value};
use crate::domain::filesystem as fs;
use crate::services::indexed_search;
use crate::services::operation_events::{EntryKind, OperationEvents};
use crate::services::watch;
use tauri::Manager;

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
