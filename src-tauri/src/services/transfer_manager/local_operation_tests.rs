// Run actual local jobs and inspect the internal stream before the IPC result is returned.
use super::*;
use crate::services::operation_events::{
    DeleteMethod, EntryKind, EventDetails, ItemChange, Location, OperationEvent, OperationEvents,
    TransferCounts, TransferOutcome,
};
use tokio::sync::broadcast::{error::TryRecvError, Receiver};

fn path(p: &std::path::Path) -> String {
    p.to_str().unwrap().to_owned()
}
fn finish(
    manager: &TransferManagerHandle,
    request: (TransferJobRequest, mpsc::Receiver<JobResult>),
) -> JobResult {
    let (job, response) = request;
    manager.enqueue(job).unwrap();
    response.recv_timeout(TIMEOUT).unwrap()
}
fn terminal(rx: &mut Receiver<Arc<OperationEvent>>, id: &str, name: &str, counts: TransferCounts) {
    let event = rx.try_recv().unwrap();
    assert_eq!(event.operation_id, id);
    assert_eq!(event.name(), name);
    assert!(
        matches!(&event.details, EventDetails::Transfer { counts: actual, .. } if actual == &counts)
    );
    assert_eq!(rx.try_recv().unwrap_err(), TryRecvError::Empty);
}

#[cfg(windows)]
#[test]
fn rejected_remote_job_reports_one_failed_terminal_event() {
    use crate::services::remotes::{
        transfer::{Direction, Transfer},
        Remotes,
    };
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    manager.inner.state.lock().unwrap().shutdown_ticket = Some(1);
    let job = Transfer {
        remotes: Remotes::default(),
        profile: "profile".into(),
        session: 1,
        direction: Direction::Upload {
            local_path: "C:\\source.txt".into(),
            remote_folder: "/destination".into(),
        },
        replace: false,
        moving: false,
        recovery: None,
        expected: None,
        source_changed: None,
    };
    let (job, _) = request(
        &manager,
        "rejected-remote",
        super::super::super::manager_state::describe_remote_job(false),
        TransferOperation::Remote(job),
    );
    assert!(manager.enqueue(job).is_err());
    terminal(
        &mut rx,
        "rejected-remote",
        "transfer.failed",
        TransferCounts::default(),
    );
}

#[test]
fn work_copy_reports_final_duplicate_names_and_skips_conflicts() {
    let dir = TestDirectory::new();
    let file = dir.0.join("note.txt");
    let folder = dir.0.join("tree");
    disk::create_dir(&folder).unwrap();
    disk::write(folder.join("child"), b"nested").unwrap();
    disk::write(&file, b"one").unwrap();
    disk::write(dir.0.join("note (1).txt"), b"occupied").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let job = request(
        &manager,
        "duplicate",
        describe_copy_job(),
        TransferOperation::Copy {
            paths: vec![path(&file), path(&folder)],
            destination: path(&dir.0),
            options: None,
        },
    );
    assert!(matches!(finish(&manager, job), Ok(TransferOperationResult::Copy(r)) if r.copied == 2));
    for (src, dest, kind) in [
        (&file, dir.0.join("note (2).txt"), EntryKind::File),
        (&folder, dir.0.join("tree (1)"), EntryKind::Directory),
    ] {
        assert!(dest.exists());
        let event = rx.try_recv().unwrap();
        assert_eq!(event.operation_id, "duplicate");
        assert!(
            matches!(&event.details, EventDetails::Item { kind: k, change: ItemChange::Copied { source, destination } }
            if *k == kind && source == &Location::Local(src.clone()) && destination == &Location::Local(dest))
        );
    }
    terminal(
        &mut rx,
        "duplicate",
        "transfer.completed",
        TransferCounts {
            copied: 2,
            ..Default::default()
        },
    );

    let skipped = folder.join("note.txt");
    disk::write(&skipped, b"keep").unwrap();
    let job = request(
        &manager,
        "skip",
        describe_copy_job(),
        TransferOperation::Copy {
            paths: vec![path(&file)],
            destination: path(&folder),
            options: Some(fs::CopyOptions {
                decisions: vec![fs::CopyConflictChoice {
                    source_path: file.clone(),
                    destination_path: skipped.clone(),
                    action: fs::CopyAction::Skip,
                }],
                work: None,
                merge_folders: None,
            }),
        },
    );
    let Ok(TransferOperationResult::Copy(copy)) = finish(&manager, job) else {
        panic!("expected copy report")
    };
    assert_eq!(copy.status, TransferOutcome::Completed);
    assert_eq!((copy.copied, copy.skipped, copy.published), (0, 1, false));
    assert_eq!(disk::read(skipped).unwrap(), b"keep");
    terminal(
        &mut rx,
        "skip",
        "transfer.completed",
        TransferCounts {
            skipped: 1,
            ..Default::default()
        },
    );
}

