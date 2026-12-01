// Encode privately. Only the short publication step can change a selected original.
use super::ConversionJobItem;
use crate::domain::filesystem::{
    file_identity::file_id,
    staging::{rename_new, retry_sharing, StageDirectory},
};
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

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

pub(super) struct ConversionOutput {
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
        let mut originals = Vec::new();
        if item.delete_source_after_success() {
            let source = Path::new(item.source_path());
            originals.push(
                Original::open(source)
                    .map_err(|err| format!("Cannot replace {}: {err}", source.display()))?,
            );
        }
        match fs::symlink_metadata(destination) {
            Ok(_) if !item.overwrite() => {
                return Err(format!("Output already exists: {}", destination.display()))
            }
            Ok(_) => originals.push(
                Original::open(destination)
                    .map_err(|err| format!("Cannot replace {}: {err}", destination.display()))?,
            ),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Cannot check {}: {err}", destination.display())),
        }
        let workspace = StageDirectory::beside(destination, "conversion")
            .map_err(|err| format!("Cannot stage output in {}: {err}", parent.display()))?;
        let mut payload = workspace.path.join("output");
        if let Some(extension) = destination.extension() {
            payload.set_extension(extension);
        }
        Ok(Self {
            payload,
            destination: destination.into(),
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

    pub(super) fn commit(mut self) -> Result<Option<String>, String> {
        let mut backups = Vec::new();
        let publish = (|| {
            for original in self.originals.drain(..) {
                // Each backup stays on its own volume, including for an explicit output folder.
                let directory = StageDirectory::beside(&original.path, "conversion-backup")
                    .map_err(|err| format!("Cannot stage {}: {err}", original.path.display()))?;
                let backup = directory.path.join("original");
                retry_sharing(|| rename_new(&original.path, &backup))
                    .map_err(|err| format!("Cannot stage {}: {err}", original.path.display()))?;
                let verified = Original::open(&backup)
                    .and_then(|staged| {
                        if staged.version == original.version {
                            Ok(())
                        } else {
                            Err(io::Error::other("File identity or contents changed"))
                        }
                    })
                    .map_err(|err| {
                        format!(
                            "{} changed during conversion: {err}",
                            original.path.display()
                        )
                    });
                backups.push((original, directory));
                verified?;
            }
            // A file created after planning or while originals were staged belongs to its creator.
            retry_sharing(|| rename_new(&self.payload, &self.destination))
                .map_err(|err| format!("Cannot publish {}: {err}", self.destination.display()))
        })();
        if let Err(mut error) = publish {
            for (original, directory) in backups.into_iter().rev() {
                let backup = directory.path.join("original");
                if let Err(restore) = retry_sharing(|| rename_new(&backup, &original.path)) {
                    error.push_str(&format!(
                        ". Could not restore {} ({restore}). Recover it from {}",
                        original.path.display(),
                        backup.display()
                    ));
                }
            }
            if let Err(cleanup) = self.discard() {
                error.push_str(&format!(". {cleanup}"));
            }
            return Err(error);
        }
        // Publication is final. A cleanup error must never roll back an output
        // after a previous backup has already been permanently removed.
        Ok(cleanup_backups(&self.destination, backups))
    }
}

pub(super) fn cleanup_backups(
    destination: &Path,
    backups: Vec<(Original, StageDirectory)>,
) -> Option<String> {
    let mut failures = Vec::new();
    for (original, directory) in backups {
        let backup = directory.path.join("original");
        if let Err(err) = retry_sharing(|| original.remove_backup(&backup)) {
            failures.push(format!("{} ({err})", backup.display()));
        }
        drop(original);
    }
    if failures.is_empty() {
        return None;
    }
    Some(format!(
        "Saved {}. Could not remove backups: {}",
        destination.display(),
        failures.join(", ")
    ))
}
