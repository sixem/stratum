// Live checks for staged deletion, its recovery and queue shutdown. They run
// against a disposable SFTP fixture and are ignored by default.
use super::checks::{child, mkdir, rename};
use super::create::create;
use super::delete::delete_managed;
use super::*;
use crate::services::operation_events::{Location, OperationEvents};
use crate::services::remotes::{
    browse, transfer::tree::remote_remove as remove, ProfileSession, Remotes,
};
use std::sync::Arc;

#[test]
#[ignore = "set STRATUM_SFTP_TEST_HOST and STRATUM_SFTP_OPERATIONS_DIR to a disposable fixture"]
fn managed_delete_recovers_interrupted_stages_and_blocks_shutdown() {
    use crate::services::transfer_manager::{TransferManagerHandle, TransferShutdownMode};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    };
    use std::time::Duration;

    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let base = std::env::var("STRATUM_SFTP_OPERATIONS_DIR").unwrap();
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).unwrap();
        let fixture_name = format!("stratum-delete-test-{:032x}", u128::from_le_bytes(random));
        let events = OperationEvents::default();
        let remotes = Remotes::default();
        let session = remotes
            .connect("delete-fixture", &host, &base, Arc::new(|_| {}))
            .await
            .unwrap();
        let id = session.session_id;
        create(
            &events,
            ProfileSession::new(&remotes, "delete-fixture", id),
            &base,
            &fixture_name,
            true,
        )
        .await
        .unwrap();
        let parent = child(&base, &fixture_name).unwrap();
        let journal_path = std::env::temp_dir().join(format!("{fixture_name}.sqlite"));
        let journal = super::super::recovery::RecoveryJournal::for_test(journal_path.clone());
        let select = |item: &browse::Entry| SelectedEntry {
            name: item.name.clone(),
            is_dir: item.is_dir,
            is_symlink: item.is_symlink,
            size: item.size,
            modified: item.modified,
        };

        // Recreate crash windows before and after a child was removed.
        for (name, deleting, stage_id) in [
            ("untouched", false, "11111111111111111111111111111111"),
            ("partial", true, "22222222222222222222222222222222"),
        ] {
            create(
                &events,
                ProfileSession::new(&remotes, "delete-fixture", id),
                &parent,
                name,
                true,
            )
            .await
            .unwrap();
            let original = child(&parent, name).unwrap();
            for file in ["first", "second"] {
                create(
                    &events,
                    ProfileSession::new(&remotes, "delete-fixture", id),
                    &original,
                    file,
                    false,
                )
                .await
                .unwrap();
            }
            let listing = remotes
                .list("delete-fixture", &parent, Some(id))
                .await
                .unwrap();
            let selected = select(
                listing
                    .entries
                    .iter()
                    .find(|item| item.name == name)
                    .unwrap(),
            );
            let stage = child(&parent, &format!(".stratum-delete-{stage_id}")).unwrap();
            let record = super::super::delete_recovery::DeleteStage {
                id: stage_id.into(),
                host: host.clone(),
                original: original.clone(),
                stage: stage.clone(),
                selected,
                deleting: false,
                restored_partial: false,
            };
            journal.insert_delete(&record).unwrap();
            let current = remotes.current("delete-fixture", Some(id)).unwrap();
            {
                let mut wire = current.wire.lock().await;
                mkdir(&mut wire, &stage, true)
                    .await
                    .map_err(|e| e.message().to_owned())
                    .unwrap();
                rename(&mut wire, &original, &child(&stage, "item").unwrap())
                    .await
                    .map_err(|e| e.message().to_owned())
                    .unwrap();
            }
            if deleting {
                journal.mark_delete_started(stage_id).unwrap();
                remove(&current, &format!("{stage}/item/first"), false)
                    .await
                    .unwrap();
            }
            let mut report = super::super::recovery::RecoveredTransfers::default();
            super::super::delete_recovery::recover_interrupted_deletes(
                &remotes,
                &journal,
                &host,
                "delete-fixture",
                id,
                &mut report,
            )
            .await
            .unwrap();
            assert_eq!(report.restored, vec![original.clone()]);
            assert_eq!(!report.warnings.is_empty(), deleting);
            assert_eq!(report.delete_notice_ids.len(), usize::from(deleting));
            journal
                .acknowledge_delete_notices(&host, &report.delete_notice_ids)
                .unwrap();
            let remaining = remotes
                .list("delete-fixture", &original, Some(id))
                .await
                .unwrap();
            assert_eq!(remaining.entries.len(), if deleting { 1 } else { 2 });
        }

        // Cancellation during a recursive delete restores surviving children
        // and tells the caller that the result can be incomplete.
        create(
            &events,
            ProfileSession::new(&remotes, "delete-fixture", id),
            &parent,
            "cancelled",
            true,
        )
        .await
        .unwrap();
        let cancelled = child(&parent, "cancelled").unwrap();
        for file in ["first", "second"] {
            create(
                &events,
                ProfileSession::new(&remotes, "delete-fixture", id),
                &cancelled,
                file,
                false,
            )
            .await
            .unwrap();
        }
        let listing = remotes
            .list("delete-fixture", &parent, Some(id))
            .await
            .unwrap();
        let entry = select(
            listing
                .entries
                .iter()
                .find(|item| item.name == "cancelled")
                .unwrap(),
        );
        let mut checkpoints = 0;
        let error = delete_managed(
            &remotes,
            "delete-fixture",
            id,
            &parent,
            &entry,
            &journal,
            &mut || {
                checkpoints += 1;
                // The last cancellable check before the first unlink still has an
                // intact source. By the next check, one child has been removed.
                if matches!(checkpoints, 5 | 6) {
                    let state: String = journal
                        .open()
                        .unwrap()
                        .query_row(
                            "SELECT state FROM remote_deletes WHERE original=?1",
                            [&cancelled],
                            |row| row.get(0),
                        )
                        .unwrap();
                    assert_eq!(
                        state,
                        if checkpoints == 5 {
                            "staged"
                        } else {
                            "deleting"
                        }
                    );
                }
                if checkpoints == 6 {
                    Err("Transfer cancelled".into())
                } else {
                    Ok(())
                }
            },
        )
        .await
        .unwrap_err();
        assert!(error.starts_with("Transfer cancelled"));
        assert!(error.contains("some may already have been deleted"));
        assert_eq!(
            remotes
                .list("delete-fixture", &cancelled, Some(id))
                .await
                .unwrap()
                .entries
                .len(),
            1
        );
        let mut report = super::super::recovery::RecoveredTransfers::default();
        super::super::delete_recovery::recover_interrupted_deletes(
            &remotes,
            &journal,
            &host,
            "delete-fixture",
            id,
            &mut report,
        )
        .await
        .unwrap();
        assert!(report.restored.is_empty());
        assert_eq!(report.warnings.len(), 1);
        assert_eq!(report.delete_notice_ids.len(), 1);
        journal
            .acknowledge_delete_notices("other-host", &report.delete_notice_ids)
            .unwrap();
        report.warnings.clear();
        report.delete_notice_ids.clear();
        super::super::delete_recovery::recover_interrupted_deletes(
            &remotes,
            &journal,
            &host,
            "delete-fixture",
            id,
            &mut report,
        )
        .await
        .unwrap();
        assert_eq!(report.warnings.len(), 1);
        journal
            .acknowledge_delete_notices(&host, &report.delete_notice_ids)
            .unwrap();

        // An occupied original name is never overwritten during recovery.
        create(
            &events,
            ProfileSession::new(&remotes, "delete-fixture", id),
            &parent,
            "occupied",
            false,
        )
        .await
        .unwrap();
        let original = child(&parent, "occupied").unwrap();
        let listing = remotes
            .list("delete-fixture", &parent, Some(id))
            .await
            .unwrap();
        let selected = select(
            listing
                .entries
                .iter()
                .find(|item| item.name == "occupied")
                .unwrap(),
        );
        let stage_id = "33333333333333333333333333333333";
        let stage = child(&parent, &format!(".stratum-delete-{stage_id}")).unwrap();
        let record = super::super::delete_recovery::DeleteStage {
            id: stage_id.into(),
            host: host.clone(),
            original: original.clone(),
            stage: stage.clone(),
            selected,
            deleting: false,
            restored_partial: false,
        };
        journal.insert_delete(&record).unwrap();
        let current = remotes.current("delete-fixture", Some(id)).unwrap();
        {
            let mut wire = current.wire.lock().await;
            mkdir(&mut wire, &stage, true)
                .await
                .map_err(|e| e.message().to_owned())
                .unwrap();
            rename(&mut wire, &original, &child(&stage, "item").unwrap())
                .await
                .map_err(|e| e.message().to_owned())
                .unwrap();
        }
        create(
            &events,
            ProfileSession::new(&remotes, "delete-fixture", id),
            &parent,
            "occupied",
            false,
        )
        .await
        .unwrap();
        let mut report = super::super::recovery::RecoveredTransfers::default();
        super::super::delete_recovery::recover_interrupted_deletes(
            &remotes,
            &journal,
            &host,
            "delete-fixture",
            id,
            &mut report,
        )
        .await
        .unwrap();
        assert!(report.restored.is_empty());
        assert_eq!(report.warnings.len(), 1);
        assert!(remotes
            .exists("delete-fixture", id, &child(&stage, "item").unwrap())
            .await
            .unwrap());
        remove(&current, &original, false).await.unwrap();
        report.warnings.clear();
        super::super::delete_recovery::recover_interrupted_deletes(
            &remotes,
            &journal,
            &host,
            "delete-fixture",
            id,
            &mut report,
        )
        .await
        .unwrap();
        assert_eq!(report.restored, vec![original]);
        assert!(report.warnings.is_empty());

        // Pause the worker after one deletion, then cancel it through the
        // same shutdown gate used by window close and updater handoff.
        for name in ["queue-first", "queue-second"] {
            create(
                &events,
                ProfileSession::new(&remotes, "delete-fixture", id),
                &parent,
                name,
                false,
            )
            .await
            .unwrap();
        }
        let listing = remotes
            .list("delete-fixture", &parent, Some(id))
            .await
            .unwrap();
        let entries = ["queue-first", "queue-second"]
            .iter()
            .map(|name| {
                select(
                    listing
                        .entries
                        .iter()
                        .find(|item| item.name == *name)
                        .unwrap(),
                )
            })
            .collect();
        let (reached_tx, reached_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let resume_rx = Mutex::new(resume_rx);
        let first = AtomicBool::new(true);
        let job = RemoteDelete {
            remotes: remotes.clone(),
            profile: "delete-fixture".into(),
            session: id,
            parent: parent.clone(),
            entries,
            journal: journal.clone(),
            source_changed: Arc::new(move |_| {
                if first.swap(false, Ordering::SeqCst) {
                    reached_tx.send(()).unwrap();
                    resume_rx
                        .lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(10))
                        .unwrap();
                }
            }),
        };
        use crate::services::operation_events::{testing::Observed, DeleteMethod, ItemChange};
        let mut observed = Observed::subscribe(&events);
        let manager = TransferManagerHandle::with_events(events.clone());
        let completion = manager.remote_delete_fixture(job);
        reached_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        observed.item(
            Some("fixture-delete"),
            EntryKind::File,
            ItemChange::Deleted {
                source: Location::sftp("delete-fixture", format!("{parent}/queue-first")),
                method: DeleteMethod::Permanent,
            },
        );
        assert!(manager
            .begin_shutdown(TransferShutdownMode::IdleOnly)
            .unwrap()
            .is_none());
        let ticket = manager
            .begin_shutdown(TransferShutdownMode::Cancel)
            .unwrap()
            .unwrap();
        resume_tx.send(()).unwrap();
        assert!(manager.wait_for_shutdown(ticket).unwrap());
        let report = completion
            .recv_timeout(Duration::from_secs(10))
            .unwrap()
            .unwrap();
        assert!(report.cancelled);
        assert_eq!(report.deleted, 1);
        observed.empty();
        assert!(remotes
            .exists(
                "delete-fixture",
                id,
                &child(&parent, "queue-second").unwrap()
            )
            .await
            .unwrap());
        assert!(manager.reopen_queue(ticket).unwrap());

        let listing = remotes
            .list("delete-fixture", &base, Some(id))
            .await
            .unwrap();
        let fixture = select(
            listing
                .entries
                .iter()
                .find(|item| item.name == fixture_name)
                .unwrap(),
        );
        delete_managed(
            &remotes,
            "delete-fixture",
            id,
            &base,
            &fixture,
            &journal,
            &mut || Ok(()),
        )
        .await
        .unwrap();
        remotes.disconnect("delete-fixture").await;
        std::fs::remove_file(journal_path).unwrap();
    });
}
