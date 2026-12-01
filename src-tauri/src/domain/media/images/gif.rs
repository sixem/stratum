// GIF output has no adjustable encoder settings. Preserve the original stream
// to retain palettes, frame disposal, timing and loop count without requantizing.
use super::{copy_encoded, encode_image, ImageConvertOptions, ImageTargetFormat};
use image::{codecs::gif::GifDecoder, AnimationDecoder, DynamicImage, ImageDecoder};
use std::io::{Read, Seek, Write};

pub(super) fn convert(
    mut input: impl Read + Seek,
    output: impl Write + Seek,
    options: &ImageConvertOptions,
    replacing: bool,
) -> Result<(), String> {
    let mut decoder = GifDecoder::new(&mut input).map_err(|err| err.to_string())?;
    decoder
        .set_limits(Default::default())
        .map_err(|err| err.to_string())?;
    let mut frames = decoder.into_frames();
    let first = frames
        .next()
        .ok_or("The GIF contains no frames.")?
        .map_err(|err| err.to_string())?;
    if matches!(options.format, ImageTargetFormat::Gif) {
        drop(first);
        // Validate each frame before publishing, without collecting the animation in memory.
        for frame in frames {
            frame.map_err(|err| err.to_string())?;
        }
        return copy_encoded(input, output);
    }
    if replacing
        && frames
            .next()
            .transpose()
            .map_err(|err| err.to_string())?
            .is_some()
    {
        return Err("This conversion would keep only the first GIF frame. Choose Create new to keep the animation.".into());
    }
    encode_image(
        &DynamicImage::ImageRgba8(first.into_buffer()),
        output,
        options,
    )
}
