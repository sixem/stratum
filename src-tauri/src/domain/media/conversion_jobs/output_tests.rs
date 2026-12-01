// Pause the transaction between encoding and publication to model filesystem races.
use super::{video, Fixture};
use crate::domain::media::conversion_jobs::output::ConversionOutput;
use std::fs;

#[test]
fn replace_uses_the_exact_input_and_output_names() {
    use crate::domain::media::conversion_jobs::convert_items;

    let fixture = Fixture::new();
    let input = fixture.0.join("photo.png\u{a0}");
    let output = fixture.0.join("result.png\u{a0}");
    let other_input = fixture.0.join("photo.png");
    let other_output = fixture.0.join("result.png");
    let photo = image::RgbImage::from_pixel(1, 1, image::Rgb([17, 53, 89]));
    photo
        .save_with_format(&input, image::ImageFormat::Png)
        .unwrap();
    fs::write(&other_input, b"unselected source").unwrap();
    fs::write(&other_output, b"unselected destination").unwrap();
    let item = serde_json::from_value(serde_json::json!({
        "kind": "image", "sourcePath": input, "destinationPath": output,
        "deleteSourceAfterSuccess": true, "options": { "format": "png" }
    }))
    .unwrap();
    let report = convert_items(vec![item], None, None).unwrap();
    assert_eq!(
        (report.converted, report.failed),
        (1, 0),
        "{:?}",
        report.failures
    );
    assert_eq!(
        report.destination.target().unwrap().entry_path.as_ref(),
        Some(&output)
    );
    assert_eq!(
        image::load_from_memory(&fs::read(output).unwrap())
            .unwrap()
            .to_rgb8(),
        photo
    );
    assert!(!input.exists());
    assert_eq!(fs::read(other_input).unwrap(), b"unselected source");
    assert_eq!(fs::read(other_output).unwrap(), b"unselected destination");
}

