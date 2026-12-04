// Trash/recycle helpers with Windows-specific recycle bin support.
use super::transfer::delete_discovery::DeleteDiscoveryPlan;
use super::{
    DeleteIdentities, RestoreRecycleReport, TransferControlCallback, TransferProgressCallback,
    TrashReport,
};

#[cfg(target_os = "windows")]
use super::transfer::native_delete_windows::{shell_delete_entries, ShellDeleteMode};
#[cfg(target_os = "windows")]
mod receipts;
#[cfg(target_os = "windows")]
mod restore;

// Capture the selected roots before scheduling or discovery can delay the recycle attempt.
pub(crate) fn capture_recycle_identities(paths: &[String]) -> DeleteIdentities {
    #[cfg(windows)]
    return paths
        .iter()
        .filter_map(|path| {
            let target = path.as_ref();
            if !super::fs_recycle_windows::exact_fallback_path(target) {
                return None;
            }
            let id = super::fs_recycle_windows::recycle_source_identity(target).ok()?;
            Some((path.clone(), id.fallback_id()))
        })
        .collect();
    #[cfg(not(windows))]
    {
        let _ = paths;
        DeleteIdentities::new()
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn trash_entries(
    paths: Vec<String>,
    mut identities: DeleteIdentities,
    discovery: Option<&DeleteDiscoveryPlan>,
    mut on_progress: Option<&mut TransferProgressCallback>,
    mut on_control: Option<&mut TransferControlCallback>,
) -> Result<TrashReport, String> {
    let skipped = skipped_trash_paths(&paths);
    let report = shell_delete_entries(
        discovery,
        paths,
        ShellDeleteMode::Recycle(&identities),
        &mut on_progress,
        &mut on_control,
    )?;

    let mut fallback_identities = DeleteIdentities::new();
    if !report.stopped_for_identity {
        for path in &report.remaining_paths {
            if let Some(id) = identities.remove(path) {
                if super::fs_recycle_windows::recycle_source_identity(path.as_ref())
                    .is_ok_and(|actual| actual.fallback_id() == id)
                {
                    fallback_identities.insert(path.clone(), id);
                }
            }
        }
    }
    Ok(TrashReport {
        removed_roots: report.removed_roots,
        deleted: report.completed_paths.len(),
        skipped,
        cancelled: report.cancelled,
        failures: report.failures,
        failed_paths: report.remaining_paths,
        fallback_identities,
        recycle_undo_receipt: receipts::issue(report.recycled_items),
    })
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn trash_entries(
    _paths: Vec<String>,
    _identities: DeleteIdentities,
    _discovery: Option<&DeleteDiscoveryPlan>,
    _on_progress: Option<&mut TransferProgressCallback>,
    _on_control: Option<&mut TransferControlCallback>,
) -> Result<TrashReport, String> {
    Err("Native trash is only supported on Windows.".to_string())
}

fn skipped_trash_paths(paths: &[String]) -> usize {
    paths.iter().filter(|path| path.trim().is_empty()).count()
}

#[cfg(target_os = "windows")]
pub fn restore_recycle_items(receipt: String) -> Result<RestoreRecycleReport, String> {
    let mut report = RestoreRecycleReport {
        restored_roots: Vec::new(),
        restored_paths: Vec::new(),
        failures: Vec::new(),
        can_retry: false,
    };
    let Some(entries) = receipts::take(&receipt) else {
        report.failures.push("This Recycle Bin undo record is no longer available. Open the Windows Recycle Bin to restore the items.".into());
        return Ok(report);
    };
    let mut remaining = Vec::new();
    for entry in entries {
        match restore::restore_entry(&entry) {
            Ok(kind) => {
                if let Some(kind) = kind {
                    report.restored_roots.push((
                        entry.data_path,
                        (&entry.original_path).into(),
                        kind,
                    ));
                }
                report.restored_paths.push(entry.original_path);
            }
            Err(error) => {
                report
                    .failures
                    .push(format!("{}: {error}", entry.original_path));
                remaining.push(entry);
            }
        }
    }
    report.can_retry = receipts::remember(receipt, remaining);
    Ok(report)
}

#[cfg(not(target_os = "windows"))]
pub fn restore_recycle_items(_receipt: String) -> Result<RestoreRecycleReport, String> {
    Err("Recycle restore is only supported on Windows.".to_string())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::super::fs_recycle_windows::{normalize_recycle_path, RecycleEntry};
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::SystemTime;

    struct TestDirectory(PathBuf);

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn test_directory() -> TestDirectory {
        test_directory_under(&std::env::temp_dir())
    }

    fn test_directory_under(base: &std::path::Path) -> TestDirectory {
        let unique = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = base.join(format!("stratum-recycle-{}-{unique}", std::process::id()));
        fs::create_dir(&root).unwrap();
        TestDirectory(root)
    }

    // Recycle Bin tests run in the temp folder unless STRATUM_RECYCLE_TEST_DIR
    // names a folder on another drive. Whether Windows can recycle a path past
    // MAX_PATH differs between volumes, so this lets those tests reach both cases.
    fn recycle_test_directory() -> TestDirectory {
        match std::env::var_os("STRATUM_RECYCLE_TEST_DIR").filter(|base| !base.is_empty()) {
            Some(base) => test_directory_under(std::path::Path::new(&base)),
            None => test_directory(),
        }
    }

    // A folder whose only file has a path past MAX_PATH, beside a short one.
    fn folder_with_a_long_path(folder: &std::path::Path) -> PathBuf {
        let nested = folder.join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("short.txt"), b"short path").unwrap();
        let long_child = nested.join(format!("{}.txt", "a".repeat(230)));
        fs::write(&long_child, b"long path").unwrap();
        long_child
    }

    fn fixture(root: &std::path::Path) -> (RecycleEntry, PathBuf) {
        let destination = root.join("original").join("photo.jpg");
        let recycle_folder = root.join("recycle-fixture").join("user");
        fs::create_dir_all(&recycle_folder).unwrap();
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        let data_path = recycle_folder.join("$Rphoto.jpg");
        let info_path = recycle_folder.join("$Iphoto.jpg");
        let original_path = normalize_recycle_path(destination.to_str().unwrap()).unwrap();
        let units: Vec<_> = original_path.encode_utf16().chain(Some(0)).collect();
        let mut record = Vec::new();
        record.extend(2u64.to_le_bytes());
        record.extend(8u64.to_le_bytes());
        record.extend(116_444_736_000_000_000u64.to_le_bytes());
        record.extend((units.len() as u32).to_le_bytes());
        record.extend(units.into_iter().flat_map(u16::to_le_bytes));
        fs::write(&info_path, record).unwrap();
        fs::write(&data_path, b"recycled").unwrap();
        (
            RecycleEntry::fixture(original_path, data_path, info_path).unwrap(),
            destination,
        )
    }

    #[test]
    fn recycle_restore_preserves_both_items_on_a_destination_collision() {
        let root = test_directory();
        let (entry, destination) = fixture(&root.0);
        fs::write(&destination, b"present").unwrap();
        assert!(restore::restore_entry(&entry).is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"present");
        assert_eq!(fs::read(&entry.data_path).unwrap(), b"recycled");
        assert!(entry.info_path.is_file());

        fs::remove_file(&destination).unwrap();
        restore::restore_entry(&entry).unwrap();
        assert_eq!(fs::read(&destination).unwrap(), b"recycled");
        assert!(!entry.data_path.exists());
        assert!(!entry.info_path.exists());
    }

    #[test]
    fn a_replaced_file_or_sidecar_cannot_be_restored_with_an_old_receipt() {
        for replace_info in [false, true] {
            let root = test_directory();
            let (entry, destination) = fixture(&root.0);
            let path = if replace_info {
                &entry.info_path
            } else {
                &entry.data_path
            };
            let original = path.with_extension("original");
            fs::rename(path, &original).unwrap();
            // Identical bytes at the same name are still a different filesystem object.
            fs::copy(&original, path).unwrap();
            let receipt = receipts::issue(vec![entry]).unwrap();
            let report = restore_recycle_items(receipt.clone()).unwrap();
            assert!(report.restored_paths.is_empty());
            assert!(!destination.exists());
            assert!(report.can_retry);
            assert!(receipts::take(&receipt).is_some());
        }
    }

    #[test]
    fn permanent_fallback_handles_each_original_root_and_leaves_junction_targets_alone() {
        let temp = test_directory();
        let tree = temp.0.join("tree");
        let outside = temp.0.join("outside");
        let swapped = temp.0.join("swapped");
        let unknown = temp.0.join("unknown");
        fs::create_dir_all(tree.join("nested")).unwrap();
        fs::write(tree.join("nested/file"), b"selected").unwrap();
        let readonly = tree.join("nested/file");
        let mut permissions = fs::metadata(&readonly).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(readonly, permissions).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), b"external").unwrap();
        let junction = std::process::Command::new("cmd")
            .current_dir(&temp.0)
            .args(["/d", "/c", "mklink", "/j", r"tree\junction", "outside"])
            .output()
            .unwrap();
        assert!(junction.status.success(), "{junction:?}");
        fs::create_dir(&swapped).unwrap();
        fs::write(&unknown, b"no identity").unwrap();
        let paths = [&tree, &swapped, &unknown].map(|p| p.to_str().unwrap().to_owned());
        let ids = capture_recycle_identities(&paths[..2]);

        fs::rename(&swapped, temp.0.join("previous")).unwrap();
        fs::create_dir(&swapped).unwrap();
        fs::write(swapped.join("keep"), b"replacement").unwrap();
        let report =
            super::super::delete_entries(paths.to_vec(), None, Some(&ids), None, None).unwrap();
        assert_eq!(report.deleted, 1, "{:?}", report.failures);
        assert_eq!(report.removed_roots.len(), 1);
        assert_eq!(report.removed_roots[0].path, paths[0]);
        assert!(!tree.exists());
        assert!(report
            .failures
            .iter()
            .any(|error| error.contains("was replaced")));
        assert!(report
            .failures
            .iter()
            .any(|error| error.contains("could not be identified")));
        assert_eq!(fs::read(outside.join("keep")).unwrap(), b"external");
        assert_eq!(fs::read(swapped.join("keep")).unwrap(), b"replacement");
        assert_eq!(fs::read(unknown).unwrap(), b"no identity");
    }

    #[test]
    fn recycle_keeps_replaced_and_unidentified_roots() {
        let temp = test_directory();
        let original = temp.0.join("selected");
        let moved = temp.0.join("moved");
        let missing_id = temp.0.join("unidentified");
        fs::write(&original, b"original").unwrap();
        fs::write(&missing_id, b"keep").unwrap();
        let paths: Vec<_> = [&original, &missing_id]
            .iter()
            .map(|p| p.display().to_string())
            .collect();
        let ids = capture_recycle_identities(&paths[..1]);
        assert_eq!(ids.len(), 1);
        fs::rename(&original, &moved).unwrap();
        fs::write(&original, b"replacement").unwrap();

        let report = trash_entries(paths.clone(), ids, None, None, None).unwrap();
        assert_eq!(report.deleted, 0);
        assert!(!report.cancelled);
        assert_eq!(report.failed_paths, paths);
        assert!(report.failures.iter().any(|e| e.contains("was replaced")));
        assert!(report
            .failures
            .iter()
            .any(|e| e.contains("could not be identified")));
        assert!(report.removed_roots.is_empty() && report.fallback_identities.is_empty());
        assert!(report.recycle_undo_receipt.is_none());
        assert_eq!(fs::read(original).unwrap(), b"replacement");
        assert_eq!(fs::read(moved).unwrap(), b"original");
        assert_eq!(fs::read(missing_id).unwrap(), b"keep");
    }

    #[test]
    fn recycle_rechecks_after_the_shell_batch_was_queued() {
        let temp = test_directory();
        let selected = temp.0.join("selected");
        let saved = temp.0.join("saved");
        fs::write(&selected, b"original").unwrap();
        let paths = vec![selected.display().to_string()];
        let ids = capture_recycle_identities(&paths);
        let source = selected.clone();
        let previous = saved.clone();
        let mut changed = false;
        let mut progress = move |update: crate::domain::filesystem::TransferProgressUpdate| {
            if !changed && update.current_path.is_some() && update.completed_item.is_none() {
                if fs::rename(&source, &previous).is_ok() {
                    let _ = fs::write(&source, b"replacement");
                }
                changed = true;
            }
        };
        let report = trash_entries(paths.clone(), ids, None, Some(&mut progress), None).unwrap();
        assert_eq!(report.deleted, 0);
        assert!(!report.cancelled);
        assert_eq!(report.failed_paths, paths);
        assert!(
            report.failures.iter().any(|e| e.contains("was replaced")),
            "{:?}",
            report.failures
        );
        assert!(report.removed_roots.is_empty() && report.fallback_identities.is_empty());
        assert!(report.recycle_undo_receipt.is_none());
        assert_eq!(fs::read(selected).unwrap(), b"replacement");
        assert_eq!(fs::read(saved).unwrap(), b"original");
    }

    #[test]
    fn cancelled_fallback_keeps_the_unfinished_folder() {
        let temp = test_directory();
        let tree = temp.0.join("tree");
        fs::create_dir(&tree).unwrap();
        fs::write(tree.join("child"), b"untouched").unwrap();
        let paths = vec![tree.to_str().unwrap().to_owned()];
        let ids = capture_recycle_identities(&paths);
        let mut checks = 0;
        let mut control = move || {
            checks += 1;
            if checks == 2 {
                Err("Transfer cancelled".into())
            } else {
                Ok(())
            }
        };
        let report =
            super::super::delete_entries(paths, None, Some(&ids), None, Some(&mut control))
                .unwrap();
        assert!(report.cancelled);
        assert_eq!(report.deleted, 0);
        assert!(report.removed_roots.is_empty());
        assert_eq!(fs::read(tree.join("child")).unwrap(), b"untouched");
    }

    #[test]
    #[ignore = "uses the current Windows user's Recycle Bin for a disposable file"]
    fn recycle_undo_round_trips_a_disposable_windows_file() {
        let root = test_directory();
        let sibling = root.0.join("disposable-undo.txt");
        let path = root.0.join("disposable-undo.txt\u{a0}");
        fs::write(&sibling, b"unselected sibling").unwrap();
        fs::write(&path, b"Stratum recycle smoke test").unwrap();
        let original = normalize_recycle_path(path.to_str().unwrap()).unwrap();
        let paths = vec![original.clone()];
        let identities = capture_recycle_identities(&paths);
        let trashed = trash_entries(paths, identities, None, None, None).unwrap();
        assert_eq!(trashed.deleted, 1, "{:?}", trashed.failures);
        assert!(!path.exists());
        assert_eq!(fs::read(&sibling).unwrap(), b"unselected sibling");
        let receipt = trashed
            .recycle_undo_receipt
            .expect("Windows should expose an exact recycled item");
        let restored = restore_recycle_items(receipt.clone()).unwrap();
        assert_eq!(
            restored.restored_paths,
            vec![original],
            "{:?}",
            restored.failures
        );
        assert_eq!(fs::read(&path).unwrap(), b"Stratum recycle smoke test");
        let replay = restore_recycle_items(receipt).unwrap();
        assert!(!replay.can_retry && replay.restored_paths.is_empty());
    }

    #[test]
    #[ignore = "uses the current Windows user's Recycle Bin for a disposable folder"]
    fn recycle_never_partly_deletes_a_folder_with_a_path_past_max_path() {
        // Some volumes cannot recycle a folder holding a path past MAX_PATH, and the
        // Shell then starts deleting its contents permanently. Either outcome below
        // is safe: the whole folder is recycled, or it is kept with a reason.
        let root = recycle_test_directory();
        let folder = root.0.join("long-child");
        let long_child = folder_with_a_long_path(&folder);
        let original = normalize_recycle_path(folder.to_str().unwrap()).unwrap();
        let paths = vec![original.clone()];
        let identities = capture_recycle_identities(&paths);
        let trashed = trash_entries(paths, identities, None, None, None).unwrap();
        assert!(!trashed.cancelled);
        if trashed.deleted == 1 {
            // Put the folder back so the Recycle Bin is left as it was.
            let receipt = trashed
                .recycle_undo_receipt
                .expect("Windows should expose the recycled folder");
            let restored = restore_recycle_items(receipt).unwrap();
            assert_eq!(
                restored.restored_paths,
                vec![original],
                "{:?}",
                restored.failures
            );
        } else {
            assert_eq!(trashed.failed_paths, vec![original.clone()]);
            assert!(trashed.fallback_identities.contains_key(&original));
            assert!(
                trashed
                    .failures
                    .iter()
                    .any(|message| message.contains("Recycle Bin")),
                "{:?}",
                trashed.failures
            );
        }
        assert_eq!(
            fs::read(folder.join("nested").join("short.txt")).unwrap(),
            b"short path"
        );
        assert_eq!(fs::read(&long_child).unwrap(), b"long path");
    }

    #[test]
    #[ignore = "uses the current Windows user's Recycle Bin for disposable files"]
    fn recycle_continues_past_a_root_the_recycle_bin_refuses() {
        // The middle root may be refused. The roots on either side must still be
        // recycled, and only a refused root may be offered for a permanent delete.
        let root = recycle_test_directory();
        let first = root.0.join("first.txt");
        let folder = root.0.join("long-child");
        let last = root.0.join("last.txt");
        fs::write(&first, b"first").unwrap();
        let long_child = folder_with_a_long_path(&folder);
        fs::write(&last, b"last").unwrap();
        let [first_path, folder_path, last_path] = [&first, &folder, &last]
            .map(|path| normalize_recycle_path(path.to_str().unwrap()).unwrap());
        let paths = vec![first_path.clone(), folder_path.clone(), last_path.clone()];
        let identities = capture_recycle_identities(&paths);
        let trashed = trash_entries(paths, identities, None, None, None).unwrap();
        assert!(!trashed.cancelled);
        assert!(!first.exists() && !last.exists(), "{:?}", trashed.failures);
        let refused = trashed.deleted == 2;
        if refused {
            assert_eq!(trashed.failed_paths, vec![folder_path.clone()]);
            assert!(trashed.fallback_identities.contains_key(&folder_path));
            assert_eq!(trashed.failures.len(), 1, "{:?}", trashed.failures);
            assert!(trashed.failures[0].contains("Recycle Bin"));
        } else {
            assert_eq!(trashed.deleted, 3, "{:?}", trashed.failures);
        }
        // Put everything back so the Recycle Bin is left as it was.
        let receipt = trashed
            .recycle_undo_receipt
            .expect("Windows should expose the recycled items");
        let restored = restore_recycle_items(receipt).unwrap();
        assert!(restored.failures.is_empty(), "{:?}", restored.failures);
        let mut expected = vec![first_path, last_path];
        if !refused {
            expected.push(folder_path);
        }
        let mut actual = restored.restored_paths;
        expected.sort();
        actual.sort();
        assert_eq!(actual, expected);
        assert_eq!(fs::read(&first).unwrap(), b"first");
        assert_eq!(fs::read(&last).unwrap(), b"last");
        assert_eq!(fs::read(&long_child).unwrap(), b"long path");
    }
}
