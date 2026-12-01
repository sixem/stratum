// Permanent fallback after a failed recycle must act on the original selected objects.
use super::super::file_identity::{open_entry, remove_by_handle};
use super::super::fs_recycle_windows::{exact_fallback_path, FileIdentity};
use super::super::transfer::{kind_from_metadata, EntryKind, TRANSFER_CANCELLED_MESSAGE};
use super::super::{CompletedTransferItem, RemovedRoot, TransferProgressUpdate};
use super::{
    DeleteDiscoveryPlan, DeleteIdentities, DeleteReport, TransferControlCallback,
    TransferProgressCallback,
};
use std::fmt::Display;
use std::fs::{self, File};
use std::io;
use std::mem::size_of;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use windows_sys::Win32::Foundation::{
    ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfoEx, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_FLAG_DELETE,
    FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE, FILE_DISPOSITION_INFO_EX,
    FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
};

mod relative;

enum DeleteError {
    Control(String),
    Item(String),
}

impl DeleteError {
    fn at(path: &Path, error: impl Display) -> Self {
        Self::Item(format!("{}: {error}", path.display()))
    }
}

fn checkpoint(control: &mut Option<&mut TransferControlCallback>) -> Result<(), DeleteError> {
    if let Some(check) = control.as_mut() {
        check().map_err(DeleteError::Control)?;
    }
    Ok(())
}

fn open_verified(path: &Path, expected: Option<&String>) -> io::Result<File> {
    let id =
        expected.ok_or_else(|| io::Error::other("The original item could not be identified."))?;
    if !exact_fallback_path(path) {
        return Err(io::Error::other(
            "The selected path does not identify an exact file or folder.",
        ));
    }
    let file = open_entry(path, DELETE | FILE_READ_ATTRIBUTES, FILE_SHARE_READ)?;
    if &FileIdentity::of(&file)?.fallback_id() != id {
        return Err(io::Error::other(
            "The original item was replaced. The current item was kept.",
        ));
    }
    Ok(file)
}

pub(super) fn delete(
    paths: &[String],
    expected: &DeleteIdentities,
    discovery: Option<&DeleteDiscoveryPlan>,
    mut progress: Option<&mut TransferProgressCallback>,
    mut control: Option<&mut TransferControlCallback>,
) -> Result<DeleteReport, String> {
    let mut report = DeleteReport {
        removed_roots: Vec::new(),
        deleted: 0,
        skipped: 0,
        cancelled: false,
        failures: Vec::new(),
    };
    let total = discovery.map_or(paths.len(), |plan| plan.item_count);
    let mut processed = 0;
    let mut advance = |path: &Path, completed_item| {
        processed += 1;
        if let Some(callback) = progress.as_mut() {
            callback(TransferProgressUpdate {
                processed: processed.min(total),
                total,
                current_path: Some(path.to_string_lossy().into_owned()),
                completed_item,
                ..Default::default()
            });
        }
    };
    for path in paths {
        let target = Path::new(path);
        let result = (|| {
            checkpoint(&mut control)?;
            let file = open_verified(target, expected.get(path))
                .map_err(|e| DeleteError::at(target, e))?;
            remove_tree(target, file, &mut control, &mut |child| {
                advance(child, None)
            })
        })();
        let source_removed = result.is_ok();
        match result {
            Ok(kind) => {
                report.deleted += 1;
                report.removed_roots.push(RemovedRoot {
                    path: path.clone(),
                    kind,
                    recycled: false,
                });
            }
            Err(DeleteError::Control(error)) if error == TRANSFER_CANCELLED_MESSAGE => {
                report.cancelled = true;
                break;
            }
            Err(DeleteError::Control(error)) => return Err(error),
            Err(DeleteError::Item(error)) => report.failures.push(error),
        }
        advance(
            target,
            Some(CompletedTransferItem {
                path: path.clone(),
                source_removed,
            }),
        );
    }
    Ok(report)
}

fn remove_tree(
    path: &Path,
    file: File,
    control: &mut Option<&mut TransferControlCallback>,
    completed_child: &mut impl FnMut(&Path),
) -> Result<EntryKind, DeleteError> {
    let describe = |error| DeleteError::at(path, error);
    let metadata = file.metadata().map_err(describe)?;
    let kind = kind_from_metadata(path, &metadata);
    // Only ordinary directories have Directory kind. Junctions and symlinks are leaves.
    if kind == EntryKind::Directory {
        for child in fs::read_dir(path).map_err(describe)? {
            checkpoint(control)?;
            let child = child.map_err(describe)?;
            // The listing supplies names only. Even if an ancestor alias changes, all
            // destructive operations stay relative to the verified directory handle.
            let handle = relative::open_child(&file, &child.file_name())
                .map_err(|error| DeleteError::at(&child.path(), error))?;
            remove_tree(&child.path(), handle, control, completed_child)?;
            completed_child(&child.path());
        }
        checkpoint(control)?;
    }
    if metadata.permissions().readonly() {
        remove_readonly(&file).map_err(describe)?;
    } else {
        remove_by_handle(&file).map_err(describe)?;
    }
    Ok(kind)
}

// A confirmed permanent delete can remove a read-only name without changing
// the attributes of its other hard links.
fn remove_readonly(file: &File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
    };
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as isize,
            FileDispositionInfoEx,
            std::ptr::from_ref(&disposition).cast(),
            size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
        )
    };
    if ok == 0 {
        let error = io::Error::last_os_error();
        if matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(ERROR_INVALID_FUNCTION | ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED)
        ) {
            return Err(io::Error::other(
                "This filesystem could not remove the read-only item with its attributes intact.",
            ));
        }
        return Err(error);
    }
    Ok(())
}
