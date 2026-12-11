// Exercise the Replace and Create new payloads through the same staging job as Work.
use super::Fixture;
use crate::domain::filesystem::transfer::recovery::OverwriteJournal;
use crate::domain::media::conversion_jobs::{convert_items, ConversionReport};
use image::codecs::gif::{GifDecoder, GifEncoder, Repeat};
use image::{AnimationDecoder, Delay, Frame, Rgba, RgbaImage};
use serde_json::json;
use std::fs::{self, File};
use std::path::Path;

fn convert(source: &Path, destination: &Path, format: &str, replace: bool) -> ConversionReport {
    let item = serde_json::from_value(json!({
        "kind": "image", "sourcePath": source, "destinationPath": destination,
        "deleteSourceAfterSuccess": replace && source != destination,
        "options": { "format": format, "quality": 100, "overwrite": replace && source == destination }
    })).unwrap();
    convert_items(&OverwriteJournal::for_test(), vec![item], None, None).unwrap()
}

#[test]
fn jpeg_conversion_applies_each_display_orientation_once() {
    let dir = Fixture::new();
    let input = dir.0.join("photo.jpg");
    let png = dir.0.join("photo.png");
    let shades = [20u8, 72, 144, 228];
    let pixels = image::GrayImage::from_fn(80, 32, |x, y| {
        image::Luma([shades[usize::from(x >= 40) + 2 * usize::from(y >= 16)]])
    });
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100)
        .encode_image(&pixels)
        .unwrap();
    let orders = [
        [0, 1, 2, 3],
        [1, 0, 3, 2],
        [3, 2, 1, 0],
        [2, 3, 0, 1],
        [0, 2, 1, 3],
        [2, 0, 3, 1],
        [3, 1, 2, 0],
        [1, 3, 0, 2],
    ];
    for (index, order) in orders.into_iter().enumerate() {
        let orientation = index as u8 + 1;
        let mut tagged = vec![0xff, 0xd8, 0xff, 0xe1, 0, 34];
        tagged.extend_from_slice(b"Exif\0\0");
        if orientation.is_multiple_of(2) {
            tagged.extend_from_slice(b"MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01");
            tagged.extend_from_slice(&[0, orientation]);
        } else {
            tagged.extend_from_slice(b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
            tagged.extend_from_slice(&[orientation, 0]);
        }
        tagged.extend_from_slice(&[0; 6]); // Inline padding and end of the directory chain.
        tagged.extend_from_slice(&jpeg[2..]);
        fs::write(&input, &tagged).unwrap();
        let check = |path: &Path| {
            let output = image::open(path).unwrap().to_luma8();
            let (w, h) = output.dimensions();
            assert_eq!((w, h), if orientation >= 5 { (32, 80) } else { (80, 32) });
            for ((x, y), quadrant) in [(1, 1), (3, 1), (1, 3), (3, 3)].into_iter().zip(order) {
                let shade = output.get_pixel(w * x / 4, h * y / 4)[0];
                assert!(
                    shade.abs_diff(shades[quadrant]) <= 2,
                    "orientation {orientation} at {x},{y}"
                );
            }
        };
        assert_eq!(convert(&input, &png, "png", false).converted, 1);
        check(&png);
        assert_eq!(fs::read(&input).unwrap(), tagged);
        fs::remove_file(&png).unwrap();
        assert_eq!(convert(&input, &input, "jpeg", true).converted, 1);
        check(&input);
        assert_eq!(convert(&input, &input, "jpeg", true).converted, 1);
        check(&input);
    }
}

