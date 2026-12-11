// Inspect data streams on the open Windows file or directory before retiring it.
use std::{fs::File, io, mem::offset_of, os::windows::io::AsRawHandle, ptr::null_mut};
use windows::Win32::System::SystemServices::FILE_NAMED_STREAMS;
use windows_sys::Win32::{
    Foundation::{ERROR_HANDLE_EOF, ERROR_INSUFFICIENT_BUFFER, ERROR_MORE_DATA},
    Storage::FileSystem::{
        FileStreamInfo, GetFileInformationByHandleEx, GetVolumeInformationByHandleW,
        FILE_STREAM_INFO,
    },
};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NamedStreams {
    None,
    AttachmentZone,
    Other,
}

pub(crate) fn named_streams(file: &File) -> io::Result<NamedStreams> {
    // More than enough for the unnamed stream and the Windows attachment marker.
    // Any larger result necessarily contains additional streams.
    #[repr(align(8))]
    struct StreamInfoBuffer([u8; 256]);
    let mut buffer = StreamInfoBuffer([0; 256]);
    let handle = file.as_raw_handle() as isize;
    let ok = unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileStreamInfo,
            buffer.0.as_mut_ptr().cast(),
            buffer.0.len() as u32,
        )
    };
    if ok == 0 {
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_HANDLE_EOF) => return Ok(NamedStreams::None),
            Some(ERROR_MORE_DATA | ERROR_INSUFFICIENT_BUFFER) => return Ok(NamedStreams::Other),
            _ => {}
        }
        // FAT and other filesystems without named streams can reject this query.
        let mut flags = 0;
        if unsafe {
            GetVolumeInformationByHandleW(
                handle,
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                null_mut(),
                0,
            )
        } != 0
            && flags & FILE_NAMED_STREAMS == 0
        {
            return Ok(NamedStreams::None);
        }
        return Err(error);
    }

    let mut bytes = &buffer.0[..];
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid Windows stream information",
        )
    };
    let mut found = NamedStreams::None;
    loop {
        let header = bytes
            .get(..offset_of!(FILE_STREAM_INFO, StreamName))
            .ok_or_else(invalid)?;
        let next = u32::from_ne_bytes(header[..4].try_into().unwrap()) as usize;
        let length = u32::from_ne_bytes(header[4..8].try_into().unwrap()) as usize;
        let name = bytes
            .get(header.len()..)
            .and_then(|tail| tail.get(..length))
            .ok_or_else(invalid)?;
        let units = name
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_ne_bytes(*pair));
        if !length.is_multiple_of(2) {
            return Err(invalid());
        }
        if units.clone().eq(":Zone.Identifier:$DATA".encode_utf16()) {
            found = NamedStreams::AttachmentZone;
        } else if !units.eq("::$DATA".encode_utf16()) {
            return Ok(NamedStreams::Other);
        }
        if next == 0 {
            return Ok(found);
        }
        if next < header.len() + length {
            return Err(invalid());
        }
        bytes = bytes.get(next..).ok_or_else(invalid)?;
    }
}

pub(crate) fn ensure_unnamed_only(file: &File) -> io::Result<()> {
    if named_streams(file)? != NamedStreams::None {
        return Err(io::Error::other(
            "SFTP cannot preserve this item's named data streams. The local item was kept.",
        ));
    }
    Ok(())
}
