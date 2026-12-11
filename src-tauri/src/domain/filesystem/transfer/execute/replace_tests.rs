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

mod folders;
mod merge;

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

#[test]
fn copy_releases_each_source_after_its_destination_is_published() {
    let fixture = Fixture::new();
    let second_source = fixture.root.join("second");
    let second_destination = fixture.target.join("second");
    fs::create_dir(&fixture.source).unwrap();
    fs::write(fixture.source.join("child"), b"first bytes").unwrap();
    fs::write(&second_source, b"").unwrap();

    let completed_items = Rc::new(RefCell::new(Vec::new()));
    let recorded_items = completed_items.clone();
    let directory_destination = fixture.destination.clone();
    let mut progress = move |update: TransferProgressUpdate| {
        let Some(item) = update.completed_item else {
            return;
        };
        assert!(!item.source_removed);
        assert_eq!(update.total, 2);
        match update.processed {
            1 => {
                assert_eq!(
                    fs::read(directory_destination.join("child")).unwrap(),
                    b"first bytes"
                );
                assert!(!second_destination.exists());
            }
            2 => assert!(second_destination.is_file()),
            _ => panic!("unexpected root completion count"),
        }
        recorded_items.borrow_mut().push(item.path);
    };
    let sources = vec![
        fixture.source.to_str().unwrap().to_owned(),
        second_source.to_str().unwrap().to_owned(),
    ];

    let report = copy_entries(
        sources.clone(),
        fixture.target.to_str().unwrap().to_owned(),
        None,
        Some(&mut progress),
        None,
    )
    .unwrap();
    assert!(report.failures.is_empty());
    assert_eq!(report.copied, 2);
    assert_eq!(*completed_items.borrow(), sources);
}

#[test]
fn cancelling_file_or_subtree_replace_preserves_original_until_commit() {
    for directory in [false, true] {
        let f = Fixture::new();
        let source_file = if directory {
            fs::create_dir(&f.source).unwrap();
            f.source.join("child")
        } else {
            f.source.clone()
        };
        fs::write(source_file, vec![42u8; 128 * 1024]).unwrap();
        fs::write(&f.destination, b"original bytes").unwrap();
        let cancel = Rc::new(Cell::new(false));
        let trigger = cancel.clone();
        let original = f.destination.clone();
        let original_changed = Rc::new(Cell::new(false));
        let observed = original_changed.clone();
        let mut progress = move |update: TransferProgressUpdate| {
            if fs::read(&original).as_deref().ok() != Some(b"original bytes") {
                observed.set(true);
            }
            if update.current_bytes.unwrap_or(0) > 0 {
                trigger.set(true);
            }
        };
        let mut control = move || {
            if cancel.get() {
                Err(TRANSFER_CANCELLED_MESSAGE.to_owned())
            } else {
                Ok(())
            }
        };
        assert_eq!(
            f.copy(true, Some(&mut progress), Some(&mut control))
                .err()
                .as_deref(),
            Some(TRANSFER_CANCELLED_MESSAGE)
        );
        assert!(!original_changed.get());
        assert_eq!(fs::read(&f.destination).unwrap(), b"original bytes");
        f.assert_no_stage();
    }
}

