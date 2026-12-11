// Transfer entry points for copy/move planning and execution.
// These modules keep planning, conflict checks, and execution concerns separate.
mod common;
pub(crate) mod delete_discovery;
pub(crate) mod destination;
pub(crate) mod drop_names;
mod execute;
pub(crate) mod job_plan;
mod manifest;
#[cfg(target_os = "windows")]
pub(crate) mod native_delete_windows;
#[cfg(target_os = "windows")]
mod native_windows;
pub(crate) mod outcome;
mod overlap;
mod overwrite;
mod plan;
pub(crate) mod recovery;
mod strategy;
pub(crate) mod types;

pub(crate) use common::normalize_path_key;
pub(crate) use common::same_path;
pub(crate) use common::EntryKind;

pub(crate) fn kind_from_metadata(
    path: &std::path::Path,
    metadata: &std::fs::Metadata,
) -> EntryKind {
    common::entry_kind_for_transfer_kind(common::transfer_entry_kind(path, metadata))
}
#[cfg(windows)]
pub(crate) use common::windows_extended_path;
#[cfg(test)]
pub(crate) use execute::transfer_entries;
pub(crate) use execute::{copy_entries_reported, transfer_entries_reported};
#[cfg(windows)]
pub(crate) use execute::{CopiedMoveSources, PinnedMoveSource};
pub use manifest::TransferManifestWork;
pub use overwrite::{inspect_overwrite_targets, OverwriteTargets, OverwriteVersion};
pub use plan::plan_copy_entries;

/// Which paths are ordinary folders, which a transfer can merge into. Links,
/// junctions, files and missing paths are all false.
pub fn plain_directories(paths: Vec<std::path::PathBuf>) -> Vec<bool> {
    paths
        .iter()
        .map(|path| {
            matches!(
                common::existing_entry_kind(path),
                Ok(Some(common::TransferEntryKind::Directory))
            )
        })
        .collect()
}

/// The error text every cancellable job returns when the user stops it. The
/// frontend recognises cancellation by this exact text, so never reword it.
pub(crate) const TRANSFER_CANCELLED_MESSAGE: &str = "Transfer cancelled";

/// Whether an error from a control callback means the user cancelled the job.
pub(crate) fn is_transfer_cancelled(error: &str) -> bool {
    error.trim() == TRANSFER_CANCELLED_MESSAGE
}