#[test]
fn multi_image_ico_requires_create_new_even_when_the_target_is_ico() {
    use image::codecs::ico::{IcoEncoder, IcoFrame};
    let dir = Fixture::new();
    let input = dir.0.join("app.ico");
    let output = dir.0.join("app.png");
    let red = RgbaImage::from_pixel(16, 16, Rgba([255, 0, 0, 255]));
    let blue = RgbaImage::from_pixel(32, 32, Rgba([0, 0, 255, 255]));
    let frame = |pixels: &RgbaImage| {
        IcoFrame::as_png(
            pixels.as_raw(),
            pixels.width(),
            pixels.height(),
            image::ColorType::Rgba8,
        )
        .unwrap()
    };
    IcoEncoder::new(File::create(&input).unwrap())
        .encode_images(&[frame(&red), frame(&blue)])
        .unwrap();
    let original = fs::read(&input).unwrap();
    for (path, format) in [(&input, "ico"), (&output, "png")] {
        let report = convert(&input, path, format, true);
        assert_eq!((report.converted, report.failed), (0, 1));
        assert!(report.failures[0].contains("Choose Create new"));
        assert_eq!(fs::read(&input).unwrap(), original);
        assert!(!output.exists());
    }
    assert_eq!(convert(&input, &output, "png", false).converted, 1);
    assert_eq!(image::open(&output).unwrap().to_rgba8(), blue);
    assert_eq!(fs::read(&input).unwrap(), original);
    fs::remove_file(&output).unwrap();
    IcoEncoder::new(File::create(&input).unwrap())
        .encode_images(&[frame(&red)])
        .unwrap();
    assert_eq!(convert(&input, &output, "png", true).converted, 1);
    assert_eq!(image::open(&output).unwrap().to_rgba8(), red);
    assert!(!input.exists());
}

#[test]
fn animated_webp_cannot_be_replaced_by_a_single_frame() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use image::codecs::webp::WebPDecoder;
    // Three lossless 2x2 frames (red, green, blue) with a 100 ms delay each.
    let bytes = STANDARD
        .decode(concat!(
            "UklGRrQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAD/////AABBTk1G",
            "KAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1G",
            "KAAAAAAAAAAAAAEAAAEAAGQAAABWUDhMDwAAAC8BQAAAB9D/iP4HIqL/AQBBTk1G",
            "KAAAAAAAAAAAAAEAAAEAAGQAAABWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA="
        ))
        .unwrap();
    let frames = WebPDecoder::new(&bytes[..])
        .unwrap()
        .into_frames()
        .collect_frames()
        .unwrap();
    assert_eq!(frames.len(), 3);
    let dir = Fixture::new();
    let input = dir.0.join("animated.webp");
    let output = dir.0.join("still.png");
    fs::write(&input, &bytes).unwrap();
    for (path, format) in [(&input, "webp"), (&output, "png")] {
        let report = convert(&input, path, format, true);
        assert_eq!((report.converted, report.failed), (0, 1));
        assert!(
            report.failures[0].contains("animated"),
            "{:?}",
            report.failures
        );
        assert_eq!(fs::read(&input).unwrap(), bytes);
        assert!(!output.exists());
    }
    assert_eq!(convert(&input, &output, "png", false).converted, 1);
    assert_eq!(
        image::open(&output).unwrap().to_rgba8(),
        *frames[0].buffer()
    );
    assert_eq!(fs::read(&input).unwrap(), bytes);
    let mut unflagged = bytes.clone();
    unflagged[20] &= !0x02;
    fs::write(&input, &unflagged).unwrap();
    assert_eq!(convert(&input, &input, "webp", true).failed, 1);
    assert_eq!(fs::read(&input).unwrap(), unflagged);
    let still = dir.0.join("still.webp");
    assert_eq!(convert(&output, &still, "webp", false).converted, 1);
    assert_eq!(convert(&still, &still, "webp", true).converted, 1);
}

