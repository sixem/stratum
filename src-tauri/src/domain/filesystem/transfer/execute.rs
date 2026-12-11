// Transfer execution for copy and move operations.
// The executor walks a manifest built during planning so it never has to
// rediscover reparse-point behavior in the hot copy loop.
mod copy;
mod merge;
mod move_source;
#[cfg(windows)]
pub(crate) use move_source::{CopiedMoveSources, PinnedMoveSource};
mod progress;
#[cfg(test)]
mod replace_tests;
mod staging;
mod transfer;

use self::copy::execute_copy_manifest_root;
use self::progress::{emit_path_progress, emit_root_completion};
use self::transfer::{land_root, Landed};
use super::common::EntryKind;
use super::common::{
    check_transfer_control, entry_kind_for_transfer_kind, BatchPosition, CopyDecisions,
    TransferCallbacks,
};
use super::manifest::{build_copy_manifest, validate_destination};
use super::recovery::OverwriteJournal;
use super::strategy::{classify_transfer_root, merges_into_existing, TransferRootStrategy};
use super::TRANSFER_CANCELLED_MESSAGE;
use crate::domain::filesystem::{
    CopyOptions, CopyReport, EntryIdentity, MovedTransferEntry, RootOutcome, RootReporter,
    TransferControlCallback, TransferOptions, TransferProgressCallback, TransferReport,
};

use std::path::Path;

// A cancelled root ends the job, including when it is the last item in the batch.
fn record_root_failure(
    failures: &mut Vec<String>,
    path: &str,
    error: String,
    on_root: &mut RootReporter<'_>,
) -> Result<(), String> {
    if error == TRANSFER_CANCELLED_MESSAGE {
        return Err(error);
    }
    on_root.record(Path::new(path), RootOutcome::Failed);
    failures.push(format!("{path}: {error}"));
    Ok(())
}

#[cfg(test)]
pub(super) fn copy_entries(
    paths: Vec<String>,
    destination: String,
    options: Option<CopyOptions>,
    on_progress: Option<&mut TransferProgressCallback>,
    on_control: Option<&mut TransferControlCallback>,
) -> Result<CopyReport, String> {
    copy_entries_reported(
        &OverwriteJournal::for_test(),
        &paths,
        destination,
        options,
        on_progress,
        on_control,
        &mut RootReporter::new(0, &mut |_, _| {}),
    )
}

pub(crate) fn copy_entries_reported(
    journal: &OverwriteJournal,
    paths: &[String],
    destination: String,
    options: Option<CopyOptions>,
    on_progress: Option<&mut TransferProgressCallback>,
    on_control: Option<&mut TransferControlCallback>,
    on_root: &mut RootReporter<'_>,
) -> Result<CopyReport, String> {
    let mut callbacks = TransferCallbacks {
        on_progress,
        on_control,
    };
    let target_path = validate_destination(&destination)?;
    let mut decisions = CopyDecisions::new(options);

    let mut report = CopyReport {
        status: Default::default(),
        published: false,
        copied: 0,
        skipped: 0,
        failures: Vec::new(),
        folder_backups: Vec::new(),
        destination: Default::default(),
    };

    let requested = selected_roots(paths, on_root);
    let total = requested.len();

    for (index, raw_path) in requested.into_iter().enumerate() {
        check_transfer_control(&mut callbacks.on_control)?;
        let processed = index;
        let completed = index + 1;

        let manifest =
            match build_copy_manifest(Path::new(raw_path), &target_path, &mut callbacks.on_control)
            {
                Ok(manifest) => manifest,
                Err(error) => {
                    record_root_failure(&mut report.failures, raw_path, error, on_root)?;
                    emit_root_completion(
                        raw_path,
                        false,
                        completed,
                        total,
                        &mut callbacks.on_progress,
                    );
                    continue;
                }
            };

        match execute_copy_manifest_root(
            journal,
            &manifest,
            BatchPosition { processed, total },
            &mut callbacks,
            &mut decisions,
            &mut report,
            &mut || on_root.record(&manifest.source, RootOutcome::Skipped),
        ) {
            Ok(outcome) => {
                if outcome.copied_root && !outcome.skipped_any {
                    on_root.record(
                        &manifest.source,
                        RootOutcome::Copied((
                            super::common::entry_kind_for_transfer_kind(manifest.kind),
                            &manifest.destination,
                        )),
                    );
                }
                if outcome.copied_root {
                    report.destination.record_output(&manifest.destination);
                }
            }
            Err(error) => record_root_failure(&mut report.failures, raw_path, error, on_root)?,
        }

        emit_root_completion(
            raw_path,
            false,
            completed,
            total,
            &mut callbacks.on_progress,
        );
    }

    let (status, counts) = on_root.finish(false, false);
    report.status = status;
    report.copied = counts.copied;
    report.skipped = counts.skipped;
    Ok(report)
}