#[test]
fn partial_directory_merge_counts_each_skipped_conflict_without_a_directory_event() {
    let dir = TestDirectory::new();
    let source = dir.0.join("tree");
    let target = dir.0.join("target");
    let merged = target.join("tree");
    disk::create_dir(&source).unwrap();
    disk::create_dir_all(&merged).unwrap();
    for name in ["one", "two", "three"] {
        disk::write(source.join(name), b"new").unwrap();
    }
    let conflicts = [merged.join("one"), merged.join("two")];
    for file in &conflicts {
        disk::write(file, b"keep").unwrap();
    }
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let job = request(
        &manager,
        "merge",
        describe_copy_job(),
        TransferOperation::Copy {
            paths: vec![path(&source)],
            destination: path(&target),
            options: Some(fs::CopyOptions {
                decisions: conflicts
                    .iter()
                    .map(|p| fs::CopyConflictChoice {
                        source_path: source.join(p.file_name().unwrap()),
                        destination_path: p.clone(),
                        action: fs::CopyAction::Skip,
                    })
                    .collect(),
                work: None,
                merge_folders: Some([source.clone()].into()),
            }),
        },
    );
    let Ok(TransferOperationResult::Copy(copy)) = finish(&manager, job) else {
        panic!("expected copy report")
    };
    assert_eq!(copy.status, TransferOutcome::Completed);
    assert_eq!((copy.copied, copy.skipped, copy.published), (0, 2, true));
    let snapshot = manager.snapshot();
    let completed = snapshot
        .completed_jobs
        .iter()
        .find(|job| job.id == "merge")
        .unwrap();
    assert!(matches!(
        completed.status,
        fs::transfer::types::TransferJobStatus::Completed
    ));
    assert_eq!(
        completed.counts,
        Some(TransferCounts {
            skipped: 2,
            ..Default::default()
        })
    );
    for file in conflicts {
        assert_eq!(disk::read(file).unwrap(), b"keep");
    }
    assert_eq!(disk::read(merged.join("three")).unwrap(), b"new");
    terminal(
        &mut rx,
        "merge",
        "transfer.completed",
        TransferCounts {
            skipped: 2,
            ..Default::default()
        },
    );
}

#[test]
fn work_moves_only_the_selected_whitespace_siblings_and_reports_their_exact_paths() {
    let names = ["notes.txt\u{a0}", "notes.txt"];
    for selected in [&names[..1], &names[..]] {
        let dir = TestDirectory::new();
        let target = dir.0.join("target\u{a0}");
        let other_target = dir.0.join("target");
        disk::create_dir(&target).unwrap();
        disk::create_dir(&other_target).unwrap();
        for name in names {
            disk::write(dir.0.join(name), name.as_bytes()).unwrap();
        }
        let events = OperationEvents::default();
        let mut rx = events.subscribe();
        let manager = TransferManagerHandle::with_events(events);
        let options = Some(fs::TransferOptions {
            mode: Some(fs::TransferMode::Move),
            ..Default::default()
        });
        let job = request(
            &manager,
            "exact-names",
            describe_transfer_job(options.as_ref()),
            TransferOperation::Transfer {
                paths: selected
                    .iter()
                    .map(|name| path(&dir.0.join(name)))
                    .collect(),
                destination: path(&target),
                options,
                #[cfg(windows)]
                drop_stage: None,
            },
        );
        let TransferOperationResult::Transfer(report) = finish(&manager, job).unwrap() else {
            panic!("expected a move report")
        };
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.moved, selected.len());
        assert_eq!(report.moved_entries.len(), selected.len());
        assert_eq!(disk::read_dir(&other_target).unwrap().count(), 0);
        for (name, receipt) in selected.iter().zip(&report.moved_entries) {
            let src = dir.0.join(name);
            let dest = target.join(name);
            assert!(!src.exists());
            assert_eq!(disk::read(&dest).unwrap(), name.as_bytes());
            assert_eq!(receipt.source_path, path(&src));
            assert_eq!(receipt.destination_path, path(&dest));
            let event = rx.try_recv().unwrap();
            assert!(
                matches!(&event.details, EventDetails::Item { change: ItemChange::Moved { source, destination }, .. }
                if source == &Location::Local(src) && destination == &Location::Local(dest))
            );
        }
        terminal(
            &mut rx,
            "exact-names",
            "transfer.completed",
            TransferCounts {
                moved: selected.len(),
                ..Default::default()
            },
        );
        if selected.len() == 1 {
            assert_eq!(
                disk::read(dir.0.join(names[1])).unwrap(),
                names[1].as_bytes()
            );
            assert!(!target.join(names[1]).exists());
        }
    }
}

