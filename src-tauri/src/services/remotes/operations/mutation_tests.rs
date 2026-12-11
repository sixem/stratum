// Live checks that create, rename, move and delete never replace or follow links.
use super::create::create;
use super::delete::delete;
use super::relocate::{move_entry, rename_entry};
use super::*;
use crate::services::operation_events::OperationEvents;
use crate::services::remotes::{browse, ProfileSession, Remotes};
use std::sync::Arc;

#[test]
#[ignore = "set STRATUM_SFTP_TEST_HOST and STRATUM_SFTP_OPERATIONS_DIR to a disposable fixture"]
fn live_mutations_do_not_replace_or_follow_links() {
    tauri::async_runtime::block_on(async {
        let host = std::env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let parent = std::env::var("STRATUM_SFTP_OPERATIONS_DIR").unwrap();
        let events = OperationEvents::default();
        let remotes = Remotes::default();
        let connection = remotes
            .connect("operations", &host, &parent, Arc::new(|_| {}))
            .await
            .unwrap();
        let id = connection.session_id;
        let selected = |item: &browse::Entry| SelectedEntry {
            name: item.name.clone(),
            is_dir: item.is_dir,
            is_symlink: item.is_symlink,
            size: item.size,
            modified: item.modified,
        };
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            " file .txt",
            false,
        )
        .await
        .unwrap();
        assert!(create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            " file .txt",
            false
        )
        .await
        .is_err());
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            "other.txt",
            false,
        )
        .await
        .unwrap();
        let listing = remotes.list("operations", &parent, Some(id)).await.unwrap();
        let file = selected(
            listing
                .entries
                .iter()
                .find(|entry| entry.name == " file .txt")
                .unwrap(),
        );
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            "destination",
            true,
        )
        .await
        .unwrap();
        let destination = format!("{parent}/destination");
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &destination,
            " file .txt",
            false,
        )
        .await
        .unwrap();
        assert!(move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &destination,
            &file
        )
        .await
        .is_err());
        assert!(remotes
            .exists("operations", id, &format!("{parent}/ file .txt"))
            .await
            .unwrap());
        let occupied = remotes
            .list("operations", &destination, Some(id))
            .await
            .unwrap();
        let existing = selected(
            occupied
                .entries
                .iter()
                .find(|item| item.name == " file .txt")
                .unwrap(),
        );
        delete(&remotes, "operations", id, &destination, &existing)
            .await
            .unwrap();
        move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &destination,
            &file,
        )
        .await
        .unwrap();
        let moved = remotes
            .list("operations", &destination, Some(id))
            .await
            .unwrap();
        let moved = selected(
            moved
                .entries
                .iter()
                .find(|item| item.name == " file .txt")
                .unwrap(),
        );
        move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &destination,
            &parent,
            &moved,
        )
        .await
        .unwrap();
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            "move-folder",
            true,
        )
        .await
        .unwrap();
        let folder_path = format!("{parent}/move-folder");
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &folder_path,
            "child.txt",
            false,
        )
        .await
        .unwrap();
        let listing = remotes.list("operations", &parent, Some(id)).await.unwrap();
        let folder = selected(
            listing
                .entries
                .iter()
                .find(|item| item.name == "move-folder")
                .unwrap(),
        );
        assert!(move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &folder_path,
            &folder
        )
        .await
        .is_err());
        move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &destination,
            &folder,
        )
        .await
        .unwrap();
        assert!(remotes
            .exists(
                "operations",
                id,
                &format!("{destination}/move-folder/child.txt")
            )
            .await
            .unwrap());
        let mut stale = file.clone();
        stale.size = Some(file.size.unwrap_or(0) + 1);
        assert!(delete(&remotes, "operations", id, &parent, &stale)
            .await
            .is_err());
        assert!(remotes
            .exists("operations", id, &format!("{parent}/ file .txt"))
            .await
            .unwrap());
        assert!(rename_entry(
            &events,
            None,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &file,
            "other.txt"
        )
        .await
        .is_err());
        rename_entry(
            &events,
            None,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            &file,
            "renamed.txt",
        )
        .await
        .unwrap();
        let listing = remotes.list("operations", &parent, Some(id)).await.unwrap();
        let file = selected(
            listing
                .entries
                .iter()
                .find(|entry| entry.name == "renamed.txt")
                .unwrap(),
        );
        delete(&remotes, "operations", id, &parent, &file)
            .await
            .unwrap();
        create(
            &events,
            ProfileSession::new(&remotes, "operations", id),
            &parent,
            "empty",
            true,
        )
        .await
        .unwrap();
        let listing = remotes.list("operations", &parent, Some(id)).await.unwrap();
        for name in ["empty", "tree"] {
            let item = selected(
                listing
                    .entries
                    .iter()
                    .find(|entry| entry.name == name)
                    .unwrap(),
            );
            delete(&remotes, "operations", id, &parent, &item)
                .await
                .unwrap();
        }
        let unsafe_entry = selected(
            listing
                .entries
                .iter()
                .find(|entry| entry.name == "unsafe")
                .unwrap(),
        );
        assert!(delete(&remotes, "operations", id, &parent, &unsafe_entry)
            .await
            .is_err());
        assert!(remotes
            .exists("operations", id, &format!("{parent}/unsafe"))
            .await
            .unwrap());
        let unsafe_path = format!("{parent}/unsafe");
        let listing = remotes
            .list("operations", &unsafe_path, Some(id))
            .await
            .unwrap();
        let link = selected(
            listing
                .entries
                .iter()
                .find(|item| item.name == "link")
                .unwrap(),
        );
        assert!(link.is_symlink);
        let moved = move_entry(
            ProfileSession::new(&remotes, "operations", id),
            &unsafe_path,
            &destination,
            &link,
        )
        .await
        .unwrap();
        assert_eq!(moved, format!("{destination}/link"));
        assert_eq!(
            remotes.stat("operations", id, &moved).await.unwrap().kind(),
            0o120000
        );
        assert!(!remotes
            .exists("operations", id, &format!("{unsafe_path}/link"))
            .await
            .unwrap());
        assert!(remotes
            .exists("operations", id, &format!("{parent}/outside/sentinel.txt"))
            .await
            .unwrap());
        let final_listing = remotes.list("operations", &parent, Some(id)).await.unwrap();
        assert!(!final_listing
            .entries
            .iter()
            .any(|item| item.name.starts_with(".stratum-delete-") || item.name == "tree"));
        remotes.disconnect("operations").await;
    });
}
