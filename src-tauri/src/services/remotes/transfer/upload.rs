// Upload into an exclusive temporary file, then publish with SFTP's
// no-replacement rename after the local source has been read successfully.
use super::super::{
    browse::check_path,
    file::{CHUNK, WINDOW_BYTES},
    wire::{put_string, Call, Fields, Reply, Request, PIPELINE},
    Remotes, Session,
};
use super::permissions::MoveMode;
use super::upload_journal::{stage_id, upload_stage_path, UploadTrack};
use std::{collections::VecDeque, fs, path::Path, sync::Arc};
use tokio::io::AsyncReadExt;

pub(super) struct UploadStage {
    session: Arc<Session>,
    path: String,
    handle: Option<Vec<u8>>,
    mode: Option<MoveMode>,
    // Writes sent on the session's pipe whose status has not been checked yet.
    writes: VecDeque<Call>,
    track: Option<UploadTrack>,
}

impl UploadStage {
    pub(super) async fn create(
        session: Arc<Session>,
        folder: &str,
        mode: Option<MoveMode>,
        origin: (&str, &str),
    ) -> Result<Self, String> {
        let id = stage_id()?;
        let path = upload_stage_path(folder, &id);
        check_path(&path, false).map_err(|error| error.message().to_owned())?;
        let track = UploadTrack::start(&session, folder, &path, &id, origin)?;
        let handle = {
            let mut wire = session.wire.lock().await;
            session
                .complete(
                    async {
                        let mut payload = Vec::new();
                        put_string(&mut payload, path.as_bytes());
                        // WRITE | CREAT | EXCL: never open an existing remote file.
                        payload.extend_from_slice(&0x2au32.to_be_bytes());
                        if let Some(mode) = mode {
                            mode.attributes(&mut payload);
                        } else {
                            payload.extend_from_slice(&0u32.to_be_bytes());
                        }
                        let reply = wire.request(Request::Open, &payload, Reply::Handle).await?;
                        Ok(Fields(&reply).string()?.to_vec())
                    },
                    60,
                )
                .await
        };
        let handle = match handle {
            Ok(handle) => handle,
            Err(error) => {
                // A refused open created nothing. After a dropped connection the
                // record stays, and the next connection removes any leftover.
                if !*session.stop.borrow() {
                    UploadTrack::finish(track);
                }
                return Err(error);
            }
        };
        Ok(Self {
            session,
            path,
            handle: Some(handle),
            mode,
            writes: VecDeque::with_capacity(PIPELINE),
            track,
        })
    }

    // Queue the bytes as WRITE requests, waiting only for the oldest replies once
    // PIPELINE writes are outstanding. `flush` checks the rest.
    pub(super) async fn write(&mut self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        let Self {
            session,
            handle,
            writes,
            ..
        } = self;
        let handle = handle.as_deref().ok_or("The upload is closed.")?;
        session
            .complete(
                async {
                    for (index, chunk) in bytes.chunks(CHUNK).enumerate() {
                        if writes.len() >= PIPELINE {
                            if let Some(write) = writes.pop_front() {
                                write.finish().await?;
                            }
                        }
                        let mut payload = Vec::with_capacity(handle.len() + chunk.len() + 16);
                        put_string(&mut payload, handle);
                        payload.extend_from_slice(&(offset + (index * CHUNK) as u64).to_be_bytes());
                        put_string(&mut payload, chunk);
                        let write = session
                            .pipe
                            .start(Request::Write, &payload, Reply::Status)
                            .await?;
                        writes.push_back(write);
                    }
                    Ok(())
                },
                60,
            )
            .await
    }

    pub(super) async fn flush(&mut self) -> Result<(), String> {
        let Self {
            session, writes, ..
        } = self;
        session
            .complete(
                async {
                    while let Some(write) = writes.pop_front() {
                        write.finish().await?;
                    }
                    Ok(())
                },
                60,
            )
            .await
    }

    async fn close(&mut self) -> Result<(), String> {
        // Unchecked writes only matter to a published upload, which flushes first.
        self.writes.clear();
        if let Some(handle) = self.handle.take() {
            let mut wire = self.session.wire.lock().await;
            self.session.complete(wire.close(&handle), 60).await?;
        }
        Ok(())
    }

    pub(super) async fn remove(&mut self) -> Result<(), String> {
        // Even if close fails, try removal on a still-usable connection.
        let _ = self.close().await;
        let mut wire = self.session.wire.lock().await;
        self.session
            .complete(
                async {
                    wire.path_request(Request::Remove, self.path.as_bytes(), Reply::Status)
                        .await?;
                    Ok(())
                },
                60,
            )
            .await?;
        UploadTrack::finish(self.track.take());
        Ok(())
    }

