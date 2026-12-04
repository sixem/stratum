// Expire only the downloaded bytes and the attachment marker that Windows added at launch.
use super::Completed;
use crate::domain::filesystem::file_identity::{
    file_id, open_regular_for_removal, remove_by_handle,
    streams::{named_streams, NamedStreams},
};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read},
    os::windows::fs::OpenOptionsExt,
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ,
};

fn open_zone(path: &Path) -> io::Result<File> {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(stream)
}

fn zone_hash(file: &File) -> io::Result<String> {
    const MAX_ZONE_BYTES: u64 = 65536;
    let mut bytes = Vec::new();
    file.take(MAX_ZONE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_ZONE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Oversized attachment marker",
        ));
    }
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) fn attachment_zone_hash(path: &Path) -> Option<String> {
    open_zone(path).and_then(|file| zone_hash(&file)).ok()
}

pub(super) fn remove_unchanged_copy(path: &Path, record: &Completed) -> io::Result<bool> {
    let mut file = open_regular_for_removal(path, 0)?;
    if file.metadata()?.len() != record.size {
        return Ok(false);
    }
    let streams = named_streams(&file)?;
    let _zone_guard = match (&streams, &record.attachment_zone_sha256) {
        (NamedStreams::None, None) => None,
        (NamedStreams::AttachmentZone, Some(original)) => {
            let zone = open_zone(path)?;
            if file_id(&zone)? != file_id(&file)? || zone_hash(&zone)? != *original {
                return Ok(false);
            }
            Some(zone)
        }
        _ => return Ok(false),
    };
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    if format!("{:x}", hash.finalize()) != record.sha256 || named_streams(&file)? != streams {
        return Ok(false);
    }
    remove_by_handle(&file)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn expiration_preserves_user_streams_and_changes_to_the_attachment_marker() {
        let dir =
            std::env::temp_dir().join(format!("stratum-open-streams-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("document.txt");
        let notes = dir.join("document.txt:notes");
        let zone = dir.join("document.txt:Zone.Identifier");
        let mut record = Completed {
            filename: "document.txt".into(),
            size: 4,
            sha256: format!("{:x}", Sha256::digest(b"data")),
            attachment_zone_sha256: None,
            source: None,
        };
        fs::write(&path, b"data").unwrap();
        fs::write(&notes, b"user annotation").unwrap();
        assert!(!remove_unchanged_copy(&path, &record).unwrap());
        assert_eq!(fs::read(&notes).unwrap(), b"user annotation");
        fs::remove_file(&notes).unwrap();
        let long_name = dir.join(format!("document.txt:{}", "x".repeat(150)));
        fs::write(&long_name, b"private").unwrap();
        assert!(!remove_unchanged_copy(&path, &record).unwrap());
        fs::remove_file(long_name).unwrap();
        fs::write(&zone, b"[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        assert!(!remove_unchanged_copy(&path, &record).unwrap()); // Older download record.
        record.attachment_zone_sha256 = attachment_zone_hash(&path);
        assert!(record.attachment_zone_sha256.is_some());
        fs::write(&zone, b"user changed the marker").unwrap();
        assert!(!remove_unchanged_copy(&path, &record).unwrap());
        fs::write(&zone, b"[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        fs::write(&notes, b"").unwrap(); // Even an empty named stream belongs to the user.
        assert!(!remove_unchanged_copy(&path, &record).unwrap());
        fs::remove_file(&notes).unwrap();
        assert!(remove_unchanged_copy(&path, &record).unwrap());
        assert!(!path.exists());
        fs::remove_dir(dir).unwrap();
    }
}
