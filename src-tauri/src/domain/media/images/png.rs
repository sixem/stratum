// Recompress PNG samples directly, including packed palette indices and 16-bit channels.
use super::copy_encoded;
use image::{codecs::png::PngDecoder, io::Limits, DynamicImage, ImageDecoder};
use std::io::{BufWriter, Read, Seek, Write};

pub(super) fn recompress(
    mut input: impl Read + Seek,
    output: impl Write,
    quality: u8,
) -> Result<(), String> {
    let mut limits = Limits::default();
    let png_limits = png::Limits {
        bytes: usize::try_from(limits.max_alloc.unwrap_or(u64::MAX)).unwrap_or(usize::MAX),
    };
    let mut reader = png::Decoder::new_with_limits(&mut input, png_limits)
        .read_info()
        .map_err(|err| err.to_string())?;
    let bytes = reader.output_buffer_size();
    limits
        .reserve(bytes as u64)
        .map_err(|err| err.to_string())?;
    let mut samples = vec![0; bytes];
    reader
        .next_frame(&mut samples)
        .map_err(|err| err.to_string())?;
    if let Some(animation) = reader.info().animation_control {
        // APNG may have a separate default image before the first animation frame.
        let already_read = u32::from(reader.info().frame_control.is_some());
        for _ in already_read..animation.num_frames {
            reader
                .next_frame(&mut samples)
                .map_err(|err| err.to_string())?;
        }
        reader.finish().map_err(|err| err.to_string())?;
        drop(reader);
        return copy_encoded(input, output);
    }
    reader.finish().map_err(|err| err.to_string())?;
    let mut info = reader.info().clone();
    // next_frame returns deinterlaced samples, which the encoder writes in row order.
    info.interlaced = false;
    let mut encoder =
        png::Encoder::with_info(BufWriter::new(output), info).map_err(|err| err.to_string())?;
    let compression = match quality {
        0..=35 => png::Compression::Best,
        36..=70 => png::Compression::Default,
        _ => png::Compression::Fast,
    };
    encoder.set_compression(compression);
    encoder.set_adaptive_filter(png::AdaptiveFilterType::Adaptive);
    let mut writer = encoder.write_header().map_err(|err| err.to_string())?;
    writer
        .write_image_data(&samples)
        .map_err(|err| err.to_string())?;
    writer.finish().map_err(|err| err.to_string())
}

pub(super) fn decode_static(input: impl Read) -> Result<DynamicImage, String> {
    let mut limits = Limits::default();
    let mut decoder =
        PngDecoder::with_limits(input, limits.clone()).map_err(|err| err.to_string())?;
    if decoder.is_apng() {
        return Err("This conversion would discard the PNG animation. Choose Create new to keep the original.".into());
    }
    limits
        .reserve(decoder.total_bytes())
        .map_err(|err| err.to_string())?;
    decoder.set_limits(limits).map_err(|err| err.to_string())?;
    DynamicImage::from_decoder(decoder).map_err(|err| err.to_string())
}
