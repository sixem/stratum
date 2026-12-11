// Commands that make previews and thumbnails for remote files.
//
// Image thumbnails are read and decoded here, on a bounded number of workers.
// Video frames and gallery images are decoded by the WebView through a preview
// grant, then sent back as a small JPEG for the cache. Every stored thumbnail is
// revalidated against the file's size and date first, so a file that changed
// while it was being previewed never caches a stale frame.
use super::browse::check_path;
use super::cancellable_requests::CancellableRequest;
use super::wire::{Error, Wire};
use super::{manager, thumbnail, Session, DISCONNECTED};
use crate::domain::media::thumbs::{self, ThumbnailHandle};
use crate::services::preview_protocol::{PreviewGrants, RemoteSource, VideoThumbnail};
use serde::Serialize;
use std::sync::{atomic::AtomicU64, Arc, OnceLock};
use tauri::{Manager, Webview};
use tokio::sync::Semaphore;

static THUMBNAIL_DECODE_SLOTS: OnceLock<Semaphore> = OnceLock::new();
// How much of a video the WebView may read to find a frame.
const VIDEO_THUMBNAIL_READ_BUDGET: u64 = 8 * 1024 * 1024;

fn thumbnail_handle(webview: &Webview) -> ThumbnailHandle {
    webview.state::<ThumbnailHandle>().inner().clone()
}

fn preview_grants(webview: &Webview) -> PreviewGrants {
    webview.state::<PreviewGrants>().inner().clone()
}

// True when the remote file still has the size and date the grant was made for.
async fn source_unchanged(remote: &RemoteSource) -> Result<bool, String> {
    let metadata = remote
        .remotes
        .read_range(&remote.profile_id, remote.session_id, &remote.path, 0, 0)
        .await?;
    Ok(metadata.size == remote.size && metadata.modified == remote.modified)
}

#[tauri::command]
pub(crate) fn remote_begin_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
) -> Result<String, String> {
    manager(&webview)?
        .current(&profile_id, Some(session_id))?
        .thumbnail_requests
        .register()
}

#[tauri::command]
pub(crate) fn remote_cancel_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    request_id: String,
) -> Result<(), String> {
    if let Ok(session) = manager(&webview)?.current(&profile_id, Some(session_id)) {
        session.thumbnail_requests.cancel(&request_id);
    }
    Ok(())
}

fn thumbnail_checkpoint(request: &Option<CancellableRequest>) -> Result<(), String> {
    match request {
        Some(request) => request.checkpoint(),
        None => Ok(()),
    }
}

async fn thumbnail_wire<'a>(
    session: &'a Session,
    request: &mut Option<CancellableRequest>,
) -> Result<tokio::sync::MutexGuard<'a, Wire>, String> {
    match request {
        Some(request) => request.lock(&session.wire).await,
        None => Ok(session.wire.lock().await),
    }
}

async fn thumbnail_permit<'a>(
    slots: &'a Semaphore,
    request: &mut Option<CancellableRequest>,
) -> Result<tokio::sync::SemaphorePermit<'a>, String> {
    match request {
        Some(request) => tokio::select! {
            biased;
            _ = request.cancelled() => Err("Remote thumbnail cancelled.".into()),
            permit = slots.acquire() => permit.map_err(|_| DISCONNECTED.to_owned()),
        },
        None => slots.acquire().await.map_err(|_| DISCONNECTED.to_owned()),
    }
}

