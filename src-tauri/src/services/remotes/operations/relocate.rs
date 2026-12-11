// Rename an entry in place or move it to another folder on the same server.
// Both are a single SFTP rename that never replaces an occupied name.
use super::checks::{check_entry, checked_parent, child, lstat, rename};
use super::SelectedEntry;
use crate::services::operation_events::{ItemSuccess, Location, OperationEvents};
use crate::services::remotes::{manager, wire::Error, ProfileSession};
use tauri::{Manager, Webview};

#[tauri::command]
pub(crate) async fn remote_rename_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    entry: SelectedEntry,
    name: String,
    operation_id: Option<String>,
) -> Result<(), String> {
    rename_entry(
        &webview.state::<OperationEvents>(),
        operation_id.as_deref(),
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &entry,
        &name,
    )
    .await
}

pub(in crate::services::remotes) async fn rename_entry(
    events: &OperationEvents,
    operation_id: Option<&str>,
    sftp: ProfileSession<'_>,
    parent: &str,
    entry: &SelectedEntry,
    name: &str,
) -> Result<(), String> {
    let from = child(parent, &entry.name)?;
    let to = child(parent, name)?;
    if from == to {
        return Ok(());
    }
    let session = sftp.current()?;
    let mut wire = session.wire.lock().await;
    session
        .complete(
            async {
                checked_parent(&mut wire, parent).await?;
                check_entry(&mut wire, &from, entry).await?;
                match lstat(&mut wire, &to).await {
                    Err(Error::NotFound) => {}
                    Ok(_) => {
                        return Err(Error::Request(
                            "An item with that name already exists.".into(),
                        ))
                    }
                    Err(error) => return Err(error),
                }
                rename(&mut wire, &from, &to).await
            },
            60,
        )
        .await?;
    events.sftp_item(operation_id, sftp.profile, &from, entry.kind(), || {
        ItemSuccess::Relocated {
            destination: Location::sftp(sftp.profile, to),
        }
    });
    Ok(())
}

// SFTP rename is a same-server move. Both parents must still resolve to the
// directories the user saw, and an occupied destination is never replaced.
#[tauri::command]
pub(crate) async fn remote_move_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    destination: String,
    entry: SelectedEntry,
) -> Result<(), String> {
    let source = child(&parent, &entry.name)?;
    let result = move_entry(
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &destination,
        &entry,
    )
    .await;
    use crate::services::remotes::direct_events::{finish, DirectTransfer};
    let outcome = match &result {
        Ok(path) => DirectTransfer::Moved(path),
        Err(_) => DirectTransfer::Failed,
    };
    finish(
        &webview.state(),
        None,
        &profile_id,
        &source,
        entry.kind(),
        outcome,
    );
    result.map(|_| ())
}

pub(crate) async fn move_entry(
    sftp: ProfileSession<'_>,
    parent: &str,
    destination: &str,
    entry: &SelectedEntry,
) -> Result<String, String> {
    let from = child(parent, &entry.name)?;
    let to = child(destination, &entry.name)?;
    if from == to {
        return Err("The item is already in this folder.".into());
    }
    if entry.is_dir && !entry.is_symlink && destination.starts_with(&format!("{from}/"))
        || destination == from
    {
        return Err("A folder cannot be moved into itself.".into());
    }
    let session = sftp.current()?;
    let mut wire = session.wire.lock().await;
    session
        .complete(
            async {
                checked_parent(&mut wire, parent).await?;
                checked_parent(&mut wire, destination).await?;
                check_entry(&mut wire, &from, entry).await?;
                match lstat(&mut wire, &to).await {
                    Err(Error::NotFound) => {}
                    Ok(_) => {
                        return Err(Error::Request(
                            "An item with that name already exists in the destination.".into(),
                        ))
                    }
                    Err(error) => return Err(error),
                }
                rename(&mut wire, &from, &to).await
            },
            60,
        )
        .await?;
    Ok(to)
}