#[test]
fn cancelled_move_batch_can_undo_only_its_committed_roots() {
    for cancel_between_roots in [true, false] {
        let f = Fixture::new();
        let second = f.root.join("second");
        fs::write(&f.source, b"first").unwrap();
        fs::write(&second, b"second").unwrap();

        let cancel = Rc::new(Cell::new(false));
        let trigger = cancel.clone();
        let mut progress = move |update: TransferProgressUpdate| {
            if update.processed == 1 && (cancel_between_roots || update.current_path.is_some()) {
                trigger.set(true);
            }
        };
        let mut control = move || {
            if cancel.get() {
                Err(TRANSFER_CANCELLED_MESSAGE.to_string())
            } else {
                Ok(())
            }
        };
        let report = transfer_entries(
            vec![
                f.source.to_str().unwrap().into(),
                second.to_str().unwrap().into(),
            ],
            f.target.to_str().unwrap().into(),
            None,
            Some(&mut progress),
            Some(&mut control),
        )
        .unwrap();

        assert!(report.cancelled);
        assert_eq!(report.moved, 1);
        assert!(report.failures.is_empty());
        let [entry] = report.moved_entries.as_slice() else {
            panic!("expected one Undo entry")
        };
        assert_eq!(entry.source_path, f.source.to_str().unwrap());
        assert_eq!(entry.destination_path, f.destination.to_str().unwrap());
        assert!(!f.source.exists());
        assert_eq!(fs::read(&second).unwrap(), b"second");
        f.assert_no_stage();

        let restored = transfer_entries(
            vec![entry.destination_path.clone()],
            f.root.to_str().unwrap().into(),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(restored.moved, 1);
        assert!(!restored.cancelled);
        assert_eq!(fs::read(&f.source).unwrap(), b"first");
        assert!(!f.destination.exists());
    }
}

#[test]
fn paste_preserves_a_destination_edited_or_replaced_during_copy() {
    use std::time::{Duration, SystemTime};
    for replace in [false, true] {
        let f = Fixture::new();
        fs::write(&f.source, vec![42; 128 * 1024]).unwrap();
        fs::write(&f.destination, b"before").unwrap();
        let original_time = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let set_time = |path: &std::path::Path, time| {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(time)
                .unwrap();
        };
        set_time(&f.destination, original_time);
        let destination = f.destination.clone();
        let saved = Rc::new(Cell::new(false));
        let did_save = saved.clone();
        let mut progress = move |update: TransferProgressUpdate| {
            if update.current_bytes.is_none() || did_save.replace(true) {
                return;
            }
            if replace {
                let save = destination.with_extension("tmp");
                fs::write(&save, b"edited").unwrap();
                set_time(&save, original_time);
                fs::rename(save, &destination).unwrap();
            } else {
                fs::write(&destination, b"edited").unwrap();
                set_time(&destination, original_time + Duration::from_secs(10));
            }
        };
        let report = f.copy(true, Some(&mut progress), None).unwrap();
        assert!(saved.get());
        assert_eq!(report.copied, 0);
        assert_eq!(report.failures.len(), 1);
        assert!(report.failures[0].contains("changed"));
        assert_eq!(fs::read(&f.destination).unwrap(), b"edited");
        f.assert_no_stage();
    }
}

#[test]
fn queued_overwrite_uses_the_reviewed_version_for_paste_and_move() {
    for moving in [false, true] {
        let f = Fixture::new();
        fs::write(&f.source, b"incoming").unwrap();
        fs::write(&f.destination, b"approved").unwrap();
        let paths = vec![f.source.to_string_lossy().into_owned()];
        let target = f.target.to_string_lossy().into_owned();
        let plan = super::super::plan_copy_entries(paths.clone(), target.clone()).unwrap();
        assert_eq!(plan.conflicts.len(), 1);
        let drop_targets = inspect_overwrite_targets([f.destination.clone()]).unwrap();
        let reviewed = plan.conflicts[0].destination_version.clone().unwrap();
        assert_eq!(drop_targets.get(&f.destination), Some(&reviewed));
        let save = f.target.join("editor-save");
        fs::write(&save, b"new save").unwrap();
        fs::rename(save, &f.destination).unwrap();
        if moving {
            let options = TransferOptions {
                mode: Some(TransferMode::Move),
                reviewed_overwrites: Some(
                    [(
                        f.source.clone(),
                        ReviewedDestination {
                            destination_path: f.destination.clone(),
                            destination_version: reviewed,
                        },
                    )]
                    .into(),
                ),
                ..Default::default()
            };
            let report = transfer_entries(paths, target, Some(options), None, None).unwrap();
            assert_eq!(report.moved, 0);
            assert_eq!(report.failures.len(), 1);
            assert_eq!(fs::read(&f.source).unwrap(), b"incoming");
        } else {
            let options = CopyOptions {
                decisions: vec![overwrite(&f.source, &f.destination, Some(reviewed))],
                work: Some(plan.work),
            };
            let report = copy_entries(paths, target, Some(options), None, None).unwrap();
            assert_eq!(report.copied, 0);
            assert_eq!(report.failures.len(), 1);
        }
        assert_eq!(fs::read(&f.destination).unwrap(), b"new save");
        f.assert_no_stage();
    }
}

#[test]
fn case_only_drop_uses_the_source_and_target_directory_ids() {
    use crate::domain::filesystem::file_identity::matching_drop_paths;
    let case_sensitive = std::env::var_os("STRATUM_TEST_CASE_SENSITIVE_PARENT");
    let parent = case_sensitive
        .clone()
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let f = Fixture::in_directory(&parent);
    let from = f.root.join("Src");
    let to = f.root.join("src");
    fs::create_dir(&from).unwrap();
    let missing = f.root.join("absent");
    assert!(matching_drop_paths(&from, vec![missing.clone()], true)
        .unwrap()
        .is_empty());
    assert!(matching_drop_paths(&from, vec![missing.clone()], false).is_err());
    assert!(matching_drop_paths(&missing, vec![from.clone()], true).is_err());
    match fs::create_dir(&to) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            assert!(
                case_sensitive.is_none(),
                "fixture must support case-sensitive names"
            );
            assert_eq!(
                matching_drop_paths(&to, vec![from.clone()], false).unwrap(),
                vec![from]
            );
        }
        result => {
            result.unwrap();
            assert!(matching_drop_paths(&to, vec![from.clone()], false)
                .unwrap()
                .is_empty());
            let pane_file = from.join("pane.txt");
            fs::write(&pane_file, b"copied").unwrap();
            let copy = copy_entries(
                vec![pane_file.to_string_lossy().into_owned()],
                to.to_string_lossy().into_owned(),
                None,
                None,
                None,
            )
            .unwrap();
            assert!(copy.failures.is_empty(), "{:?}", copy.failures);
            assert_eq!(fs::read(to.join("pane.txt")).unwrap(), b"copied");
            assert!(pane_file.exists());
            for name in ["notes.txt", "folder"] {
                let source = from.join(name);
                if name == "folder" {
                    fs::create_dir(&source).unwrap();
                } else {
                    fs::write(&source, b"notes").unwrap();
                }
                let report = transfer_entries(
                    vec![source.to_str().unwrap().into()],
                    to.to_str().unwrap().into(),
                    Some(TransferOptions {
                        mode: Some(TransferMode::Move),
                        ..Default::default()
                    }),
                    None,
                    None,
                )
                .unwrap();
                assert_eq!(report.moved, 1, "{:?}", report.failures);
                assert!(!source.exists());
                assert!(to.join(name).exists());
            }
        }
    }
}

