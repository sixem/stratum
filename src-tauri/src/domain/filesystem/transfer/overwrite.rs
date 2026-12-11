// Bind overwrite decisions to the item seen before the conflict prompt.
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io,
    path::{Path, PathBuf},
};

pub type OverwriteTargets = HashMap<PathBuf, OverwriteVersion>;

// Keep native file IDs and timestamps lossless across the JavaScript boundary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct OverwriteVersion(String);

fn changed(path: &Path) -> io::Error {
    io::Error::other(format!(
        "{} changed after the overwrite was approved. Review it again.",
        path.display()
    ))
}

// A planned conflict can involve two sources targeting a name that is still free.
// Bind the later overwrite to our staged output, even if someone replaces its name.
pub(super) enum BatchOutput {
    Child(OverwriteVersion),
    RenamedRoot(std::fs::File),
}

impl BatchOutput {
    pub(super) fn observe(payload: &Path, relative: &Path) -> io::Result<Self> {
        if !relative.as_os_str().is_empty() {
            // Only the enclosing directory will be renamed.
            return OverwriteVersion::read(&payload.join(relative)).map(Self::Child);
        }
        #[cfg(windows)]
        let file = {
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_DELETE, FILE_SHARE_READ,
            };
            crate::domain::filesystem::file_identity::open_entry(
                payload,
                FILE_READ_ATTRIBUTES | FILE_READ_DATA,
                FILE_SHARE_READ | FILE_SHARE_DELETE,
            )?
        };
        Ok(Self::RenamedRoot(file))
    }

    pub(super) fn published(self) -> io::Result<OverwriteVersion> {
        match self {
            Self::Child(version) => Ok(version),
            Self::RenamedRoot(file) => {
                let meta = file.metadata()?;
                OverwriteVersion::from_file(&file, &meta)
            }
        }
    }
}

impl OverwriteVersion {
    #[cfg(windows)]
    fn from_file(file: &std::fs::File, meta: &std::fs::Metadata) -> io::Result<Self> {
        use crate::domain::filesystem::file_identity::{file_change_time, file_id};
        use std::os::windows::fs::MetadataExt;
        let (volume, id) = file_id(file)?;
        let created = meta.creation_time();
        let modified = meta.last_write_time();
        let change = file_change_time(file)?;
        Ok(Self(format!(
            "{volume:x}:{id:x}:{created:x}:{modified:x}:{change:x}:{:x}",
            meta.len()
        )))
    }

    pub(super) fn inspect(path: &Path) -> io::Result<(Self, std::fs::Metadata)> {
        #[cfg(windows)]
        {
            let file = open_target(path, false)?;
            let meta = file.metadata()?;
            Ok((Self::from_file(&file, &meta)?, meta))
        }
    }

    pub(super) fn read(path: &Path) -> io::Result<Self> {
        Self::inspect(path).map(|(version, _)| version)
    }

    // On Windows the verified handle owns the rename and excludes writers until it finishes.
    pub(super) fn move_to_backup<T>(
        &self,
        path: &Path,
        backup: &Path,
        before_rename: impl FnOnce(crate::domain::filesystem::EntryIdentity) -> io::Result<T>,
    ) -> io::Result<(super::common::TransferEntryKind, T)> {
        #[cfg(windows)]
        {
            let file = open_target(path, true)?;
            let meta = file.metadata()?;
            if Self::from_file(&file, &meta)? != *self {
                return Err(changed(path));
            }
            let kind = super::common::transfer_entry_kind(path, &meta);
            let record = before_rename(crate::domain::filesystem::EntryIdentity::from_parts(
                crate::domain::filesystem::file_identity::file_id(&file)?,
            ))?;
            crate::domain::filesystem::file_identity::rename_pinned_file(&file, backup)?;
            Ok((kind, record))
        }
    }
}

#[cfg(windows)]
fn open_target(path: &Path, for_commit: bool) -> io::Result<std::fs::File> {
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let (access, share) = if for_commit {
        (FILE_READ_ATTRIBUTES | DELETE, FILE_SHARE_READ)
    } else {
        (
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        )
    };
    crate::domain::filesystem::file_identity::open_entry(path, access, share)
}

pub fn inspect_overwrite_targets(
    paths: impl IntoIterator<Item = PathBuf>,
) -> Result<OverwriteTargets, String> {
    let mut targets = OverwriteTargets::new();
    for path in paths {
        if targets.contains_key(&path) {
            continue;
        }
        match OverwriteVersion::read(&path) {
            Ok(version) => {
                targets.insert(path, version);
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Cannot inspect {}: {err}", path.display())),
        }
    }
    Ok(targets)
}

// Older callers supply paths only. Bind those decisions before staging any bytes.
pub(super) fn approved_version(
    path: &Path,
    exists: bool,
    reviewed: Option<&OverwriteVersion>,
) -> Result<Option<OverwriteVersion>, String> {
    if reviewed.is_some() {
        return verify_version(path, exists, reviewed);
    }
    exists
        .then(|| OverwriteVersion::read(path))
        .transpose()
        .map_err(|err| err.to_string())
}

pub(super) fn verify_version(
    path: &Path,
    exists: bool,
    expected: Option<&OverwriteVersion>,
) -> Result<Option<OverwriteVersion>, String> {
    if expected.is_some() != exists {
        return Err(changed(path).to_string());
    }
    if let Some(version) = expected {
        if OverwriteVersion::read(path).map_err(|err| err.to_string())? != *version {
            return Err(changed(path).to_string());
        }
    }
    Ok(expected.cloned())
}
