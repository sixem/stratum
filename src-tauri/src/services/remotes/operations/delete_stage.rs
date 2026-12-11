// Settle a staged deletion after an interruption: put the item back where it
// was, or purge only the staged tree the user chose to discard.
use super::checks::{checked_parent, child, lstat, rename, same_entry};
use super::delete::MAX_DELETE_DEPTH;
use crate::services::remotes::{
    delete_recovery::DeleteStage,
    wire::{Error, Reply, Request},
    Remotes,
};

// Restore a journalled stage only when its paths and current entries still match.
pub(in crate::services::remotes) async fn recover_delete_stage(
    remotes: &Remotes,
    profile: &str,
    id: u32,
    record: &DeleteStage,
) -> Result<bool, String> {
    if record.id.len() != 32 || !record.id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid delete recovery ID.".into());
    }
    let (parent, _) = record
        .original
        .rsplit_once('/')
        .ok_or("Invalid original path.")?;
    let parent = if parent.is_empty() { "/" } else { parent };
    if child(parent, &record.selected.name)? != record.original
        || child(parent, &format!(".stratum-delete-{}", record.id))? != record.stage
    {
        return Err("Invalid delete recovery paths.".into());
    }
    let staged = child(&record.stage, "item")?;
    let session = remotes.current(profile, Some(id))?;
    let mut wire = session.wire.lock().await;
    session
        .complete(
            async {
                checked_parent(&mut wire, parent).await?;
                let original = match lstat(&mut wire, &record.original).await {
                    Ok(attrs) => Some(attrs),
                    Err(Error::NotFound) => None,
                    Err(error) => return Err(error),
                };
                let stage = match lstat(&mut wire, &record.stage).await {
                    Ok(attrs) => Some(attrs),
                    Err(Error::NotFound) => None,
                    Err(error) => return Err(error),
                };
                let Some(stage) = stage else {
                    return if original
                        .as_ref()
                        .is_some_and(|attrs| record.deleting || same_entry(&record.selected, attrs))
                    {
                        Ok(false)
                    } else {
                        Err(Error::Request(
                            "Neither the expected original nor its staged item was found.".into(),
                        ))
                    };
                };
                if stage.kind() != 0o040000 {
                    return Err(Error::Request("The staging folder changed.".into()));
                }
                checked_parent(&mut wire, &record.stage).await?;
                let item = match lstat(&mut wire, &staged).await {
                    Ok(attrs) => Some(attrs),
                    Err(Error::NotFound) => None,
                    Err(error) => return Err(error),
                };
                match (original, item) {
                    (Some(attrs), None)
                        if record.deleting || same_entry(&record.selected, &attrs) =>
                    {
                        wire.path_request(Request::Rmdir, record.stage.as_bytes(), Reply::Status)
                            .await?;
                        Ok(false)
                    }
                    (None, Some(attrs)) => {
                        let expected_kind = if record.selected.is_symlink {
                            0o120000
                        } else if record.selected.is_dir {
                            0o040000
                        } else {
                            0o100000
                        };
                        if attrs.kind() != expected_kind
                            || (!record.deleting && !same_entry(&record.selected, &attrs))
                        {
                            return Err(Error::Request("The staged item changed.".into()));
                        }
                        rename(&mut wire, &staged, &record.original).await?;
                        wire.path_request(Request::Rmdir, record.stage.as_bytes(), Reply::Status)
                            .await?;
                        Ok(true)
                    }
                    (Some(_), Some(_)) => Err(Error::Request(
                        "The original name is occupied; the staged item was kept.".into(),
                    )),
                    _ => Err(Error::Request(
                        "The original or staged item could not be verified.".into(),
                    )),
                }
            },
            60,
        )
        .await
}

// Remove only the staged tree the user chose. Recheck each parent and entry
// before mutation; never traverse links or unrepresentable names.
pub(in crate::services::remotes) async fn purge_staged(
    remotes: &Remotes,
    profile: &str,
    id: u32,
    root: &str,
) -> Result<(), String> {
    let session = remotes.current(profile, Some(id))?;
    let attrs = remotes.stat(profile, id, root).await?;
    if !matches!(attrs.kind(), 0o100000 | 0o040000) {
        return Err("The staged item changed or is a link; it was kept.".into());
    }
    let mut files = Vec::new();
    let mut directories = Vec::new();
    let mut pending = if attrs.kind() == 0o040000 {
        vec![(root.to_owned(), 0usize)]
    } else {
        files.push(root.to_owned());
        Vec::new()
    };
    while let Some((path, depth)) = pending.pop() {
        if depth > MAX_DELETE_DEPTH {
            return Err("Folder nesting exceeds the delete limit.".into());
        }
        let attrs = remotes.stat(profile, id, &path).await?;
        if attrs.kind() != 0o040000 {
            return Err("A staged folder changed; remaining data was kept.".into());
        }
        let listing = remotes.list(profile, &path, Some(id)).await?;
        if listing.path != path || listing.omitted_entries != 0 {
            return Err("A staged folder changed or has names that cannot be displayed.".into());
        }
        directories.push(path);
        for item in listing.entries {
            if files.len() + directories.len() + pending.len() >= 100_001 {
                return Err("The staged folder contains too many items.".into());
            }
            if item.is_dir && !item.is_symlink {
                pending.push((item.path, depth + 1));
            } else {
                files.push(item.path);
            }
        }
    }
    for (path, directory) in files
        .into_iter()
        .map(|p| (p, false))
        .chain(directories.into_iter().rev().map(|p| (p, true)))
    {
        let parent = path
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { "/" } else { p })
            .ok_or("Invalid staged path.")?;
        let mut wire = session.wire.lock().await;
        session
            .complete(
                async {
                    checked_parent(&mut wire, parent).await?;
                    let attrs = lstat(&mut wire, &path).await?;
                    if (attrs.kind() == 0o040000) != directory {
                        return Err(Error::Request(
                            "A staged item changed; remaining data was kept.".into(),
                        ));
                    }
                    wire.path_request(
                        if directory {
                            Request::Rmdir
                        } else {
                            Request::Remove
                        },
                        path.as_bytes(),
                        Reply::Status,
                    )
                    .await?;
                    Ok(())
                },
                60,
            )
            .await
            .map_err(|error| format!("{error} Remaining data may be at {root}."))?;
    }
    Ok(())
}
