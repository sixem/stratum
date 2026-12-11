// Windows shell-native delete/recycle execution for managed jobs.
// Uses IFileOperation on an STA-initialized worker thread so the app keeps
// ownership of queue state, cancellation, and fallback prompts while still
// getting Explorer-like delete semantics.
use super::delete_discovery::{DeleteDiscoveryPlan, DeleteDiscoveryRoot};
use crate::domain::filesystem::fs_recycle_windows::{
    can_use_recycle_bin, current_user_sid, recycle_source_identity, FileIdentity, RecycleEntry,
};
use crate::domain::filesystem::{
    DeleteIdentities, TransferControlCallback, TransferProgressCallback,
};
use crate::platform::windows::com::StaComGuard;
use crate::sync::MutexExt;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
mod file_operation;
mod progress_sink;
mod retry;
mod shell_items;

use self::file_operation::{create_file_operation, file_operation_flags};
use self::progress_sink::{create_progress_sink, root_key, DeleteOperationState, SelectedRoot};
use self::shell_items::{read_shell_item_path, shell_item_from_path};
use windows::Win32::Foundation::{E_ABORT, HWND};
use windows::Win32::UI::Shell::{IFileOperation, IFileOperationProgressSink, IShellItem};

#[derive(Clone, Copy)]
pub(crate) enum ShellDeleteMode<'a> {
    Recycle(&'a DeleteIdentities),
    Permanent,
}

#[derive(Default)]
pub(crate) struct ShellDeleteReport {
    pub removed_roots: Vec<crate::domain::filesystem::RemovedRoot>,
    pub completed_paths: Vec<String>,
    pub recycled_items: Vec<RecycleEntry>,
    pub remaining_paths: Vec<String>,
    pub cancelled: bool,
    pub failures: Vec<String>,
    pub stopped_for_identity: bool,
    // Roots a refused recycle stopped the Shell from reaching. Never reported as failed.
    pub retry_paths: Vec<String>,
}

fn prepare_root(
    path: &str,
    mode: ShellDeleteMode<'_>,
) -> Result<(IShellItem, String, Option<FileIdentity>), String> {
    if matches!(mode, ShellDeleteMode::Recycle(_)) && !can_use_recycle_bin(Path::new(path)) {
        return Err("Recycle Bin unavailable".into());
    }
    let item = shell_item_from_path(path)?;
    let shell_path = read_shell_item_path(&item);
    let identity = if let ShellDeleteMode::Recycle(identities) = mode {
        let expected = identities
            .get(path)
            .ok_or("The original item could not be identified.")?;
        let shell_path = shell_path
            .as_deref()
            .ok_or("The Shell item could not be identified.")?;
        let actual =
            recycle_source_identity(Path::new(shell_path)).map_err(|err| err.to_string())?;
        if &actual.fallback_id() != expected {
            return Err("The original item was replaced. The current item was kept.".into());
        }
        Some(actual)
    } else {
        None
    };
    Ok((item, shell_path.unwrap_or_else(|| path.into()), identity))
}

