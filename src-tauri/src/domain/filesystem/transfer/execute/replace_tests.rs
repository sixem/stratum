// Exercise publication and cancellation through the same commands as paste and drag/drop.
use super::super::{
    inspect_overwrite_targets, overwrite::OverwriteVersion, TRANSFER_CANCELLED_MESSAGE,
};
use super::{copy_entries, staging::TransferStage, transfer_entries};
use crate::domain::filesystem::{
    CopyAction, CopyConflictChoice, CopyOptions, CopyReport, ReviewedDestination,
    TransferControlCallback, TransferMode, TransferOptions, TransferProgressCallback,
    TransferProgressUpdate,
};
use std::cell::{Cell, RefCell};
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

mod cancel;
mod folders;
mod merge;
mod publication;
mod review;

struct Fixture {
    root: PathBuf,
    source: PathBuf,
    target: PathBuf,
    destination: PathBuf,
}

fn overwrite(
    source: &Path,
    destination: &Path,
    version: Option<OverwriteVersion>,
) -> CopyConflictChoice {
    CopyConflictChoice {
        source_path: source.into(),
        destination_path: destination.into(),
        action: CopyAction::Overwrite {
            destination_version: version,
        },
    }
}

impl Fixture {
    fn new() -> Self {
        Self::in_directory(&std::env::temp_dir())
    }

    fn in_directory(parent: &Path) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = parent.join(format!(
            "stratum-replace-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let source = root.join("item");
        let target = root.join("target");
        fs::create_dir(&target).unwrap();
        let destination = target.join("item");
        Self {
            root,
            source,
            target,
            destination,
        }
    }

    fn copy(
        &self,
        approve: bool,
        progress: Option<&mut TransferProgressCallback>,
        control: Option<&mut TransferControlCallback>,
    ) -> Result<CopyReport, String> {
        let options = approve.then(|| CopyOptions {
            decisions: vec![overwrite(
                &self.source,
                &self.destination,
                inspect_overwrite_targets([self.destination.clone()])
                    .unwrap()
                    .remove(&self.destination),
            )],
            work: None,
            merge_folders: None,
        });
        copy_entries(
            vec![self.source.to_string_lossy().into_owned()],
            self.target.to_string_lossy().into_owned(),
            options,
            progress,
            control,
        )
    }

    fn assert_no_stage(&self) {
        assert_eq!(fs::read_dir(&self.target).unwrap().count(), 1);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
