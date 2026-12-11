// Create an empty file or folder without replacing an existing entry.
use super::checks::{checked_parent, child, mkdir};
use crate::services::operation_events::{EntryKind, ItemSuccess, Location, OperationEvents};
use crate::services::remotes::{
    manager,
    wire::{put_string, Fields, Reply, Request},
    ProfileSession,
};
use tauri::{Manager, Webview};

#[tauri::command]
pub(crate) async fn remote_create_entry(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    parent: String,
    name: String,
    directory: bool,
) -> Result<(), String> {
    create(
        &webview.state::<OperationEvents>(),
        ProfileSession::new(&manager(&webview)?, &profile_id, session_id),
        &parent,
        &name,
        directory,
    )
    .await
}

pub(in crate::services::remotes) async fn create(
    events: &OperationEvents,
    sftp: ProfileSession<'_>,
    parent: &str,
    name: &str,
    directory: bool,
) -> Result<(), String> {
    let path = child(parent, name)?;
    let session = sftp.current()?;
    let mut wire = session.wire.lock().await;
    session
        .complete(
            async {
                checked_parent(&mut wire, parent).await?;
                if directory {
                    return mkdir(&mut wire, &path, false).await;
                }
                let mut payload = Vec::new();
                put_string(&mut payload, path.as_bytes());
                // WRITE | CREAT | EXCL: never truncate or overwrite another file.
                payload.extend_from_slice(&0x2au32.to_be_bytes());
                payload.extend_from_slice(&0u32.to_be_bytes());
                let packet = wire.request(Request::Open, &payload, Reply::Handle).await?;
                let handle = Fields(&packet).string()?.to_vec();
                wire.close(&handle).await
            },
            60,
        )
        .await?;
    events.sftp_item(
        None,
        sftp.profile,
        &path,
        if directory {
            EntryKind::Directory
        } else {
            EntryKind::File
        },
        || ItemSuccess::Created {
            destination: Location::sftp(sftp.profile, &path),
        },
    );
    Ok(())
}
