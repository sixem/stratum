// Exercise separate SFTP sessions that expose the same disposable filesystem.
use crate::services::remotes::{
    recovery::test_journal,
    transfer::{copy_remote_entry, Direction, Transfer},
    Remotes,
};
use std::{fs, path::PathBuf, sync::Arc};

#[test]
#[ignore = "requires the disposable SFTP transfer folder"]
fn aliases_cannot_copy_a_folder_into_itself_or_replace_the_source() {
    tauri::async_runtime::block_on(async {
        let root = std::env::var("STRATUM_SFTP_TEST_FOLDER").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_FOLDER").unwrap());
        let name = format!("alias-{}", uuid::Uuid::new_v4());
        let base = local.join(&name);
        fs::create_dir_all(base.join("tree/nested")).unwrap();
        fs::create_dir(base.join("other")).unwrap();
        fs::write(base.join("tree/file.txt"), b"source").unwrap();
        let journal_dir = std::env::temp_dir().join(format!("stratum-{name}"));
        fs::create_dir(&journal_dir).unwrap();
        let remotes = Remotes::default();
        let source = remotes
            .connect(
                "alias-source",
                "stratum-disposable",
                &root,
                Arc::new(|_| {}),
            )
            .await
            .unwrap()
            .session_id;
        let destination = remotes
            .connect(
                "alias-destination",
                "stratum-disposable-alias",
                &root,
                Arc::new(|_| {}),
            )
            .await
            .unwrap()
            .session_id;
        let folder = format!("{root}/{name}");
        let mut job = Transfer {
            remotes: remotes.clone(),
            profile: "alias-source".into(),
            session: source,
            direction: Direction::Remote {
                remote_path: format!("{folder}/tree"),
                dest_profile: "alias-destination".into(),
                dest_session: destination,
                remote_folder: format!("{folder}/tree/nested"),
            },
            moving: false,
            replace: false,
            expected: None,
            source_changed: None,
            recovery: Some(test_journal(&journal_dir.join("journal.sqlite"))),
        };
        let copied_bytes = std::cell::Cell::new(0);
        let error = copy_remote_entry(&job, &mut || Ok(()), &mut |done, _| copied_bytes.set(done))
            .await
            .unwrap_err();
        assert!(error.contains("outside the source folder"), "{error}");
        assert_eq!(copied_bytes.get(), 0);
        assert!(fs::read_dir(base.join("tree/nested"))
            .unwrap()
            .next()
            .is_none());
        assert_eq!(fs::read(base.join("tree/file.txt")).unwrap(), b"source");

        job.direction = Direction::Remote {
            remote_path: format!("{folder}/tree/file.txt"),
            dest_profile: "alias-destination".into(),
            dest_session: destination,
            remote_folder: format!("{folder}/tree"),
        };
        job.replace = true;
        let error = copy_remote_entry(&job, &mut || Ok(()), &mut |_, _| {})
            .await
            .unwrap_err();
        assert!(error.contains("outside the source folder"), "{error}");
        assert_eq!(fs::read(base.join("tree/file.txt")).unwrap(), b"source");

        job.direction = Direction::Remote {
            remote_path: format!("{folder}/tree"),
            dest_profile: "alias-destination".into(),
            dest_session: destination,
            remote_folder: format!("{folder}/other"),
        };
        job.replace = false;
        copy_remote_entry(&job, &mut || Ok(()), &mut |_, _| {})
            .await
            .unwrap();
        assert_eq!(
            fs::read(base.join("other/tree/file.txt")).unwrap(),
            b"source"
        );
        assert!(job
            .recovery
            .as_ref()
            .unwrap()
            .destination_stages()
            .unwrap()
            .is_empty());
        remotes.disconnect("alias-source").await;
        remotes.disconnect("alias-destination").await;
        fs::remove_dir_all(base).unwrap();
        fs::remove_dir_all(journal_dir).unwrap();
    });
}
