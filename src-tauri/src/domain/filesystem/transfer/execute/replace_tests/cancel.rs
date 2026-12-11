// Cancelling a paste, move or drop keeps originals until each item is committed, and Undo returns only what moved.
use super::*;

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
