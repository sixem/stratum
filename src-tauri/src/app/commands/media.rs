// Media-oriented command handlers (thumbnails, icons, conversion).
use super::workers::{run_blocking, run_blocking_value};
use crate::domain::media::{conversion_jobs, file_icons, images, thumbs};
use crate::services::preview_protocol::PreviewGrants;
use crate::services::{ffmpeg_setup, transfer_manager};
use std::path::Path;

#[tauri::command]
pub async fn create_preview_grant(
    path: String,
    webview: tauri::Webview,
    grants: tauri::State<'_, PreviewGrants>,
) -> Result<String, String> {
    let request = grants.begin(webview.label(), webview.window().label())?;
    // The installed UI is the authority for selecting a preview path.
    #[cfg(windows)]
    {
        let url = webview
            .url()
            .map_err(|_| "Could not authorize this preview.")?;
        if !crate::platform::windows::webview_navigation::allows_app_navigation(&webview, &url) {
            return Err("Could not authorize this preview.".into());
        }
    }
    let grants = grants.inner().clone();
    run_blocking(move || grants.create(request, Path::new(&path))).await
}

#[tauri::command]
pub fn release_preview_grant(
    token: String,
    webview: tauri::Webview,
    grants: tauri::State<'_, PreviewGrants>,
) {
    grants.release(webview.label(), &token);
}

#[tauri::command]
pub async fn request_thumbnails(
    requests: Vec<thumbs::ThumbRequest>,
    options: thumbs::ThumbOptions,
    key: String,
    scope: thumbs::ThumbScope,
    state: tauri::State<'_, thumbs::ThumbnailHandle>,
) -> Result<Vec<thumbs::ThumbHit>, String> {
    let handle = state.inner().clone();
    run_blocking_value(move || {
        thumbs::request_thumbnails(handle.as_ref(), requests, options, key, scope)
    })
    .await
}

#[tauri::command]
pub fn open_thumbnail_scope(
    view: thumbs::ThumbView,
    state: tauri::State<'_, thumbs::ThumbnailHandle>,
) -> thumbs::ThumbScope {
    thumbs::open_scope(state.inner().as_ref(), view)
}

#[tauri::command]
pub fn close_thumbnail_scope(
    scope: thumbs::ThumbScope,
    state: tauri::State<'_, thumbs::ThumbnailHandle>,
) {
    thumbs::close_scope(state.inner().as_ref(), scope);
}

#[tauri::command]
pub fn set_thumb_paused(
    paused: bool,
    state: tauri::State<'_, thumbs::ThumbnailHandle>,
) -> Result<(), String> {
    thumbs::set_paused(state.inner().as_ref(), paused);
    Ok(())
}

#[tauri::command]
pub async fn get_thumb_cache_dir(app: tauri::AppHandle) -> String {
    thumbs::get_cache_dir(&app).to_string_lossy().to_string()
}

#[tauri::command]
pub async fn clear_thumb_cache(
    state: tauri::State<'_, thumbs::ThumbnailHandle>,
) -> Result<(), String> {
    let handle = state.inner().clone();
    run_blocking(move || thumbs::clear_cache(handle.as_ref())).await
}

#[tauri::command]
pub async fn get_thumb_cache_size(app: tauri::AppHandle) -> Result<u64, String> {
    let handle = app.clone();
    run_blocking(move || thumbs::get_cache_size(&handle)).await
}

#[tauri::command]
pub async fn get_file_icons(
    app: tauri::AppHandle,
    extensions: Vec<String>,
) -> Result<Vec<file_icons::FileIconHit>, String> {
    run_blocking(move || file_icons::get_file_icons(&app, extensions)).await
}

#[tauri::command]
pub async fn get_executable_icons(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<Vec<file_icons::ExecutableIconHit>, String> {
    run_blocking_value(move || file_icons::get_executable_icons(&app, paths)).await
}

#[tauri::command]
pub async fn get_image_info(path: String) -> Result<images::ImageInfo, String> {
    run_blocking(move || images::get_image_info(path)).await
}

#[tauri::command]
pub async fn convert_media_entries(
    transfer_manager: tauri::State<'_, transfer_manager::TransferManagerHandle>,
    window: tauri::Window,
    items: Vec<conversion_jobs::ConversionJobItem>,
    transfer_id: Option<String>,
) -> Result<conversion_jobs::ConversionReport, String> {
    let manager = transfer_manager.inner().clone();
    run_blocking(move || manager.convert_media_entries(window, items, transfer_id)).await
}

// Runs FFmpeg to verify it, so the frontend calls this only when a feature needs it.
#[tauri::command]
pub async fn get_ffmpeg_status(ffmpeg_path: Option<String>) -> ffmpeg_setup::FfmpegStatus {
    tauri::async_runtime::spawn_blocking(move || {
        ffmpeg_setup::ffmpeg_status(ffmpeg_path.as_deref())
    })
    .await
    .unwrap_or_else(|_| ffmpeg_setup::FfmpegStatus {
        message: Some("Couldn't check FFmpeg on this computer.".into()),
        ..Default::default()
    })
}

// Installs FFmpeg for the current user with winget. Can take a few minutes.
#[tauri::command]
pub async fn install_ffmpeg() -> Result<(), String> {
    ffmpeg_setup::install_with_winget().await
}
