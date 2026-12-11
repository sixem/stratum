// Move and cross-drive transfer execution.
// Replacing by rename needs only the root. Build a manifest when bytes must be copied.
use super::super::common::{
    check_transfer_control, existing_entry_kind, BatchPosition, TransferCallbacks,
};
use super::super::manifest::{build_manifest_root, TransferManifestRoot};
use super::super::overwrite::{approved_version, BatchOutput};
use super::super::strategy::TransferRootStrategy;
use super::move_source::{pin_expected_source, remove_manifest_source, SourceSnapshot};
use super::progress::emit_path_progress;
use super::staging::TransferStage;
use crate::domain::filesystem::file_identity::{rename_verified, ObservedEntry};
use crate::domain::filesystem::staging::rename_new;
use crate::domain::filesystem::{
    EntryIdentity, TransferControlCallback, TransferProgressCallback, TransferReport,
};
use std::io::ErrorKind;
use std::path::Path;

// How one root landed. The job's overall result is transfer::outcome::TransferOutcome.
pub(super) enum Landed {
    Moved(Option<EntryIdentity>),
    Copied,
}

pub(super) enum FastMoveOutcome {
    Moved(Option<EntryIdentity>),
    CrossVolume,
}

pub(super) fn execute_fast_move_root(
    source: &Path,
    destination: &Path,
    expected: Option<&EntryIdentity>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<FastMoveOutcome, String> {
    check_transfer_control(on_control)?;

    let original = if expected.is_none() {
        ObservedEntry::capture(source)
    } else {
        None
    };
    let result = if let Some(expected) = expected {
        rename_verified(source, destination, expected)
    } else {
        rename_new(source, destination)
    };
    match result {
        Ok(()) => Ok(FastMoveOutcome::Moved(
            original.and_then(|entry| entry.published(destination)),
        )),
        // A mount point can put two paths on different volumes under one drive letter.
        Err(error) if error.kind() == ErrorKind::CrossesDevices => Ok(FastMoveOutcome::CrossVolume),
        Err(error) => Err(error.to_string()),
    }
}

fn execute_transfer_manifest_root(
    root: &TransferManifestRoot,
    staged_root: &Path,
    should_move: bool,
    position: BatchPosition,
    on_progress: &mut Option<&mut TransferProgressCallback>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<Vec<SourceSnapshot>, String> {
    let mut snapshots = Vec::new();
    for entry in &root.entries {
        check_transfer_control(on_control)?;
        let mut copy = || {
            super::copy::copy_staged_entry(
                entry,
                &root.destination,
                staged_root,
                position,
                on_progress,
                on_control,
            )
        };
        if should_move {
            snapshots.push(SourceSnapshot::copy(entry, copy)?);
        } else {
            copy()?;
        }
    }
    Ok(snapshots)
}

// Lands one classified root: a same-volume move without a replacement renames
// it, and anything else is copied (a move then removes its source). A move that
// must stay a rename fails instead of copying across volumes.
pub(super) fn land_root(
    journal: &super::super::recovery::OverwriteJournal,
    strategy: &TransferRootStrategy,
    expected: Option<&EntryIdentity>,
    rename_only: bool,
    position: BatchPosition,
    callbacks: &mut TransferCallbacks<'_>,
    report: &mut TransferReport,
) -> Result<Landed, String> {
    if (strategy.use_fast_move && !strategy.overwrite) || rename_only {
        emit_path_progress(
            &strategy.source,
            position.processed,
            position.total,
            &mut callbacks.on_progress,
        );
        match execute_fast_move_root(
            &strategy.source,
            &strategy.destination,
            expected,
            &mut callbacks.on_control,
        )? {
            FastMoveOutcome::Moved(identity) => return Ok(Landed::Moved(identity)),
            FastMoveOutcome::CrossVolume if rename_only => {
                return Err("The folder has to be on the same volume.".into());
            }
            FastMoveOutcome::CrossVolume => {}
        }
    }
    execute_transfer_root(journal, strategy, expected, position, callbacks, report)
}

pub(super) fn execute_transfer_root(
    journal: &super::super::recovery::OverwriteJournal,
    strategy: &TransferRootStrategy,
    expected: Option<&EntryIdentity>,
    position: BatchPosition,
    callbacks: &mut TransferCallbacks<'_>,
    report: &mut TransferReport,
) -> Result<Landed, String> {
    let BatchPosition { processed, total } = position;
    let TransferCallbacks {
        on_progress,
        on_control,
    } = callbacks;
    check_transfer_control(on_control)?;

    let should_move = strategy.should_move;
    if expected.is_some() && (!should_move || strategy.overwrite) {
        return Err("Undo requires moving without replacing the destination.".into());
    }
    let existing = existing_entry_kind(&strategy.destination).map_err(|err| err.to_string())?;
    if existing.is_some() && !strategy.overwrite {
        return Err("destination already exists".to_string());
    }
    let mut previous = if strategy.overwrite {
        approved_version(
            &strategy.destination,
            existing.is_some(),
            strategy.reviewed_version.as_ref(),
        )?
    } else {
        None
    };

    if strategy.use_fast_move && strategy.overwrite {
        emit_path_progress(&strategy.source, processed, total, on_progress);
        check_transfer_control(on_control)?;
        let original = ObservedEntry::capture(&strategy.source);
        // A failed cross-device publication can roll the target back under its original
        // name, changing its timestamps. Bind any fallback to that same protected entry.
        let rollback = previous
            .as_ref()
            .and_then(|_| BatchOutput::observe(&strategy.destination, Path::new("")).ok());
        let mut stage = TransferStage::new(
            journal,
            &strategy.source,
            strategy.kind,
            &strategy.destination,
        )?;
        match stage.publish(
            &strategy.source,
            previous.as_ref(),
            &mut report.failures,
            &mut report.folder_backups,
        ) {
            Ok(()) => {
                return Ok(Landed::Moved(
                    original.and_then(|entry| entry.published(&strategy.destination)),
                ));
            }
            Err(error) if error.kind() == ErrorKind::CrossesDevices => {
                if previous.is_some() {
                    previous = Some(
                        rollback
                            .ok_or("Could not verify the restored destination.")?
                            .published()
                            .map_err(|err| err.to_string())?,
                    );
                }
            }
            Err(error) => return Err(error.to_string()),
        }
    }

    let root = build_manifest_root(&strategy.source, &strategy.destination, on_control)?;
    let mut stage = TransferStage::new(journal, &root.source, root.kind, &root.destination)?;
    let verified_root = expected
        .map(|expected| pin_expected_source(&root.source, expected))
        .transpose()
        .map_err(|error| error.to_string())?;
    let incoming = stage.payload()?;
    let snapshots = execute_transfer_manifest_root(
        &root,
        &incoming,
        should_move,
        position,
        on_progress,
        on_control,
    )?;
    check_transfer_control(on_control)?;
    let staged_entry = if should_move && expected.is_none() {
        ObservedEntry::capture(&incoming)
    } else {
        None
    };
    stage
        .publish(
            &incoming,
            previous.as_ref(),
            &mut report.failures,
            &mut report.folder_backups,
        )
        .map_err(|err| err.to_string())?;
    let published = staged_entry.and_then(|entry| entry.published(&root.destination));
    drop(verified_root);
    if should_move {
        if let Err(warning) = remove_manifest_source(&root, &snapshots) {
            report.failures.push(warning);
            return Ok(Landed::Copied);
        }
        return Ok(Landed::Moved(published));
    }
    Ok(Landed::Copied)
}
