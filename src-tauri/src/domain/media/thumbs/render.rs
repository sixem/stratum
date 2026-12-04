// Rendering helpers for each thumbnail source kind.
use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::Path;

use image::io::Reader as ImageReader;

use super::{cache, ThumbJob, ThumbKind, ThumbRenderOutput, MAX_THUMB_SIZE};
use crate::domain::media::thumbnail_encoding::{encode_thumbnail, ThumbnailEncoding};

mod svg;

pub(super) fn render_thumbnail(job: &ThumbJob) -> Result<ThumbRenderOutput, String> {
    if let Some(path) = cache::cached_thumbnail(&job.cache_stem) {
        return Ok(ThumbRenderOutput {
            path,
            added_bytes: 0,
        });
    }
    let parent = job
        .cache_stem
        .parent()
        .ok_or_else(|| "invalid thumbnail path".to_string())?;
    fs::create_dir_all(parent).map_err(|err| err.to_string())?;

    let target_size = clamp_thumb_size(job.options.size);
    let resized = load_thumbnail(job, target_size)?;
    let encoding = ThumbnailEncoding::for_image(&resized);
    let path = job.cache_stem.with_extension(encoding.extension());
    let added_bytes = publish_thumbnail(&path, |file| {
        encode_thumbnail(&resized, encoding, job.options.quality, file)
    })
    .map_err(|err| err.to_string())?;
    Ok(ThumbRenderOutput { path, added_bytes })
}

pub(super) fn publish_thumbnail(
    path: &Path,
    encode: impl FnOnce(&mut BufWriter<fs::File>) -> io::Result<()>,
) -> io::Result<u64> {
    // Publish only a completed image, so a partial write cannot become a cache hit.
    let mut nonce = [0; 8];
    getrandom::fill(&mut nonce).map_err(|error| io::Error::other(error.to_string()))?;
    let stage = path.with_extension(format!("{:016x}.tmp", u64::from_le_bytes(nonce)));
    let file = fs::File::options()
        .write(true)
        .create_new(true)
        .open(&stage)?;
    let mut writer = BufWriter::new(file);
    let result = encode(&mut writer)
        .and_then(|()| writer.flush())
        .and_then(|()| writer.get_ref().metadata())
        .map(|metadata| metadata.len());
    drop(writer);
    let result = result.and_then(|size| fs::rename(&stage, path).map(|()| size));
    if result.is_err() {
        let _ = fs::remove_file(stage);
    }
    result
}

fn clamp_thumb_size(size: u32) -> u32 {
    size.max(1).min(MAX_THUMB_SIZE)
}

fn load_thumbnail(job: &ThumbJob, target_size: u32) -> Result<image::DynamicImage, String> {
    let image = match job.kind {
        // Decode by inspecting file bytes so JPEG variants like `.jfif` work even when
        // the extension is not part of the image crate's default extension table.
        ThumbKind::Image => {
            let reader = ImageReader::open(&job.path)
                .and_then(ImageReader::with_guessed_format)
                .map_err(|err| err.to_string())?;
            if reader.format() == Some(image::ImageFormat::Jpeg) {
                return crate::domain::media::jpeg::thumbnail(
                    reader.into_inner(),
                    target_size,
                    Default::default(),
                )
                .map_err(|err| err.to_string());
            }
            reader.decode().map_err(|err| err.to_string())?
        }
        ThumbKind::Video => render_video_thumbnail(&job.path, target_size)?,
        ThumbKind::Svg => {
            svg::render_svg_thumbnail(&job.path, target_size, job.options.dark_svg_previews)?
        }
    };
    Ok(image.thumbnail(target_size, target_size))
}

#[cfg(target_os = "windows")]
fn render_video_thumbnail(path: &Path, size: u32) -> Result<image::DynamicImage, String> {
    super::windows::render_video_thumbnail(path, size)
}

