// Track each original through displacement, rollback and post-publication cleanup.
use crate::domain::filesystem::{
    file_identity::{file_id, rename_verified},
    staging::{retry_sharing, StageDirectory},
    transfer::recovery::{OverwriteJournal, PendingOverwrite},
    EntryIdentity,
};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    time::SystemTime,
};

// Keep the file object alive to prevent ID reuse while the encoder is running.
// On Windows allow renames but exclude in-place writers. Verify the actual
// staged object before retiring it, even if another app replaced the name.
pub(super) struct Original {
    path: PathBuf,
    _file: File,
    version: ((u64, u128), u64, SystemTime),
}

impl Original {
    pub(super) fn open(path: &Path) -> io::Result<Self> {
        let mut options = File::options();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
            };
            options
                .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let file = options.open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || fs::symlink_metadata(path)?.is_symlink() {
            return Err(io::Error::other("Only a regular file can be replaced"));
        }
        #[cfg(windows)]
        check_streams(&file)?;
        let version = (file_id(&file)?, metadata.len(), metadata.modified()?);
        Ok(Self {
            path: path.into(),
            _file: file,
            version,
        })
    }

    #[cfg(windows)]
    fn remove_backup(&self, path: &Path) -> io::Result<()> {
        use crate::domain::filesystem::file_identity::{
            open_regular_for_removal, remove_by_handle_checked,
        };
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let file = open_regular_for_removal(path, FILE_SHARE_READ)?;
        let metadata = file.metadata()?;
        if (file_id(&file)?, metadata.len(), metadata.modified()?) != self.version {
            return Err(io::Error::other("Backup changed during conversion"));
        }
        check_streams(&file)?;
        remove_by_handle_checked(&file, || check_streams(&file))
    }

    #[cfg(not(windows))]
    fn remove_backup(&self, path: &Path) -> io::Result<()> {
        if Original::open(path)?.version != self.version {
            return Err(io::Error::other("Backup changed during conversion"));
        }
        fs::remove_file(path)
    }
}

#[cfg(windows)]
fn check_streams(file: &File) -> io::Result<()> {
    use crate::domain::filesystem::file_identity::streams::{named_streams, NamedStreams};
    if named_streams(file)? != NamedStreams::None {
        return Err(io::Error::other("Conversion cannot preserve named data streams. Choose a new output path to keep the original."));
    }
    Ok(())
}

pub(super) struct Backup {
    original: Original,
    directory: StageDirectory,
    intent: PendingOverwrite,
    displaced: bool,
}

impl Backup {
    pub(super) fn prepare(
        original: Original,
        journal: &OverwriteJournal,
        payload: &Path,
        destination: &Path,
    ) -> Result<Self, String> {
        let directory = StageDirectory::beside(&original.path, "conversion-backup")
            .map_err(|err| format!("Cannot stage {}: {err}", original.path.display()))?;
        let intent = journal
            .begin_conversion(
                &original.path,
                &directory.path,
                payload,
                EntryIdentity::from_parts(original.version.0),
                destination,
            )
            .map_err(|err| format!("Cannot record conversion recovery: {err}"))?;
        Ok(Self {
            original,
            directory,
            intent,
            displaced: false,
        })
    }

    pub(super) fn path(&self) -> PathBuf {
        self.directory.path.join("original")
    }

    pub(super) fn stage(&mut self) -> Result<(), String> {
        let backup = self.path();
        let changed = |err: io::Error| {
            format!(
                "{} changed during conversion: {err}",
                self.original.path.display()
            )
        };
        let expected = EntryIdentity::from_parts(self.original.version.0);
        retry_sharing(|| rename_verified(&self.original.path, &backup, &expected))
            .map_err(changed)?;
        self.displaced = true;
        let staged = Original::open(&backup).map_err(changed)?;
        if staged.version != self.original.version {
            return Err(changed(io::Error::other(
                "File identity or contents changed",
            )));
        }
        Ok(())
    }

    pub(super) fn rollback(self) -> Result<(), String> {
        if self.displaced {
            let backup = self.path();
            let expected = EntryIdentity::from_parts(self.original.version.0);
            retry_sharing(|| rename_verified(&backup, &self.original.path, &expected)).map_err(
                |err| {
                    format!(
                        "Could not restore {} ({err}). Recover it from {}",
                        self.original.path.display(),
                        backup.display()
                    )
                },
            )?;
        }
        let _ = self.intent.finish();
        Ok(())
    }

    pub(super) fn retire(self) -> Result<(), String> {
        let backup = self.path();
        retry_sharing(|| self.original.remove_backup(&backup))
            .map_err(|err| format!("Could not remove backup {} ({err})", backup.display()))?;
        drop(self.original);
        self.intent
            .finish()
            .map_err(|err| format!("Could not close the recovery record: {err}"))
    }
}