// Transfers entries into a destination folder with optional overwrite.
// Auto mode moves within the same drive and copies across drives.
#[cfg(test)]
pub(crate) fn transfer_entries(
    paths: Vec<String>,
    destination: String,
    options: Option<TransferOptions>,
    on_progress: Option<&mut TransferProgressCallback>,
    on_control: Option<&mut TransferControlCallback>,
) -> Result<TransferReport, String> {
    let skipped = options.as_ref().map_or(0, |o| o.skipped_by_prompt);
    transfer_entries_reported(
        &OverwriteJournal::for_test(),
        &paths,
        destination,
        options,
        on_progress,
        on_control,
        &mut RootReporter::new(skipped, &mut |_, _| {}),
    )
}

pub(crate) fn transfer_entries_reported(
    journal: &OverwriteJournal,
    paths: &[String],
    destination: String,
    options: Option<TransferOptions>,
    on_progress: Option<&mut TransferProgressCallback>,
    on_control: Option<&mut TransferControlCallback>,
    on_root: &mut RootReporter<'_>,
) -> Result<TransferReport, String> {
    let _protected_folder = options
        .as_ref()
        .and_then(|options| options.protected_folder.as_ref())
        .map(|folder| folder.pin_for_transfer())
        .transpose()?;
    let target_path = validate_destination(&destination)?;
    let mut report = TransferReport::default();

    // A later cancellation must still return the committed paths needed by Undo.
    match transfer_roots(
        journal,
        paths,
        &target_path,
        options.as_ref(),
        TransferCallbacks {
            on_progress,
            on_control,
        },
        &mut report,
        on_root,
    ) {
        Err(error) if error == TRANSFER_CANCELLED_MESSAGE => report.cancelled = true,
        result => result?,
    }
    let (status, counts) = on_root.finish(report.cancelled, false);
    report.status = status;
    report.copied = counts.copied;
    report.moved = counts.moved;
    report.skipped = counts.skipped;
    Ok(report)
}

// What every root in one transfer batch shares.
#[derive(Clone, Copy)]
struct RootBatch<'a> {
    journal: &'a OverwriteJournal,
    target_path: &'a Path,
    options: Option<&'a TransferOptions>,
}

fn transfer_roots(
    journal: &OverwriteJournal,
    paths: &[String],
    target_path: &Path,
    options: Option<&TransferOptions>,
    mut callbacks: TransferCallbacks<'_>,
    report: &mut TransferReport,
    on_root: &mut RootReporter<'_>,
) -> Result<(), String> {
    let requested = selected_roots(paths, on_root);
    let total = requested.len();
    let superseded = super::strategy::superseded_reviews(&requested, target_path, options)?;
    let batch = RootBatch {
        journal,
        target_path,
        options,
    };

    for (index, raw_path) in requested.into_iter().enumerate() {
        check_transfer_control(&mut callbacks.on_control)?;
        let source_removed = if superseded.contains(&index) {
            on_root.record(Path::new(raw_path), RootOutcome::Skipped);
            false
        } else {
            let position = BatchPosition {
                processed: index,
                total,
            };
            match transfer_root(batch, raw_path, position, &mut callbacks, report, on_root) {
                Ok(source_removed) => source_removed,
                Err(error) => {
                    record_root_failure(&mut report.failures, raw_path, error, on_root)?;
                    false
                }
            }
        };
        emit_root_completion(
            raw_path,
            source_removed,
            index + 1,
            total,
            &mut callbacks.on_progress,
        );
    }

    Ok(())
}