pub(crate) fn shell_delete_entries(
    discovery: Option<&DeleteDiscoveryPlan>,
    paths: Vec<String>,
    mode: ShellDeleteMode<'_>,
    on_progress: &mut Option<&mut TransferProgressCallback>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<ShellDeleteReport, String> {
    let mut report = shell_delete_pass(discovery, paths, mode, on_progress, on_control)?;
    // A root the Recycle Bin refuses stops the whole Shell batch. Recycle the roots
    // it never reached in another pass, so only refused roots need a permanent delete.
    while !report.retry_paths.is_empty() && !report.cancelled && !report.stopped_for_identity {
        let paths = std::mem::take(&mut report.retry_paths);
        let plan = discovery.map(|plan| retry::discovery_for(plan, &paths));
        let pass = shell_delete_pass(plan.as_ref(), paths.clone(), mode, on_progress, on_control)?;
        retry::merge_pass(&mut report, pass, &paths);
    }
    retry::give_up_on_retries(&mut report);
    Ok(report)
}

// Queue the roots in one IFileOperation and report what each root ended as.
fn shell_delete_pass(
    discovery: Option<&DeleteDiscoveryPlan>,
    paths: Vec<String>,
    mode: ShellDeleteMode<'_>,
    on_progress: &mut Option<&mut TransferProgressCallback>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<ShellDeleteReport, String> {
    let _com = StaComGuard::new()?;
    let discovery = discovery
        .cloned()
        .unwrap_or_else(|| fallback_delete_discovery(&paths));
    let progress_ptr = on_progress
        .as_deref_mut()
        .map(|handler| handler as *mut TransferProgressCallback);
    let control_ptr = on_control
        .as_deref_mut()
        .map(|handler| handler as *mut TransferControlCallback);

    let file_operation = create_file_operation()?;
    unsafe {
        file_operation
            .SetOwnerWindow(HWND::default())
            .map_err(|err| err.to_string())?;
        file_operation
            .SetOperationFlags(file_operation_flags(mode))
            .map_err(|err| err.to_string())?;
    }

    // The state holds raw callback pointers, so it is neither Send nor Sync. It is only
    // touched on this STA thread, by this function and the COM progress sink it creates.
    #[allow(clippy::arc_with_non_send_sync)]
    let sink_state = Arc::new(Mutex::new(initial_delete_state(
        &discovery,
        mode,
        progress_ptr,
        control_ptr,
    )));
    let sink: IFileOperationProgressSink = create_progress_sink(Arc::clone(&sink_state));
    let cookie = unsafe { file_operation.Advise(&sink) }.map_err(|err| err.to_string())?;

    let mut report = ShellDeleteReport::default();
    let queued_roots = match queue_delete_roots(
        &file_operation,
        &discovery,
        mode,
        &sink_state,
        on_control,
        &mut report,
    ) {
        Ok(Some(roots)) if !roots.is_empty() => roots,
        // Nothing was queued, the pass was cancelled, or queuing failed.
        other => {
            let _ = unsafe { file_operation.Unadvise(cookie) };
            return other.map(|_| report);
        }
    };

    let perform_error = unsafe { file_operation.PerformOperations() }.err();
    let any_aborted = unsafe { file_operation.GetAnyOperationsAborted() }
        .map(|value| value.as_bool())
        .unwrap_or(false);
    let _ = unsafe { file_operation.Unadvise(cookie) };

    let mut sink_state = sink_state
        .lock()
        .map_err(|_| "delete progress lock".to_string())?;
    let recycle_refused = read_operation_outcome(
        &mut sink_state,
        perform_error.as_ref(),
        any_aborted,
        &mut report,
    );
    settle_queued_roots(queued_roots, &mut sink_state, recycle_refused, &mut report);
    Ok(report)
}

// Every selected root starts unprocessed, keyed by its normalized path.
fn initial_delete_state(
    discovery: &DeleteDiscoveryPlan,
    mode: ShellDeleteMode<'_>,
    on_progress: Option<*mut TransferProgressCallback>,
    on_control: Option<*mut TransferControlCallback>,
) -> DeleteOperationState {
    DeleteOperationState {
        total_items: discovery.item_count.max(discovery.roots.len()),
        processed_items: 0,
        current_path: None,
        on_progress,
        on_control,
        roots: discovery
            .roots
            .iter()
            .map(|root| {
                (
                    root_key(Path::new(&root.path)),
                    SelectedRoot {
                        path: root.path.clone(),
                        kind: None,
                        processed: false,
                        recycle_identity: None,
                    },
                )
            })
            .collect(),
        successful_posts: Vec::new(),
        root_failures: HashMap::new(),
        recycle_source_ids: matches!(mode, ShellDeleteMode::Recycle(_)).then(HashMap::new),
        identity_failure: None,
        recycled_items: Vec::new(),
        aborted: false,
        recycle_refused: false,
    }
}

// Adds each root to the operation. Roots that cannot be prepared are reported
// and skipped. Returns the queued roots, or None when the person cancelled.
fn queue_delete_roots(
    file_operation: &IFileOperation,
    discovery: &DeleteDiscoveryPlan,
    mode: ShellDeleteMode<'_>,
    sink_state: &Mutex<DeleteOperationState>,
    on_control: &mut Option<&mut TransferControlCallback>,
    report: &mut ShellDeleteReport,
) -> Result<Option<Vec<String>>, String> {
    let mut queued_roots = Vec::new();
    for root in &discovery.roots {
        if let Some(handler) = on_control.as_mut() {
            if let Err(error) = handler() {
                report.cancelled = true;
                if super::is_transfer_cancelled(&error) {
                    report
                        .remaining_paths
                        .extend(discovery.roots.iter().map(|value| value.path.clone()));
                    return Ok(None);
                }
                return Err(error);
            }
        }

        let (item, shell_path, identity) = match prepare_root(&root.path, mode) {
            Ok(item) => item,
            Err(error) => {
                report.remaining_paths.push(root.path.clone());
                report.failures.push(format!("{}: {}", root.path, error));
                if let Ok(mut state) = sink_state.lock() {
                    state.mark_processed(Some(root.path.clone()), false, None);
                }
                continue;
            }
        };

        {
            // Shell callbacks can expand an 8.3 path supplied by the caller.
            let mut state = sink_state.lock_or_recover();
            if let Some(mut selected) = state.roots.remove(&root_key(Path::new(&root.path))) {
                selected.recycle_identity = identity;
                state
                    .roots
                    .insert(root_key(Path::new(&shell_path)), selected);
            }
        }
        unsafe { file_operation.DeleteItem(&item, None::<&IFileOperationProgressSink>) }
            .map_err(|error| error.to_string())?;
        queued_roots.push(root.path.clone());
    }
    Ok(Some(queued_roots))
}

// Reads how the Shell operation ended into the report: cancellation, the
// operation-level failure, the roots it removed and the items it recycled.
// Returns whether a recycle was refused.
fn read_operation_outcome(
    sink_state: &mut DeleteOperationState,
    perform_error: Option<&windows::core::Error>,
    any_aborted: bool,
    report: &mut ShellDeleteReport,
) -> bool {
    report.stopped_for_identity = sink_state.identity_failure.is_some();
    // A refused recycle stops the Shell on purpose. Its roots report their own reason
    // and stay available for a permanent delete the person confirms.
    let recycle_refused = sink_state.recycle_refused;
    report.cancelled = !report.stopped_for_identity
        && !recycle_refused
        && (any_aborted
            || sink_state.aborted
            || perform_error
                .map(|error| error.code() == E_ABORT)
                .unwrap_or(false));

    if let Some(message) = sink_state.identity_failure.take() {
        report.failures.push(message);
    } else if let Some(error) = perform_error {
        if error.code() != E_ABORT && !recycle_refused {
            report.failures.push(error.to_string());
        }
    }
    let recycled_items = std::mem::take(&mut sink_state.recycled_items);
    report.removed_roots = std::mem::take(&mut sink_state.successful_posts)
        .into_iter()
        .filter(|post| {
            !sink_state.root_failures.contains_key(&post.removed.path)
                && (post.source_removed_at_post
                    || std::fs::symlink_metadata(&post.removed.path)
                        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound))
        })
        .map(|post| post.removed)
        .collect();
    if !recycled_items.is_empty() {
        if let Some(sid) = current_user_sid() {
            report.recycled_items = recycled_items
                .into_iter()
                .filter_map(|item| {
                    RecycleEntry::capture(
                        &item.original_path,
                        &item.shell_path,
                        &sid,
                        item.identity,
                    )
                })
                .collect();
        }
    }
    recycle_refused
}

// Sorts each queued root into completed, remaining or retry.
// A successful Shell post can precede another process recreating the same name.
// A dangling link still at that name counts as an existing entry.
fn settle_queued_roots(
    queued_roots: Vec<String>,
    sink_state: &mut DeleteOperationState,
    recycle_refused: bool,
    report: &mut ShellDeleteReport,
) {
    let removed: HashSet<&str> = report
        .removed_roots
        .iter()
        .map(|root| root.path.as_str())
        .collect();
    for root in queued_roots {
        if removed.contains(root.as_str())
            || (!report.stopped_for_identity
                && std::fs::symlink_metadata(&root)
                    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound))
        {
            report.completed_paths.push(root);
        } else if let Some(message) = sink_state.root_failures.remove(&root) {
            report.remaining_paths.push(root);
            report.failures.push(message);
        } else {
            let reported = report
                .failures
                .iter()
                .any(|message| message.starts_with(&format!("{root}:")));
            if recycle_refused && !reported {
                // The Shell stopped at another root before it reached this one.
                report.retry_paths.push(root);
                continue;
            }
            report.remaining_paths.push(root.clone());
            if !reported {
                report
                    .failures
                    .push(format!("{root}: Delete did not complete"));
            }
        }
    }
}

fn fallback_delete_discovery(paths: &[String]) -> DeleteDiscoveryPlan {
    let mut plan = DeleteDiscoveryPlan::default();
    for raw_path in paths {
        if raw_path.trim().is_empty() {
            continue;
        }
        plan.roots.push(DeleteDiscoveryRoot {
            path: raw_path.clone(),
            item_count: 1,
            byte_count: 0,
        });
    }
    plan.item_count = plan.roots.len();
    plan
}
