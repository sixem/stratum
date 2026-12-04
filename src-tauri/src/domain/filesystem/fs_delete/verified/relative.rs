// Open the enumerated child in the pinned parent, without following reparse points.
use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::mem::{size_of, MaybeUninit};
use std::os::windows::{
    ffi::OsStrExt,
    io::{AsRawHandle, FromRawHandle},
};
use std::path::Path;
use std::ptr;
use windows_sys::Wdk::{
    Foundation::OBJECT_ATTRIBUTES,
    Storage::FileSystem::{NtOpenFile, FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT},
};
use windows_sys::Win32::{
    Foundation::{RtlNtStatusToDosError, UNICODE_STRING},
    Storage::FileSystem::{DELETE, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, SYNCHRONIZE},
    System::IO::IO_STATUS_BLOCK,
};

pub(super) fn open_child(parent: &File, name: &OsStr) -> io::Result<File> {
    if Path::new(name).file_name() != Some(name) {
        return Err(io::Error::other("Invalid directory entry name"));
    }
    let mut units: Vec<u16> = name.encode_wide().collect();
    let bytes = u16::try_from(units.len() * size_of::<u16>())
        .map_err(|_| io::Error::other("Invalid child name length"))?;
    let name = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: units.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle() as isize,
        ObjectName: &name,
        Attributes: 0,
        SecurityDescriptor: ptr::null(),
        SecurityQualityOfService: ptr::null(),
    };
    let mut handle = 0;
    let mut result = MaybeUninit::<IO_STATUS_BLOCK>::uninit();
    let status = unsafe {
        NtOpenFile(
            &mut handle,
            DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            &attributes,
            result.as_mut_ptr(),
            FILE_SHARE_READ,
            FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    Ok(unsafe { File::from_raw_handle(handle as _) })
}