#[test]
fn a_replaced_input_survives_a_pending_replace() {
    let fixture = Fixture::new();
    let input = fixture.0.join("original.mkv");
    let output = fixture.0.join("original.mp4");
    let old = fixture.0.join("previous.mkv");
    fs::write(&input, b"before").unwrap();
    let stage = ConversionOutput::prepare(&video(&input, &output, "mp4", true, true)).unwrap();
    fs::write(&stage.payload, b"encoded").unwrap();
    fs::rename(&input, &old).unwrap();
    fs::write(&input, b"latest").unwrap();
    assert!(stage
        .commit()
        .unwrap_err()
        .contains("changed during conversion"));
    assert_eq!(fs::read(&input).unwrap(), b"latest");
    assert_eq!(fs::read(&old).unwrap(), b"before");
    assert!(!output.exists());
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[test]
fn a_destination_created_during_encoding_is_never_overwritten() {
    let fixture = Fixture::new();
    let input = fixture.0.join("original.mkv");
    let output = fixture.0.join("original.mp4");
    fs::write(&input, b"before").unwrap();
    let stage = ConversionOutput::prepare(&video(&input, &output, "mp4", true, true)).unwrap();
    fs::write(&stage.payload, b"encoded").unwrap();
    fs::write(&output, b"new file").unwrap();
    assert!(stage.commit().is_err());
    assert_eq!(fs::read(&input).unwrap(), b"before");
    assert_eq!(fs::read(&output).unwrap(), b"new file");
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[test]
fn a_new_directory_replacing_the_target_survives_rollback() {
    let fixture = Fixture::new();
    let input = fixture.0.join("original.mov");
    let output = fixture.0.join("original.mp4");
    fs::write(&input, b"source").unwrap();
    fs::write(&output, b"former").unwrap();
    let stage = ConversionOutput::prepare(&video(&input, &output, "mp4", true, true)).unwrap();
    fs::write(&stage.payload, b"encoded").unwrap();
    fs::rename(&output, fixture.0.join("previous.mp4")).unwrap();
    fs::create_dir(&output).unwrap();
    fs::write(output.join("new child"), b"mine").unwrap();
    assert!(stage.commit().is_err());
    assert_eq!(fs::read(&input).unwrap(), b"source");
    assert_eq!(fs::read(output.join("new child")).unwrap(), b"mine");
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 3);
}

#[test]
fn two_jobs_have_distinct_output_files_and_can_publish_only_once() {
    let fixture = Fixture::new();
    let input = fixture.0.join("original.mkv");
    let output = fixture.0.join("original.mp4");
    fs::write(&input, b"input").unwrap();
    let item = video(&input, &output, "mp4", true, false);
    let first = ConversionOutput::prepare(&item).unwrap();
    let second = ConversionOutput::prepare(&item).unwrap();
    assert_ne!(first.payload, second.payload);
    fs::write(&first.payload, b"first").unwrap();
    fs::write(&second.payload, b"second").unwrap();
    assert_eq!(first.commit().unwrap(), None);
    assert!(second.commit().is_err());
    assert_eq!(fs::read(&output).unwrap(), b"first");
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[cfg(windows)]
#[test]
fn streams_on_an_overwrite_destination_or_added_during_encoding_preserve_both_originals() {
    let fixture = Fixture::new();
    let input = fixture.0.join("original.mov");
    let output = fixture.0.join("original.mp4");
    fs::write(&input, b"input").unwrap();
    fs::write(&output, b"existing output").unwrap();
    let item = video(&input, &output, "mp4", true, true);
    let notes = format!("{}:notes", output.display());
    fs::write(&notes, b"annotations").unwrap();
    let error = ConversionOutput::prepare(&item)
        .err()
        .expect("must keep existing output");
    assert!(error.contains("named data streams"));
    assert_eq!(fs::read(&notes).unwrap(), b"annotations");
    fs::remove_file(&notes).unwrap();

    let stage = ConversionOutput::prepare(&item).unwrap();
    fs::write(&stage.payload, b"converted").unwrap();
    fs::write(&notes, b"new annotations").unwrap();
    assert!(stage.commit().unwrap_err().contains("named data streams"));
    assert_eq!(fs::read(&notes).unwrap(), b"new annotations");
    assert_eq!(fs::read(&input).unwrap(), b"input");
    assert_eq!(fs::read(&output).unwrap(), b"existing output");
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[cfg(windows)]
#[test]
fn a_stream_added_after_publication_preserves_the_backup_and_reports_its_path() {
    use crate::domain::filesystem::staging::StageDirectory;
    use crate::domain::media::conversion_jobs::output::{cleanup_backups, Original};
    let fixture = Fixture::new();
    let output = fixture.0.join("photo.png");
    let stage = StageDirectory::beside(&output, "conversion-backup").unwrap();
    let backup = stage.path.join("original");
    fs::write(&backup, b"original").unwrap();
    let original = Original::open(&backup).unwrap();
    fs::write(&output, b"published").unwrap();
    let notes = format!("{}:notes", backup.display());
    fs::write(&notes, b"late stream").unwrap();
    let warning = cleanup_backups(&output, vec![(original, stage)]).unwrap();
    assert!(warning.contains(backup.to_str().unwrap()));
    assert_eq!(fs::read(&backup).unwrap(), b"original");
    assert_eq!(fs::read(notes).unwrap(), b"late stream");
    assert_eq!(fs::read(output).unwrap(), b"published");
}

#[cfg(windows)]
#[test]
fn final_stream_check_can_cancel_deletion_after_the_file_is_delete_pending() {
    use crate::domain::filesystem::file_identity::{
        open_regular_for_removal, remove_by_handle_checked,
        streams::{named_streams, NamedStreams},
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    let fixture = Fixture::new();
    let backup = fixture.0.join("original");
    let notes = format!("{}:notes", backup.display());
    fs::write(&backup, b"original").unwrap();
    let file = open_regular_for_removal(&backup, FILE_SHARE_READ).unwrap();
    assert_eq!(named_streams(&file).unwrap(), NamedStreams::None);
    fs::write(&notes, b"racing stream").unwrap();
    let result = remove_by_handle_checked(&file, || {
        assert_eq!(named_streams(&file)?, NamedStreams::Other);
        Err(std::io::Error::other("keep backup"))
    });
    assert_eq!(result.unwrap_err().to_string(), "keep backup");
    drop(file);
    assert_eq!(fs::read(backup).unwrap(), b"original");
    assert_eq!(fs::read(notes).unwrap(), b"racing stream");
}

#[cfg(windows)]
#[test]
fn cleanup_of_a_locked_backup_reports_its_location_and_leaves_the_published_file() {
    use crate::domain::filesystem::staging::StageDirectory;
    use crate::domain::media::conversion_jobs::output::{cleanup_backups, Original};
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

    let fixture = Fixture::new();
    let input = fixture.0.join("original.mov");
    let output = fixture.0.join("original.mp4");
    let stage = StageDirectory::beside(&input, "conversion-backup").unwrap();
    let backup = stage.path.join("original");
    fs::write(&backup, b"original").unwrap();
    fs::write(&output, b"converted").unwrap();
    let lock = fs::File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&backup)
        .unwrap();
    let original = Original::open(&backup).unwrap();
    let warning = cleanup_backups(&output, vec![(original, stage)]).expect("cleanup warning");
    drop(lock);
    assert!(warning.contains(backup.to_str().unwrap()));
    assert_eq!(fs::read(&output).unwrap(), b"converted");
    assert_eq!(fs::read(&backup).unwrap(), b"original");
}