#[test]
fn each_source_needs_its_own_overwrite_or_skip_at_the_same_destination() {
    for (first_skip, second_skip) in [(false, Some(true)), (true, Some(false)), (false, None)] {
        let f = Fixture::new();
        let other_parent = f.root.join("other");
        fs::create_dir(&other_parent).unwrap();
        let other = other_parent.join("item");
        fs::write(&f.source, b"first").unwrap();
        fs::write(&other, b"second").unwrap();
        fs::write(&f.destination, b"original").unwrap();
        let paths = vec![
            f.source.to_str().unwrap().into(),
            other.to_str().unwrap().into(),
        ];
        let target = f.target.to_str().unwrap().to_owned();
        let plan = super::super::plan_copy_entries(paths.clone(), target.clone()).unwrap();
        assert_eq!(plan.conflicts.len(), 2);
        let decisions = plan
            .conflicts
            .into_iter()
            .zip([Some(first_skip), second_skip])
            .filter_map(|(conflict, skip)| {
                Some(CopyConflictChoice {
                    source_path: conflict.source_path.into(),
                    destination_path: conflict.destination_path.into(),
                    action: if skip? {
                        CopyAction::Skip
                    } else {
                        CopyAction::Overwrite {
                            destination_version: conflict.destination_version,
                        }
                    },
                })
            })
            .collect();
        let options = CopyOptions {
            decisions,
            work: Some(plan.work),
        };
        let report = copy_entries(paths, target, Some(options), None, None).unwrap();
        assert_eq!(report.copied, 1);
        assert_eq!(report.skipped, usize::from(second_skip.is_some()));
        assert_eq!(report.failures.len(), usize::from(second_skip.is_none()));
        assert_eq!(
            fs::read(&f.destination).unwrap(),
            if first_skip { &b"second"[..] } else { b"first" }
        );
    }
}