#[cfg(not(target_os = "windows"))]
fn render_video_thumbnail(_path: &Path, _size: u32) -> Result<image::DynamicImage, String> {
    Err("Video thumbnails are not supported on this platform".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory() -> std::path::PathBuf {
        let mut nonce = [0; 8];
        getrandom::fill(&mut nonce).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "stratum-thumbnail-write-{:016x}",
            u64::from_le_bytes(nonce)
        ));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn failed_thumbnail_encoding_leaves_no_cache_file() {
        let dir = test_directory();
        let target = dir.join("test.webp");

        let failed = publish_thumbnail(&target, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("encoding failed"))
        });
        let count_after_failure = fs::read_dir(&dir).unwrap().count();
        let succeeded = publish_thumbnail(&target, |file| file.write_all(b"complete"));
        let contents = fs::read(&target);
        fs::remove_dir_all(dir).unwrap();

        assert_eq!(failed.unwrap_err().to_string(), "encoding failed");
        assert_eq!(count_after_failure, 0);
        assert_eq!(succeeded.unwrap(), 8);
        assert_eq!(contents.unwrap(), b"complete");
    }

    #[test]
    fn cached_svg_preserves_translucent_colors_in_both_themes() {
        let dir = test_directory();
        let source = dir.join("colors.svg");
        fs::write(
            &source,
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="1">
            <rect width="1" height="1" fill="red" opacity="0.5"/>
            <rect x="1" width="1" height="1" fill="cyan" opacity="0.25"/>
            <rect x="2" width="1" height="1" fill="blue"/>
        </svg>"#,
        )
        .unwrap();
        for dark_svg_previews in [false, true] {
            let job = ThumbJob {
                id: String::new(),
                path: source.clone(),
                cache_stem: dir.join(format!("preview-{dark_svg_previews}")),
                options: super::super::ThumbOptions {
                    size: 4,
                    quality: 80,
                    allow_videos: false,
                    allow_svgs: true,
                    dark_svg_previews,
                    cache_mb: 32,
                },
                kind: ThumbKind::Svg,
            };
            let cached = render_thumbnail(&job).unwrap();
            // Transparent thumbnails stay lossless WebP.
            assert_eq!(cached.path.extension().unwrap(), "webp");
            let pixels = image::open(cached.path).unwrap().into_rgba8();
            assert_eq!(pixels.get_pixel(0, 0).0, [255, 0, 0, 128]);
            assert_eq!(pixels.get_pixel(1, 0).0, [0, 255, 255, 64]);
            assert_eq!(pixels.get_pixel(2, 0).0, [0, 0, 255, 255]);
            assert_eq!(pixels.get_pixel(3, 0).0, [0, 0, 0, 0]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn deleted_cached_thumbnail_is_regenerated_on_request() {
        let dir = test_directory();
        let source = dir.join("source.png");
        image::RgbImage::from_pixel(5, 5, image::Rgb([11, 23, 37]))
            .save(&source)
            .unwrap();
        let job = ThumbJob {
            id: "generated".into(),
            path: source,
            cache_stem: dir.join("cache").join("generated"),
            options: super::super::ThumbOptions {
                size: 4,
                quality: 80,
                allow_videos: false,
                allow_svgs: false,
                dark_svg_previews: false,
                cache_mb: 32,
            },
            kind: ThumbKind::Image,
        };
        // An opaque image is cached as JPEG.
        let thumb_path = job.cache_stem.with_extension("jpg");
        assert!(render_thumbnail(&job).unwrap().added_bytes > 0);
        assert_eq!(
            image::guess_format(&fs::read(&thumb_path).unwrap()).unwrap(),
            image::ImageFormat::Jpeg
        );
        assert_eq!(render_thumbnail(&job).unwrap().added_bytes, 0);

        fs::remove_file(&thumb_path).unwrap();
        assert!(cache::cached_thumbnail(&job.cache_stem).is_none());
        assert!(render_thumbnail(&job).unwrap().added_bytes > 0);
        assert!(cache::has_thumbnail(&thumb_path));
        fs::remove_dir_all(&dir).unwrap();
    }
}
