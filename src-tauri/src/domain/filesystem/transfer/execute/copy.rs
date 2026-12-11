// Merge copy manifests one conflict at a time. Each new file or subtree is
// complete before its final destination name is published.
use super::super::common::{
    check_transfer_control, existing_entry_kind, BatchPosition, CopyDecisions, CopyExecution,
    TransferCallbacks, TransferEntryKind,
};
use super::super::manifest::{TransferManifestEntry, TransferManifestRoot};
use super::super::overwrite::{verify_version, BatchOutput};
use super::progress::{emit_file_bytes, emit_file_start, emit_path_progress};
use super::staging::TransferStage;
use crate::domain::filesystem::{
    CompletedFileWork, CopyAction, CopyReport, TransferControlCallback, TransferProgressCallback,
};
use std::fs;
use std::path::Path;

#[cfg(not(target_os = "windows"))]
fn copy_file_entry_fallback(
    entry: &TransferManifestEntry,
    destination: &Path,
    position: BatchPosition,
    on_progress: &mut Option<&mut TransferProgressCallback>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<(), String> {
    use std::io::{Read, Write};

    let BatchPosition { processed, total } = position;
    let mut reader = fs::File::open(&entry.source).map_err(|err| err.to_string())?;
    let mut writer = fs::File::create_new(destination).map_err(|err| err.to_string())?;
    let mut copied = 0u64;
    let mut buffer = vec![0u8; super::super::common::COPY_CHUNK_SIZE];
    loop {
        check_transfer_control(on_control)?;
        let bytes = reader.read(&mut buffer).map_err(|err| err.to_string())?;
        if bytes == 0 {
            break;
        }
        writer
            .write_all(&buffer[..bytes])
            .map_err(|err| err.to_string())?;
        copied = copied.saturating_add(bytes as u64);
        emit_file_bytes(
            processed,
            total,
            copied,
            entry.bytes_total,
            None,
            on_progress,
        );
    }
    if let Ok(metadata) = reader.metadata() {
        let _ = fs::set_permissions(destination, metadata.permissions());
    }
    Ok(())
}

pub(super) fn copy_staged_entry(
    entry: &TransferManifestEntry,
    destination_root: &Path,
    staged_root: &Path,
    position: BatchPosition,
    on_progress: &mut Option<&mut TransferProgressCallback>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<(), String> {
    let BatchPosition { processed, total } = position;
    check_transfer_control(on_control)?;
    let relative = entry
        .destination
        .strip_prefix(destination_root)
        .map_err(|err| err.to_string())?;
    // Joining an empty path can add a trailing separator to a file name.
    let destination = if relative.as_os_str().is_empty() {
        staged_root.to_owned()
    } else {
        staged_root.join(relative)
    };
    if entry.kind == TransferEntryKind::Directory {
        emit_path_progress(&entry.source, processed, total, on_progress);
        return fs::create_dir(destination).map_err(|err| err.to_string());
    }

    emit_file_start(entry, processed, total, on_progress);
    #[cfg(target_os = "windows")]
    super::super::native_windows::copy_file_entry_native(
        &entry.source,
        &destination,
        entry.kind,
        position,
        entry.bytes_total,
        on_progress,
        on_control,
    )?;
    #[cfg(not(target_os = "windows"))]
    copy_file_entry_fallback(entry, &destination, position, on_progress, on_control)?;
    emit_file_bytes(
        processed,
        total,
        entry.bytes_total,
        entry.bytes_total,
        Some(CompletedFileWork {
            files: 1,
            bytes: entry.bytes_total,
        }),
        on_progress,
    );
    Ok(())
}

pub(super) fn execute_copy_manifest_root(
    journal: &super::super::recovery::OverwriteJournal,
    root: &TransferManifestRoot,
    position: BatchPosition,
    callbacks: &mut TransferCallbacks<'_>,
    decisions: &mut CopyDecisions,
    report: &mut CopyReport,
    on_skip: &mut dyn FnMut(),
) -> Result<CopyExecution, String> {
    let BatchPosition { processed, total } = position;
    let TransferCallbacks {
        on_progress,
        on_control,
    } = callbacks;
    let mut outcome = CopyExecution {
        copied_root: true,
        skipped_any: false,
    };
    let mut remaining = root.entries.as_slice();
    while let Some((entry, rest)) = remaining.split_first() {
        check_transfer_control(on_control)?;
        let existing = existing_entry_kind(&entry.destination).map_err(|err| err.to_string())?;
        let action = decisions.take(&entry.source, &entry.destination);
        let skip = matches!(action, Some(CopyAction::Skip));
        let expected = if let Some(CopyAction::Overwrite {
            destination_version,
        }) = action
        {
            verify_version(
                &entry.destination,
                existing.is_some(),
                decisions
                    .published
                    .get(&entry.destination)
                    .or(destination_version.as_ref()),
            )?
        } else {
            None
        };
        if entry.kind == TransferEntryKind::Directory
            && existing == Some(TransferEntryKind::Directory)
            && !skip
        {
            remaining = rest;
            continue;
        }
        // The manifest is in depth-first order. A directory replacing a file
        // owns this entire run, including every child whose copy could fail.
        let descendants = if entry.kind == TransferEntryKind::Directory {
            rest.iter()
                .take_while(|child| child.source.starts_with(&entry.source))
                .count()
        } else {
            0
        };
        let (subtree, next) = remaining.split_at(descendants + 1);
        remaining = next;
        if skip {
            on_skip();
            outcome.skipped_any = true;
            if entry.source == root.source {
                outcome.copied_root = false;
            }
            continue;
        }
        if existing.is_some() {
            if expected.is_none() {
                return Err("destination already exists".to_string());
            }
            if existing == Some(TransferEntryKind::Directory) {
                super::super::overlap::check(&root.source, root.kind, &entry.destination)?;
            }
        }

        let mut stage = TransferStage::new(journal, &root.source, root.kind, &entry.destination)?;
        let incoming = stage.payload()?;
        for child in subtree {
            // Descendant decisions require a merge. A reviewed parent disappeared
            // or changed kind if its whole subtree is now being published at once.
            if decisions
                .by_destination
                .get(&child.destination)
                .is_some_and(|sources| sources.contains_key(&child.source))
            {
                return Err(format!(
                    "{} changed after conflict review. Review it again.",
                    entry.destination.display()
                ));
            }
            copy_staged_entry(
                child,
                &entry.destination,
                &incoming,
                position,
                on_progress,
                on_control,
            )?;
        }
        check_transfer_control(on_control)?;
        let mut batch_outputs = Vec::new();
        if processed + 1 < total && !decisions.by_destination.is_empty() {
            for child in subtree.iter().filter(|child| {
                decisions
                    .by_destination
                    .get(&child.destination)
                    .is_some_and(|sources| {
                        sources
                            .values()
                            .any(|a| matches!(a, CopyAction::Overwrite { .. }))
                    })
            }) {
                let relative = child
                    .destination
                    .strip_prefix(&entry.destination)
                    .map_err(|err| err.to_string())?;
                let observed =
                    BatchOutput::observe(&incoming, relative).map_err(|err| err.to_string())?;
                batch_outputs.push((&child.destination, observed));
            }
        }
        stage
            .publish(
                &incoming,
                expected.as_ref(),
                &mut report.failures,
                &mut report.folder_backups,
            )
            .map_err(|err| err.to_string())?;
        report.published = true;
        for (path, observed) in batch_outputs {
            if let Ok(version) = observed.published() {
                decisions.published.insert(path.clone(), version);
            } else {
                decisions.published.remove(path);
            }
        }
    }
    Ok(outcome)
}
