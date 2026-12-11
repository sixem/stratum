// Merge a folder into an existing folder of the same name. A free name moves or
// copies through the ordinary root path, a plain folder meeting a plain folder
// merges in turn, and an occupied name is replaced only with a reviewed
// overwrite. Anything else stays where it is, so a merge never removes an item
// the user did not approve replacing.
use super::super::common::{
    check_transfer_control, existing_entry_kind, BatchPosition, TransferCallbacks,
    TransferEntryKind,
};
use super::super::is_transfer_cancelled;
use super::super::recovery::OverwriteJournal;
use super::super::strategy::classify_transfer_root;
use super::progress::emit_path_progress;
use super::transfer::{
    execute_fast_move_root, execute_transfer_root, FastMoveOutcome, TransferOutcome,
};
use crate::domain::filesystem::{
    EntryIdentity, MovedTransferEntry, TransferOptions, TransferReport,
};
use std::path::Path;
use std::{fs, io};

pub(super) struct FolderMerge<'a, 'b> {
    pub journal: &'a OverwriteJournal,
    pub options: Option<&'a TransferOptions>,
    pub should_move: bool,
    pub position: BatchPosition,
    pub callbacks: &'a mut TransferCallbacks<'b>,
    pub report: &'a mut TransferReport,
    // Occupied names left in place, counted like skipped conflicts.
    pub skipped: usize,
    pub failed: bool,
}

impl FolderMerge<'_, '_> {
    // Returns whether every child landed. A move then removes the emptied
    // source folder, so Undo can recreate it from the moved entries.
    pub(super) fn folder(&mut self, source: &Path, destination: &Path) -> Result<bool, String> {
        let mut children = fs::read_dir(source)
            .and_then(|entries| {
                entries
                    .map(|entry| entry.map(|entry| entry.path()))
                    .collect::<io::Result<Vec<_>>>()
            })
            .map_err(|err| format!("Cannot read {}: {err}", source.display()))?;
        children.sort();

        let mut settled = true;
        for child in children {
            check_transfer_control(&mut self.callbacks.on_control)?;
            let Some(name) = child.file_name() else {
                continue;
            };
            let target = destination.join(name);
            let result = match (existing_entry_kind(&child), existing_entry_kind(&target)) {
                (
                    Ok(Some(TransferEntryKind::Directory)),
                    Ok(Some(TransferEntryKind::Directory)),
                ) => self.folder(&child, &target),
                _ => self.item(&child, destination),
            };
            match result {
                Ok(true) => {}
                Ok(false) => settled = false,
                Err(error) if is_transfer_cancelled(&error) => return Err(error),
                Err(error) => {
                    self.report
                        .failures
                        .push(format!("{}: {error}", child.display()));
                    self.failed = true;
                    settled = false;
                }
            }
        }

        if settled && self.should_move {
            fs::remove_dir(source).map_err(|err| {
                format!("The contents moved, but the folder could not be removed: {err}")
            })?;
        }
        Ok(settled)
    }

    fn item(&mut self, source: &Path, destination: &Path) -> Result<bool, String> {
        let raw = source
            .to_str()
            .ok_or("Stratum cannot transfer this name.")?;
        let Some(strategy) = classify_transfer_root(
            raw,
            destination,
            self.options,
            &mut self.callbacks.on_control,
        )?
        else {
            self.skipped += 1;
            return Ok(false);
        };
        // An occupied name without a reviewed overwrite was skipped in review,
        // or appeared since. Either way both items stay where they are.
        if !strategy.overwrite
            && existing_entry_kind(&strategy.destination)
                .map_err(|err| err.to_string())?
                .is_some()
        {
            self.skipped += 1;
            return Ok(false);
        }

        let BatchPosition { processed, total } = self.position;
        if strategy.use_fast_move && !strategy.overwrite {
            emit_path_progress(
                &strategy.source,
                processed,
                total,
                &mut self.callbacks.on_progress,
            );
            if let FastMoveOutcome::Moved(identity) = execute_fast_move_root(
                &strategy.source,
                &strategy.destination,
                None,
                &mut self.callbacks.on_control,
            )? {
                self.record_move(&strategy.source, &strategy.destination, identity);
                return Ok(true);
            }
        }

        match execute_transfer_root(
            self.journal,
            &strategy,
            None,
            self.position,
            self.callbacks,
            self.report,
        )? {
            TransferOutcome::Moved(identity) => {
                self.record_move(&strategy.source, &strategy.destination, identity);
                Ok(true)
            }
            TransferOutcome::Copied => {
                self.report.published = true;
                // A move that copied but kept its source already reported why.
                if strategy.should_move {
                    self.failed = true;
                }
                Ok(!strategy.should_move)
            }
        }
    }

    fn record_move(&mut self, source: &Path, destination: &Path, identity: Option<EntryIdentity>) {
        self.report.published = true;
        self.report.moved_entries.push(MovedTransferEntry {
            source_path: source.to_string_lossy().into_owned(),
            destination_path: destination.to_string_lossy().into_owned(),
            identity,
        });
    }
}
