// Stream a whole download without holding the session lock during local writes or pauses.
use super::{metadata, open_regular, read_window, WINDOW_BYTES};
use crate::services::remotes::{browse::check_path, Remotes, Session};
use std::sync::Arc;
use tokio::io::AsyncWriteExt;

pub(in crate::services::remotes) enum ModifiedTime {
    Required,
    IfAvailable,
}

struct DownloadHandle {
    session: Arc<Session>,
    handle: Vec<u8>,
    closed: bool,
}

impl DownloadHandle {
    async fn close(&mut self) -> Result<(), String> {
        let mut wire = self.session.wire.lock().await;
        // Dropping an in-flight CLOSE retires the session through Session::complete.
        self.closed = true;
        self.session.complete(wire.close(&self.handle), 60).await
    }
}

impl Drop for DownloadHandle {
    fn drop(&mut self) {
        if self.closed {
            return;
        }
        // A dropped future may be waiting on the disk or the wire lock between requests.
        let session = self.session.clone();
        let handle = std::mem::take(&mut self.handle);
        tauri::async_runtime::spawn(async move {
            let mut wire = session.wire.lock().await;
            let _ = session.complete(wire.close(&handle), 60).await;
        });
    }
}

pub(in crate::services::remotes) async fn download_to(
    remotes: &Remotes,
    profile: &str,
    session_id: u32,
    path: &str,
    output: &mut (impl tokio::io::AsyncWrite + Unpin),
    modified_time: ModifiedTime,
    mut checkpoint: impl FnMut() -> Result<(), String>,
    mut progress: impl FnMut(u64, u64, &[u8]),
) -> Result<(), String> {
    checkpoint()?;
    check_path(path, false).map_err(|e| e.message().to_owned())?;
    let session = remotes.current(profile, Some(session_id))?;
    let handle = {
        let mut wire = session.wire.lock().await;
        session.complete(open_regular(&mut wire, path), 60).await?
    };
    let mut source = DownloadHandle {
        session,
        handle,
        closed: false,
    };
    let session = &source.session;
    let result = async {
        let version = {
            let mut wire = session.wire.lock().await;
            session
                .complete(metadata(&mut wire, &source.handle), 60)
                .await?
        };
        let (size, modified) = version;
        if matches!(modified_time, ModifiedTime::Required) && modified.is_none() {
            return Err("The server did not provide a modification time for this file.".into());
        }
        let mut offset = 0;
        progress(0, size, &[]);
        while offset < size {
            checkpoint()?;
            let length = (size - offset).min(WINDOW_BYTES as u64) as usize;
            let bytes = {
                let mut wire = session.wire.lock().await;
                session
                    .complete(read_window(&mut wire, &source.handle, offset, length), 60)
                    .await?
            };
            output
                .write_all(&bytes)
                .await
                .map_err(|err| format!("Could not write the download: {err}"))?;
            offset += bytes.len() as u64;
            progress(offset, size, &bytes);
        }
        checkpoint()?;
        output
            .flush()
            .await
            .map_err(|err| format!("Could not finish the download: {err}"))?;
        let final_handle = {
            let mut wire = session.wire.lock().await;
            session
                .complete(metadata(&mut wire, &source.handle), 60)
                .await?
        };
        // An open handle still reads the original if its directory entry was replaced.
        let named = remotes.stat(profile, session_id, path).await?;
        if final_handle != version
            || named.kind() != 0o100000
            || named.size != Some(size)
            || named.modified != modified
        {
            return Err("The remote file changed while downloading.".into());
        }
        Ok(())
    }
    .await;
    let closed = source.close().await;
    result.and(closed)
}

#[cfg(test)]
mod tests;
