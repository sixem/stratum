// Encode privately. Only the short publication step can change a selected original.
use super::ConversionJobItem;
use crate::domain::filesystem::{
    staging::{rename_new, retry_sharing, StageDirectory},
    transfer::recovery::OverwriteJournal,
};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
mod backup;
use backup::{Backup, Original};

#[cfg(test)]
#[path = "output_tests.rs"]
mod tests;

// Use physical parents for both the live renames and their restart records.
fn physical_path(path: &Path) -> io::Result<PathBuf> {
    let path = std::path::absolute(path)?;
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    Ok(fs::canonicalize(parent)?.join(path.file_name().ok_or(io::ErrorKind::InvalidInput)?))
}

pub(super) struct ConversionOutput {
    pub(super) source: PathBuf,
    pub(super) payload: PathBuf,
    destination: PathBuf,
    _workspace: StageDirectory,
    originals: Vec<Original>,
}

impl ConversionOutput {
    pub(super) fn prepare(item: &ConversionJobItem) -> Result<Self, String> {
        let destination = Path::new(item.destination_path());
        let parent = destination.parent().ok_or("Missing output folder")?;
        fs::create_dir_all(parent)
            .map_err(|err| format!("Cannot open {}: {err}", parent.display()))?;
        let destination = physical_path(destination).map_err(|err| err.to_string())?;
        let source = physical_path(Path::new(item.source_path())).map_err(|err| err.to_string())?;
        let mut originals = Vec::new();
        if item.delete_source_after_success() {
            originals.push(
                Original::open(&source)
                    .map_err(|err| format!("Cannot replace {}: {err}", source.display()))?,
            );
        }
        match fs::symlink_metadata(&destination) {
            Ok(_) if !item.overwrite() => {
                return Err(format!("Output already exists: {}", destination.display()))
            }
            Ok(_) => originals.push(
                Original::open(&destination)
                    .map_err(|err| format!("Cannot replace {}: {err}", destination.display()))?,
            ),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Cannot check {}: {err}", destination.display())),
        }
        let workspace = StageDirectory::beside(&destination, "conversion")
            .map_err(|err| format!("Cannot stage output in {}: {err}", parent.display()))?;
        let mut payload = workspace.path.join("output");
        if let Some(extension) = destination.extension() {
            payload.set_extension(extension);
        }
        Ok(Self {
            source,
            payload,
            destination,
            _workspace: workspace,
            originals,
        })
    }

    pub(super) fn discard(&self) -> Result<(), String> {
        match retry_sharing(|| fs::remove_file(&self.payload)) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(format!(
                "Could not remove temporary output {}: {err}",
                self.payload.display()
            )),
        }
    }

    pub(super) fn commit(mut self, journal: &OverwriteJournal) -> Result<Option<String>, String> {
        let mut backups = Vec::new();
        let publish = (|| {
            // Record every original before vacating the first filename.
            for original in self.originals.drain(..) {
                backups.push(Backup::prepare(
                    original,
                    journal,
                    &self.payload,
                    &self.destination,
                )?);
            }
            for backup in &mut backups {
                backup.stage()?;
            }
            retry_sharing(|| rename_new(&self.payload, &self.destination))
                .map_err(|err| format!("Cannot publish {}: {err}", self.destination.display()))
        })();
        if let Err(mut error) = publish {
            let mut restored = true;
            for backup in backups.into_iter().rev() {
                if let Err(restore) = backup.rollback() {
                    error.push_str(&format!(". {restore}"));
                    restored = false;
                }
            }
            // Recovery uses the pending payload's identity to verify an interrupted rename.
            if restored {
                if let Err(cleanup) = self.discard() {
                    error.push_str(&format!(". {cleanup}"));
                }
            }
            return Err(error);
        }
        // Publication is final. Each failed cleanup leaves its own record in Work.
        let failures: Vec<_> = backups
            .into_iter()
            .filter_map(|backup| backup.retire().err())
            .collect();
        Ok((!failures.is_empty()).then(|| {
            format!(
                "Saved {}. {}",
                self.destination.display(),
                failures.join(". ")
            )
        }))
    }
}
