use crate::services::remotes::{
    recovery::test_journal,
    transfer::{move_remote_entry, Direction, Transfer},
    Remotes,
};
use std::{fs, path::PathBuf, sync::Arc};

fn set_modified(path: &std::path::Path, seconds: u64) {
    let file = fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds))
        .unwrap();
}

#[test]
#[ignore = "requires the disposable SFTP mode-source and mode-destination folders"]
fn cross_host_moves_preserve_permissions_and_modification_times() {
    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let root = std::env::var("STRATUM_SFTP_TEST_MODES").unwrap();
        let remotes = Remotes::default();
        let connect = |profile| remotes.connect(profile, &host, &root, Arc::new(|_| {}));
        let src = connect("mode-source").await.unwrap().session_id;
        let dst = connect("mode-destination").await.unwrap().session_id;
        let source = format!("{root}/mode-source/tree");
        let folder = format!("{root}/mode-destination");
        let target = format!("{folder}/tree");
        let temp = std::env::temp_dir().join(format!("stratum-mode-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&temp).unwrap();
        let job = Transfer {
            remotes: remotes.clone(),
            profile: "mode-source".into(),
            session: src,
            direction: Direction::Remote {
                remote_path: source.clone(),
                dest_profile: "mode-destination".into(),
                dest_session: dst,
                remote_folder: folder.clone(),
            },
            moving: true,
            replace: false,
            expected: None,
            source_changed: None,
            recovery: Some(test_journal(&temp.join("journal.sqlite"))),
        };
        let mut expected = Vec::new();
        for suffix in ["", "/nested", "/nested/program", "/private", "/group"] {
            let path = format!("{source}{suffix}");
            let attrs = remotes.stat("mode-source", src, &path).await.unwrap();
            expected.push((suffix, attrs.mode.unwrap(), attrs.modified.unwrap()));
        }
        let result = move_remote_entry(&job, &source, &mut || Ok(()), &mut |_, _| {})
            .await
            .unwrap();
        assert!(result.warning.is_none(), "{:?}", result.warning);
        assert!(!remotes.exists("mode-source", src, &source).await.unwrap());
        for (suffix, mode, modified) in expected {
            let path = format!("{target}{suffix}");
            let attrs = remotes.stat("mode-destination", dst, &path).await.unwrap();
            assert_eq!(attrs.mode, Some(mode), "{path}");
            assert_eq!(attrs.modified, Some(modified), "{path}");
        }
        remotes.disconnect("mode-source").await;
        remotes.disconnect("mode-destination").await;
        fs::remove_dir_all(temp).unwrap();
    });
}

#[test]
#[ignore = "requires the disposable SFTP mode-source and mode-destination folders"]
fn changed_published_mode_keeps_the_source() {
    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let root = std::env::var("STRATUM_SFTP_TEST_MODES").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_MODES").unwrap());
        let source_file = local.join("mode-source/after-publish.txt");
        let target_file = local.join("mode-destination/after-publish.txt");
        fs::write(&source_file, b"keep the source").unwrap();
        let remotes = Remotes::default();
        let connect = |profile| remotes.connect(profile, &host, &root, Arc::new(|_| {}));
        let src = connect("mode-source").await.unwrap().session_id;
        let dst = connect("mode-destination").await.unwrap().session_id;
        let source = format!("{root}/mode-source/after-publish.txt");
        let job = Transfer {
            remotes: remotes.clone(),
            profile: "mode-source".into(),
            session: src,
            direction: Direction::Remote {
                remote_path: source.clone(),
                dest_profile: "mode-destination".into(),
                dest_session: dst,
                remote_folder: format!("{root}/mode-destination"),
            },
            moving: true,
            replace: false,
            expected: None,
            source_changed: None,
            recovery: Some(test_journal(&local.join("verify-published-mode.sqlite"))),
        };
        let mut previous = None;
        let result = move_remote_entry(
            &job,
            &source,
            &mut || {
                if previous.is_none() && target_file.exists() {
                    let permissions = fs::metadata(&target_file).unwrap().permissions();
                    let mut changed = permissions.clone();
                    changed.set_readonly(true);
                    fs::set_permissions(&target_file, changed).unwrap();
                    previous = Some(permissions);
                }
                Ok(())
            },
            &mut |_, _| {},
        )
        .await
        .unwrap();
        fs::set_permissions(&target_file, previous.expect("reached final verification")).unwrap();
        assert!(result.warning.as_deref().unwrap().contains("permissions"));
        assert!(job.recovery.as_ref().unwrap().list().unwrap().is_empty());
        assert_eq!(fs::read(source_file).unwrap(), b"keep the source");
        assert_eq!(fs::read(target_file).unwrap(), b"keep the source");
        remotes.disconnect("mode-source").await;
        remotes.disconnect("mode-destination").await;
    });
}