    pub(super) async fn publish(
        &mut self,
        target: &str,
        modified: Option<u64>,
    ) -> Result<(), String> {
        self.flush().await?;
        if let Some(mode) = self.mode {
            let handle = self.handle.as_deref().ok_or("The upload is closed.")?;
            let mut wire = self.session.wire.lock().await;
            self.session
                .complete(mode.apply(&mut wire, handle), 60)
                .await
                .map_err(|err| format!("Cannot preserve permissions for {target}: {err}"))?;
        }
        if let Some(modified) = modified {
            let handle = self.handle.as_deref().ok_or("The upload is closed.")?;
            let mut wire = self.session.wire.lock().await;
            self.session
                .complete(
                    super::timestamps::preserve(&mut wire, handle, false, modified),
                    60,
                )
                .await
                .map_err(|err| {
                    format!("Cannot preserve the modification time for {target}: {err}")
                })?;
        }
        self.close().await?;
        let mut wire = self.session.wire.lock().await;
        self.session
            .complete(
                async {
                    let mut payload = Vec::new();
                    put_string(&mut payload, self.path.as_bytes());
                    put_string(&mut payload, target.as_bytes());
                    wire.request(Request::Rename, &payload, Reply::Status)
                        .await?;
                    Ok(())
                },
                60,
            )
            .await?;
        UploadTrack::finish(self.track.take());
        Ok(())
    }
}

fn open_source(path: &Path) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        // Hold the original file without following a reparse point or allowing
        // another process to replace or write it during the upload.
        options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(FILE_SHARE_READ);
    }
    let file = options
        .open(path)
        .map_err(|error| format!("Could not open the source file: {error}"))?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Uploading links is not supported.".into());
        }
    }
    if !metadata.is_file() {
        return Err("The source is not a regular file.".into());
    }
    Ok(file)
}

pub(crate) async fn upload_file(
    remotes: &Remotes,
    profile: &str,
    session_id: u32,
    source: &Path,
    folder: &str,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<String, String> {
    let file = open_source(source)?;
    upload_open_file(
        remotes, profile, session_id, source, file, folder, checkpoint, progress,
    )
    .await
}

// A move holds the very same source open until its published copy is complete.
pub(super) async fn upload_open_file(
    remotes: &Remotes,
    profile: &str,
    session_id: u32,
    source: &Path,
    file: fs::File,
    folder: &str,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<String, String> {
    checkpoint()?;
    check_path(folder, false).map_err(|error| error.message().to_owned())?;
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or("The source filename cannot be represented on the remote host.")?;
    let target = format!("{}/{name}", folder.trim_end_matches('/'));
    check_path(&target, false).map_err(|error| error.message().to_owned())?;
    let initial = file.metadata().map_err(|error| error.to_string())?;
    let modified = initial
        .modified()
        .map_err(|error| format!("Could not check the source file: {error}"))?;
    let session = remotes.current(profile, Some(session_id))?;
    let origin = source.to_string_lossy();
    let mut stage = UploadStage::create(session, folder, None, ("", &origin)).await?;
    let result: Result<(), String> = async {
        let mut file = tokio::fs::File::from_std(file);
        let size = initial.len();
        let mut buffer = vec![0u8; size.min(WINDOW_BYTES as u64) as usize];
        let mut done = 0u64;
        progress(done, size);
        while done < size {
            checkpoint()?;
            let count = (size - done).min(WINDOW_BYTES as u64) as usize;
            // Fill a write window even if the filesystem returns a short read.
            file.read_exact(&mut buffer[..count])
                .await
                .map_err(|error| {
                    if error.kind() == std::io::ErrorKind::UnexpectedEof {
                        "The source file changed while uploading.".to_owned()
                    } else {
                        format!("Could not read the source file: {error}")
                    }
                })?;
            checkpoint()?;
            stage.write(done, &buffer[..count]).await?;
            done += count as u64;
            progress(done, size);
        }
        stage.flush().await?;
        let final_metadata = file.metadata().await.map_err(|error| error.to_string())?;
        if final_metadata.len() != size || final_metadata.modified().ok() != Some(modified) {
            return Err("The source file changed while uploading.".into());
        }
        checkpoint()?;
        stage.publish(&target, None).await.map_err(|error| {
            format!("Could not publish the upload. The destination may already exist: {error}")
        })?;
        Ok(())
    }
    .await;
    if let Err(error) = result {
        // A stage that could not be removed stays journalled for Work and reconnect.
        let _ = stage.remove().await;
        return Err(error);
    }
    Ok(target)
}
