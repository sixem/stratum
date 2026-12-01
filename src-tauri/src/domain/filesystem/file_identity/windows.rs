// Open links themselves and rename only the item described by an open handle.
use std::fs::{File, OpenOptions};
use std::io;
use std::mem::{offset_of, size_of, MaybeUninit};
use std::os::windows::{
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawHandle,
};
use std::path::Path;
use windows_sys::Win32::Storage::FileSystem::{
    FileBasicInfo, FileDispositionInfo, FileRenameInfo, GetFileInformationByHandleEx,
    SetFileInformationByHandle, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO,
    FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE,
};

pub(crate) fn file_change_time(file: &File) -> io::Result<i64> {
    let mut info = MaybeUninit::<FILE_BASIC_INFO>::uninit();
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as isize,
            FileBasicInfo,
            info.as_mut_ptr().cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { info.assume_init() }.ChangeTime)
}

pub(crate) fn open_regular_for_removal(path: &Path, share: u32) -> io::Result<File> {
    let file = open_entry(path, FILE_READ_DATA | FILE_READ_ATTRIBUTES | DELETE, share)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::other("Expected a regular file"));
    }
    Ok(file)
}

pub(crate) fn remove_by_handle(file: &File) -> io::Result<()> {
    set_delete_pending(file, true)
}

// Once delete-pending, NTFS rejects new stream opens. Existing streams can still
// be inspected through this handle before its close makes deletion final.
pub(crate) fn remove_by_handle_checked(
    file: &File,
    check: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    remove_by_handle(file)?;
    if let Err(error) = check() {
        set_delete_pending(file, false).map_err(|rollback| {
            io::Error::other(format!("{error} Could not cancel deletion: {rollback}"))
        })?;
        return Err(error);
    }
    Ok(())
}

fn set_delete_pending(file: &File, pending: bool) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO {
        DeleteFile: pending.into(),
    };
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as isize,
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn open_identity_handle(path: &Path, for_rename: bool) -> io::Result<File> {
    let (access, sharing) = if for_rename {
        (DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE)
    } else {
        (0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
    };
    open_entry(path, access, sharing)
}

pub(in crate::domain::filesystem) fn open_entry(
    path: &Path,
    access: u32,
    sharing: u32,
) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .share_mode(sharing)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

pub(in crate::domain::filesystem) fn rename_pinned_file(
    source: &File,
    destination: &Path,
) -> io::Result<()> {
    let name =
        super::super::transfer::windows_extended_path(destination).map_err(io::Error::other)?;
    let name_bytes = (name.len() - 1) * size_of::<u16>();
    let name_offset = offset_of!(FILE_RENAME_INFO, FileName);
    let size = (name_offset + name_bytes + size_of::<u16>()).max(size_of::<FILE_RENAME_INFO>());
    // A zero ReplaceIfExists protects an unrelated destination atomically.
    let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    let result = unsafe {
        (*info).FileNameLength = name_bytes as u32;
        std::ptr::copy_nonoverlapping(
            name.as_ptr(),
            buffer
                .as_mut_ptr()
                .cast::<u8>()
                .add(name_offset)
                .cast::<u16>(),
            name.len(),
        );
        SetFileInformationByHandle(
            source.as_raw_handle() as isize,
            FileRenameInfo,
            info.cast(),
            size as u32,
        )
    };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