#[tauri::command]
pub(crate) async fn remote_thumbnail(
    webview: Webview,
    profile_id: String,
    path: String,
    session_id: Option<u32>,
    cache_mb: u32,
    request_id: Option<String>,
) -> Result<Option<String>, String> {
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let session = manager(&webview)?.current(&profile_id, session_id)?;
    let mut request = request_id
        .as_deref()
        .map(|id| session.thumbnail_requests.start(id))
        .transpose()?;
    // Include time spent waiting for the SFTP connection in this request's
    // generation, so a cache clear also invalidates already queued work.
    let state = thumbnail_handle(&webview);
    let generation = thumbs::remote_generation(&state);
    let _permit = thumbnail_permit(&session.thumbnail_slot, &mut request).await?;
    thumbnail_checkpoint(&request)?;

    let identity = {
        let mut wire = thumbnail_wire(&session, &mut request).await?;
        session
            .complete(thumbnail::identity(&mut wire, &session.host, &path), 20)
            .await?
    };
    thumbnail_checkpoint(&request)?;
    let Some(identity) = identity else {
        return Ok(None);
    };
    if let Some(ref key) = identity.cache_key {
        let cache = state.clone();
        let key = key.clone();
        if let Ok(Some(bytes)) =
            tokio::task::spawn_blocking(move || thumbs::remote_cached(&cache, &key)).await
        {
            thumbnail_checkpoint(&request)?;
            if let Some(url) = thumbnail::data_url(&bytes) {
                return Ok(Some(url));
            }
        }
    }
    let data = {
        let mut wire = thumbnail_wire(&session, &mut request).await?;
        session
            .complete(
                thumbnail::read(&mut wire, &path, &identity, &mut || {
                    thumbnail_checkpoint(&request).map_err(Error::Request)
                }),
                60,
            )
            .await?
    };
    thumbnail_checkpoint(&request)?;
    let Some(data) = data else { return Ok(None) };
    let confirmed = {
        let mut wire = thumbnail_wire(&session, &mut request).await?;
        session
            .complete(thumbnail::identity(&mut wire, &session.host, &path), 20)
            .await?
    };
    if confirmed.as_ref() != Some(&identity) {
        return Ok(None);
    }
    thumbnail_checkpoint(&request)?;
    let decode_slots = THUMBNAIL_DECODE_SLOTS.get_or_init(|| Semaphore::new(3));
    let decode_permit = thumbnail_permit(decode_slots, &mut request).await?;
    let image = tokio::task::spawn_blocking(move || thumbnail::decode(data))
        .await
        .map_err(|_| "Could not decode thumbnail.".to_owned())?;
    drop(decode_permit);
    thumbnail_checkpoint(&request)?;
    let Some(image) = image else { return Ok(None) };
    if let Some(key) = identity.cache_key {
        if let Some(bytes) = thumbnail::data_url_bytes(&image) {
            let _ = tokio::task::spawn_blocking(move || {
                thumbs::store_remote(&state, &key, &bytes, cache_mb, generation);
            })
            .await;
        }
    }
    thumbnail_checkpoint(&request)?;
    Ok(Some(image))
}

#[tauri::command]
pub(crate) async fn create_remote_preview_grant(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<String, String> {
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let remotes = manager(&webview)?;
    let grants = preview_grants(&webview);
    let request = grants.begin(webview.label(), webview.window().label())?;
    let cache_generation = thumbs::remote_generation(&thumbnail_handle(&webview));
    let metadata = remotes
        .read_range(&profile_id, session_id, &path, 0, 0)
        .await?;
    grants.create_remote(
        request,
        RemoteSource {
            remotes,
            profile_id,
            session_id,
            path,
            size: metadata.size,
            modified: metadata.modified,
            cache_generation,
            thumbnail: None,
        },
    )
}

// A gallery image was already decoded by the WebView. Store only its small,
// revalidated frame; never download the original again for this operation.
#[tauri::command]
pub(crate) async fn store_remote_gallery_thumbnail(
    webview: Webview,
    token: String,
    image: String,
    cache_mb: u32,
) -> Result<bool, String> {
    let remote = preview_grants(&webview)
        .remote_source(webview.label(), &token)
        .ok_or("Preview has expired.")?;
    let Some(modified) = remote.modified else {
        return Ok(false);
    };
    if remote.thumbnail.is_some() || !thumbnail::supported(&remote.path) {
        return Ok(false);
    }
    let bytes = thumbnail::uploaded_jpeg(&image)?;
    if !source_unchanged(&remote).await? {
        return Ok(false);
    }
    let session = remote
        .remotes
        .current(&remote.profile_id, Some(remote.session_id))?;
    let identity = thumbnail::image_cache_key(&session.host, &remote.path, remote.size, modified);
    let state = thumbnail_handle(&webview);
    tokio::task::spawn_blocking(move || {
        let Some(image) = thumbnail::decode(bytes) else {
            return false;
        };
        let Some(bytes) = thumbnail::data_url_bytes(&image) else {
            return false;
        };
        thumbs::store_remote(&state, &identity, &bytes, cache_mb, remote.cache_generation);
        thumbs::remote_generation(&state) == remote.cache_generation
    })
    .await
    .map_err(|_| "Could not store thumbnail.".into())
}

// Either a cached frame, or a grant the WebView uses to read the video and draw one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoThumbnailRequest {
    token: Option<String>,
    cached: Option<String>,
}