#[test]
fn multipage_tiff_replacement_keeps_the_original_and_single_page_replacement_works() {
    use tiff::encoder::{colortype::Gray8, TiffEncoder};
    let dir = Fixture::new();
    let input = dir.0.join("pages.tif");
    let output = dir.0.join("first.png");
    let write_pages = |pages: &[u8]| {
        let mut encoder = TiffEncoder::new(File::create(&input).unwrap()).unwrap();
        for pixel in pages {
            encoder.write_image::<Gray8>(1, 1, &[*pixel]).unwrap();
        }
    };
    write_pages(&[35, 170]);
    let bytes = fs::read(&input).unwrap();
    for (path, format) in [(&input, "tiff"), (&output, "png")] {
        let report = convert(&input, path, format, true);
        assert_eq!((report.converted, report.failed), (0, 1));
        assert!(report.failures[0].contains("multiple images"));
        assert_eq!(fs::read(&input).unwrap(), bytes);
        assert!(!output.exists());
    }
    assert_eq!(convert(&input, &output, "png", false).converted, 1);
    assert_eq!(image::open(&output).unwrap().to_luma8().into_raw(), [35]);
    assert_eq!(fs::read(&input).unwrap(), bytes);
    write_pages(&[91]);
    assert_eq!(convert(&input, &input, "tiff", true).converted, 1);
    assert_eq!(image::open(&input).unwrap().to_luma8().into_raw(), [91]);
}

#[cfg(windows)]
#[test]
fn replacing_an_image_with_named_streams_keeps_it_in_place() {
    let dir = Fixture::new();
    let input = dir.0.join("photo.jpg");
    let output = dir.0.join("photo.png");
    image::RgbImage::new(2, 2).save(&input).unwrap();
    let original = fs::read(&input).unwrap();
    let notes = format!("{}:notes", input.display());
    fs::write(&notes, b"user notes").unwrap();
    for (path, format) in [(&input, "jpeg"), (&output, "png")] {
        let report = convert(&input, path, format, true);
        assert_eq!((report.converted, report.failed), (0, 1));
        assert!(report.failures[0].contains("named data streams"));
        assert_eq!(fs::read(&input).unwrap(), original);
        assert_eq!(fs::read(&notes).unwrap(), b"user notes");
        assert!(!output.exists());
    }
    assert_eq!(convert(&input, &output, "png", false).converted, 1);
    assert_eq!(fs::read(&notes).unwrap(), b"user notes");
}

#[test]
fn gif_replacement_keeps_all_frames_and_timing_and_refuses_a_still_output() {
    let dir = Fixture::new();
    let gif = dir.0.join("animated.gif");
    let png = dir.0.join("animated.png");
    {
        let mut encoder = GifEncoder::new(File::create(&gif).unwrap());
        encoder.set_repeat(Repeat::Finite(5)).unwrap();
        for (shade, millis) in [(0, 20), (80, 90), (255, 170)] {
            let pixels = RgbaImage::from_pixel(3, 2, Rgba([shade, 20, 30, 255]));
            encoder
                .encode_frame(Frame::from_parts(
                    pixels,
                    0,
                    0,
                    Delay::from_numer_denom_ms(millis, 1),
                ))
                .unwrap();
        }
    }
    let encoded = fs::read(&gif).unwrap();
    assert_eq!(convert(&gif, &gif, "gif", true).converted, 1);
    assert_eq!(fs::read(&gif).unwrap(), encoded);
    let frames = GifDecoder::new(File::open(&gif).unwrap())
        .unwrap()
        .into_frames();
    let values: Vec<_> = frames
        .map(|frame| {
            let frame = frame.unwrap();
            (
                frame.buffer().get_pixel(0, 0)[0],
                frame.delay().numer_denom_ms(),
            )
        })
        .collect();
    assert_eq!(values, [(0, (20, 1)), (80, (90, 1)), (255, (170, 1))]);
    let report = convert(&gif, &png, "png", true);
    assert_eq!((report.converted, report.failed), (0, 1));
    assert!(report.failures[0].contains("first GIF frame"));
    assert!(!png.exists());
    assert_eq!(fs::read(&gif).unwrap(), encoded);
    assert_eq!(convert(&gif, &png, "png", false).converted, 1);
    assert_eq!(
        image::open(&png).unwrap().to_rgba8()[(0, 0)],
        Rgba([0, 20, 30, 255])
    );
    assert_eq!(fs::read(&gif).unwrap(), encoded);

    let truncated = &encoded[..encoded.len() - 4];
    fs::write(&gif, truncated).unwrap();
    assert_eq!(convert(&gif, &gif, "gif", true).failed, 1);
    assert_eq!(fs::read(&gif).unwrap(), truncated);
}

