// Remote previews and thumbnails. The work lives in services::remotes::thumbnail_jobs.
use super::manager;
use crate::domain::media::thumbs::ThumbnailHandle;
use crate::services::preview_protocol::PreviewGrants;
use crate::services::remotes::thumbnail_jobs::{self, GrantOwner, VideoThumbnailRequest};
use tauri::{Manager, Webview};

fn thumbnail_cache(webview: &Webview) -> ThumbnailHandle {
    webview.state::<ThumbnailHandle>().inner().clone()
}

fn preview_grants(webview: &Webview) -> PreviewGrants {
    webview.state::<PreviewGrants>().inner().clone()
}

#[tauri::command]
pub(crate) fn remote_begin_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
) -> Result<String, String> {
    manager(&webview)?.begin_thumbnail(&profile_id, session_id)
}

#[tauri::command]
pub(crate) fn remote_cancel_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    request_id: String,
) -> Result<(), String> {
    manager(&webview)?.cancel_thumbnail(&profile_id, session_id, &request_id);
    Ok(())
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
    let remotes = manager(&webview)?;
    thumbnail_jobs::image_thumbnail(
        &remotes,
        thumbnail_cache(&webview),
        &profile_id,
        session_id,
        &path,
        cache_mb,
        request_id.as_deref(),
    )
    .await
}

#[tauri::command]
pub(crate) async fn create_remote_preview_grant(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<String, String> {
    let remotes = manager(&webview)?;
    let window = webview.window();
    let owner = GrantOwner {
        webview: webview.label(),
        window: window.label(),
    };
    thumbnail_jobs::preview_grant(
        remotes,
        &preview_grants(&webview),
        &thumbnail_cache(&webview),
        owner,
        profile_id,
        session_id,
        path,
    )
    .await
}

#[tauri::command]
pub(crate) async fn store_remote_gallery_thumbnail(
    webview: Webview,
    token: String,
    image: String,
    cache_mb: u32,
) -> Result<bool, String> {
    thumbnail_jobs::store_gallery_thumbnail(
        &preview_grants(&webview),
        thumbnail_cache(&webview),
        webview.label(),
        &token,
        &image,
        cache_mb,
    )
    .await
}

#[tauri::command]
pub(crate) async fn prepare_remote_video_thumbnail(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<VideoThumbnailRequest, String> {
    let remotes = manager(&webview)?;
    let window = webview.window();
    let owner = GrantOwner {
        webview: webview.label(),
        window: window.label(),
    };
    thumbnail_jobs::prepare_video_thumbnail(
        remotes,
        &preview_grants(&webview),
        thumbnail_cache(&webview),
        owner,
        profile_id,
        session_id,
        path,
    )
    .await
}

#[tauri::command]
pub(crate) async fn store_remote_video_thumbnail(
    webview: Webview,
    token: String,
    image: String,
    cache_mb: u32,
) -> Result<Option<String>, String> {
    thumbnail_jobs::store_video_thumbnail(
        &preview_grants(&webview),
        thumbnail_cache(&webview),
        webview.label(),
        &token,
        &image,
        cache_mb,
    )
    .await
}
