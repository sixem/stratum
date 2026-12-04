// Check the WebP chunk headers before the still decoder can discard frames.
use image::{io::Reader, DynamicImage, ImageFormat};
use std::{
    fs::File,
    io::{BufReader, Read, Seek},
};

pub(super) fn decode_static(mut input: BufReader<File>) -> Result<DynamicImage, String> {
    let invalid = "Cannot verify the WebP container. Choose Create new to keep the original.";
    let animated = "This WebP is animated. Choose Create new to keep the original.";
    let mut riff = [0; 12];
    input.read_exact(&mut riff).map_err(|err| err.to_string())?;
    let size = u64::from(u32::from_le_bytes(riff[4..8].try_into().unwrap()));
    let file_size = input
        .get_ref()
        .metadata()
        .map_err(|err| err.to_string())?
        .len();
    if &riff[..4] != b"RIFF" || &riff[8..] != b"WEBP" || size + 8 != file_size {
        return Err(invalid.into());
    }
    let mut remaining = file_size.checked_sub(12).ok_or(invalid)?;
    while remaining > 0 {
        let mut header = [0; 8];
        input
            .read_exact(&mut header)
            .map_err(|err| err.to_string())?;
        let size = u64::from(u32::from_le_bytes(header[4..].try_into().unwrap()));
        let padded = size + (size % 2);
        remaining = remaining.checked_sub(8 + padded).ok_or(invalid)?;
        let mut skip = padded as i64;
        match &header[..4] {
            // Some decoders play frame chunks even when the VP8X flag is missing.
            b"ANIM" | b"ANMF" => return Err(animated.into()),
            b"VP8X" => {
                if size != 10 {
                    return Err(invalid.into());
                }
                let mut flags = [0];
                input
                    .read_exact(&mut flags)
                    .map_err(|err| err.to_string())?;
                if flags[0] & 0x02 != 0 {
                    return Err(animated.into());
                }
                skip -= 1;
            }
            _ => {}
        }
        if remaining > 0 {
            input.seek_relative(skip).map_err(|err| err.to_string())?;
        }
    }
    input.rewind().map_err(|err| err.to_string())?;
    Reader::with_format(input, ImageFormat::WebP)
        .decode()
        .map_err(|err| err.to_string())
}
