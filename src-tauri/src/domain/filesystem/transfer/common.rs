// Shared transfer helpers used by both planning and execution.
// These keep Windows-specific path safety, conflict decisions, and progress
// plumbing in one place so the higher-level transfer code stays readable.
use crate::domain::filesystem::{
    CopyAction, CopyOptions, TransferControlCallback, TransferProgressCallback,
    TransferProgressUpdate,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::{fs, io};

#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
#[cfg(target_os = "windows")]
use std::os::windows::fs::{FileTypeExt, MetadataExt};
#[cfg(target_os = "windows")]
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

// Chunk size for the non-Windows/manual fallback copy loop.
#[cfg(not(target_os = "windows"))]
pub(crate) const COPY_CHUNK_SIZE: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum EntryKind {
    File,
    Directory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TransferEntryKind {
    File,
    Directory,
    SymlinkFile,
    SymlinkDirectory,
    ReparseFile,
    ReparseDirectory,
}

impl TransferEntryKind {
    pub(crate) fn is_traversable_directory(self) -> bool {
        matches!(self, Self::Directory)
    }

    pub(crate) fn is_directory_like(self) -> bool {
        matches!(
            self,
            Self::Directory | Self::SymlinkDirectory | Self::ReparseDirectory
        )
    }

    pub(crate) fn counts_as_file(self) -> bool {
        !matches!(self, Self::Directory)
    }

    pub(crate) fn byte_count(self, metadata: &fs::Metadata) -> u64 {
        if matches!(self, Self::File) {
            metadata.len()
        } else {
            0
        }
    }
}

pub(crate) struct PathInspection {
    pub metadata: fs::Metadata,
    pub kind: TransferEntryKind,
}

#[derive(Default)]
pub(crate) struct CopyExecution {
    pub copied_root: bool,
    pub skipped_any: bool,
}

#[derive(Default)]
pub(super) struct CopyDecisions {
    pub by_destination: HashMap<PathBuf, HashMap<PathBuf, CopyAction>>,
    pub published: super::OverwriteTargets,
}

pub(crate) fn path_exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

pub(crate) fn unique_destination(path: &Path) -> PathBuf {
    if !path_exists(path) {
        return path.to_path_buf();
    }
    let parent = match path.parent() {
        Some(parent) => parent,
        None => return path.to_path_buf(),
    };
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("item");
    let ext = path.extension().and_then(|value| value.to_str());

    for index in 1..=10_000 {
        let candidate = match ext {
            Some(ext) => format!("{} ({}).{}", stem, index, ext),
            None => format!("{} ({})", stem, index),
        };
        let candidate_path = parent.join(candidate);
        if !path_exists(&candidate_path) {
            return candidate_path;
        }
    }

    path.to_path_buf()
}

pub(crate) fn normalize_path_key(path: &Path) -> String {
    normalize_path_string(&path.to_string_lossy())
}

pub(crate) fn normalize_path_string(value: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        value.replace('/', "\\").to_lowercase()
    }

    #[cfg(not(target_os = "windows"))]
    {
        value.to_string()
    }
}

pub(crate) fn same_path(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    if normalize_path_key(left) != normalize_path_key(right) {
        return false;
    }
    // Case alone cannot distinguish two aliases from two case-sensitive entries.
    let identify = super::super::file_identity::resolved_id;
    match (identify(left), identify(right)) {
        (Ok(a), Ok(b)) => a == b,
        (Ok(_), Err(err)) | (Err(err), Ok(_)) if err.kind() == std::io::ErrorKind::NotFound => {
            false
        }
        _ => true,
    }
}

pub(super) fn same_directory(left: &Path, right: &Path) -> io::Result<bool> {
    if left == right {
        return Ok(true);
    }
    let identify = super::super::file_identity::resolved_id;
    Ok(identify(left)? == identify(right)?)
}

pub(crate) fn is_same_directory_copy(src: &Path, destination_dir: &Path) -> bool {
    match src.parent() {
        Some(parent) => same_directory(parent, destination_dir).unwrap_or(false),
        None => false,
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn windows_extended_path(path: &Path) -> Result<Vec<u16>, String> {
    use std::path::{Component, Prefix};

    let absolute = std::path::absolute(path).map_err(|error| error.to_string())?;
    let prefix = match absolute.components().next() {
        Some(Component::Prefix(prefix)) => prefix.kind(),
        _ => return Err("Missing Windows path prefix".to_string()),
    };
    // Keep names in their native encoding. NTFS permits unpaired surrogates,
    // and replacing one with U+FFFD can select a different file.
    let mut units = absolute.as_os_str().encode_wide();
    let mut wide = Vec::new();
    match prefix {
        Prefix::Disk(_) => wide.extend(r"\\?\".encode_utf16()),
        Prefix::UNC(_, _) => {
            wide.extend(r"\\?\UNC\".encode_utf16());
            units.next();
            units.next();
        }
        _ => {}
    }
    wide.extend(units);
    if wide.contains(&0) {
        return Err("Windows path contains a null character".to_string());
    }
    wide.push(0);
    Ok(wide)
}

#[cfg(target_os = "windows")]
fn transfer_entry_kind_from_metadata_windows(metadata: &fs::Metadata) -> TransferEntryKind {
    let file_type = metadata.file_type();
    if file_type.is_symlink_dir() {
        return TransferEntryKind::SymlinkDirectory;
    }
    if file_type.is_symlink_file() {
        return TransferEntryKind::SymlinkFile;
    }

    let is_reparse = metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0;
    if is_reparse && metadata.is_dir() {
        return TransferEntryKind::ReparseDirectory;
    }
    if is_reparse {
        return TransferEntryKind::ReparseFile;
    }
    if metadata.is_dir() {
        return TransferEntryKind::Directory;
    }
    TransferEntryKind::File
}

pub(crate) fn transfer_entry_kind(_path: &Path, metadata: &fs::Metadata) -> TransferEntryKind {
    #[cfg(target_os = "windows")]
    {
        transfer_entry_kind_from_metadata_windows(metadata)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let file_type = metadata.file_type();
        if file_type.is_symlink() {
            match fs::metadata(_path) {
                Ok(target_metadata) if target_metadata.is_dir() => {
                    TransferEntryKind::SymlinkDirectory
                }
                _ => TransferEntryKind::SymlinkFile,
            }
        } else if metadata.is_dir() {
            TransferEntryKind::Directory
        } else {
            TransferEntryKind::File
        }
    }
}

pub(crate) fn inspect_path(path: &Path) -> Result<PathInspection, String> {
    let metadata = fs::symlink_metadata(path).map_err(|err| err.to_string())?;
    let kind = transfer_entry_kind(path, &metadata);
    Ok(PathInspection { metadata, kind })
}

// Only a missing directory entry is a free destination.
pub(super) fn existing_entry_kind(path: &Path) -> io::Result<Option<TransferEntryKind>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(transfer_entry_kind(path, &metadata))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) fn entry_kind_for_transfer_kind(kind: TransferEntryKind) -> EntryKind {
    if matches!(kind, TransferEntryKind::Directory) {
        EntryKind::Directory
    } else {
        EntryKind::File
    }
}

pub(crate) fn destination_kind(
    path: &Path,
    planned: &HashMap<String, EntryKind>,
) -> Result<Option<EntryKind>, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(entry_kind_for_transfer_kind(transfer_entry_kind(
            path, &metadata,
        )))),
        Err(_) => Ok(planned.get(&normalize_path_key(path)).copied()),
    }
}

impl CopyDecisions {
    pub fn new(options: Option<CopyOptions>) -> Self {
        let mut decisions = Self::default();
        for choice in options.unwrap_or_default().decisions {
            decisions
                .by_destination
                .entry(choice.destination_path)
                .or_default()
                .insert(choice.source_path, choice.action);
        }
        decisions
    }

    pub fn take(&mut self, source: &Path, destination: &Path) -> Option<CopyAction> {
        let sources = self.by_destination.get_mut(destination)?;
        let action = sources.remove(source);
        if sources.is_empty() {
            self.by_destination.remove(destination);
        }
        action
    }
}

/// Where the current root sits in a batch, as reported in progress updates.
#[derive(Clone, Copy)]
pub(crate) struct BatchPosition {
    pub(crate) processed: usize,
    pub(crate) total: usize,
}

/// The optional progress and cancellation callbacks of one transfer batch.
pub(crate) struct TransferCallbacks<'a> {
    pub(crate) on_progress: Option<&'a mut TransferProgressCallback>,
    pub(crate) on_control: Option<&'a mut TransferControlCallback>,
}

