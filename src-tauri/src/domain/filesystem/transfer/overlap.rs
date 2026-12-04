// Follow directory aliases when checking containment, while treating a link being copied as a leaf.
use super::common::{existing_entry_kind, same_directory, same_path, TransferEntryKind};
use crate::domain::filesystem::file_identity::resolved_id;
use std::{
    fs, io,
    path::{Path, PathBuf},
};

fn enclosing_directory(entry: &Path, is_directory: bool) -> io::Result<PathBuf> {
    let enclosing = if is_directory {
        entry
    } else {
        entry.parent().ok_or(io::ErrorKind::InvalidInput)?
    };
    fs::canonicalize(enclosing)
}

fn contains(directory: &Path, enclosing: &Path) -> io::Result<bool> {
    if enclosing.starts_with(directory) {
        return Ok(true);
    }
    // Mapped drives and shares can give the same directory different absolute names.
    let identity = resolved_id(directory)?;
    for ancestor in enclosing.ancestors() {
        if resolved_id(ancestor)? == identity {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn check(
    source: &Path,
    source_kind: TransferEntryKind,
    destination: &Path,
) -> Result<(), String> {
    let inspect_error = |err| {
        format!(
            "Could not compare {} and {}: {err}",
            source.display(),
            destination.display()
        )
    };
    let target = existing_entry_kind(destination).map_err(inspect_error)?;
    if same_path(source, destination) {
        return Err("source and destination are the same".into());
    }
    let source_dir = source_kind.is_traversable_directory();
    let target_dir = target == Some(TransferEntryKind::Directory);
    if !source_dir && !target_dir {
        if target.is_some() && source.file_name() == destination.file_name() {
            let from = source.parent().ok_or("Missing source parent")?;
            let to = destination.parent().ok_or("Missing destination parent")?;
            if same_directory(from, to).map_err(inspect_error)? {
                return Err("source and destination are the same".into());
            }
        }
        return Ok(());
    }
    let from = enclosing_directory(source, source_dir).map_err(inspect_error)?;
    let to = enclosing_directory(destination, target_dir).map_err(inspect_error)?;
    if source_dir && contains(&from, &to).map_err(inspect_error)? {
        return Err("destination is inside source".into());
    }
    if target_dir && contains(&to, &from).map_err(inspect_error)? {
        return Err("destination contains the source".into());
    }
    Ok(())
}
