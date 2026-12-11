// Merge a folder into an existing one through the same commands as paste and drag/drop.
use super::*;

fn merge_options(f: &Fixture, mode: TransferMode, overwrite: &[&str]) -> TransferOptions {
    let reviewed = overwrite
        .iter()
        .map(|name| {
            let destination = f.destination.join(name);
            (
                f.source.join(name),
                ReviewedDestination {
                    destination_version: OverwriteVersion::read(&destination).unwrap(),
                    destination_path: destination,
                },
            )
        })
        .collect();
    TransferOptions {
        mode: Some(mode),
        merge_folders: Some([f.source.clone()].into()),
        reviewed_overwrites: Some(reviewed),
        ..Default::default()
    }
}

fn merge(f: &Fixture, options: TransferOptions) -> crate::domain::filesystem::TransferReport {
    transfer_entries(
        vec![f.source.to_string_lossy().into_owned()],
        f.target.to_string_lossy().into_owned(),
        Some(options),
        None,
        None,
    )
    .unwrap()
}

#[test]
fn merging_keeps_existing_items_and_follows_each_reviewed_file() {
    for mode in [TransferMode::Move, TransferMode::Copy] {
        let f = Fixture::new();
        fs::create_dir_all(f.source.join("sub")).unwrap();
        fs::create_dir(f.source.join("fresh")).unwrap();
        fs::write(f.source.join("fresh/inside"), b"fresh").unwrap();
        fs::write(f.source.join("new.txt"), b"new").unwrap();
        fs::write(f.source.join("same.txt"), b"incoming").unwrap();
        fs::write(f.source.join("keep.txt"), b"incoming keep").unwrap();
        fs::write(f.source.join("sub/deep.txt"), b"deep").unwrap();
        fs::create_dir_all(f.destination.join("sub")).unwrap();
        fs::write(f.destination.join("old.txt"), b"old").unwrap();
        fs::write(f.destination.join("same.txt"), b"original").unwrap();
        fs::write(f.destination.join("keep.txt"), b"original keep").unwrap();
        fs::write(f.destination.join("sub/existing.txt"), b"existing").unwrap();

        let report = merge(&f, merge_options(&f, mode, &["same.txt"]));

        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert!(report.published);
        // The skipped name keeps the folder from counting as fully transferred.
        assert_eq!((report.moved, report.copied, report.skipped), (0, 0, 1));
        let read = |path: &str| fs::read(f.destination.join(path)).unwrap();
        assert_eq!(read("old.txt"), b"old");
        assert_eq!(read("new.txt"), b"new");
        assert_eq!(read("same.txt"), b"incoming");
        assert_eq!(read("keep.txt"), b"original keep");
        assert_eq!(read("sub/existing.txt"), b"existing");
        assert_eq!(read("sub/deep.txt"), b"deep");
        assert_eq!(read("fresh/inside"), b"fresh");
        assert_eq!(
            fs::read(f.source.join("keep.txt")).unwrap(),
            b"incoming keep"
        );
        if matches!(mode, TransferMode::Move) {
            // Only the skipped file stays behind, and every moved item can be undone.
            let left: Vec<_> = fs::read_dir(&f.source)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            assert_eq!(left, ["keep.txt"]);
            let mut moved: Vec<_> = report
                .moved_entries
                .iter()
                .map(|entry| {
                    Path::new(&entry.source_path)
                        .strip_prefix(&f.source)
                        .unwrap()
                        .to_path_buf()
                })
                .collect();
            moved.sort();
            let expected: Vec<PathBuf> = ["fresh", "new.txt", "same.txt", "sub/deep.txt"]
                .iter()
                .map(PathBuf::from)
                .collect();
            assert_eq!(moved, expected);
        } else {
            assert!(report.moved_entries.is_empty());
            assert_eq!(fs::read(f.source.join("same.txt")).unwrap(), b"incoming");
            assert_eq!(fs::read(f.source.join("sub/deep.txt")).unwrap(), b"deep");
        }
    }
}

#[test]
fn a_complete_merged_move_removes_the_emptied_source_folders() {
    let f = Fixture::new();
    fs::create_dir_all(f.source.join("sub")).unwrap();
    fs::write(f.source.join("sub/deep.txt"), b"deep").unwrap();
    fs::write(f.source.join("same.txt"), b"incoming").unwrap();
    fs::create_dir_all(f.destination.join("sub")).unwrap();
    fs::write(f.destination.join("same.txt"), b"original").unwrap();

    let report = merge(&f, merge_options(&f, TransferMode::Move, &["same.txt"]));

    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!((report.moved, report.skipped), (1, 0));
    assert!(!f.source.exists());
    assert_eq!(
        fs::read(f.destination.join("same.txt")).unwrap(),
        b"incoming"
    );
    assert_eq!(
        fs::read(f.destination.join("sub/deep.txt")).unwrap(),
        b"deep"
    );
    assert_eq!(report.moved_entries.len(), 2);
}

#[test]
fn a_merge_into_a_folder_that_became_a_file_changes_nothing() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    fs::write(f.source.join("a"), b"a").unwrap();
    fs::write(&f.destination, b"a file now").unwrap();

    let report = merge(&f, merge_options(&f, TransferMode::Move, &[]));

    assert_eq!(report.failures.len(), 1);
    assert_eq!(fs::read(&f.destination).unwrap(), b"a file now");
    assert_eq!(fs::read(f.source.join("a")).unwrap(), b"a");
}

#[test]
fn copy_replaces_a_whole_folder_only_when_its_root_is_approved() {
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    fs::write(f.source.join("incoming"), b"new").unwrap();
    fs::create_dir(&f.destination).unwrap();
    fs::write(f.destination.join("old"), b"old").unwrap();

    let report = f.copy(true, None, None).unwrap();

    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(fs::read(f.destination.join("incoming")).unwrap(), b"new");
    assert!(!f.destination.join("old").exists());
    assert_eq!(
        fs::read(report.folder_backups[0].join("old")).unwrap(),
        b"old"
    );

    // Without a choice for the root, the copy leaves the folder alone.
    fs::write(f.destination.join("kept"), b"kept").unwrap();
    fs::remove_file(f.destination.join("incoming")).unwrap();
    let report = f.copy(false, None, None).unwrap();
    assert_eq!(report.failures.len(), 1, "{:?}", report.failures);
    assert!(!f.destination.join("incoming").exists());

    // A root chosen for merging keeps what is there and adds what is new.
    let report = copy_entries(
        vec![f.source.to_string_lossy().into_owned()],
        f.target.to_string_lossy().into_owned(),
        Some(CopyOptions {
            merge_folders: Some([f.source.clone()].into()),
            ..Default::default()
        }),
        None,
        None,
    )
    .unwrap();
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(fs::read(f.destination.join("kept")).unwrap(), b"kept");
    assert_eq!(fs::read(f.destination.join("incoming")).unwrap(), b"new");
}
