// Edit through an already-open source handle while the live SFTP move is copying.
use super::*;
use crate::services::remotes::{recovery::test_journal, transfer::ItemCompletion, Remotes};
use std::{fs, io::Write, path::PathBuf, sync::Arc};

#[test]
#[ignore = "requires the disposable SFTP transfer fixture and its local mirror"]
fn move_keeps_same_timestamp_edits_and_can_cancel_before_unlink() {
    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_EDITS").unwrap());
        let folder = std::env::var("STRATUM_SFTP_TEST_EDITS").unwrap();
        let remotes = Remotes::default();
        let source = remotes
            .connect("writer", &host, &folder, Arc::new(|_| {}))
            .await
            .unwrap();
        let dest = remotes
            .connect("receiver", &host, &folder, Arc::new(|_| {}))
            .await
            .unwrap();
        for mode in ["download", "remote-tree", "cancel"] {
            let tree = mode == "remote-tree";
            let root = local.join(mode);
            let remote_root = format!("{folder}/{mode}");
            let input = root.join("input");
            let output = root.join("out");
            let original = if tree {
                input.join("edited")
            } else {
                input.clone()
            };
            let mut editor = None;
            let modified = fs::metadata(&original).unwrap().modified().unwrap();
            let path = format!("{remote_root}/input");
            let journal = test_journal(&root.join("recovery.sqlite"));
            let direction = if tree {
                Direction::Remote {
                    remote_path: path.clone(),
                    dest_profile: "receiver".into(),
                    dest_session: dest.session_id,
                    remote_folder: format!("{remote_root}/out"),
                }
            } else {
                Direction::Download {
                    remote_path: path.clone(),
                    local_folder: output.clone(),
                }
            };
            let job = Transfer {
                remotes: remotes.clone(),
                profile: "writer".into(),
                session: source.session_id,
                direction,
                replace: false,
                moving: true,
                recovery: Some(journal.clone()),
                expected: None,
                source_changed: None,
            };
            let published = output.join("input");
            let result = move_entry(
                &job,
                &path,
                &mut || {
                    if mode == "cancel" && published.exists() {
                        assert_eq!(journal.list().unwrap()[0].state, "destination_published");
                        Err("Transfer cancelled".into())
                    } else {
                        Ok(())
                    }
                },
                &mut |bytes, _| {
                    if mode != "cancel" && bytes == 0 && editor.is_none() {
                        let stage = journal.list().unwrap().pop().unwrap().stage;
                        let path = local.join(stage.strip_prefix(&format!("{folder}/")).unwrap());
                        let path = if tree { path.join("edited") } else { path };
                        editor = Some(fs::File::options().write(true).open(path).unwrap());
                    }
                    let last = if tree { 10 } else { 6 };
                    if mode != "cancel" && bytes == last {
                        if let Some(mut writer) = editor.take() {
                            writer.write_all(b"edited").unwrap();
                            writer.flush().unwrap();
                            // Keep the same server-visible SFTPv3 modification second deterministically.
                            writer.set_modified(modified).unwrap();
                        }
                    }
                },
            )
            .await
            .unwrap_or_else(|error| panic!("{mode} move: {error}"));
            drop(editor);
            if mode == "cancel" {
                assert_eq!(result.completion, ItemCompletion::Cancelled);
                assert_eq!(fs::read(&original).unwrap(), b"before");
            } else {
                assert_eq!(result.completion, ItemCompletion::Incomplete);
                assert!(
                    result.warning.as_deref().unwrap().contains("contents of"),
                    "{:?}",
                    result.warning
                );
                assert_eq!(fs::read(&original).unwrap(), b"edited");
            }
            let copied = if tree {
                published.join("edited")
            } else {
                published
            };
            assert_eq!(fs::read(copied).unwrap(), b"before");
            if tree {
                assert_eq!(fs::read(input.join("unchanged-sibling")).unwrap(), b"keep");
            }
            assert!(result
                .warning
                .as_deref()
                .unwrap()
                .contains("The original is at"));
            assert!(
                journal.list().unwrap().is_empty(),
                "an intact restoration needs no partial-deletion notice"
            );
            fs::remove_dir_all(root).unwrap();
        }
        remotes.disconnect("writer").await;
        remotes.disconnect("receiver").await;
    });
}