#[test]
fn png_replacement_keeps_all_16_bit_samples_and_refuses_an_8_bit_target() {
    let dir = Fixture::new();
    let png = dir.0.join("ramp.png");
    let jpeg = dir.0.join("ramp.jpg");
    let levels: Vec<u16> = (0x4200..=0x42ff).collect();
    image::ImageBuffer::<image::Luma<u16>, _>::from_vec(256, 1, levels.clone())
        .unwrap()
        .save(&png)
        .unwrap();
    assert_eq!(convert(&png, &png, "png", true).converted, 1);
    let decoded = image::open(&png).unwrap();
    assert_eq!(decoded.color(), image::ColorType::L16);
    assert_eq!(decoded.into_luma16().into_raw(), levels);

    let original = fs::read(&png).unwrap();
    let report = convert(&png, &jpeg, "jpeg", true);
    assert_eq!((report.converted, report.failed), (0, 1));
    assert!(report.failures[0].contains("16-bit"));
    assert!(!jpeg.exists());
    assert_eq!(fs::read(&png).unwrap(), original);
    assert_eq!(convert(&png, &jpeg, "jpeg", false).converted, 1);
    assert_eq!(image::open(&jpeg).unwrap().width(), 256);
    assert_eq!(fs::read(&png).unwrap(), original);
}

#[test]
fn packed_palette_and_animated_pngs_retain_their_original_representation() {
    let dir = Fixture::new();
    let palette = dir.0.join("palette.png");
    let colors = [40, 0, 0, 80, 0, 0, 120, 0, 0, 160, 0, 0];
    {
        let mut encoder = png::Encoder::new(File::create(&palette).unwrap(), 4, 1);
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_depth(png::BitDepth::Two);
        encoder.set_palette(colors.to_vec());
        encoder.set_trns(vec![0, 120, 250]);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0b00011011]).unwrap();
        writer.finish().unwrap();
    }
    assert_eq!(convert(&palette, &palette, "png", true).converted, 1);
    let mut reader = png::Decoder::new(File::open(&palette).unwrap())
        .read_info()
        .unwrap();
    assert_eq!(reader.info().palette.as_deref(), Some(colors.as_slice()));
    assert_eq!(
        reader.info().trns.as_deref(),
        Some([0, 120, 250].as_slice())
    );
    let mut indices = [0];
    assert_eq!(
        reader.next_frame(&mut indices).unwrap().bit_depth,
        png::BitDepth::Two
    );
    assert_eq!(indices, [0b00011011]);

    let animation = dir.0.join("animated.png");
    let still = dir.0.join("animated.bmp");
    for separate_default in [false, true] {
        let mut encoder = png::Encoder::new(File::create(&animation).unwrap(), 1, 1);
        encoder.set_animated(2, 5).unwrap();
        encoder.set_sep_def_img(separate_default).unwrap();
        let mut writer = encoder.write_header().unwrap();
        if separate_default {
            writer.write_image_data(&[20]).unwrap();
        }
        writer.write_image_data(&[32]).unwrap();
        writer.write_image_data(&[64]).unwrap();
        writer.finish().unwrap();
        let original = fs::read(&animation).unwrap();
        assert_eq!(convert(&animation, &animation, "png", true).converted, 1);
        assert_eq!(convert(&animation, &still, "bmp", true).failed, 1);
        assert_eq!(fs::read(&animation).unwrap(), original);
        assert!(!still.exists());
    }
}
