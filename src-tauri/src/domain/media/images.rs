// Image inspection and encoding into the conversion job's private output.
mod gif;
mod png;
mod webp;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, ImageFormat};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, BufReader, BufWriter, Read, Seek, Write};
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
    if path.is_empty() {
        return Err("Empty path".to_string());
    }
    let source = Path::new(&path);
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
        path,
        width,
        height,
        format,
    })
}

pub(super) fn convert_image(
    source: &Path,
    destination: &Path,
    options: &ImageConvertOptions,
    replacing: bool,
) -> Result<(), String> {
    let reader = open_image_reader(source)?;
    let file = fs::File::create_new(destination).map_err(|err| err.to_string())?;
    let image = match reader.format() {
        Some(ImageFormat::Jpeg) => {
            super::jpeg::full_image(reader.into_inner()).map_err(|err| err.to_string())?
        }
        Some(ImageFormat::Gif) => {
            return gif::convert(reader.into_inner(), file, options, replacing)
        }
        Some(ImageFormat::Png) if matches!(options.format, ImageTargetFormat::Png) => {
            return png::recompress(reader.into_inner(), file, options.quality.unwrap_or(82));
        }
        Some(ImageFormat::Png) if replacing => png::decode_static(reader.into_inner())?,
        Some(ImageFormat::WebP) if replacing => webp::decode_static(reader.into_inner())?,
        Some(ImageFormat::Ico) if replacing => {
            // The decoder selects one directory entry, even for ICO-to-ICO output.
            let mut input = reader.into_inner();
            let mut header = [0; 6];
            input
                .read_exact(&mut header)
                .map_err(|err| err.to_string())?;
            if header[..4] != [0, 0, 1, 0] {
                return Err(
                    "Cannot verify the ICO directory. Choose Create new to keep the original."
                        .into(),
                );
            }
            if u16::from_le_bytes([header[4], header[5]]) > 1 {
                return Err(
                    "This ICO contains multiple images. Choose Create new to keep the original."
                        .into(),
                );
            }
            input.rewind().map_err(|err| err.to_string())?;
            image::io::Reader::with_format(input, ImageFormat::Ico)
                .decode()
                .map_err(|err| err.to_string())?
        }
        Some(ImageFormat::Tiff) if replacing => {
            let mut input = reader.into_inner();
            let mut pages =
                tiff::decoder::Decoder::new(&mut input).map_err(|err| err.to_string())?;
            // SubIFDs (tag 330) can hold additional images outside the main page chain.
            if pages.more_images()
                || pages
                    .find_tag(tiff::tags::Tag::Unknown(330))
                    .map_err(|err| err.to_string())?
                    .is_some()
            {
                return Err(
                    "This TIFF contains multiple images. Choose Create new to keep the original."
                        .into(),
                );
            }
            input.rewind().map_err(|err| err.to_string())?;
            image::io::Reader::with_format(input, ImageFormat::Tiff)
                .decode()
                .map_err(|err| err.to_string())?
        }
        _ => reader.decode().map_err(|err| err.to_string())?,
    };
    if matches!(
        image.color(),
        ColorType::L16 | ColorType::La16 | ColorType::Rgb16 | ColorType::Rgba16
    ) && !matches!(
        options.format,
        ImageTargetFormat::Png | ImageTargetFormat::Tiff
    ) {
        if replacing {
            return Err(
                "This format cannot keep 16-bit samples. Choose Create new to keep the original."
                    .into(),
            );
        }
        let eight_bit = if matches!(options.format, ImageTargetFormat::Jpeg) {
            image::DynamicImage::ImageRgb8(image.to_rgb8())
        } else {
            image::DynamicImage::ImageRgba8(image.to_rgba8())
        };
        return encode_image(&eight_bit, file, options);
    }
    encode_image(&image, file, options)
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
            let (compression, filter) = map_png_quality(quality);
            let encoder = PngEncoder::new_with_quality(&mut writer, compression, filter);
            image
                .write_with_encoder(encoder)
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

// Preserve an already encoded animation, including timing and loop/disposal metadata.
fn copy_encoded(mut input: impl Read + Seek, mut output: impl Write) -> Result<(), String> {
    input.rewind().map_err(|err| err.to_string())?;
    io::copy(&mut input, &mut output).map_err(|err| err.to_string())?;
    output.flush().map_err(|err| err.to_string())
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

fn open_image_reader(source: &Path) -> Result<image::io::Reader<BufReader<fs::File>>, String> {
    image::io::Reader::open(source)
        .map_err(|err| err.to_string())?
        .with_guessed_format()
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
