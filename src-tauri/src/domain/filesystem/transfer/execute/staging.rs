// Keep incomplete copies on the destination volume until they are ready to publish.
use super::super::{
    common::{existing_entry_kind, remove_path_by_kind, TransferEntryKind},
    overlap,
    overwrite::OverwriteVersion,
    recovery::{OverwriteJournal, PendingOverwrite},
};
use crate::domain::filesystem::staging::{rename_new, StageDirectory};
use std::path::{Path, PathBuf};
use std::{fs, io};

pub(super) struct TransferStage<'a> {
    journal: &'a OverwriteJournal,
    source: &'a Path,
    source_kind: TransferEntryKind,
    destination: &'a Path,
    directory: StageDirectory,
    partial_copy: Option<StageDirectory>,
    keep_for_recovery: bool,
}

impl<'a> TransferStage<'a> {
    pub(super) fn new(
        journal: &'a OverwriteJournal,
        source: &'a Path,
        source_kind: TransferEntryKind,
        destination: &'a Path,
    ) -> Result<Self, String> {
        let parent = destination.parent().ok_or("Missing destination parent")?;
        let name = destination.file_name().ok_or("Missing destination name")?;
        // An editable junction in the displayed path must never redirect staged writes or cleanup.
        let resolved_parent = fs::canonicalize(parent).map_err(|e| e.to_string())?;
        let directory = StageDirectory::beside(&resolved_parent.join(name), "transfer")
            .map_err(|e| e.to_string())?;
        Ok(Self {
            journal,
            source,
            source_kind,
            destination,
            directory,
            partial_copy: None,
            keep_for_recovery: false,
        })
    }

    pub(super) fn payload(&mut self) -> Result<PathBuf, String> {
        // Claim a fresh private workspace before copying. A direct same-volume
        // rename never owns any partial copy that would need recursive cleanup.
        let workspace = StageDirectory::create(self.directory.path.join("incoming"))
            .map_err(|error| error.to_string())?;
        let payload = workspace.path.join("item");
        self.partial_copy = Some(workspace);
        Ok(payload)
    }

    // Callers finish all cancellable work before this commit. A same-volume
    // move can publish its source directly without copying the tree.
    pub(super) fn publish(
        &mut self,
        prepared: &Path,
        existing: Option<&OverwriteVersion>,
        cleanup_failures: &mut Vec<String>,
        folder_backups: &mut Vec<PathBuf>,
    ) -> io::Result<()> {
        self.publish_item(prepared, existing, cleanup_failures, folder_backups)?;
        self.partial_copy = None;
        Ok(())
    }

    fn publish_item(
        &mut self,
        prepared: &Path,
        existing: Option<&OverwriteVersion>,
        cleanup_failures: &mut Vec<String>,
        folder_backups: &mut Vec<PathBuf>,
    ) -> io::Result<()> {
        let displayed = self.destination;
        let parent = displayed.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = displayed.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let resolved = self
            .directory
            .path
            .parent()
            .ok_or(io::ErrorKind::InvalidInput)?;
        if fs::canonicalize(parent)? != resolved {
            return Err(io::Error::other(format!(
                "The destination folder changed: {}",
                parent.display()
            )));
        }
        let physical_path = resolved.join(name);
        let destination = physical_path.as_path();
        let Some(expected) = existing else {
            return rename_new(prepared, destination);
        };
        // Move only the verified item aside. A new arrival keeps its name even
        // if it appears between this rename and publication or rollback.
        let previous = self.directory.path.join("previous");
        let (previous_kind, intent) =
            self.stage_original(destination, &previous, prepared, expected)?;
        if let Err(error) = rename_new(prepared, destination) {
            if let Err(restore) = rename_new(&previous, destination) {
                self.keep_for_recovery = true;
                return Err(io::Error::other(format!(
                    "{error}. Could not restore {} ({restore}). The previous item is at {}",
                    destination.display(),
                    previous.display()
                )));
            }
            let _ = intent.finish();
            return Err(error);
        }
        if previous_kind == TransferEntryKind::Directory {
            // The reviewed root version cannot vouch for later edits inside this tree.
            let backup = retain_folder(&previous, destination, displayed);
            let still_staged = backup == previous;
            folder_backups.push(backup);
            if still_staged {
                return Ok(());
            }
        } else if let Err(error) = remove_path_by_kind(&previous, previous_kind) {
            self.keep_for_recovery = true;
            cleanup_failures.push(format!(
                "Replaced {}, but could not clean up {}: {error}",
                destination.display(),
                previous.display()
            ));
            return Ok(());
        }
        if let Err(error) = intent.finish() {
            cleanup_failures.push(format!(
                "Replaced {}, but could not close its recovery record: {error}",
                displayed.display()
            ));
        }
        Ok(())
    }

    fn stage_original(
        &self,
        destination: &Path,
        previous: &Path,
        prepared: &Path,
        expected: &OverwriteVersion,
    ) -> io::Result<(TransferEntryKind, PendingOverwrite)> {
        if existing_entry_kind(destination)? == Some(TransferEntryKind::Directory) {
            overlap::check(self.source, self.source_kind, destination).map_err(io::Error::other)?;
        }
        expected.move_to_backup(destination, previous, |original_id| {
            self.journal
                .begin(destination, &self.directory.path, prepared, original_id)
                .map_err(|error| {
                    io::Error::other(format!("Could not record overwrite recovery: {error}"))
                })
        })
    }
}

fn retain_folder(previous: &Path, destination: &Path, displayed: &Path) -> PathBuf {
    if let Some(name) = destination.file_name() {
        for number in 1..=10_000 {
            let mut backup_name = name.to_owned();
            if number == 1 {
                backup_name.push(" (backup)");
            } else {
                backup_name.push(format!(" (backup {number})"));
            }
            let backup = destination.with_file_name(&backup_name);
            match rename_new(previous, &backup) {
                Ok(()) => return displayed.with_file_name(backup_name),
                Err(err)
                    if err.kind() == io::ErrorKind::AlreadyExists
                        || fs::symlink_metadata(&backup).is_ok() =>
                {
                    continue
                }
                Err(_) => break,
            }
        }
    }
    // A long name or a busy directory can prevent the cosmetic rename. The
    // workspace only removes empty directories, so this remains a usable backup.
    previous.to_owned()
}

impl Drop for TransferStage<'_> {
    fn drop(&mut self) {
        if let Some(workspace) = self.partial_copy.take() {
            if !self.keep_for_recovery {
                let payload = workspace.path.join("item");
                if let Ok(Some(kind)) = existing_entry_kind(&payload) {
                    let _ = remove_path_by_kind(&payload, kind);
                }
            }
        }
    }
}

#[cfg(test)]
mod recovery_tests;
