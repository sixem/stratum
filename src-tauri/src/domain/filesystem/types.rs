// Shared filesystem contracts used by listing, mutations, and command boundaries.
// Keeping these shapes in one place makes the module easier to scan from the outside.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;

// Listing and metadata types shared with the UI.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub modified: Option<u64>,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SortKey {
    Name,
    Size,
    Modified,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SortDir {
    Asc,
    Desc,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortState {
    pub key: SortKey,
    pub dir: SortDir,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FilePane {
    #[default]
    Main,
    Bottom,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirOptions {
    pub sort: Option<SortState>,
    pub search: Option<String>,
    pub fast: Option<bool>,
    pub include_meta: Option<bool>,
    // Generation counter from the UI; newer generations cancel older scans.
    pub generation: Option<u64>,
    // The generation of a complete name-sorted listing that may be reused.
    pub snapshot_generation: Option<u64>,
    pub capture_name_snapshot: Option<bool>,
    // False leaves out items Windows marks hidden. Missing means show everything.
    pub show_hidden: Option<bool>,
    #[serde(default)]
    pub pane: FilePane,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirResult {
    pub entries: Vec<FileEntry>,
    pub total_count: usize,
    pub unsupported_name_count: usize,
}

/// Fresh listing rows for entries a folder watch reported as changed.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirChildrenResult {
    pub entries: Vec<FileEntry>,
    /// An existing entry has a name the listing hides, so only a full listing
    /// can keep the folder counts right.
    pub unsupported: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListDirWithParentResult {
    pub entries: Vec<FileEntry>,
    pub total_count: usize,
    pub unsupported_name_count: usize,
    pub parent_path: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryMeta {
    pub path: String,
    pub size: Option<u64>,
    pub modified: Option<u64>,
}

#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FolderThumbSampleBatchOptions {
    pub allow_videos: bool,
    pub allow_svgs: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderThumbSampleStatus {
    Ok,
    Empty,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderThumbSampleBatchResult {
    pub folder_path: String,
    pub sample_path: Option<String>,
    pub status: FolderThumbSampleStatus,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub path: String,
    pub free: Option<u64>,
    pub total: Option<u64>,
    pub label: Option<String>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CopyOptions {
    #[serde(default)]
    pub decisions: Vec<CopyConflictChoice>,
    pub work: Option<super::transfer::TransferManifestWork>,
    // Folder sources the user chose to merge into an existing folder of the
    // same name, as for moves. Any other occupied root name needs a decision.
    pub merge_folders: Option<HashSet<PathBuf>>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyConflictChoice {
    pub source_path: PathBuf,
    pub destination_path: PathBuf,
    #[serde(flatten)]
    pub action: CopyAction,
}

#[derive(Clone, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CopyAction {
    Skip,
    Overwrite {
        destination_version: Option<super::transfer::OverwriteVersion>,
    },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransferMode {
    Copy,
    Move,
    Auto,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOptions {
    // The conflict picker omits these roots before submitting a Work job.
    #[serde(default)]
    pub skipped_by_prompt: usize,
    pub mode: Option<TransferMode>,
    pub overwrite: Option<bool>,
    pub overwrite_paths: Option<HashSet<PathBuf>>,
    pub reviewed_overwrites: Option<std::collections::HashMap<PathBuf, ReviewedDestination>>,
    pub protected_folder: Option<super::CreatedFolder>,
    // Folder sources the user chose to merge into an existing folder of the
    // same name. Their occupied children follow `reviewed_overwrites`.
    pub merge_folders: Option<HashSet<PathBuf>>,
    // Undo requires an identity for every requested source.
    pub expected_sources: Option<std::collections::HashMap<String, super::EntryIdentity>>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedDestination {
    pub destination_path: PathBuf,
    pub destination_version: super::transfer::OverwriteVersion,
}