#[cfg(windows)]
#[test]
#[ignore = "requires STRATUM_TEST_MOVE_DESTINATION on a second volume"]
fn cross_volume_work_move_keeps_a_tree_with_a_directory_stream() {
    let dir = TestDirectory::new();
    let parent = std::env::var_os("STRATUM_TEST_MOVE_DESTINATION").expect("set a second volume");
    let target = TestDirectory::in_parent(std::path::Path::new(&parent));
    let tree = dir.0.join("tree");
    let nested = tree.join("nested");
    disk::create_dir_all(&nested).unwrap();
    let stream = tree.join("nested:review");
    disk::write(&stream, b"folder annotation").unwrap();
    disk::write(nested.join("child.txt"), b"child").unwrap();
    let plain = dir.0.join("plain.txt");
    disk::write(&plain, b"move this").unwrap();

    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let options = Some(fs::TransferOptions {
        mode: Some(fs::TransferMode::Move),
        ..Default::default()
    });
    let job = request(
        &manager,
        "move-with-stream",
        describe_transfer_job(options.as_ref()),
        TransferOperation::Transfer {
            paths: vec![path(&tree), path(&plain)],
            destination: path(&target.0),
            options,
            drop_stage: None,
        },
    );
    let TransferOperationResult::Transfer(report) = finish(&manager, job).unwrap() else {
        panic!("expected a move report")
    };
    assert_eq!(report.failures.len(), 1, "{:?}", report.failures);
    assert!(
        report.failures[0].contains(&path(&nested)),
        "{:?}",
        report.failures
    );
    assert_eq!(report.copied, 0);
    assert_eq!(report.moved, 1);
    assert_eq!(report.moved_entries.len(), 1);
    assert_eq!(report.moved_entries[0].source_path, path(&plain));
    assert_eq!(disk::read(&stream).unwrap(), b"folder annotation");
    assert_eq!(disk::read(nested.join("child.txt")).unwrap(), b"child");
    assert!(!target.0.join("tree").exists());
    assert!(!plain.exists());
    let destination = target.0.join("plain.txt");
    assert_eq!(disk::read(&destination).unwrap(), b"move this");
    let event = rx.try_recv().unwrap();
    assert!(matches!(
        &event.details,
        EventDetails::Item { change: ItemChange::Moved { source: from, destination: to }, .. }
            if from == &Location::Local(plain) && to == &Location::Local(destination)
    ));
    terminal(
        &mut rx,
        "move-with-stream",
        "transfer.failed",
        TransferCounts {
            moved: 1,
            failed: 1,
            ..Default::default()
        },
    );
}

