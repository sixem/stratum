// Queued deletion of selected remote entries. Each item is first renamed into
// a private, journalled staging folder, so an interruption can be recovered.
use super::checks::{check_entry, checked_parent, child, mkdir, rename};
use super::delete_stage::recover_delete_stage;
use super::SelectedEntry;
use crate::services::remotes::{
    browse, delete_recovery, recovery,
    transfer::tree::{remote_remove as remove, remote_remove_after},
    ProfileSession, Remotes, Session,
};
use std::sync::Arc;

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

impl RemoteDelete {
    // Checks the selection before it is queued; nothing is touched yet.
    pub(crate) fn new(
        source: ProfileSession<'_>,
        parent: String,
        entries: Vec<SelectedEntry>,
        journal: recovery::RecoveryJournal,
        source_changed: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<Self, String> {
        if entries.is_empty() || entries.len() > 100_000 {
            return Err("Select between 1 and 100000 items.".into());
        }
        browse::check_path(&parent, false).map_err(|e| e.message().to_owned())?;
        for entry in &entries {
            child(&parent, &entry.name)?;
        }
        source.current()?;
        Ok(Self {
            remotes: source.remotes.clone(),
            profile: source.profile.to_owned(),
            session: source.session,
            parent,
            entries,
            journal,
            source_changed,
        })
    }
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
    let stage_id = new_stage_id()?;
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
    let paths = StagePaths {
        parent,
        original: &original,
        stage: &stage,
        staged: &staged,
    };
    let source = ProfileSession::new(remotes, profile, id);
    // The flag says whether deletion had started when the error happened.
    let result = async {
        stage_entry(&session, &paths, entry, checkpoint)
            .await
            .map_err(|error| (error, false))?;
        if let Err(error) = delete_staged(
            source,
            &session,
            &staged,
            entry,
            journal,
            &mut record,
            checkpoint,
        )
        .await
        {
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
            recover_after_failure(source, journal, &record, &paths, error, deleting).await
        }
    }
}

// The selected item, its parent, and where it is staged while it is deleted.
struct StagePaths<'a> {
    parent: &'a str,
    original: &'a str,
    stage: &'a str,
    staged: &'a str,
}

fn new_stage_id() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "Could not prepare deletion.")?;
    Ok(random
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>())
}

// Creates the private stage folder, then renames the item into it. Both steps
// first confirm the parent and the item are still the ones the person selected.
async fn stage_entry(
    session: &Arc<Session>,
    paths: &StagePaths<'_>,
    entry: &SelectedEntry,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    checkpoint()?;
    {
        let mut wire = session.wire.lock().await;
        session
            .complete(
                async {
                    checked_parent(&mut wire, paths.parent).await?;
                    check_entry(&mut wire, paths.original, entry).await?;
                    mkdir(&mut wire, paths.stage, true).await?;
                    Ok(())
                },
                60,
            )
            .await?;
    }
    {
        let mut wire = session.wire.lock().await;
        session
            .complete(
                async {
                    checked_parent(&mut wire, paths.parent).await?;
                    check_entry(&mut wire, paths.original, entry).await?;
                    rename(&mut wire, paths.original, paths.staged).await
                },
                60,
            )
            .await?;
    }
    checkpoint()
}

// Deletes the staged item: files first, then folders from the deepest up.
// The record is marked as deleting before the first removal.
async fn delete_staged(
    source: ProfileSession<'_>,
    session: &Arc<Session>,
    staged: &str,
    entry: &SelectedEntry,
    journal: &recovery::RecoveryJournal,
    record: &mut delete_recovery::DeleteStage,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    let mut mark_started = || {
        if !record.deleting {
            journal.mark_delete_started(&record.id)?;
            record.deleting = true;
        }
        Ok(())
    };
    if !entry.is_dir || entry.is_symlink {
        checkpoint()?;
        return remote_remove_after(session, staged, false, mark_started).await;
    }
    let (files, directories) = staged_tree(source, staged, checkpoint).await?;
    let entries = files
        .into_iter()
        .map(|p| (p, false))
        .chain(directories.into_iter().rev().map(|p| (p, true)));
    for (path, directory) in entries {
        checkpoint()?;
        remote_remove_after(session, &path, directory, &mut mark_started).await?;
    }
    Ok(())
}

// Lists every file and folder under the staged folder, without following
// links. Folders come back parents first.
async fn staged_tree(
    source: ProfileSession<'_>,
    staged: &str,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(Vec<String>, Vec<String>), String> {
    let ProfileSession {
        remotes,
        profile,
        session: id,
    } = source;
    let mut pending = vec![(staged.to_owned(), 0usize)];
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
            return Err("A folder changed or contains names that cannot be displayed.".into());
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
    Ok((files, directories))
}

// Puts what is left of the item back where it was and explains the outcome.
async fn recover_after_failure(
    source: ProfileSession<'_>,
    journal: &recovery::RecoveryJournal,
    record: &delete_recovery::DeleteStage,
    paths: &StagePaths<'_>,
    error: String,
    deleting: bool,
) -> Result<(), String> {
    let restored =
        match recover_delete_stage(source.remotes, source.profile, source.session, record).await {
            Ok(restored) => restored,
            Err(recovery) => {
                return Err(format!(
                    "{error} Recovery is needed for {}; check {} or reconnect: {recovery}",
                    paths.original, paths.staged
                ))
            }
        };
    if deleting {
        journal.mark_delete_restored_partial(&record.id)?;
    } else {
        journal.remove_delete(&record.id)?;
    }
    if error == crate::domain::filesystem::transfer::TRANSFER_CANCELLED_MESSAGE && !deleting {
        return Err(error);
    }
    let outcome = if restored && deleting {
        "Remaining contents were restored, but some may already have been deleted."
    } else if restored {
        "The item was restored."
    } else {
        "Check the original location."
    };
    Err(format!("{error} {outcome}"))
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
