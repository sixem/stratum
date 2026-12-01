// Identify an open file even if its directory entry is renamed or replaced.
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io,
    path::{Path, PathBuf},
};

#[cfg(windows)]
pub(crate) mod streams;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::{
    file_change_time, open_regular_for_removal, remove_by_handle, remove_by_handle_checked,
};
#[cfg(windows)]
pub(super) use windows::{open_entry, rename_pinned_file};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct EntryIdentity(String);

impl EntryIdentity {
    pub(super) fn read(path: &Path) -> io::Result<Self> {
        #[cfg(windows)]
        let id = file_id(&windows::open_identity_handle(path, false)?)?;
        #[cfg(unix)]
        let id = unix_path_id(path)?;
        Ok(Self::from_parts(id))
    }

    pub(crate) fn from_parts((volume, file): (u64, u128)) -> Self {
        Self(format!("{volume:016x}:{file:032x}"))
    }

    pub(super) fn verify(&self, id: (u64, u128)) -> io::Result<()> {
        if *self == Self::from_parts(id) {
            Ok(())
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "The original item has been replaced. The current item was left in place.",
            ))
        }
    }
}

// Take the identity before a forward rename so an item that arrives at the
// destination after the operation cannot become the target of Undo.
pub(super) struct ObservedEntry {
    id: EntryIdentity,
    #[cfg(windows)]
    _guard: File,
}

impl ObservedEntry {
    pub(super) fn capture(path: &Path) -> Option<Self> {
        #[cfg(windows)]
        {
            let file = windows::open_identity_handle(path, false).ok()?;
            let id = EntryIdentity::from_parts(file_id(&file).ok()?);
            Some(Self { id, _guard: file })
        }
        #[cfg(unix)]
        {
            let id = EntryIdentity::from_parts(unix_path_id(path).ok()?);
            Some(Self { id })
        }
    }

    pub(super) fn published(self, path: &Path) -> Option<EntryIdentity> {
        (Self::capture(path)?.id == self.id).then_some(self.id)
    }

    #[cfg(windows)]
    pub(super) fn identity(&self) -> &EntryIdentity {
        &self.id
    }
}

// Opening, checking, and renaming through one handle protects even a path
// that is replaced after this verification.
pub(crate) fn rename_verified(
    source: &Path,
    destination: &Path,
    expected: &EntryIdentity,
) -> io::Result<()> {
    #[cfg(windows)]
    {
        let file = windows::open_identity_handle(source, true)?;
        expected.verify(file_id(&file)?)?;
        rename_pinned_file(&file, destination)
    }
    #[cfg(unix)]
    {
        expected.verify(unix_path_id(source)?)?;
        super::staging::rename_new(source, destination)
    }
}

pub(super) fn same_volume(left: &Path, right: &Path) -> io::Result<bool> {
    #[cfg(windows)]
    let volume = |path: &Path| file_id(&windows::open_identity_handle(path, false)?).map(|id| id.0);
    #[cfg(unix)]
    let volume = |path: &Path| unix_path_id(path).map(|id| id.0);
    Ok(volume(left)? == volume(right)?)
}

// A drop targets the folder reached through a junction or symbolic link.
pub(super) fn resolved_id(path: &Path) -> io::Result<(u64, u128)> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
        let file = File::options()
            .access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)?;
        file_id(&file)
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = std::fs::metadata(path)?;
        Ok((meta.dev(), meta.ino().into()))
    }
}

pub(crate) fn matching_drop_paths(
    destination: &Path,
    paths: Vec<PathBuf>,
    allow_missing: bool,
) -> Result<Vec<PathBuf>, String> {
    let describe =
        |path: &Path, err: io::Error| format!("Could not compare {}: {err}", path.display());
    let target = resolved_id(destination).map_err(|err| describe(destination, err))?;
    let mut matches = Vec::new();
    for path in paths {
        match resolved_id(&path) {
            Ok(id) if id == target => matches.push(path),
            Ok(_) => {}
            Err(err) if allow_missing && err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(describe(&path, err)),
        }
    }
    Ok(matches)
}

#[cfg(unix)]
fn unix_path_id(path: &Path) -> io::Result<(u64, u128)> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path)?;
    Ok((meta.dev(), meta.ino().into()))
}

#[cfg(windows)]
pub(crate) fn file_id(file: &File) -> io::Result<(u64, u128)> {
    use std::mem::{size_of, MaybeUninit};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO,
    };
    let handle = file.as_raw_handle() as isize;
    let mut id = MaybeUninit::<FILE_ID_INFO>::uninit();
    if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileIdInfo,
            id.as_mut_ptr().cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    } != 0
    {
        let id = unsafe { id.assume_init() };
        let index = u128::from_le_bytes(id.FileId.Identifier);
        if index != 0 {
            return Ok((id.VolumeSerialNumber, index));
        }
    }

    // Some filesystems implement only the older 64-bit file-index query.
    let mut info = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    if unsafe { GetFileInformationByHandle(handle, info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    let index = (u128::from(info.nFileIndexHigh) << 32) | u128::from(info.nFileIndexLow);
    if index == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Source does not expose a file ID",
        ));
    }
    Ok((u64::from(info.dwVolumeSerialNumber), index))
}

#[cfg(unix)]
pub(crate) fn file_id(file: &File) -> io::Result<(u64, u128)> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino().into()))
}
