// Never pass remote image bytes directly to the webview. Bound the input,
// decoded dimensions and output, then re-encode only a small raster preview.
use super::wire::{Error, Fields, Reply, Request, Result, Wire};
use crate::domain::media::thumbnail_encoding::{encode_thumbnail, ThumbnailEncoding};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{
    io::{Limits, Reader},
    ImageFormat,
};
use std::io::Cursor;

const MAX_INPUT: u64 = 8 * 1024 * 1024;
const MAX_DIMENSION: usize = 8192;
const MAX_PIXELS: usize = 24_000_000;
const MAX_ALLOC: u64 = 128 * 1024 * 1024;
const PREVIEW_QUALITY: u8 = 80;
// Frames the WebView sends back for the cache are small JPEGs.
const UPLOAD_PREFIX: &str = "data:image/jpeg;base64,";
const MAX_UPLOAD_BASE64: usize = 256 * 1024;

fn dimensions_allowed(w: usize, h: usize) -> bool {
    w > 0 && h > 0 && w <= MAX_DIMENSION && h <= MAX_DIMENSION && w.saturating_mul(h) <= MAX_PIXELS
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Identity {
    size: u64,
    modified: Option<u64>,
    pub cache_key: Option<String>,
}
// Cache keys name the host, path, size and date, so a changed file gets a new entry.
pub(super) fn image_cache_key(host: &str, path: &str, size: u64, modified: u64) -> String {
    format!("v1\0{host}\0{path}\0{size}\0{modified}")
}

pub(super) fn video_cache_key(host: &str, path: &str, size: u64, modified: u64) -> String {
    format!("video-v1\0{host}\0{path}\0{size}\0{modified}")
}

// The bytes of a JPEG data URL the WebView drew, bounded before decoding.
pub(super) fn uploaded_jpeg(url: &str) -> std::result::Result<Vec<u8>, String> {
    let encoded = url
        .strip_prefix(UPLOAD_PREFIX)
        .ok_or("Invalid thumbnail.")?;
    if encoded.len() > MAX_UPLOAD_BASE64 {
        return Err("Thumbnail is too large.".into());
    }
    STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid thumbnail.".into())
}

pub(super) fn supported(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        [
            "jpg", "jpeg", "jpe", "jfif", "png", "webp", "gif", "bmp", "tif", "tiff", "ico",
        ]
        .iter()
        .any(|v| extension.eq_ignore_ascii_case(v))
    })
}
pub(super) async fn identity(wire: &mut Wire, host: &str, path: &str) -> Result<Option<Identity>> {
    if !supported(path) {
        return Ok(None);
    }
    let packet = wire
        .path_request(Request::Lstat, path.as_bytes(), Reply::Attrs)
        .await?;
    let attrs = Fields(&packet).attrs()?;
    match (attrs.kind(), attrs.size) {
        (0o100000, Some(size @ 1..)) => Ok(Some(Identity {
            size,
            modified: attrs.modified,
            cache_key: attrs
                .modified
                .map(|modified| image_cache_key(host, path, size, modified)),
        })),
        _ => Ok(None),
    }
}

