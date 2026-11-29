// Image metadata + conversion helpers for future UI features.
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, ImageEncoder, ImageFormat};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufWriter, Seek, Write};
use std::path::Path;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub format: Option<String>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageTargetFormat {
    Jpeg,
    Png,
    Webp,
    Bmp,
    Gif,
    Tiff,
    Ico,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageConvertOptions {
    pub format: ImageTargetFormat,
    pub quality: Option<u8>,
    pub overwrite: Option<bool>,
}

pub fn get_image_info(path: String) -> Result<ImageInfo, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Empty path".to_string());
    }
    let source = Path::new(trimmed);
    if !source.exists() {
        return Err("File does not exist".to_string());
    }
    if source.is_dir() {
        return Err("Path is a folder".to_string());
    }

    let reader = open_image_reader(source)?;
    let format = reader.format().map(format_label);
    let (width, height) = reader.into_dimensions().map_err(|err| err.to_string())?;

    Ok(ImageInfo {
        path: trimmed.to_string(),
        width,
        height,
        format,
    })
}

pub fn convert_image(
    path: String,
    destination: String,
    options: ImageConvertOptions,
) -> Result<(), String> {
    let source_path = path.trim();
    let destination_path = destination.trim();
    if source_path.is_empty() {
        return Err("Empty source path".to_string());
    }
    if destination_path.is_empty() {
        return Err("Empty destination path".to_string());
    }

    let source = Path::new(source_path);
    if !source.exists() {
        return Err("Source does not exist".to_string());
    }
    if source.is_dir() {
        return Err("Source is a folder".to_string());
    }

    let target = Path::new(destination_path);
    let overwrite = options.overwrite.unwrap_or(false);
    if target.exists() && !overwrite {
        return Err("Destination already exists".to_string());
    }
    if let Some(parent) = target.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
    }

    // Decode by sniffing file bytes instead of trusting the extension table.
    // This keeps JPEG variants like `.jfif` working the same as `.jpg`/`.jpeg`.
    let image = open_decoded_image(source)?;
    let file = if overwrite {
        fs::File::create(target).map_err(|err| err.to_string())?
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map_err(|err| err.to_string())?
    };
    encode_image(&image, file, &options)
}

fn encode_image(
    image: &image::DynamicImage,
    output: impl Write + Seek,
    options: &ImageConvertOptions,
) -> Result<(), String> {
    let quality = options.quality.unwrap_or(82).clamp(1, 100);
    let mut writer = BufWriter::new(output);
    match options.format {
        ImageTargetFormat::Png => {
            // PNG is lossless, so this "quality" value is mapped to compression level:
            // lower quality => stronger compression (smaller files, slower encode),
            // higher quality => lighter compression (larger files, faster encode).
            let rgba = image.to_rgba8();
            let (compression, filter) = map_png_quality(quality);
            let encoder = PngEncoder::new_with_quality(&mut writer, compression, filter);
            encoder
                .write_image(rgba.as_raw(), rgba.width(), rgba.height(), ColorType::Rgba8)
                .map_err(|err| err.to_string())?;
        }
        _ => {
            let output = match options.format {
                ImageTargetFormat::Jpeg => image::ImageOutputFormat::Jpeg(quality),
                ImageTargetFormat::Webp => image::ImageOutputFormat::WebP,
                ImageTargetFormat::Bmp => image::ImageOutputFormat::Bmp,
                ImageTargetFormat::Gif => image::ImageOutputFormat::Gif,
                ImageTargetFormat::Tiff => image::ImageOutputFormat::Tiff,
                ImageTargetFormat::Ico => image::ImageOutputFormat::Ico,
                ImageTargetFormat::Png => unreachable!(),
            };
            image
                .write_to(&mut writer, output)
                .map_err(|err| err.to_string())?;
        }
    }
    writer.flush().map_err(|err| err.to_string())
}

fn map_png_quality(quality: u8) -> (CompressionType, FilterType) {
    // Keep one simple, predictable ladder that matches the UI slider semantics.
    if quality <= 35 {
        (CompressionType::Best, FilterType::Adaptive)
    } else if quality <= 70 {
        (CompressionType::Default, FilterType::Adaptive)
    } else {
        (CompressionType::Fast, FilterType::Adaptive)
    }
}

fn open_image_reader(
    source: &Path,
) -> Result<image::io::Reader<std::io::BufReader<fs::File>>, String> {
    image::io::Reader::open(source)
        .map_err(|err| err.to_string())?
        .with_guessed_format()
        .map_err(|err| err.to_string())
}

fn open_decoded_image(source: &Path) -> Result<image::DynamicImage, String> {
    open_image_reader(source)?
        .decode()
        .map_err(|err| err.to_string())
}

fn format_label(format: ImageFormat) -> String {
    match format {
        image::ImageFormat::Png => "png",
        image::ImageFormat::Jpeg => "jpeg",
        image::ImageFormat::WebP => "webp",
        image::ImageFormat::Bmp => "bmp",
        image::ImageFormat::Gif => "gif",
        image::ImageFormat::Tiff => "tiff",
        image::ImageFormat::Ico => "ico",
        _ => "unknown",
    }
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn small_bmp_reports_a_failed_final_write() {
        let image = image::DynamicImage::new_rgb8(1, 1);
        let options = ImageConvertOptions {
            format: ImageTargetFormat::Bmp,
            quality: None,
            overwrite: None,
        };
        let mut output = Cursor::new(Vec::new());
        encode_image(&image, &mut output, &options).unwrap();
        assert!(output.get_ref().starts_with(b"BM"));
        // The complete image fits in BufWriter, but the underlying destination is full.
        assert!(encode_image(&image, Cursor::new(&mut [][..]), &options).is_err());
    }
}