#[test]
fn reviewed_drag_batch_keeps_superseded_move_sources_and_rechecks_the_winner() {
    for (mode, edited) in [
        (TransferMode::Copy, false),
        (TransferMode::Move, false),
        (TransferMode::Move, true),
    ] {
        let f = Fixture::new();
        let other = f.root.join("other");
        fs::create_dir(&other).unwrap();
        fs::write(&f.destination, b"before").unwrap();
        let name =
            if matches!(mode, TransferMode::Move) && !edited && f.target.join("Item").exists() {
                "Item"
            } else {
                "item"
            };
        let winner = other.join(name);
        fs::write(&f.source, b"first").unwrap();
        fs::write(&winner, b"second").unwrap();
        let reviewed = OverwriteVersion::read(&f.destination).unwrap();
        let sources = [&f.source, &winner];
        let reviews = sources
            .iter()
            .map(|&source| {
                (
                    source.clone(),
                    ReviewedDestination {
                        destination_path: f.target.join(source.file_name().unwrap()),
                        destination_version: reviewed.clone(),
                    },
                )
            })
            .collect();
        if edited {
            fs::write(&f.destination, b"editor saved afterwards").unwrap();
        }
        let report = transfer_entries(
            sources
                .iter()
                .map(|p| p.to_str().unwrap().to_owned())
                .collect(),
            f.target.to_str().unwrap().into(),
            Some(TransferOptions {
                mode: Some(mode),
                reviewed_overwrites: Some(reviews),
                ..Default::default()
            }),
            None,
            None,
        )
        .unwrap();
        assert_eq!(report.skipped, 1);
        assert_eq!(report.failures.len(), usize::from(edited));
        assert_eq!(report.moved + report.copied, usize::from(!edited));
        assert_eq!(fs::read(&f.source).unwrap(), b"first");
        assert_eq!(
            winner.exists(),
            edited || matches!(mode, TransferMode::Copy)
        );
        assert_eq!(
            fs::read(&f.destination).unwrap(),
            if edited {
                &b"editor saved afterwards"[..]
            } else {
                b"second"
            }
        );
    }
}

#[test]
fn drop_overwrite_is_bound_to_the_incoming_source() {
    let f = Fixture::new();
    let other = f.root.join("other");
    fs::create_dir(&other).unwrap();
    let other = other.join("item");
    fs::write(&other, b"unreviewed").unwrap();
    fs::write(&f.source, b"reviewed").unwrap();
    fs::write(&f.destination, b"original").unwrap();
    let choices = [(
        f.source.clone(),
        ReviewedDestination {
            destination_path: f.destination.clone(),
            destination_version: OverwriteVersion::read(&f.destination).unwrap(),
        },
    )]
    .into();
    let report = transfer_entries(
        vec![
            other.to_str().unwrap().into(),
            f.source.to_str().unwrap().into(),
        ],
        f.target.to_str().unwrap().into(),
        Some(TransferOptions {
            mode: Some(TransferMode::Copy),
            reviewed_overwrites: Some(choices),
            ..Default::default()
        }),
        None,
        None,
    )
    .unwrap();
    assert_eq!(report.copied, 1);
    assert_eq!(report.failures.len(), 1);
    assert_eq!(fs::read(&f.destination).unwrap(), b"reviewed");
}

#[test]
fn paste_reuses_discovery_totals_but_executes_the_current_tree() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    fs::write(f.source.join("a"), b"old").unwrap();
    fs::create_dir(f.source.join("dir")).unwrap();
    fs::write(f.source.join("dir/b"), b"old").unwrap();
    let paths = vec![f.source.to_str().unwrap().to_owned()];
    let target = f.target.to_str().unwrap().to_owned();
    let plan = super::super::plan_copy_entries(paths.clone(), target.clone()).unwrap();
    assert_eq!((plan.work.file_count, plan.work.byte_count), (2, 6));
    fs::rename(&f.source, f.root.join("earlier")).unwrap();
    let options = CopyOptions {
        work: Some(plan.work),
        ..Default::default()
    };
    let work = super::super::job_plan::plan_copy_job(&paths, &target, Some(&options), None)
        .unwrap()
        .work;
    assert_eq!((work.files_total, work.bytes_total), (Some(2), Some(6)));
    assert!(super::super::job_plan::plan_copy_job(&paths, &target, None, None).is_err());
    fs::create_dir(&f.source).unwrap();
    fs::write(f.source.join("new"), b"current").unwrap();
    let report = copy_entries(paths, target, Some(options), None, None).unwrap();
    assert!(report.failures.is_empty());
    assert_eq!(fs::read(f.destination.join("new")).unwrap(), b"current");
    assert!(!f.destination.join("a").exists());
}

