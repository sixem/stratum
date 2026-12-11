// User-initiated SFTP mutations. Paths are kept as remote POSIX paths and
// creation/rename never intentionally replace an existing entry.
//
// `checks` holds the validated requests the mutations share; `create` and
// `relocate` add and rename entries; `delete` stages and removes a selection,
// and `delete_stage` restores or purges a stage left by an interruption.
mod checks;
pub(crate) mod create;
pub(crate) mod delete;
mod delete_stage;
pub(crate) mod relocate;

pub(super) use checks::same_entry;
pub(crate) use delete::{delete_managed, RemoteDelete};
pub(super) use delete_stage::{purge_staged, recover_delete_stage};
pub(crate) use relocate::move_entry;

use crate::services::operation_events::EntryKind;
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SelectedEntry {
    pub(crate) name: String,
    pub(super) is_dir: bool,
    pub(super) is_symlink: bool,
    size: Option<u64>,
    modified: Option<u64>,
}

impl SelectedEntry {
    // A selected link is an entry in its own right, even when it points to a directory.
    pub(crate) fn kind(&self) -> EntryKind {
        if self.is_dir && !self.is_symlink {
            EntryKind::Directory
        } else {
            EntryKind::File
        }
    }
}

#[cfg(test)]
mod delete_tests;
#[cfg(test)]
mod mutation_tests;
