// Queued deletion of selected remote entries. Each item is first renamed into
// a private, journalled staging folder, so an interruption can be recovered.
use super::checks::{check_entry, checked_parent, child, mkdir, rename};
use super::delete_stage::recover_delete_stage;
use super::SelectedEntry;
use crate::services::remotes::{
    browse, delete_recovery, manager, recovery,
    transfer::tree::{remote_remove as remove, remote_remove_after},
    Remotes,
};
use serde::Serialize;
use std::sync::Arc;
use tauri::{Emitter, Manager, Webview};

const MAX_DELETE_ENTRIES: usize = 10_000;
pub(super) const MAX_DELETE_DEPTH: usize = 64;

#[derive(Clone)]
pub(crate) struct RemoteDelete {
    pub remotes: Remotes,
    pub profile: String,
    pub session: u32,
    pub parent: String,
    pub entries: Vec<SelectedEntry>,
    pub journal: recovery::RecoveryJournal,
    pub source_changed: Arc<dyn Fn(String) + Send + Sync>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteDirectoryChange {
    profile_id: String,
    session_id: u32,
    path: String,
}

// The transfer manager owns admission, cancellation and shutdown for the entire selection.
#[tauri::command]
pub(crate) async fn remote_delete_entries(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    entries: Vec<SelectedEntry>,
    transfer_id: Option<String>,
) -> Result<crate::domain::filesystem::DeleteReport, String> {
    if entries.is_empty() || entries.len() > 100_000 {
        return Err("Select between 1 and 100000 items.".into());
    }
    browse::check_path(&parent, false).map_err(|e| e.message().to_owned())?;
    for entry in &entries {
        child(&parent, &entry.name)?;
    }
    let remotes = manager(&webview)?;
    remotes.current(&profile_id, Some(session_id))?;
    let journal = recovery::RecoveryJournal::for_webview(&webview)?;
    let queue = webview
        .state::<crate::services::transfer_manager::TransferManagerHandle>()
        .inner()
        .clone();
    let window = webview.window();
    let app = webview.app_handle().clone();
    let notify_profile = profile_id.clone();
    let source_changed = Arc::new(move |path| {
        let _ = app.emit_to(
            "main",
            "remote-directory-changed",
            RemoteDirectoryChange {
                profile_id: notify_profile.clone(),
                session_id,
                path,
            },
        );
    });
    let job = RemoteDelete {
        remotes,
        profile: profile_id,
        session: session_id,
        parent,
        entries,
        journal,
        source_changed,
    };
    tauri::async_runtime::spawn_blocking(move || queue.remote_delete(window, job, transfer_id))
        .await
        .map_err(|_| "Could not run the remote deletion.".to_string())?
}

// Stage the selected item in a private folder before walking it. Never follow
// symlinks; an interrupted or rejected walk retains the remaining staged data.
pub(crate) async fn delete_managed(
    remotes: &Remotes,
    profile: &str,
    id: u32,
    parent: &str,
    entry: &SelectedEntry,
    journal: &recovery::RecoveryJournal,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    checkpoint()?;
    let original = child(parent, &entry.name)?;
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "Could not prepare deletion.")?;
    let stage_id = random
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let _active = recovery::ActiveMove::start(&stage_id)?;
    let stage_name = format!(".stratum-delete-{stage_id}");
    let stage = child(parent, &stage_name)?;
    let staged = child(&stage, "item")?;
    let session = remotes.current(profile, Some(id))?;
    let mut record = delete_recovery::DeleteStage {
        id: stage_id,
        host: session.host.clone(),
        original: original.clone(),
        stage: stage.clone(),
        selected: entry.clone(),
        deleting: false,
        restored_partial: false,
    };
    journal.insert_delete(&record)?;
    let result = async {
        checkpoint().map_err(|error| (error, false))?;
        {
            let mut wire = session.wire.lock().await;
            session
                .complete(
                    async {
                        checked_parent(&mut wire, parent).await?;
                        check_entry(&mut wire, &original, entry).await?;
                        mkdir(&mut wire, &stage, true).await?;
                        Ok(())
                    },
                    60,
                )
                .await
                .map_err(|error| (error, false))?;
        }
        let moved = {
            let mut wire = session.wire.lock().await;
            session
                .complete(
                    async {
                        checked_parent(&mut wire, parent).await?;
                        check_entry(&mut wire, &original, entry).await?;
                        rename(&mut wire, &original, &staged).await
                    },
                    60,
                )
                .await
        };
        moved.map_err(|error| (error, false))?;
        checkpoint().map_err(|error| (error, false))?;
        let result = async {
            let mut mark_started = || {
                if !record.deleting {
                    journal.mark_delete_started(&record.id)?;
                    record.deleting = true;
                }
                Ok(())
            };
            if !entry.is_dir || entry.is_symlink {
                checkpoint()?;
                return remote_remove_after(&session, &staged, false, mark_started).await;
            }
            let mut pending = vec![(staged.clone(), 0usize)];
            let mut files = Vec::new();
            let mut directories = Vec::new();
            while let Some((path, depth)) = pending.pop() {
                checkpoint()?;
                if depth > MAX_DELETE_DEPTH {
                    return Err("Folder nesting exceeds the delete limit.".into());
                }
                let attrs = remotes.stat(profile, id, &path).await?;
                if attrs.kind() != 0o040000 {
                    return Err("A folder changed during deletion.".into());
                }
                let listing = remotes.list(profile, &path, Some(id)).await?;
                if listing.path != path || listing.omitted_entries != 0 {
                    return Err(
                        "A folder changed or contains names that cannot be displayed.".into(),
                    );
                }
                directories.push(path);
                for item in listing.entries {
                    if files.len() + pending.len() + directories.len() >= MAX_DELETE_ENTRIES {
                        return Err("The folder contains too many items to delete at once.".into());
                    }
                    if item.is_dir && !item.is_symlink {
                        pending.push((item.path, depth + 1));
                    } else {
                        files.push(item.path);
                    }
                }
            }
            let entries = files
                .into_iter()
                .map(|p| (p, false))
                .chain(directories.into_iter().rev().map(|p| (p, true)));
            for (path, directory) in entries {
                checkpoint()?;
                remote_remove_after(&session, &path, directory, &mut mark_started).await?;
            }
            Ok(())
        }
        .await;
        if let Err(error) = result {
            return Err((error, record.deleting));
        }
        remove(&session, &stage, true).await.map_err(|error| {
            (
                format!("Deleted the item, but could not remove {stage}: {error}"),
                true,
            )
        })?;
        Ok::<(), (String, bool)>(())
    }
    .await;
    match result {
        Ok(()) => journal.remove_delete(&record.id),
        Err((error, deleting)) => {
            match recover_delete_stage(remotes, profile, id, &record).await {
                Ok(restored) => {
                    if deleting { journal.mark_delete_restored_partial(&record.id)?; }
                    else { journal.remove_delete(&record.id)?; }
                    if error == crate::domain::filesystem::transfer::TRANSFER_CANCELLED_MESSAGE && !deleting {
                        return Err(error);
                    }
                    Err(format!("{error} {}", if restored && deleting {
                        "Remaining contents were restored, but some may already have been deleted."
                    } else if restored { "The item was restored." } else { "Check the original location." }))
                }
                Err(recovery) => Err(format!("{error} Recovery is needed for {original}; check {staged} or reconnect: {recovery}")),
            }
        }
    }
}

#[cfg(test)]
pub(super) async fn delete(
    remotes: &Remotes,
    profile: &str,
    id: u32,
    parent: &str,
    entry: &SelectedEntry,
) -> Result<(), String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let path = std::env::temp_dir().join(format!(
        "stratum-delete-test-{:032x}.sqlite",
        u128::from_le_bytes(random)
    ));
    let journal = recovery::RecoveryJournal::for_test(path.clone());
    let result = delete_managed(
        remotes,
        profile,
        id,
        parent,
        entry,
        &journal,
        &mut || Ok(()),
    )
    .await;
    let _ = std::fs::remove_file(path);
    result
}