#[test]
fn planned_name_conflicts_only_replace_the_output_of_this_batch() {
    for (nested, occupied) in [(false, false), (true, false), (false, true), (true, true)] {
        for editor_save in [false, true] {
            let f = Fixture::new();
            let mut paths = Vec::new();
            for (folder, data) in [("first", b"first"), ("later", b"later")] {
                let parent = f.root.join(folder);
                fs::create_dir(&parent).unwrap();
                let source = parent.join("item");
                let file = if nested {
                    fs::create_dir(&source).unwrap();
                    source.join("child")
                } else {
                    source.clone()
                };
                fs::write(file, data).unwrap();
                paths.push(source.to_string_lossy().into_owned());
            }
            if occupied {
                let existing = if nested {
                    fs::create_dir(&f.destination).unwrap();
                    f.destination.join("child")
                } else {
                    f.destination.clone()
                };
                fs::write(existing, b"original").unwrap();
            }
            let target = f.target.to_string_lossy().into_owned();
            let plan = super::super::plan_copy_entries(paths.clone(), target.clone()).unwrap();
            assert_eq!(plan.conflicts.len(), if occupied { 2 } else { 1 });
            let destination = PathBuf::from(&plan.conflicts[0].destination_path);
            let reviewed = plan.conflicts[0].destination_version.clone();
            assert_eq!(reviewed.is_some(), occupied);
            let options = CopyOptions {
                decisions: plan
                    .conflicts
                    .into_iter()
                    .map(|conflict| {
                        overwrite(
                            Path::new(&conflict.source_path),
                            &destination,
                            conflict.destination_version,
                        )
                    })
                    .collect(),
                work: Some(plan.work),
            };
            let edit = destination.clone();
            let mut progress = move |update: TransferProgressUpdate| {
                if editor_save && update.completed_item.is_some() && update.processed == 1 {
                    let saved = edit.with_extension("new");
                    fs::write(&saved, b"saved").unwrap();
                    fs::rename(saved, &edit).unwrap();
                }
            };
            let report =
                copy_entries(paths, target, Some(options), Some(&mut progress), None).unwrap();
            assert_eq!(
                report.failures.len(),
                usize::from(editor_save),
                "{:?}",
                report.failures
            );
            assert_eq!(
                fs::read(destination).unwrap(),
                if editor_save { b"saved" } else { b"later" }
            );
            f.assert_no_stage();
        }
    }
}

#[test]
fn late_unapproved_file_survives_publication() {
    let f = Fixture::new();
    fs::write(&f.source, b"incoming").unwrap();
    let destination = f.destination.clone();
    let mut progress = move |update: TransferProgressUpdate| {
        if update.current_path.is_some() {
            fs::write(&destination, b"new arrival").unwrap();
        }
    };
    let report = f.copy(false, Some(&mut progress), None).unwrap();
    assert_eq!(report.copied, 0);
    assert_eq!(report.failures.len(), 1);
    assert_eq!(fs::read(&f.destination).unwrap(), b"new arrival");
    f.assert_no_stage();
}

#[test]
fn cleanup_preserves_unrelated_files_in_the_staging_directory() {
    for cancel in [false, true] {
        let f = Fixture::new();
        fs::write(&f.source, b"incoming data").unwrap();
        fs::write(&f.destination, b"original").unwrap();
        let started = Rc::new(Cell::new(false));
        let signal = started.clone();
        let target = f.target.clone();
        let mut progress = move |update: TransferProgressUpdate| {
            if update.current_path.is_none() {
                return;
            }
            let stage = fs::read_dir(&target)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .find(|path| path.is_dir())
                .unwrap();
            fs::write(stage.join("other file"), b"keep this").unwrap();
            fs::write(stage.join("incoming/other file"), b"keep this too").unwrap();
            #[cfg(windows)]
            assert!(fs::rename(&stage, target.join("exchanged")).is_err());
            signal.set(true);
        };
        let mut control = move || {
            if cancel && started.get() {
                Err(TRANSFER_CANCELLED_MESSAGE.to_owned())
            } else {
                Ok(())
            }
        };
        let result = f.copy(true, Some(&mut progress), Some(&mut control));
        if cancel {
            assert_eq!(result.err().as_deref(), Some(TRANSFER_CANCELLED_MESSAGE));
            assert_eq!(fs::read(&f.destination).unwrap(), b"original");
        } else {
            assert!(result.unwrap().failures.is_empty());
            assert_eq!(fs::read(&f.destination).unwrap(), b"incoming data");
        }
        let stage = fs::read_dir(&f.target)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.is_dir())
            .unwrap();
        assert_eq!(fs::read(stage.join("other file")).unwrap(), b"keep this");
        assert_eq!(
            fs::read(stage.join("incoming/other file")).unwrap(),
            b"keep this too"
        );
        assert!(!stage.join("incoming/item").exists());
    }
}

