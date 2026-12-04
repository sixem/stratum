// Encoding for small preview images. Opaque images are saved as JPEG at the
// chosen quality. Only images with real transparency use WebP, because the
// image crate's WebP encoder is lossless and makes opaque photos several times larger.
use std::io::{self, Seek, Write};

use image::{DynamicImage, ImageOutputFormat};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ThumbnailEncoding {
    Jpeg,
    Webp,
}

impl ThumbnailEncoding {
    // Every encoding a cached thumbnail can have, most common first.
    pub(crate) const ALL: [Self; 2] = [Self::Jpeg, Self::Webp];

    pub(crate) fn for_image(image: &DynamicImage) -> Self {
        let transparent = image.color().has_alpha()
            && image.to_rgba8().pixels().any(|pixel| pixel.0[3] < u8::MAX);
        if transparent {
            Self::Webp
        } else {
            Self::Jpeg
        }
    }

    pub(crate) fn extension(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
        }
    }

    pub(crate) fn mime_type(self) -> &'static str {
        match self {
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
        }
    }
}

// Write `image` in an encoding chosen by `ThumbnailEncoding::for_image`.
pub(crate) fn encode_thumbnail<W: Write + Seek>(
    image: &DynamicImage,
    encoding: ThumbnailEncoding,
    quality: u8,
    writer: &mut W,
) -> io::Result<()> {
    let result = match encoding {
        ThumbnailEncoding::Webp => image.write_to(writer, ImageOutputFormat::WebP),
        // JPEG holds gray or RGB pixels only. Opaque alpha and deeper channels are dropped.
        ThumbnailEncoding::Jpeg => match image {
            DynamicImage::ImageLuma8(_) | DynamicImage::ImageRgb8(_) => {
                image.write_to(writer, ImageOutputFormat::Jpeg(quality))
            }
            _ => DynamicImage::ImageRgb8(image.to_rgb8())
                .write_to(writer, ImageOutputFormat::Jpeg(quality)),
        },
    };
    result.map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, RgbaImage};
    use std::io::Cursor;

    fn encode(image: DynamicImage) -> (ThumbnailEncoding, image::ImageFormat) {
        let mut bytes = Cursor::new(Vec::new());
        let encoding = ThumbnailEncoding::for_image(&image);
        encode_thumbnail(&image, encoding, 80, &mut bytes).unwrap();
        (encoding, image::guess_format(bytes.get_ref()).unwrap())
    }

    #[test]
    fn opaque_images_are_jpeg_even_with_an_alpha_channel() {
        let opaque = RgbaImage::from_pixel(4, 4, Rgba([10, 20, 30, 255]));
        assert_eq!(
            encode(DynamicImage::ImageRgba8(opaque)),
            (ThumbnailEncoding::Jpeg, image::ImageFormat::Jpeg)
        );
        assert_eq!(
            encode(DynamicImage::new_luma16(4, 4)),
            (ThumbnailEncoding::Jpeg, image::ImageFormat::Jpeg)
        );
    }

    #[test]
    fn transparent_images_keep_their_alpha_in_webp() {
        let mut image = RgbaImage::from_pixel(4, 4, Rgba([10, 20, 30, 255]));
        image.put_pixel(1, 1, Rgba([10, 20, 30, 128]));
        assert_eq!(
            encode(DynamicImage::ImageRgba8(image)),
            (ThumbnailEncoding::Webp, image::ImageFormat::WebP)
        );
    }
}