// Check cancellation between complete SFTP windows, and always close an opened handle.
pub(super) async fn read(
    wire: &mut Wire,
    path: &str,
    expected: &Identity,
    checkpoint: &mut (dyn FnMut() -> Result<()> + Send),
) -> Result<Option<Vec<u8>>> {
    if expected.size > MAX_INPUT {
        return Ok(None);
    }
    let handle = super::file::open_regular_controlled(wire, path, checkpoint).await?;
    let result = async {
        checkpoint()?;
        if super::file::metadata(wire, &handle).await? != (expected.size, expected.modified) {
            return Ok(None);
        }
        let mut bytes = Vec::with_capacity(expected.size as usize);
        while bytes.len() < expected.size as usize {
            checkpoint()?;
            let count = (expected.size as usize - bytes.len()).min(super::file::WINDOW_BYTES);
            bytes.extend(super::file::read_window(wire, &handle, bytes.len() as u64, count).await?);
        }
        checkpoint()?;
        if super::file::metadata(wire, &handle).await? != (expected.size, expected.modified) {
            return Ok(None);
        }
        Ok(Some(bytes))
    }
    .await;
    if !matches!(result, Err(Error::Transport(_))) {
        wire.close(&handle).await?;
    }
    result
}
pub(super) fn decode(bytes: Vec<u8>) -> Option<String> {
    let format = image::guess_format(&bytes).ok()?;
    if !matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP
    ) {
        return None;
    }
    // image 0.24's WebP decoder eagerly decodes during dimension probing.
    // Inspect headers before constructing any decoder. Extended WebP may have
    // multiple frames with dimensions independent of the outer canvas.
    if format == ImageFormat::WebP && !matches!(bytes.get(12..16), Some(b"VP8 " | b"VP8L")) {
        return None;
    }
    let size = imagesize::blob_size(&bytes).ok()?;
    let (w, h) = (size.width, size.height);
    if !dimensions_allowed(w, h) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION as u32);
    limits.max_image_height = Some(MAX_DIMENSION as u32);
    limits.max_alloc = Some(MAX_ALLOC);
    let input = Cursor::new(bytes);
    let img = if format == ImageFormat::Jpeg {
        crate::domain::media::jpeg::thumbnail(input, 128, limits).ok()?
    } else {
        let mut reader = Reader::with_format(input, format);
        reader.limits(limits);
        reader.decode().ok()?.thumbnail(128, 128)
    };
    let encoding = ThumbnailEncoding::for_image(&img);
    let mut result = Cursor::new(Vec::new());
    encode_thumbnail(&img, encoding, PREVIEW_QUALITY, &mut result).ok()?;
    data_url(&result.into_inner())
}

// Previews travel to the webview as data URLs and are cached as the plain image bytes.
// Older caches hold WebP and newer ones mostly JPEG, so the type is read from the bytes.
pub(super) fn data_url(bytes: &[u8]) -> Option<String> {
    let encoding = ThumbnailEncoding::detect(bytes)?;
    Some(format!(
        "data:{};base64,{}",
        encoding.mime_type(),
        STANDARD.encode(bytes)
    ))
}

// The image bytes of a preview made by `decode`, for the thumbnail cache.
pub(super) fn data_url_bytes(url: &str) -> Option<Vec<u8>> {
    let encoded = ThumbnailEncoding::ALL.iter().find_map(|encoding| {
        url.strip_prefix("data:")?
            .strip_prefix(encoding.mime_type())?
            .strip_prefix(";base64,")
    })?;
    STANDARD.decode(encoded).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dimensions_are_bounded_before_decode() {
        assert!(dimensions_allowed(4000, 3000));
        assert!(dimensions_allowed(6000, 4000));
        assert!(!dimensions_allowed(6001, 4000));
        assert!(!dimensions_allowed(8193, 1));
        assert!(!dimensions_allowed(0, 1));
        assert!(!dimensions_allowed(usize::MAX, usize::MAX));
    }

    #[test]
    fn jpeg_previews_keep_the_source_aspect_ratio_and_enforce_original_dimension_limits() {
        let jpeg = |w, h| {
            let mut bytes = Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(w, h)
                .write_to(&mut bytes, ImageFormat::Jpeg)
                .unwrap();
            bytes.into_inner()
        };
        let preview = decode(jpeg(769, 513)).unwrap();
        let bytes = data_url_bytes(&preview).unwrap();
        assert_eq!(data_url(&bytes).as_deref(), Some(preview.as_str()));
        let encoded = preview.strip_prefix("data:image/jpeg;base64,").unwrap();
        let dimensions = imagesize::blob_size(&STANDARD.decode(encoded).unwrap()).unwrap();
        assert_eq!((dimensions.width, dimensions.height), (128, 85));
        assert!(decode(jpeg(MAX_DIMENSION as u32 + 1, 1)).is_none());
    }
}