#[test]
#[ignore = "requires the disposable SFTP mode-source and mode-destination folders"]
fn rejected_modification_time_keeps_the_original() {
    tauri::async_runtime::block_on(async {
        let root = std::env::var("STRATUM_SFTP_TEST_MODES").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_MODES").unwrap());
        let source_file = local.join("mode-source/old-date.txt");
        fs::write(&source_file, b"keep the source").unwrap();
        set_modified(&source_file, 1_500_000_000);
        let remotes = Remotes::default();
        let src = remotes
            .connect("date-source", "stratum-disposable", &root, Arc::new(|_| {}))
            .await
            .unwrap()
            .session_id;
        let dst = remotes
            .connect(
                "date-destination",
                "stratum-disposable-no-setstat",
                &root,
                Arc::new(|_| {}),
            )
            .await
            .unwrap()
            .session_id;
        let source = format!("{root}/mode-source/old-date.txt");
        let job = Transfer {
            remotes: remotes.clone(),
            profile: "date-source".into(),
            session: src,
            direction: Direction::Remote {
                remote_path: source.clone(),
                dest_profile: "date-destination".into(),
                dest_session: dst,
                remote_folder: format!("{root}/mode-destination"),
            },
            moving: true,
            replace: false,
            expected: None,
            source_changed: None,
            recovery: Some(test_journal(&local.join("rejected-date.sqlite"))),
        };
        let error = move_remote_entry(&job, &source, &mut || Ok(()), &mut |_, _| {})
            .await
            .unwrap_err();
        assert!(error.contains("modification time"), "{error}");
        assert_eq!(fs::read(source_file).unwrap(), b"keep the source");
        assert!(!local.join("mode-destination/old-date.txt").exists());
        assert!(job.recovery.as_ref().unwrap().list().unwrap().is_empty());
        remotes.disconnect("date-source").await;
        remotes.disconnect("date-destination").await;
    });
}

#[test]
#[ignore = "requires the disposable SFTP mode-source and mode-destination folders"]
fn changed_published_modification_time_keeps_the_original() {
    tauri::async_runtime::block_on(async {
        let root = std::env::var("STRATUM_SFTP_TEST_MODES").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_MODES").unwrap());
        let source_file = local.join("mode-source/changed-date.txt");
        let target_file = local.join("mode-destination/changed-date.txt");
        fs::write(&source_file, b"keep the source").unwrap();
        set_modified(&source_file, 1_500_000_000);
        let remotes = Remotes::default();
        let src = remotes
            .connect("date-source", "stratum-disposable", &root, Arc::new(|_| {}))
            .await
            .unwrap()
            .session_id;
        let dst = remotes
            .connect(
                "date-destination",
                "stratum-disposable-alias",
                &root,
                Arc::new(|_| {}),
            )
            .await
            .unwrap()
            .session_id;
        let source = format!("{root}/mode-source/changed-date.txt");
        let job = Transfer {
            remotes: remotes.clone(),
            profile: "date-source".into(),
            session: src,
            direction: Direction::Remote {
                remote_path: source.clone(),
                dest_profile: "date-destination".into(),
                dest_session: dst,
                remote_folder: format!("{root}/mode-destination"),
            },
            moving: true,
            replace: false,
            expected: None,
            source_changed: None,
            recovery: Some(test_journal(&local.join("changed-date.sqlite"))),
        };
        let mut changed = false;
        let result = move_remote_entry(
            &job,
            &source,
            &mut || {
                if !changed && target_file.exists() {
                    set_modified(&target_file, 1_600_000_000);
                    changed = true;
                }
                Ok(())
            },
            &mut |_, _| {},
        )
        .await
        .unwrap();
        assert!(changed);
        assert!(result
            .warning
            .as_deref()
            .unwrap()
            .contains("modification time"));
        assert_eq!(fs::read(source_file).unwrap(), b"keep the source");
        assert_eq!(fs::read(target_file).unwrap(), b"keep the source");
        assert!(job.recovery.as_ref().unwrap().list().unwrap().is_empty());
        remotes.disconnect("date-source").await;
        remotes.disconnect("date-destination").await;
    });
}