#[test]
fn successful_copy_replaces_file_with_directory_and_directory_with_file() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    fs::write(f.source.join("child"), b"new tree").unwrap();
    fs::write(&f.destination, b"old file").unwrap();
    let report = f.copy(true, None, None).unwrap();
    assert_eq!(report.copied, 1);
    assert!(report.failures.is_empty());
    assert_eq!(fs::read(f.destination.join("child")).unwrap(), b"new tree");
    fs::remove_dir_all(&f.source).unwrap();
    fs::write(&f.source, b"new file").unwrap();
    let report = f.copy(true, None, None).unwrap();
    assert_eq!(report.copied, 1);
    assert!(report.failures.is_empty());
    assert_eq!(fs::read(&f.destination).unwrap(), b"new file");
    assert_eq!(report.folder_backups, [f.target.join("item (backup)")]);
    assert_eq!(
        fs::read(report.folder_backups[0].join("child")).unwrap(),
        b"new tree"
    );
}

#[test]
fn failed_drag_replace_keeps_existing_directory_and_its_children() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    let child = f.source.join("incoming");
    fs::write(&child, b"incoming").unwrap();
    fs::create_dir(&f.destination).unwrap();
    fs::write(f.destination.join("keep"), b"original").unwrap();
    let mut progress = move |update: TransferProgressUpdate| {
        if update.current_path.is_some() && child.exists() {
            fs::remove_file(&child).unwrap();
        }
    };
    let options = TransferOptions {
        mode: Some(TransferMode::Copy),
        overwrite: Some(true),
        ..Default::default()
    };
    let report = transfer_entries(
        vec![f.source.to_string_lossy().into_owned()],
        f.target.to_string_lossy().into_owned(),
        Some(options),
        Some(&mut progress),
        None,
    )
    .unwrap();
    assert_eq!(report.failures.len(), 1);
    assert_eq!(report.copied, 0);
    assert_eq!(fs::read(f.destination.join("keep")).unwrap(), b"original");
    assert!(!f.destination.join("incoming").exists());
    f.assert_no_stage();
}

#[test]
fn failed_directory_publication_restores_original_tree() {
    let f = Fixture::new();
    fs::create_dir(&f.destination).unwrap();
    fs::write(f.destination.join("keep"), b"original").unwrap();
    let journal = super::OverwriteJournal::for_test();
    let mut stage = TransferStage::new(
        &journal,
        &f.source,
        super::super::common::TransferEntryKind::File,
        &f.destination,
    )
    .unwrap();
    let incoming = stage.payload().unwrap();
    #[cfg(windows)]
    let lock = {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        fs::write(&incoming, b"incoming").unwrap();
        // The intent can verify this file, but its publication rename must fail.
        fs::File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&incoming)
            .unwrap()
    };
    let approved = OverwriteVersion::read(&f.destination).unwrap();
    assert!(stage
        .publish(&incoming, Some(&approved), &mut Vec::new(), &mut Vec::new())
        .is_err());
    #[cfg(windows)]
    drop(lock);
    drop(stage);
    assert_eq!(fs::read(f.destination.join("keep")).unwrap(), b"original");
    f.assert_no_stage();
}