#[test]
fn work_move_reports_committed_roots_partial_failure_and_preflight_skips() {
    let dir = TestDirectory::new();
    let target = dir.0.join("target");
    let folder = dir.0.join("tree");
    let conflict = dir.0.join("occupied");
    disk::create_dir(&folder).unwrap();
    disk::create_dir(&target).unwrap();
    disk::write(&conflict, b"source").unwrap();
    disk::write(target.join("occupied"), b"keep").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let options = Some(fs::TransferOptions {
        mode: Some(fs::TransferMode::Move),
        skipped_by_prompt: 2,
        ..Default::default()
    });
    let job = request(
        &manager,
        "move",
        describe_transfer_job(options.as_ref()),
        TransferOperation::Transfer {
            paths: vec![path(&folder), path(&conflict)],
            destination: path(&target),
            options,
            #[cfg(windows)]
            drop_stage: None,
        },
    );
    let Ok(TransferOperationResult::Transfer(report)) = finish(&manager, job) else {
        panic!("expected move report")
    };
    assert_eq!(report.status, TransferOutcome::Failed);
    assert!(report.published);
    assert_eq!(
        (report.moved, report.skipped, report.failures.len()),
        (1, 2, 1)
    );
    let snapshot = manager.snapshot();
    let completed = snapshot
        .completed_jobs
        .iter()
        .find(|job| job.id == "move")
        .unwrap();
    assert!(matches!(
        completed.status,
        fs::transfer::types::TransferJobStatus::Failed
    ));
    assert_eq!(
        completed.counts,
        Some(TransferCounts {
            moved: 1,
            skipped: 2,
            failed: 1,
            ..Default::default()
        })
    );
    let event = rx.try_recv().unwrap();
    assert_eq!(event.name(), "directory.moved");
    assert!(
        matches!(&event.details, EventDetails::Item { change: ItemChange::Moved { source, destination }, .. }
        if source == &Location::Local(folder) && destination == &Location::Local(target.join("tree")))
    );
    terminal(
        &mut rx,
        "move",
        "transfer.failed",
        TransferCounts {
            moved: 1,
            skipped: 2,
            failed: 1,
            ..Default::default()
        },
    );
}

#[test]
fn copy_and_move_overwrite_only_report_the_committed_destination() {
    let dir = TestDirectory::new();
    let target = dir.0.join("target");
    disk::create_dir(&target).unwrap();
    let source = dir.0.join("note");
    let destination = target.join("note");
    disk::write(&destination, b"old").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    for mode in [fs::TransferMode::Copy, fs::TransferMode::Move] {
        let moving = matches!(mode, fs::TransferMode::Move);
        let (id, name) = if moving {
            ("move", "file.moved")
        } else {
            ("copy", "file.copied")
        };
        disk::write(&source, id).unwrap();
        let options = Some(fs::TransferOptions {
            mode: Some(mode),
            overwrite_paths: Some([destination.clone()].into()),
            ..Default::default()
        });
        let job = request(
            &manager,
            id,
            describe_transfer_job(options.as_ref()),
            TransferOperation::Transfer {
                paths: vec![path(&source)],
                destination: path(&target),
                options,
                #[cfg(windows)]
                drop_stage: None,
            },
        );
        assert!(finish(&manager, job).is_ok());
        let event = rx.try_recv().unwrap();
        assert_eq!(event.operation_id, id);
        assert_eq!(event.name(), name);
        assert!(
            matches!(&event.details, EventDetails::Item { change: ItemChange::Copied { source: from, destination: to } | ItemChange::Moved { source: from, destination: to }, .. }
            if *from == Location::Local(source.clone()) && *to == Location::Local(destination.clone()))
        );
        assert_eq!(disk::read(&destination).unwrap(), id.as_bytes());
        assert_eq!(source.exists(), !moving);
        terminal(
            &mut rx,
            id,
            "transfer.completed",
            TransferCounts {
                moved: usize::from(moving),
                copied: usize::from(!moving),
                ..Default::default()
            },
        );
    }
}