pub(crate) fn emit_transfer_progress(
    callback: &mut Option<&mut TransferProgressCallback>,
    update: TransferProgressUpdate,
) {
    if let Some(handler) = callback.as_mut() {
        handler(update);
    }
}

pub(crate) fn check_transfer_control(
    callback: &mut Option<&mut TransferControlCallback>,
) -> Result<(), String> {
    if let Some(handler) = callback.as_mut() {
        handler()?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn drive_key(path: &Path) -> Option<String> {
    use std::path::Component;
    use std::path::Prefix;

    let component = path.components().next()?;
    if let Component::Prefix(prefix) = component {
        return match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                Some(format!("{}:", char::from(letter).to_ascii_uppercase()))
            }
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => Some(format!(
                "\\\\{}\\{}",
                server.to_string_lossy(),
                share.to_string_lossy()
            )),
            _ => None,
        };
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn drive_key(path: &Path) -> Option<String> {
    if path.is_absolute() {
        Some("/".to_string())
    } else {
        None
    }
}

pub(crate) fn same_drive(left: &Path, right: &Path) -> bool {
    let left_key = drive_key(left);
    let right_key = drive_key(right);
    match (left_key, right_key) {
        (Some(l), Some(r)) => l.eq_ignore_ascii_case(&r),
        _ => false,
    }
}

pub(crate) fn remove_path_by_kind(path: &Path, kind: TransferEntryKind) -> Result<(), String> {
    let result = match kind {
        TransferEntryKind::Directory => fs::remove_dir_all(path),
        TransferEntryKind::SymlinkDirectory | TransferEntryKind::ReparseDirectory => {
            fs::remove_dir(path)
        }
        TransferEntryKind::File
        | TransferEntryKind::SymlinkFile
        | TransferEntryKind::ReparseFile => fs::remove_file(path),
    };
    result.map_err(|err| err.to_string())
}
