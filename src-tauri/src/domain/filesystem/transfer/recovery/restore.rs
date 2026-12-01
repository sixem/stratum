// Replay the two overwrite renames only when the recorded filesystem entries still match.
use super::{Intent, OverwriteNotice};
use crate::domain::filesystem::{
    file_identity::{file_id, rename_verified, resolved_id},
    EntryIdentity,
};
#[cfg(unix)]
use std::fs::File;
use std::{fs, io, path::Path};

fn entry_exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

impl Intent {
    pub(super) fn backup_name(&self) -> &str {
        if self.conversion_output.is_some() {
            "original"
        } else {
            "previous"
        }
    }

    // Restore only our displaced entry, using a no-clobber rename. Recovery never deletes either payload.
    pub(super) fn restore(&self, notice: &mut OverwriteNotice) -> io::Result<bool> {
        let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid overwrite location");
        let parent = self.destination.parent().ok_or_else(invalid)?;
        let prefix = if self.conversion_output.is_some() {
            ".stratum-conversion-backup-"
        } else {
            ".stratum-transfer-"
        };
        if !parent.is_absolute()
            || self.stage.parent() != Some(parent)
            || !self
                .stage
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(prefix))
        {
            return Err(invalid());
        }
        // Resolve once so changing a junction cannot redirect a later rename.
        let resolved = fs::canonicalize(parent)?;
        self.parent_id.verify(resolved_id(&resolved)?)?;
        let destination = resolved.join(self.destination.file_name().ok_or_else(invalid)?);
        let stage = resolved.join(self.stage.file_name().ok_or_else(invalid)?);
        let published = self.conversion_output.as_ref().is_some_and(|output| {
            EntryIdentity::read(output).is_ok_and(|id| id == self.incoming_id)
        });
        if !entry_exists(&stage)? {
            if published
                || EntryIdentity::read(&destination)
                    .is_ok_and(|id| id == self.original_id || id == self.incoming_id)
            {
                return Ok(true);
            }
            return Err(io::Error::other("The staging folder is unavailable."));
        }
        #[cfg(windows)]
        let guard = crate::domain::filesystem::staging::pin_directory(&stage)?;
        #[cfg(unix)]
        let guard = {
            if !fs::symlink_metadata(&stage)?.is_dir() {
                return Err(invalid());
            }
            File::open(&stage)?
        };
        self.stage_id.verify(file_id(&guard)?)?;
        let previous = stage.join(self.backup_name());
        let staged_copy = self.incoming == self.stage.join("incoming").join("item");
        let incoming = if staged_copy {
            stage.join("incoming").join("item")
        } else {
            self.incoming.clone()
        };
        notice.previous = entry_exists(&previous)?.then(|| previous.clone());
        notice.incoming = entry_exists(&incoming)?.then_some(incoming);
        let occupied = entry_exists(&destination)?;
        if notice.previous.is_some() {
            if occupied || published {
                if EntryIdentity::read(&previous)? != self.original_id {
                    return Err(io::Error::other("The staged original has been replaced."));
                }
                notice.message = if published {
                    "The converted output is in place. The previous item was kept."
                } else {
                    "The destination is occupied. The previous item was kept."
                }
                .into();
                return Ok(false);
            }
            // A published item may have since been deleted on purpose. Only roll back
            // when the same incoming item is still waiting for the second rename.
            let pending = notice
                .incoming
                .as_ref()
                .map(|path| EntryIdentity::read(path))
                .transpose()?;
            if pending.as_ref() != Some(&self.incoming_id) {
                notice.message =
                    "The incoming item was moved or replaced. Review the staged original.".into();
                return Ok(false);
            }
            rename_verified(&previous, &destination, &self.original_id)?;
            notice.previous = None;
        } else if !occupied && !published {
            return Err(io::Error::other("The original could not be located."));
        }
        if (staged_copy || self.conversion_output.is_some()) && notice.incoming.is_some() {
            notice.message = "The destination is in place. The staged copy was kept.".into();
            return Ok(false);
        }
        Ok(true)
    }
}
