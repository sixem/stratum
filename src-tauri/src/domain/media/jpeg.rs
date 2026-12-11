// Share JPEG decoding and display orientation between conversion and scaled thumbnails.
use image::{error::DecodingError, io::Limits, DynamicImage, ImageError, ImageFormat, ImageResult};
use jpeg_decoder::{CodingProcess, Decoder, PixelFormat};
use std::io::Read;

pub(crate) fn thumbnail(reader: impl Read, size: u32, limits: Limits) -> ImageResult<DynamicImage> {
    let (image, (width, height)) = decode(reader, Some(size), limits)?;
    // DCT scaling rounds each dimension up. Use the original aspect ratio, including for panoramas.
    let ratio = f64::from(size) / f64::from(width.max(height));
    let fit = |length| ((f64::from(length) * ratio).round() as u32).max(1);
    Ok(image.thumbnail_exact(fit(width), fit(height)))
}

pub(super) fn full_image(reader: impl Read) -> ImageResult<DynamicImage> {
    decode(reader, None, Limits::default()).map(|(image, _)| image)
}

fn decode(
    reader: impl Read,
    size: Option<u32>,
    mut limits: Limits,
) -> ImageResult<(DynamicImage, (u32, u32))> {
    let mut decoder = Decoder::new(reader);
    let invalid =
        || ImageError::Decoding(DecodingError::from_format_hint(ImageFormat::Jpeg.into()));
    let jpeg_error =
        |error| ImageError::Decoding(DecodingError::new(ImageFormat::Jpeg.into(), error));
    decoder.read_info().map_err(jpeg_error)?;
    let info = decoder.info().ok_or_else(invalid)?;
    let original = (u32::from(info.width), u32::from(info.height));
    limits.check_dimensions(original.0, original.1)?;
    // Progressive files can keep full-image coefficients even with a scaled output.
    // Apply the reader's original-image allocation check before changing decoder dimensions.
    // image's JPEG decoder exposes CMYK files as RGB.
    let bytes_per_pixel = if info.pixel_format == PixelFormat::CMYK32 {
        3
    } else {
        info.pixel_format.pixel_bytes()
    };
    let original_bytes = u64::from(info.width) * u64::from(info.height) * bytes_per_pixel as u64;
    limits.reserve(original_bytes)?;
    // Predictive lossless JPEG uses the full-resolution raster and has no DCT to scale.
    let (width, height) =
        if let Some(size) = size.filter(|_| info.coding_process != CodingProcess::Lossless) {
            let bound = size.min(u32::from(u16::MAX)) as u16;
            decoder.scale(bound, bound).map_err(jpeg_error)?
        } else {
            (info.width, info.height)
        };
    let (width, height) = (u32::from(width), u32::from(height));
    let pixels = decoder.decode().map_err(jpeg_error)?;
    let expected_bytes =
        u64::from(width) * u64::from(height) * info.pixel_format.pixel_bytes() as u64;
    if pixels.len() as u64 != expected_bytes {
        return Err(invalid());
    }
    let orientation = decoder.exif_data().and_then(exif_orientation).unwrap_or(1);
    drop(decoder);
    let image = match info.pixel_format {
        PixelFormat::L8 => image::GrayImage::from_raw(width, height, pixels)
            .map(|image| DynamicImage::ImageLuma8(orient(image, orientation))),
        PixelFormat::RGB24 => image::RgbImage::from_raw(width, height, pixels)
            .map(|image| DynamicImage::ImageRgb8(orient(image, orientation))),
        PixelFormat::L16 => {
            let samples = pixels
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_ne_bytes(*p))
                .collect();
            image::ImageBuffer::from_raw(width, height, samples)
                .map(|image| DynamicImage::ImageLuma16(orient(image, orientation)))
        }
        PixelFormat::CMYK32 => {
            // Match image's CMYK-to-RGB conversion for both prints and ordinary photos.
            let rgb = pixels
                .as_chunks::<4>()
                .0
                .iter()
                .flat_map(|p| {
                    let k = 255 - u16::from(p[3]);
                    [p[0], p[1], p[2]].map(|ink| ((255 - u16::from(ink)) * k / 255) as u8)
                })
                .collect();
            image::RgbImage::from_raw(width, height, rgb)
                .map(|image| DynamicImage::ImageRgb8(orient(image, orientation)))
        }
    };
    let display_size = if (5..=8).contains(&orientation) {
        (original.1, original.0)
    } else {
        original
    };
    Ok((image.ok_or_else(invalid)?, display_size))
}