#[test]
#[ignore = "requires the disposable SFTP transfer fixture and its local mirror"]
fn first_source_removal_requires_a_durable_marker_and_partial_restores_survive_reopen() {
    use crate::services::remotes::recovery::{recover_active, RecoveredMove};
    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let folder = std::env::var("STRATUM_SFTP_TEST_FOLDER").unwrap();
        let local = PathBuf::from(std::env::var_os("STRATUM_SFTP_TEST_LOCAL_FOLDER").unwrap());
        let remotes = Remotes::default();
        let connection = remotes
            .connect("boundary", &host, &folder, Arc::new(|_| {}))
            .await
            .unwrap();
        let session_id = connection.session_id;
        let session = remotes.current("boundary", Some(session_id)).unwrap();
        for empty in [false, true] {
            let mut random = [0; 16];
            getrandom::fill(&mut random).unwrap();
            let id = format!("{:032x}", u128::from_le_bytes(random));
            let name = format!("boundary-{id}");
            let original = format!("{folder}/{name}");
            let (_, stage) = stage_path(&original, &id).unwrap();
            let local_stage = local.join(stage.strip_prefix(&format!("{folder}/")).unwrap());
            fs::create_dir_all(&local_stage).unwrap();
            let child = local_stage.join("copied");
            if !empty {
                fs::write(&child, b"data").unwrap();
            }
            let db_folder = local.join(format!("journal-{id}"));
            let db_path = db_folder.join("recovery.sqlite");
            let journal = test_journal(&db_path);
            journal
                .insert(&RecoveryEntry {
                    id: id.clone(),
                    profile: "boundary".into(),
                    host: host.clone(),
                    original: original.clone(),
                    stage: stage.clone(),
                    destination: "/destination".into(),
                    state: "destination_published".into(),
                })
                .unwrap();
            let mut copied = CopiedSource::capture(
                ProfileSession::new(&remotes, "boundary", session_id),
                &stage,
                &mut || Ok(()),
            )
            .await
            .unwrap();
            if !empty {
                let mut digest = copied.file(&format!("{stage}/copied")).unwrap();
                digest.update(b"data");
                digest.finish();
            }
            let error = copied
                .remove(
                    ProfileSession::new(&remotes, "boundary", session_id),
                    &stage,
                    &session,
                    &mut || Ok(()),
                    || {
                        if empty {
                            // A stale or missing approval must also prevent the first RMDIR.
                            return journal.advance(&id, "staged", "deleting");
                        }
                        journal.advance(&id, "destination_published", "deleting")?;
                        assert_eq!(test_journal(&db_path).list().unwrap()[0].state, "deleting");
                        assert_eq!(fs::read(&child).unwrap(), b"data");
                        // The server refuses the final RMDIR after another writer adds a child.
                        fs::write(local_stage.join("new"), b"survives").unwrap();
                        Ok(())
                    },
                )
                .await
                .unwrap_err();
            let reopened = test_journal(&db_path);
            let outcome = recover_active(&remotes, &reopened, &id, "boundary", session_id)
                .await
                .unwrap();
            if empty {
                assert!(error.contains("record is missing or changed"), "{error}");
                assert_eq!(outcome, RecoveredMove::AtOriginal);
                assert!(local.join(&name).is_dir());
                assert!(reopened.list().unwrap().is_empty());
            } else {
                assert_eq!(outcome, RecoveredMove::RestoredPartial);
                assert_eq!(reopened.list().unwrap()[0].state, "restored_partial");
                assert!(!local.join(&name).join("copied").exists());
                assert_eq!(
                    fs::read(local.join(&name).join("new")).unwrap(),
                    b"survives"
                );
            }
            fs::remove_dir_all(local.join(name)).unwrap();
            fs::remove_dir_all(db_folder).unwrap();
        }
        remotes.disconnect("boundary").await;
    });
}
