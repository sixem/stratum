// Exit a real child process at the rename boundary, bypassing every Rust cleanup guard.
use super::*;
use std::process::{self, Command};
use uuid::Uuid;

const CHILD_ROOT: &str = "STRATUM_TEST_INTERRUPTED_OVERWRITE_ROOT";

fn interrupt(root: &Path) -> ! {
    let mode = std::env::var("STRATUM_TEST_OVERWRITE_BOUNDARY").unwrap();
    let journal = OverwriteJournal::new(root.join("journal"));
    let folder = fs::canonicalize(root.join("target")).unwrap();
    let destination = folder.join("report.txt");
    let source = root.join("source.txt");
    let mut stage =
        TransferStage::new(&journal, &source, TransferEntryKind::File, &destination).unwrap();
    let prepared = if mode == "direct-move" {
        source.clone()
    } else {
        let payload = stage.payload().unwrap();
        fs::copy(&source, &payload).unwrap();
        payload
    };
    let previous = stage.directory.path.join("previous");
    let approved = OverwriteVersion::read(&destination).unwrap();
    let (_, _intent) = stage
        .stage_original(&destination, &previous, &prepared, &approved)
        .unwrap();
    assert!(
        journal.recover().unwrap().is_empty(),
        "a running overwrite must stay private"
    );
    if matches!(mode.as_str(), "published" | "published-then-removed") {
        rename_new(&prepared, &destination).unwrap();
    }
    process::exit(73)
}

#[test]
fn restart_recovers_the_verified_filename_and_keeps_both_versions() {
    if let Some(root) = std::env::var_os(CHILD_ROOT) {
        interrupt(Path::new(&root));
    }
    for mode in [
        "staged",
        "occupied",
        "published",
        "published-then-removed",
        "changed-incoming",
        "direct-move",
        "offline",
        "changed-backup",
        "changed-stage",
    ] {
        let root = std::env::temp_dir().join(format!("stratum-overwrite-crash-{}", Uuid::new_v4()));
        let folder = root.join("target");
        fs::create_dir_all(&folder).unwrap();
        let destination = folder.join("report.txt");
        fs::write(&destination, b"approved original").unwrap();
        fs::write(root.join("source.txt"), b"incoming").unwrap();
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", std::thread::current().name().unwrap()])
            .env(CHILD_ROOT, &root)
            .env("STRATUM_TEST_OVERWRITE_BOUNDARY", mode)
            .output()
            .unwrap();
        assert_eq!(child.status.code(), Some(73), "{child:?}");
        let stage = fs::read_dir(&folder)
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.is_dir())
            .unwrap();
        let previous = stage.join("previous");
        let incoming = stage.join("incoming/item");
        assert_eq!(fs::read(&previous).unwrap(), b"approved original");
        assert_eq!(
            destination.exists(),
            matches!(mode, "published" | "published-then-removed")
        );
        let reopen = || OverwriteJournal::new(root.join("journal"));
        match mode {
            "occupied" => fs::write(&destination, b"new arrival").unwrap(),
            "published-then-removed" => fs::remove_file(&destination).unwrap(),
            "changed-incoming" => {
                fs::rename(&incoming, stage.join("saved-incoming")).unwrap();
                fs::write(&incoming, b"unrelated").unwrap();
            }
            "offline" => {
                let disconnected = root.join("disconnected");
                fs::rename(&folder, &disconnected).unwrap();
                assert_eq!(reopen().recover().unwrap().len(), 1);
                fs::rename(disconnected, &folder).unwrap();
            }
            "changed-backup" => {
                fs::rename(&previous, stage.join("saved")).unwrap();
                fs::write(&previous, b"unrelated").unwrap();
            }
            "changed-stage" => {
                fs::rename(&stage, root.join("saved-stage")).unwrap();
                fs::create_dir(&stage).unwrap();
                fs::write(&previous, b"unrelated").unwrap();
            }
            _ => {}
        }
        let rows = reopen().recover().unwrap();
        if mode == "direct-move" {
            assert!(rows.is_empty());
            assert_eq!(fs::read(destination).unwrap(), b"approved original");
        } else {
            assert_eq!(rows.len(), 1, "{mode}");
            let notice = &rows[0];
            assert_eq!(notice.destination.file_name(), destination.file_name());
            match mode {
                "occupied" | "published" => {
                    assert_eq!(
                        fs::read(notice.previous.as_ref().unwrap()).unwrap(),
                        b"approved original"
                    );
                    let expected: &[u8] = if mode == "occupied" {
                        b"new arrival"
                    } else {
                        b"incoming"
                    };
                    assert_eq!(fs::read(&destination).unwrap(), expected);
                }
                "changed-backup" | "changed-stage" => {
                    assert!(!destination.exists());
                    assert_eq!(fs::read(&previous).unwrap(), b"unrelated");
                }
                "published-then-removed" | "changed-incoming" => {
                    assert!(!destination.exists());
                    assert_eq!(
                        fs::read(notice.previous.as_ref().unwrap()).unwrap(),
                        b"approved original"
                    );
                    assert_eq!(notice.incoming.is_some(), mode == "changed-incoming");
                }
                _ => {
                    assert!(notice.previous.is_none());
                    assert_eq!(fs::read(&destination).unwrap(), b"approved original");
                    assert_eq!(
                        fs::read(notice.incoming.as_ref().unwrap()).unwrap(),
                        b"incoming"
                    );
                }
            }
            assert_eq!(reopen().recover().unwrap()[0].id, notice.id);
            let id = Uuid::parse_str(&notice.id).unwrap();
            reopen().acknowledge(id).unwrap();
            reopen().acknowledge(id).unwrap();
            assert!(reopen().recover().unwrap().is_empty());
            if mode == "changed-incoming" {
                assert_eq!(fs::read(incoming).unwrap(), b"unrelated");
            } else if !matches!(
                mode,
                "published" | "published-then-removed" | "changed-stage"
            ) {
                assert_eq!(fs::read(incoming).unwrap(), b"incoming");
            }
        }
        assert_eq!(fs::read(root.join("source.txt")).unwrap(), b"incoming");
        fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn an_unwritable_journal_leaves_the_approved_destination_in_place() {
    let root = std::env::temp_dir().join(format!("stratum-overwrite-refused-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let target = root.join("report.txt");
    let source = root.join("incoming.txt");
    fs::write(&target, b"approved").unwrap();
    fs::write(&source, b"incoming").unwrap();
    let journal = OverwriteJournal::new(source.clone());
    let mut stage =
        TransferStage::new(&journal, &source, TransferEntryKind::File, &target).unwrap();
    let approved = OverwriteVersion::read(&target).unwrap();
    let error = stage
        .publish(&source, Some(&approved), &mut vec![], &mut vec![])
        .unwrap_err();
    assert!(error.to_string().contains("record overwrite recovery"));
    assert_eq!(fs::read(&target).unwrap(), b"approved");
    assert_eq!(fs::read(&source).unwrap(), b"incoming");
    drop(stage);
    fs::remove_dir_all(root).unwrap();
}