// Transfers one selected root and returns whether its source was removed. The
// caller records an error as this root's failure, or ends the job on a cancel.
fn transfer_root(
    batch: RootBatch<'_>,
    raw_path: &str,
    position: BatchPosition,
    callbacks: &mut TransferCallbacks<'_>,
    report: &mut TransferReport,
    on_root: &mut RootReporter<'_>,
) -> Result<bool, String> {
    let expected = match batch
        .options
        .and_then(|options| options.expected_sources.as_ref())
    {
        Some(sources) => Some(
            sources
                .get(raw_path)
                .ok_or("Undo cannot verify this item's identity.")?,
        ),
        None => None,
    };
    let Some(strategy) = classify_transfer_root(
        raw_path,
        batch.target_path,
        batch.options,
        &mut callbacks.on_control,
    )?
    else {
        on_root.record(Path::new(raw_path), RootOutcome::Skipped);
        return Ok(false);
    };

    if merges_into_existing(&strategy, batch.options) {
        return merge_root(
            batch.journal,
            &strategy,
            batch.options,
            position,
            callbacks,
            report,
            on_root,
        );
    }

    // Grouping uses sibling paths on one volume. Never fall back to merging
    // or copying over a name that appeared while the move was queued.
    let grouped_move = strategy.should_move
        && batch
            .options
            .is_some_and(|options| options.protected_folder.is_some());
    match land_root(
        batch.journal,
        &strategy,
        expected,
        grouped_move,
        position,
        callbacks,
        report,
    )? {
        Landed::Moved(identity) => {
            record_move(report, &strategy, identity, on_root);
            Ok(true)
        }
        Landed::Copied => {
            report.published = true;
            report.destination.record_output(&strategy.destination);
            // A published copy with an unfinished move cleanup is not a successful move.
            let outcome = if strategy.should_move {
                RootOutcome::Failed
            } else {
                RootOutcome::Copied((
                    entry_kind_for_transfer_kind(strategy.kind),
                    &strategy.destination,
                ))
            };
            on_root.record(&strategy.source, outcome);
            Ok(false)
        }
    }
}

// Each moved child becomes its own Undo entry. The root succeeds only when
// every child landed; a name left in place counts as a skipped conflict.
fn merge_root(
    journal: &OverwriteJournal,
    strategy: &TransferRootStrategy,
    options: Option<&TransferOptions>,
    position: BatchPosition,
    callbacks: &mut TransferCallbacks<'_>,
    report: &mut TransferReport,
    on_root: &mut RootReporter<'_>,
) -> Result<bool, String> {
    emit_path_progress(
        &strategy.source,
        position.processed,
        position.total,
        &mut callbacks.on_progress,
    );
    let mut merge = merge::FolderMerge {
        journal,
        options,
        should_move: strategy.should_move,
        position,
        callbacks,
        report,
        skipped: 0,
        failed: false,
    };
    let result = merge.folder(&strategy.source, &strategy.destination);
    let (skipped, failed) = (merge.skipped, merge.failed);
    if report.published {
        report.destination.record_output(&strategy.destination);
    }
    let settled = match result {
        Ok(settled) => settled,
        Err(error) => {
            record_root_failure(
                &mut report.failures,
                &strategy.source.to_string_lossy(),
                error,
                on_root,
            )?;
            return Ok(false);
        }
    };
    for _ in 0..skipped {
        on_root.record(&strategy.source, RootOutcome::Skipped);
    }
    if failed {
        on_root.record(&strategy.source, RootOutcome::Failed);
    } else if settled {
        let landed = (EntryKind::Directory, strategy.destination.as_path());
        on_root.record(
            &strategy.source,
            if strategy.should_move {
                RootOutcome::Moved(landed)
            } else {
                RootOutcome::Copied(landed)
            },
        );
    }
    Ok(settled && strategy.should_move)
}

fn record_move(
    report: &mut TransferReport,
    strategy: &TransferRootStrategy,
    identity: Option<EntryIdentity>,
    on_root: &mut RootReporter<'_>,
) {
    report.published = true;
    report.destination.record_output(&strategy.destination);
    report.moved_entries.push(MovedTransferEntry {
        source_path: strategy.source.to_string_lossy().into_owned(),
        destination_path: strategy.destination.to_string_lossy().into_owned(),
        identity,
    });
    on_root.record(
        &strategy.source,
        RootOutcome::Moved((
            entry_kind_for_transfer_kind(strategy.kind),
            &strategy.destination,
        )),
    );
}

fn selected_roots<'a>(paths: &'a [String], on_root: &mut RootReporter<'_>) -> Vec<&'a str> {
    paths
        .iter()
        .map(String::as_str)
        .filter(|path| {
            if path.trim().is_empty() {
                on_root.record(Path::new(path), RootOutcome::Skipped);
                return false;
            }
            true
        })
        .collect()
}