#[test]
fn cancellation_keeps_completed_copy_counts_when_the_caller_gets_an_error() {
    use crate::services::transfer_manager::{
        job_execution::terminal_status_for_error, local_events,
        manager_state::TransferOperationOutcome,
    };
    use std::cell::Cell;
    use std::rc::Rc;
    let dir = TestDirectory::new();
    let target = dir.0.join("target");
    disk::create_dir(&target).unwrap();
    let sources = ["one", "two"].map(|s| {
        let p = dir.0.join(s);
        disk::write(&p, s).unwrap();
        path(&p)
    });
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let cancelled = Rc::new(Cell::new(false));
    let stop = cancelled.clone();
    let mut progress = move |update: fs::TransferProgressUpdate| {
        if update.completed_item.is_some() {
            stop.set(true);
        }
    };
    let mut control = move || {
        if cancelled.get() {
            Err(TRANSFER_CANCELLED_MESSAGE.into())
        } else {
            Ok(())
        }
    };
    let outcome = local_events::run_transfer(&events, "cancel", &sources, 0, |report| {
        let result = fs::transfer::copy_entries_reported(
            &fs::transfer::recovery::OverwriteJournal::for_test(),
            &sources,
            path(&target),
            None,
            Some(&mut progress),
            Some(&mut control),
            report,
        );
        let Err(error) = result else {
            panic!("copy did not cancel")
        };
        TransferOperationOutcome::new(terminal_status_for_error(&error), Err(error))
    });
    assert!(matches!(
        outcome.terminal_status,
        fs::transfer::types::TransferJobStatus::Cancelled
    ));
    assert_eq!(
        outcome.counts,
        Some(TransferCounts {
            copied: 1,
            ..Default::default()
        })
    );
    assert!(target.join("one").exists() && !target.join("two").exists());
    assert_eq!(rx.try_recv().unwrap().name(), "file.copied");
    terminal(
        &mut rx,
        "cancel",
        "transfer.cancelled",
        TransferCounts {
            copied: 1,
            ..Default::default()
        },
    );
}

#[test]
fn failed_planning_and_queued_cancellation_each_send_one_terminal_event() {
    let dir = TestDirectory::new();
    let source = dir.0.join("file");
    disk::write(&source, b"data").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let bad = request(
        &manager,
        "plan",
        describe_copy_job(),
        TransferOperation::Copy {
            paths: vec![path(&source)],
            destination: path(&dir.0.join("missing")),
            options: None,
        },
    );
    assert!(finish(&manager, bad).is_err());
    terminal(
        &mut rx,
        "plan",
        "transfer.failed",
        TransferCounts::default(),
    );
    let target = dir.0.join("target");
    disk::create_dir(&target).unwrap();
    let _hold = hold_copy(&manager, path(&source), path(&target));
    let (job, completion) = request(
        &manager,
        "queued",
        describe_copy_job(),
        TransferOperation::Copy {
            paths: vec![path(&source)],
            destination: path(&target),
            options: None,
        },
    );
    manager.enqueue(job).unwrap();
    assert!(manager.cancel_job("queued").unwrap());
    assert!(completion.recv_timeout(TIMEOUT).unwrap().is_err());
    terminal(
        &mut rx,
        "queued",
        "transfer.cancelled",
        TransferCounts::default(),
    );
}

#[cfg(windows)]
#[test]
fn native_delete_emits_only_the_selected_successful_roots() {
    let dir = TestDirectory::new();
    let tree = dir.0.join("tree");
    let file = dir.0.join("file");
    disk::create_dir(&tree).unwrap();
    disk::write(tree.join("child"), b"data").unwrap();
    disk::write(&file, b"data").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let job = request(
        &manager,
        "delete",
        describe_delete_job(),
        TransferOperation::Delete {
            paths: [&tree, &file, &dir.0.join("missing")]
                .map(|p| path(p))
                .to_vec(),
            expected_identities: None,
        },
    );
    assert!(
        matches!(finish(&manager, job), Ok(TransferOperationResult::Delete(r)) if r.deleted == 2 && !r.failures.is_empty())
    );
    let mut removed = vec![];
    while let Ok(event) = rx.try_recv() {
        assert_eq!(event.operation_id, "delete");
        let EventDetails::Item {
            kind,
            change:
                ItemChange::Deleted {
                    source,
                    method: DeleteMethod::Permanent,
                },
        } = &event.details
        else {
            panic!("{event:?}")
        };
        removed.push((*kind, source.clone()));
    }
    assert_eq!(removed.len(), 2, "{removed:?}");
    assert!(removed.contains(&(EntryKind::Directory, Location::Local(tree))));
    assert!(removed.contains(&(EntryKind::File, Location::Local(file))));
}

#[cfg(windows)]
#[test]
fn a_recreated_path_does_not_erase_a_confirmed_delete() {
    let dir = TestDirectory::new();
    let file = dir.0.join("file");
    disk::write(&file, b"original").unwrap();
    let replacement = file.clone();
    let mut progress = move |update: fs::TransferProgressUpdate| {
        if update
            .completed_item
            .is_some_and(|item| item.source_removed)
        {
            disk::write(&replacement, b"replacement").unwrap();
        }
    };
    let report =
        fs::delete_entries(vec![path(&file)], None, None, Some(&mut progress), None).unwrap();
    assert_eq!(disk::read(&file).unwrap(), b"replacement");
    assert_eq!(report.deleted, 1);
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(report.removed_roots.len(), 1);
    assert_eq!(report.removed_roots[0].path, path(&file));
}

