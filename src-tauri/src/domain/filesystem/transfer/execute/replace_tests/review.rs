// Overwrites follow the version the person reviewed, per source and per destination, and nothing else.
use super::*;
use crate::domain::filesystem::plan_copy_entries;
use crate::domain::filesystem::transfer::job_plan;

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
        let plan = plan_copy_entries(paths.clone(), target.clone()).unwrap();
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
                merge_folders: None,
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
        let plan = plan_copy_entries(paths.clone(), target.clone()).unwrap();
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
            merge_folders: None,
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
    let plan = plan_copy_entries(paths.clone(), target.clone()).unwrap();
    assert_eq!((plan.work.file_count, plan.work.byte_count), (2, 6));
    fs::rename(&f.source, f.root.join("earlier")).unwrap();
    let options = CopyOptions {
        work: Some(plan.work),
        ..Default::default()
    };
    let work = job_plan::plan_copy_job(&paths, &target, Some(&options), None)
        .unwrap()
        .work;
    assert_eq!((work.files_total, work.bytes_total), (Some(2), Some(6)));
    assert!(job_plan::plan_copy_job(&paths, &target, None, None).is_err());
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
            let plan = plan_copy_entries(paths.clone(), target.clone()).unwrap();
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
                // Folders that meet an existing folder merge.
                merge_folders: Some(
                    plan.folders
                        .iter()
                        .map(|folder| PathBuf::from(&folder.source_path))
                        .collect(),
                ),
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
fn fast_move_refuses_a_destination_claimed_after_classification() {
    let f = Fixture::new();
    fs::write(&f.source, b"source").unwrap();
    let destination = f.destination.clone();
    let mut control =
        move || fs::write(&destination, b"late arrival").map_err(|err| err.to_string());
    assert!(super::super::transfer::execute_fast_move_root(
        &f.source,
        &f.destination,
        None,
        &mut Some(&mut control)
    )
    .is_err());
    assert_eq!(fs::read(&f.source).unwrap(), b"source");
    assert_eq!(fs::read(&f.destination).unwrap(), b"late arrival");
}