#[tauri::command]
pub(crate) async fn prepare_remote_video_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<VideoThumbnailRequest, String> {
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let is_video = crate::services::preview_protocol::content_types::content_type_for_path(
        std::path::Path::new(&path),
    )
    .is_some_and(|kind| kind.starts_with("video/"));
    if !is_video {
        return Err("Unsupported video.".into());
    }
    let remotes = manager(&webview)?;
    let session = remotes.current(&profile_id, Some(session_id))?;
    let state = thumbnail_handle(&webview);
    let generation = thumbs::remote_generation(&state);
    let grants = preview_grants(&webview);
    let request = grants.begin(webview.label(), webview.window().label())?;
    let metadata = remotes
        .read_range(&profile_id, session_id, &path, 0, 0)
        .await?;
    let modified = metadata.modified.ok_or("Video metadata is unavailable.")?;
    if metadata.size == 0 {
        return Err("The video is empty.".into());
    }
    let identity = thumbnail::video_cache_key(&session.host, &path, metadata.size, modified);
    let cache = state.clone();
    let key = identity.clone();
    if let Ok(Some(bytes)) =
        tokio::task::spawn_blocking(move || thumbs::remote_cached(&cache, &key)).await
    {
        if let Some(url) = thumbnail::data_url(&bytes) {
            return Ok(VideoThumbnailRequest {
                token: None,
                cached: Some(url),
            });
        }
    }
    let token = grants.create_remote(
        request,
        RemoteSource {
            remotes,
            profile_id,
            session_id,
            path,
            size: metadata.size,
            modified: metadata.modified,
            cache_generation: generation,
            thumbnail: Some(Arc::new(VideoThumbnail {
                identity,
                generation,
                remaining: AtomicU64::new(VIDEO_THUMBNAIL_READ_BUDGET),
            })),
        },
    )?;
    Ok(VideoThumbnailRequest {
        token: Some(token),
        cached: None,
    })
}

#[tauri::command]
pub(crate) async fn store_remote_video_thumbnail(
    webview: Webview,
    token: String,
    image: String,
    cache_mb: u32,
) -> Result<Option<String>, String> {
    let remote = preview_grants(&webview)
        .thumbnail_source(webview.label(), &token)
        .ok_or("Thumbnail has expired.")?;
    let bytes = thumbnail::uploaded_jpeg(&image)?;
    if !source_unchanged(&remote).await? {
        return Ok(None);
    }
    let state = thumbnail_handle(&webview);
    let thumb = remote.thumbnail.ok_or("Thumbnail has expired.")?;
    tokio::task::spawn_blocking(move || {
        let image = thumbnail::decode(bytes)?;
        let bytes = thumbnail::data_url_bytes(&image)?;
        thumbs::store_remote(&state, &thumb.identity, &bytes, cache_mb, thumb.generation);
        Some(image)
    })
    .await
    .map_err(|_| "Could not store thumbnail.".into())
}