#[test]
fn local_mutations_report_actual_creations_renames_and_guarded_folder_removal() {
    let dir = TestDirectory::new();
    let file = dir.0.join("old.txt");
    let folder = dir.0.join("old folder");
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    events.create_entry(path(&file), EntryKind::File).unwrap();
    events
        .create_entry(path(&folder), EntryKind::Directory)
        .unwrap();
    assert!(events.create_entry(path(&file), EntryKind::File).is_err());
    events
        .rename(Some("rename-batch"), path(&file), "new.txt".into(), None)
        .unwrap();
    events
        .rename(
            Some("rename-batch"),
            path(&folder),
            "old folder".into(),
            None,
        )
        .unwrap();
    assert!(events
        .rename(Some("rename-batch"), path(&folder), "new.txt".into(), None)
        .is_err());
    events
        .rename(
            Some("rename-batch"),
            path(&folder),
            "new folder".into(),
            None,
        )
        .unwrap();
    for (kind, source, destination) in [
        (EntryKind::File, &file, dir.0.join("new.txt")),
        (EntryKind::Directory, &folder, dir.0.join("new folder")),
    ] {
        assert!(destination.exists() && !source.exists());
        let event = rx.try_recv().unwrap();
        assert!(
            matches!(&event.details, EventDetails::Item { kind: k, change: ItemChange::Created { destination } }
            if *k == kind && destination == &Location::Local(source.clone()))
        );
    }
    for (name, src, dest) in [
        ("file.renamed", file, dir.0.join("new.txt")),
        ("directory.renamed", folder, dir.0.join("new folder")),
    ] {
        let event = rx.try_recv().unwrap();
        assert_eq!(event.name(), name);
        assert_eq!(event.operation_id, "rename-batch");
        assert!(
            matches!(&event.details, EventDetails::Item { change: ItemChange::Renamed { source, destination }, .. }
            if source == &Location::Local(src) && destination == &Location::Local(dest))
        );
    }
    let tracked = events
        .create_tracked_folder(path(&dir.0), "group".into())
        .unwrap();
    let child = dir.0.join("group/child");
    disk::write(&child, b"keep").unwrap();
    assert!(!events.remove_created_folder(tracked.clone()).unwrap());
    disk::remove_file(child).unwrap();
    assert!(events.remove_created_folder(tracked).unwrap());
    assert_eq!(rx.try_recv().unwrap().name(), "directory.created");
    assert_eq!(rx.try_recv().unwrap().name(), "directory.deleted");
    assert_eq!(rx.try_recv().unwrap_err(), TryRecvError::Empty);
}

#[cfg(windows)]
#[test]
fn windows_recycle_fallback_preserves_the_replacement_and_emits_no_delete_event() {
    let dir = TestDirectory::new();
    // NTFS accepts a trailing dot in a verbatim path. The Recycle Bin cannot
    // round-trip this name, so it consistently takes the fallback prompt path.
    let file = disk::canonicalize(&dir.0).unwrap().join("selected.txt.");
    let sibling = dir.0.join("selected.txt");
    disk::write(&file, b"selected").unwrap();
    disk::write(&sibling, b"unselected").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events);
    let job = request(
        &manager,
        "unavailable-recycle",
        describe_trash_job(),
        TransferOperation::trash(vec![path(&file)]),
    );
    let TransferOperationResult::Trash(report) = finish(&manager, job).unwrap() else {
        panic!("expected a recycle report")
    };
    assert!(!report.cancelled, "{:?}", report.failures);
    assert_eq!(report.deleted, 0);
    assert_eq!(report.failed_paths, vec![path(&file)]);
    assert!(report.fallback_identities.contains_key(&path(&file)));
    assert_eq!(rx.try_recv().unwrap_err(), TryRecvError::Empty);

    // Another app publishes a new file while the fallback prompt is open.
    let original = dir.0.join("original.txt");
    disk::rename(&file, &original).unwrap();
    disk::write(&file, b"replacement").unwrap();
    let job = request(
        &manager,
        "permanent-fallback",
        describe_delete_job(),
        TransferOperation::Delete {
            paths: report.failed_paths,
            expected_identities: Some(report.fallback_identities),
        },
    );
    let TransferOperationResult::Delete(report) = finish(&manager, job).unwrap() else {
        panic!("expected a permanent delete report")
    };
    assert_eq!(report.deleted, 0);
    assert_eq!(report.failures.len(), 1);
    assert_eq!(disk::read(file).unwrap(), b"replacement");
    assert_eq!(disk::read(original).unwrap(), b"selected");
    assert_eq!(disk::read(sibling).unwrap(), b"unselected");
    assert_eq!(rx.try_recv().unwrap_err(), TryRecvError::Empty);
}