#[cfg(windows)]
#[test]
fn locked_destination_retains_original_bytes() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

    let f = Fixture::new();
    fs::write(&f.source, b"incoming").unwrap();
    fs::write(&f.destination, b"old contents").unwrap();
    let lock = fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&f.destination)
        .unwrap();
    let report = f.copy(true, None, None).unwrap();
    assert_eq!(report.copied, 0);
    assert_eq!(report.failures.len(), 1);
    drop(lock);
    assert_eq!(fs::read(&f.destination).unwrap(), b"old contents");
    f.assert_no_stage();
}

#[test]
fn fast_move_refuses_a_destination_claimed_after_classification() {
    let f = Fixture::new();
    fs::write(&f.source, b"source").unwrap();
    let destination = f.destination.clone();
    let mut control =
        move || fs::write(&destination, b"late arrival").map_err(|err| err.to_string());
    assert!(super::transfer::execute_fast_move_root(
        &f.source,
        &f.destination,
        None,
        &mut Some(&mut control)
    )
    .is_err());
    assert_eq!(fs::read(&f.source).unwrap(), b"source");
    assert_eq!(fs::read(&f.destination).unwrap(), b"late arrival");
}

#[test]
fn move_undo_leaves_a_replacement_and_restores_unchanged_batch_items() {
    let fixture = Fixture::new();
    let other_source = fixture.root.join("other");
    fs::write(&fixture.source, b"original").unwrap();
    fs::create_dir(&other_source).unwrap();
    fs::write(other_source.join("child"), b"unchanged").unwrap();
    let move_options = TransferOptions {
        mode: Some(TransferMode::Move),
        ..Default::default()
    };
    let moved = transfer_entries(
        vec![
            fixture.source.to_string_lossy().into_owned(),
            other_source.to_string_lossy().into_owned(),
        ],
        fixture.target.to_string_lossy().into_owned(),
        Some(move_options.clone()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(moved.moved, 2, "{:?}", moved.failures);
    let kept = fixture.target.join("kept");
    fs::rename(&fixture.destination, &kept).unwrap();
    fs::write(&fixture.destination, b"replacement").unwrap();

    let paths = moved
        .moved_entries
        .iter()
        .map(|entry| entry.destination_path.clone())
        .collect();
    let expected_sources = moved
        .moved_entries
        .into_iter()
        .map(|entry| (entry.destination_path, entry.identity.unwrap()))
        .collect();
    let restored = transfer_entries(
        paths,
        fixture.root.to_string_lossy().into_owned(),
        Some(TransferOptions {
            expected_sources: Some(expected_sources),
            ..move_options
        }),
        None,
        None,
    )
    .unwrap();
    assert_eq!(restored.moved, 1, "{:?}", restored.failures);
    assert_eq!(restored.failures.len(), 1);
    assert!(restored.failures[0].contains("original item has been replaced"));
    assert!(!fixture.source.exists());
    assert_eq!(fs::read(&fixture.destination).unwrap(), b"replacement");
    assert_eq!(fs::read(&kept).unwrap(), b"original");
    assert_eq!(fs::read(other_source.join("child")).unwrap(), b"unchanged");
}

#[test]
fn paste_cannot_replace_its_own_containing_folder() {
    let f = Fixture::new();
    fs::create_dir(&f.destination).unwrap();
    let source = f.destination.join("item");
    fs::write(&source, b"original").unwrap();
    let options = CopyOptions {
        decisions: vec![overwrite(
            &source,
            &f.destination,
            Some(OverwriteVersion::read(&f.destination).unwrap()),
        )],
        work: None,
    };
    let report = copy_entries(
        vec![source.to_string_lossy().into_owned()],
        f.target.to_string_lossy().into_owned(),
        Some(options),
        None,
        None,
    )
    .unwrap();
    assert_eq!(report.failures.len(), 1);
    assert_eq!(fs::read(source).unwrap(), b"original");
    f.assert_no_stage();
}

#[cfg(windows)]
#[test]
fn cancel_drops_already_copied_readonly_children_and_keeps_source_attributes() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    for name in ["first", "second"] {
        let path = f.source.join(name);
        fs::write(&path, name).unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(path, permissions).unwrap();
    }
    fs::write(&f.destination, b"old").unwrap();
    let cancelled = Rc::new(Cell::new(false));
    let trigger = cancelled.clone();
    let mut files_started = 0;
    let mut progress = move |update: TransferProgressUpdate| {
        if update.current_path.is_some() && update.current_bytes == Some(0) {
            files_started += 1;
            if files_started == 2 {
                trigger.set(true);
            }
        }
    };
    let mut control = move || {
        if cancelled.get() {
            Err(TRANSFER_CANCELLED_MESSAGE.to_owned())
        } else {
            Ok(())
        }
    };
    assert_eq!(
        f.copy(true, Some(&mut progress), Some(&mut control))
            .err()
            .as_deref(),
        Some(TRANSFER_CANCELLED_MESSAGE)
    );
    assert_eq!(fs::read(&f.destination).unwrap(), b"old");
    assert!(fs::metadata(f.source.join("first"))
        .unwrap()
        .permissions()
        .readonly());
    assert!(fs::metadata(f.source.join("second"))
        .unwrap()
        .permissions()
        .readonly());
    f.assert_no_stage();
}

#[cfg(windows)]
#[test]
fn native_copy_preserves_distinct_ntfs_child_names() {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    let surrogate = OsString::from_wide(&[0x61, 0xd800]);
    let replacement = "a\u{fffd}";
    fs::write(f.source.join(&surrogate), b"surrogate").unwrap();
    fs::write(f.source.join(replacement), b"replacement").unwrap();
    let report = f.copy(false, None, None).unwrap();
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(
        fs::read(f.destination.join(surrogate)).unwrap(),
        b"surrogate"
    );
    assert_eq!(
        fs::read(f.destination.join(replacement)).unwrap(),
        b"replacement"
    );
    f.assert_no_stage();
}

#[cfg(windows)]
#[test]
#[ignore = "writes a disposable 64 MiB file to exercise native mid-copy cancellation"]
fn cancel_native_replace_after_an_intermediate_chunk() {
    use std::io::Write;

    let f = Fixture::new();
    let mut source = fs::File::create(&f.source).unwrap();
    let chunk = vec![0x57; 1024 * 1024];
    for _ in 0..64 {
        source.write_all(&chunk).unwrap();
    }
    drop(source);
    fs::write(&f.destination, b"original contents").unwrap();
    let intermediate = Rc::new(Cell::new(0u64));
    let observed = intermediate.clone();
    let mut progress = move |update: TransferProgressUpdate| {
        if let (Some(bytes), Some(total)) = (update.current_bytes, update.current_total_bytes) {
            if bytes > 0 && bytes < total {
                observed.set(bytes);
            }
        }
    };
    let trigger = intermediate.clone();
    let mut control = move || {
        if trigger.get() > 0 {
            Err(TRANSFER_CANCELLED_MESSAGE.to_owned())
        } else {
            Ok(())
        }
    };
    assert_eq!(
        f.copy(true, Some(&mut progress), Some(&mut control))
            .err()
            .as_deref(),
        Some(TRANSFER_CANCELLED_MESSAGE)
    );
    assert!(intermediate.get() > 0 && intermediate.get() < 64 * 1024 * 1024);
    eprintln!("Cancelled after {} of 67108864 bytes", intermediate.get());
    assert_eq!(fs::read(&f.destination).unwrap(), b"original contents");
    assert_eq!(fs::metadata(&f.source).unwrap().len(), 64 * 1024 * 1024);
    f.assert_no_stage();
}

#[cfg(windows)]
#[test]
fn replaced_directory_cleanup_leaves_junction_target_alone() {
    let f = Fixture::new();
    fs::write(&f.source, b"replacement").unwrap();
    fs::create_dir(&f.destination).unwrap();
    let external = f.root.join("external");
    fs::create_dir(&external).unwrap();
    fs::write(external.join("keep"), b"junction target").unwrap();
    let command = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/j", r"target\item\link", "external"])
        .current_dir(&f.root)
        .output()
        .unwrap();
    assert!(
        command.status.success(),
        "{}",
        String::from_utf8_lossy(&command.stderr)
    );
    assert_eq!(
        fs::read(f.destination.join("link/keep")).unwrap(),
        b"junction target"
    );
    let report = f.copy(true, None, None).unwrap();
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(fs::read(external.join("keep")).unwrap(), b"junction target");
    assert_eq!(fs::read(&f.destination).unwrap(), b"replacement");
    assert_eq!(report.folder_backups.len(), 1);
    assert!(fs::symlink_metadata(report.folder_backups[0].join("link")).is_ok());
}
