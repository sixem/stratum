// Publishing a staged copy replaces the destination as a whole, or restores it when that fails.
use super::*;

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
    let journal = super::super::OverwriteJournal::for_test();
    let mut stage = TransferStage::new(
        &journal,
        &f.source,
        crate::domain::filesystem::transfer::common::TransferEntryKind::File,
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
        merge_folders: None,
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