#[cfg(windows)]
#[test]
#[ignore = "round-trips disposable items through the Windows user's Recycle Bin"]
fn windows_recycle_and_restore_report_the_actual_method_and_restored_paths() {
    let dir = TestDirectory::new();
    let file = dir.0.join("file.txt");
    let folder = dir.0.join("folder");
    let replaced = dir.0.join("replaced.txt");
    disk::write(&replaced, b"selected").unwrap();
    disk::write(&file, b"keep").unwrap();
    disk::create_dir(&folder).unwrap();
    disk::write(folder.join("child"), b"keep").unwrap();
    let events = OperationEvents::default();
    let mut rx = events.subscribe();
    let manager = TransferManagerHandle::with_events(events.clone());
    let job = request(
        &manager,
        "recycle",
        describe_trash_job(),
        TransferOperation::trash(vec![path(&replaced), path(&file), path(&folder)]),
    );
    disk::rename(&replaced, dir.0.join("saved.txt")).unwrap();
    disk::write(&replaced, b"replacement").unwrap();
    let Ok(TransferOperationResult::Trash(report)) = finish(&manager, job) else {
        panic!("recycle job failed")
    };
    let restored = events
        .restore_recycle_items(report.recycle_undo_receipt.unwrap())
        .unwrap();
    assert_eq!(report.deleted, 2);
    assert_eq!(report.failed_paths, [path(&replaced)]);
    assert!(report.fallback_identities.is_empty());
    assert_eq!(disk::read(replaced).unwrap(), b"replacement");
    assert!(restored.failures.is_empty(), "{:?}", restored.failures);
    assert_eq!(disk::read(&file).unwrap(), b"keep");
    assert_eq!(disk::read(folder.join("child")).unwrap(), b"keep");
    let mut deleted = vec![];
    let mut moved = vec![];
    while let Ok(event) = rx.try_recv() {
        match &event.details {
            EventDetails::Item {
                kind,
                change:
                    ItemChange::Deleted {
                        source,
                        method: DeleteMethod::RecycleBin,
                    },
            } => {
                assert_eq!(event.operation_id, "recycle");
                deleted.push((*kind, source.clone()));
            }
            EventDetails::Item {
                kind,
                change:
                    ItemChange::Moved {
                        source: Location::Local(bin),
                        destination,
                    },
            } => {
                assert!(bin.file_name().unwrap().to_str().unwrap().starts_with("$R"));
                moved.push((*kind, destination.clone()));
            }
            _ => panic!("{event:?}"),
        }
    }
    assert_eq!(deleted.len(), 2);
    assert!(deleted.contains(&(EntryKind::File, Location::Local(file.clone()))));
    assert!(deleted.contains(&(EntryKind::Directory, Location::Local(folder.clone()))));
    // The Recycle Bin records the Shell's expanded spelling of an 8.3 temp path.
    let restored_paths: Vec<_> = moved
        .into_iter()
        .map(|(kind, destination)| {
            let Location::Local(path) = destination else {
                panic!("expected a local restore")
            };
            (kind, disk::canonicalize(path).unwrap())
        })
        .collect();
    assert_eq!(restored_paths.len(), 2);
    assert!(restored_paths.contains(&(EntryKind::File, disk::canonicalize(file).unwrap())));
    assert!(restored_paths.contains(&(EntryKind::Directory, disk::canonicalize(folder).unwrap())));
}
