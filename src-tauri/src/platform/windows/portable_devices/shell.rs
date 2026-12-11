// IShellItem plumbing for portable devices: binding items, enumerating
// folders and reading the details a listing shows. Every function expects a
// COM single-threaded apartment on the calling thread.
use windows::core::PCWSTR;
use windows::Win32::Foundation::{FILETIME, PROPERTYKEY};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::SystemServices::{SFGAO_FOLDER, SFGAO_STREAM};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, Common::ITEMIDLIST, IEnumShellItems, ILGetSize, IShellItem, IShellItem2,
    SHCreateItemFromIDList, SHCreateItemFromParsingName, SHGetIDListFromObject, SIGDN,
};
use windows_core::Interface;

// Property keys from propkey.h. They are fixed by Windows; defining the three
// used here avoids compiling the whole EnhancedStorage binding.
const PKEY_FILE_NAME: PROPERTYKEY = PROPERTYKEY {
    fmtid: windows_core::GUID::from_u128(0x41cf5ae0_f75a_4806_bd87_59c7d9248eb9),
    pid: 100,
};
const PKEY_SIZE: PROPERTYKEY = PROPERTYKEY {
    fmtid: windows_core::GUID::from_u128(0xb725f130_47ef_101a_a5f1_02608c9eebac),
    pid: 12,
};
const PKEY_DATE_MODIFIED: PROPERTYKEY = PROPERTYKEY {
    fmtid: windows_core::GUID::from_u128(0xb725f130_47ef_101a_a5f1_02608c9eebac),
    pid: 14,
};

// Children are fetched in batches; a device answers each batch in one round trip.
const ENUM_BATCH: usize = 64;

pub(super) fn item_from_parsing_name(name: &str) -> windows_core::Result<IShellItem> {
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }
}

/// An absolute item ID list copied out of COM memory. Unlike a device item's
/// parsing name, it binds back to the same item later, on any thread.
pub(super) fn id_list(item: &IShellItem) -> Option<Box<[u8]>> {
    let pidl = unsafe { SHGetIDListFromObject(item) }.ok()?;
    if pidl.is_null() {
        return None;
    }
    let size = unsafe { ILGetSize(Some(pidl.cast_const())) } as usize;
    let bytes =
        (size > 0).then(|| unsafe { std::slice::from_raw_parts(pidl.cast::<u8>(), size) }.into());
    unsafe { CoTaskMemFree(Some(pidl.cast())) };
    bytes
}

pub(super) fn item_from_id_list(id_list: &[u8]) -> windows_core::Result<IShellItem> {
    unsafe { SHCreateItemFromIDList(id_list.as_ptr().cast::<ITEMIDLIST>()) }
}

/// Calls `visit` for each child of a folder until it returns `false`.
/// A device that was unplugged or locked fails here.
pub(super) fn for_each_child(
    folder: &IShellItem,
    mut visit: impl FnMut(IShellItem) -> bool,
) -> windows_core::Result<()> {
    let children: IEnumShellItems = unsafe { folder.BindToHandler(None, &BHID_EnumItems) }?;
    loop {
        let mut batch: [Option<IShellItem>; ENUM_BATCH] = std::array::from_fn(|_| None);
        let mut fetched = 0u32;
        unsafe { children.Next(&mut batch, Some(&mut fetched)) }?;
        if fetched == 0 {
            return Ok(());
        }
        for child in batch.into_iter().take(fetched as usize).flatten() {
            if !visit(child) {
                return Ok(());
            }
        }
    }
}

pub(super) fn display_name(item: &IShellItem, kind: SIGDN) -> Option<String> {
    let name = unsafe { item.GetDisplayName(kind) }.ok()?;
    if name.is_null() {
        return None;
    }
    let value = unsafe { name.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(name.0.cast())) };
    value.filter(|value| !value.is_empty())
}

pub(super) struct ItemDetails {
    pub name: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub modified: Option<u64>,
}

/// The file name (with its extension, whatever Explorer's view settings say),
/// kind, size and modification time of a device item.
pub(super) fn details(item: &IShellItem) -> Option<ItemDetails> {
    let item2: Option<IShellItem2> = item.cast().ok();
    let name = item2
        .as_ref()
        .and_then(|item| read_string(item, &PKEY_FILE_NAME))
        .or_else(|| display_name(item, windows::Win32::UI::Shell::SIGDN_NORMALDISPLAY))?;
    let attributes = unsafe { item.GetAttributes(SFGAO_FOLDER | SFGAO_STREAM) }.ok()?;
    // Archives can be both; a phone's zip file is a file to copy, not a folder.
    let is_dir = attributes.contains(SFGAO_FOLDER) && !attributes.contains(SFGAO_STREAM);
    let size = item2
        .as_ref()
        .filter(|_| !is_dir)
        .and_then(|item| unsafe { item.GetUInt64(&PKEY_SIZE) }.ok());
    let modified = item2
        .as_ref()
        .and_then(|item| unsafe { item.GetFileTime(&PKEY_DATE_MODIFIED) }.ok())
        .and_then(epoch_ms);
    Some(ItemDetails {
        name,
        is_dir,
        size,
        modified,
    })
}

fn read_string(item: &IShellItem2, key: &PROPERTYKEY) -> Option<String> {
    let value = unsafe { item.GetString(key) }.ok()?;
    if value.is_null() {
        return None;
    }
    let text = unsafe { value.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(value.0.cast())) };
    text.filter(|text| !text.is_empty())
}

// FILETIME counts 100 ns intervals since 1601. Devices without a clock report
// zero or a date before 1970, which is shown as unknown.
fn epoch_ms(time: FILETIME) -> Option<u64> {
    const UNIX_EPOCH_IN_FILETIME: u64 = 116_444_736_000_000_000;
    let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    ticks
        .checked_sub(UNIX_EPOCH_IN_FILETIME)
        .filter(|since| *since > 0)
        .map(|since| since / 10_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_file_times_to_epoch_milliseconds() {
        let at = |ticks: u64| FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        assert_eq!(epoch_ms(at(0)), None);
        assert_eq!(epoch_ms(at(116_444_736_000_000_000)), None);
        assert_eq!(epoch_ms(at(116_444_736_000_000_000 + 15_000)), Some(1));
    }
}
