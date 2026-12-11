// Hard-delete helpers for permanently removing filesystem entries.
use super::transfer::delete_discovery::DeleteDiscoveryPlan;
use super::{DeleteIdentities, DeleteReport, TransferControlCallback, TransferProgressCallback};

#[cfg(windows)]
mod verified;

#[cfg(target_os = "windows")]
use super::transfer::native_delete_windows::{shell_delete_entries, ShellDeleteMode};
#[cfg(not(target_os = "windows"))]
use std::fs;
#[cfg(not(target_os = "windows"))]
use std::path::PathBuf;

pub(crate) fn delete_entries(
    paths: Vec<String>,
    discovery: Option<&DeleteDiscoveryPlan>,
    expected_identities: Option<&DeleteIdentities>,
    mut on_progress: Option<&mut TransferProgressCallback>,
    mut on_control: Option<&mut TransferControlCallback>,
) -> Result<DeleteReport, String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(expected) = expected_identities {
            return verified::delete(&paths, expected, discovery, on_progress, on_control);
        }
        let skipped = skipped_delete_paths(&paths);
        let report = shell_delete_entries(
            discovery,
            paths,
            ShellDeleteMode::Permanent,
            &mut on_progress,
            &mut on_control,
        )?;
        Ok(DeleteReport {
            removed_roots: report.removed_roots,
            deleted: report.completed_paths.len(),
            skipped,
            cancelled: report.cancelled,
            failures: report.failures,
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        if expected_identities.is_some() {
            return Err("Verified Recycle Bin fallback is only supported on Windows.".into());
        }
        legacy_delete_entries(paths, on_progress, on_control)
    }
}

fn skipped_delete_paths(paths: &[String]) -> usize {
    paths.iter().filter(|path| path.trim().is_empty()).count()
}

#[cfg(not(target_os = "windows"))]
fn legacy_delete_entries(
    paths: Vec<String>,
    mut on_progress: Option<&mut TransferProgressCallback>,
    mut on_control: Option<&mut TransferControlCallback>,
) -> Result<DeleteReport, String> {
    let mut report = DeleteReport {
        removed_roots: Vec::new(),
        deleted: 0,
        skipped: 0,
        cancelled: false,
        failures: Vec::new(),
    };
    let total = paths.len();

    for (index, path) in paths.into_iter().enumerate() {
        if let Some(callback) = on_control.as_mut() {
            if let Err(error) = callback() {
                report.cancelled = true;
                if !super::transfer::is_transfer_cancelled(&error) {
                    return Err(error);
                }
                break;
            }
        }

        let processed = index;
        let completed = index + 1;
        if path.trim().is_empty() {
            report.skipped += 1;
            emit_delete_progress(&mut on_progress, completed, total, None, None);
            continue;
        }

        emit_delete_progress(&mut on_progress, processed, total, Some(path.clone()), None);

        let target = PathBuf::from(&path);
        let metadata = match fs::metadata(&target) {
            Ok(value) => value,
            Err(err) => {
                report.failures.push(format!("{path}: {err}"));
                emit_delete_progress(
                    &mut on_progress,
                    completed,
                    total,
                    None,
                    Some(super::CompletedTransferItem {
                        path,
                        source_removed: false,
                    }),
                );
                continue;
            }
        };
        let hard_delete = || {
            if metadata.is_dir() {
                fs::remove_dir_all(&target)
            } else {
                fs::remove_file(&target)
            }
        };
        let result = hard_delete();
        let source_removed = result.is_ok();
        match result {
            Ok(_) => {
                report.deleted += 1;
                report.removed_roots.push(super::RemovedRoot {
                    path: path.clone(),
                    kind: if metadata.is_dir() {
                        super::transfer::EntryKind::Directory
                    } else {
                        super::transfer::EntryKind::File
                    },
                    recycled: false,
                });
            }
            Err(err) => report.failures.push(format!("{path}: {err}")),
        }
        emit_delete_progress(
            &mut on_progress,
            completed,
            total,
            None,
            Some(super::CompletedTransferItem {
                path,
                source_removed,
            }),
        );
    }

    Ok(report)
}

#[cfg(not(target_os = "windows"))]
fn emit_delete_progress(
    on_progress: &mut Option<&mut TransferProgressCallback>,
    processed: usize,
    total: usize,
    current_path: Option<String>,
    completed_item: Option<super::CompletedTransferItem>,
) {
    let Some(callback) = on_progress.as_mut() else {
        return;
    };
    callback(super::TransferProgressUpdate {
        processed,
        total,
        current_path,
        completed_item,
        ..Default::default()
    });
}