// Byte-order-aware readers for the two integer sizes in a TIFF header.
type ReadU16 = fn([u8; 2]) -> u16;
type ReadU32 = fn([u8; 4]) -> u32;

// The JPEG decoder exposes the TIFF payload. Only IFD0 describes the main image.
fn exif_orientation(exif: &[u8]) -> Option<u16> {
    let (short, long): (ReadU16, ReadU32) = match exif.get(..4)? {
        b"II\x2a\x00" => (u16::from_le_bytes, u32::from_le_bytes),
        b"MM\x00\x2a" => (u16::from_be_bytes, u32::from_be_bytes),
        _ => return None,
    };
    let offset = long(exif.get(4..8)?.try_into().ok()?) as usize;
    let directory = exif.get(offset..)?;
    let count = short(directory.get(..2)?.try_into().ok()?) as usize;
    for entry in directory[2..].as_chunks::<12>().0.iter().take(count) {
        // Orientation is one SHORT stored inline in the directory entry.
        if short([entry[0], entry[1]]) == 0x0112
            && short([entry[2], entry[3]]) == 3
            && long(entry[4..8].try_into().ok()?) == 1
        {
            return Some(short([entry[8], entry[9]]));
        }
    }
    None
}

fn orient<P: image::Pixel + 'static>(
    mut pixels: image::ImageBuffer<P, Vec<P::Subpixel>>,
    orientation: u16,
) -> image::ImageBuffer<P, Vec<P::Subpixel>> {
    use image::imageops::*;
    match orientation {
        2 => flip_horizontal_in_place(&mut pixels),
        3 => rotate180_in_place(&mut pixels),
        4 => flip_vertical_in_place(&mut pixels),
        5..=7 => {
            pixels = rotate90(&pixels);
            if orientation == 5 {
                flip_horizontal_in_place(&mut pixels);
            } else if orientation == 7 {
                flip_vertical_in_place(&mut pixels);
            }
        }
        8 => return rotate270(&pixels),
        _ => {}
    }
    pixels
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::GenericImageView;
    use std::io::Cursor;

    fn photo(width: u32, height: u32) -> Vec<u8> {
        let mut jpeg = Cursor::new(Vec::new());
        let photo = image::RgbImage::from_pixel(width, height, image::Rgb([200, 41, 72]));
        DynamicImage::ImageRgb8(photo)
            .write_to(&mut jpeg, ImageFormat::Jpeg)
            .unwrap();
        jpeg.into_inner()
    }

    #[test]
    fn decodes_at_one_eighth_and_fits_the_original_aspect() {
        for (width, height, expected) in [(513, 169, (64, 21)), (169, 513, (21, 64))] {
            let bytes = photo(width, height);
            let (decoded, original) =
                decode(Cursor::new(&bytes), Some(64), Limits::default()).unwrap();
            assert_eq!(original, (width, height));
            assert_eq!(
                decoded.dimensions(),
                (width.div_ceil(8), height.div_ceil(8))
            );
            let thumb = thumbnail(Cursor::new(&bytes), 64, Limits::default()).unwrap();
            assert_eq!(thumb.dimensions(), expected);
            assert!(thumb.get_pixel(0, 0)[0] > 190);
        }
    }

    #[test]
    fn scaled_decode_still_checks_original_dimensions_and_bytes() {
        let bytes = photo(513, 169);
        let mut limits = Limits::default();
        limits.max_image_width = Some(512);
        assert!(matches!(
            thumbnail(Cursor::new(&bytes), 64, limits),
            Err(ImageError::Limits(_))
        ));
        let mut limits = Limits::default();
        limits.max_alloc = Some(32 * 1024);
        assert!(matches!(
            thumbnail(Cursor::new(&bytes), 64, limits),
            Err(ImageError::Limits(_))
        ));
    }
}
