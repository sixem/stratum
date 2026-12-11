// Browse phones and other portable devices through the Windows Shell.
//
// A phone in File Transfer (MTP) mode has no drive letter or file paths.
// Windows shows it under This PC through Windows Portable Devices, and the
// Shell namespace is the supported way to reach it: this module lists the
// connected devices and their folders with IShellItem. Copying off a device
// hands the selected items to Windows as the Shell's own data object, the
// same one Explorer offers, so pasting or dropping them anywhere (Stratum
// included) reads the files from the phone with progress and a Cancel button.
//
// Read-only by design: nothing here writes to, renames or deletes on a device.
// All functions expect a COM single-threaded apartment on the calling thread
// and can block for seconds while a device answers.
pub(crate) mod device_path;
mod item_cache;
mod shell;

use crate::platform::drag::PreparedDrag;
use serde::{Deserialize, Serialize};
use shell::{details, display_name, for_each_child, id_list, item_from_id_list};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{
    DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::{
    OleInitialize, OleSetClipboard, ReleaseStgMedium, DROPEFFECT_COPY,
};
use windows::Win32::UI::Shell::{
    IShellItem, ShellExecuteExW, SEE_MASK_INVOKEIDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

// "This PC". Devices are its children whose parsing name is a Windows
// Portable Devices interface path, which ends in the WPD interface class GUID.
const THIS_PC: &str = "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}";
const WPD_INTERFACE_CLASS: &str = "{6ac27878-a6fa-4155-ba85-f98f491d4f33}";
const MAX_ENTRIES: usize = 100_000;

const NOT_CONNECTED: &str =
    "The phone isn't connected. Plug it in, unlock it and choose File transfer.";
const NOT_RESPONDING: &str =
    "The phone didn't answer. Check that it's still plugged in and unlocked.";
const FOLDER_MISSING: &str = "This folder is no longer on the phone.";
const ITEM_MISSING: &str = "Some of the selected items are no longer on the phone.";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortableDevice {
    /// The device's Shell parsing name. It changes if the device moves to
    /// another USB port, so tabs also keep the name to find it again.
    pub id: String,
    pub name: String,
}

/// A device as a tab remembers it.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRef {
    pub id: String,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: Option<u64>,
    modified: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFolder {
    /// The ID the device was found under, which can differ from the request
    /// when it was found again by name.
    device_id: String,
    path: String,
    entries: Vec<DeviceEntry>,
    omitted_entries: usize,
}

pub(crate) fn list_devices() -> Result<Vec<PortableDevice>, String> {
    let this_pc = shell::item_from_parsing_name(THIS_PC).map_err(|err| err.to_string())?;
    let mut devices = Vec::new();
    for_each_child(&this_pc, |item| {
        if let Some(id) =
            display_name(&item, SIGDN_DESKTOPABSOLUTEPARSING).filter(|id| is_device_id(id))
        {
            let name = display_name(&item, SIGDN_NORMALDISPLAY).unwrap_or_else(|| "Phone".into());
            devices.push(PortableDevice { id, name });
        }
        true
    })
    .map_err(|err| err.to_string())?;
    Ok(devices)
}

fn is_device_id(id: &str) -> bool {
    id.len() < 1024
        && id
            .get(..THIS_PC.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(THIS_PC))
        && id.to_ascii_lowercase().ends_with(WPD_INTERFACE_CLASS)
}

/// Lists a folder of a device by its display path.
pub(crate) fn list_folder(device: &DeviceRef, path: &str) -> Result<DeviceFolder, String> {
    let names = device_path::segments(path)?;
    let (device_id, root) = open_device(device)?;
    let path = device_path::from_segments(&names);
    let (folder, from_cache) = resolve_folder(&device_id, &root, &names, true)?;
    let listed = match read_folder(&device_id, &folder, &path) {
        // A remembered folder can be gone from the phone; look it up again.
        Err(_) if from_cache => {
            item_cache::forget_device(&device_id);
            let (folder, _) = resolve_folder(&device_id, &root, &names, false)?;
            read_folder(&device_id, &folder, &path)
        }
        listed => listed,
    };
    let (entries, omitted_entries) = listed.map_err(|_| NOT_RESPONDING.to_string())?;
    Ok(DeviceFolder {
        device_id,
        path,
        entries,
        omitted_entries,
    })
}

/// Opens the selected items of one device folder as Shell items, ready to be
/// offered to the clipboard or a drag.
pub(crate) fn selection(device: &DeviceRef, paths: &[String]) -> Result<Vec<Box<[u8]>>, String> {
    if paths.is_empty() {
        return Err("No items selected.".into());
    }
    let (device_id, root) = open_device(device)?;
    let mut id_lists = Vec::with_capacity(paths.len());
    for path in paths {
        let names = device_path::segments(path)?;
        let Some((name, parent)) = names.split_last() else {
            return Err("The phone itself can't be copied. Open it and select files.".into());
        };
        let normalized = device_path::from_segments(&names);
        if let Some(cached) = item_cache::get(&device_id, &normalized) {
            // Binding confirms the list is well formed; the copy reports a
            // file that has since been removed.
            if item_from_id_list(&cached).is_ok() {
                id_lists.push(cached.as_ref().into());
                continue;
            }
        }
        let (folder, _) = resolve_folder(&device_id, &root, parent, true)?;
        let item = find_child(
            &device_id,
            &folder,
            &device_path::from_segments(parent),
            name,
            false,
        )
        .map_err(|_| NOT_RESPONDING.to_string())?
        .ok_or(ITEM_MISSING)?;
        id_lists.push(id_list(&item).ok_or(ITEM_MISSING)?);
    }
    Ok(id_lists)
}

/// Opens a device file with its default app. Windows copies it to a temporary
/// folder first, as Explorer does; the file on the device is left unchanged.
pub(crate) fn open_item(device: &DeviceRef, path: &str, owner: Option<HWND>) -> Result<(), String> {
    let id_lists = selection(device, &[path.to_owned()])?;
    let id_list = &id_lists[0];
    let item = item_from_id_list(id_list).map_err(|_| ITEM_MISSING.to_string())?;
    if details(&item).is_none_or(|item| item.is_dir) {
        return Err("Only files can be opened this way.".into());
    }
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        // NOASYNC: hand the file over before this worker's apartment ends.
        fMask: SEE_MASK_INVOKEIDLIST | SEE_MASK_NOASYNC,
        hwnd: owner.unwrap_or_default(),
        lpIDList: id_list.as_ptr().cast_mut().cast(),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }
        .map_err(|err| format!("Windows couldn't open the file: {}", err.message()))
}

/// Places prepared device items on the Windows clipboard as a copy.
///
/// Call on the window's UI thread. OLE keeps the data object on the thread
/// that set it, and paste targets (Explorer, or Stratum's own paste) read the
/// file contents through it, so that thread must stay alive and pump messages.
pub(crate) fn publish_to_clipboard(prepared: &PreparedDrag) -> Result<(), String> {
    thread_local! {
        static OLE_READY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    if !OLE_READY.get() {
        // Kept for the thread's lifetime: uninitializing would drop the
        // clipboard object this thread owns.
        unsafe { OleInitialize(None) }.map_err(|err| err.to_string())?;
        OLE_READY.set(true);
    }
    let data = prepared.data_object()?;
    set_preferred_effect_copy(&data)?;
    unsafe { OleSetClipboard(&data) }
        .map_err(|err| format!("Windows clipboard is unavailable: {err}"))
}

// Paste targets read "Preferred DropEffect" to tell a copy from a cut.
fn set_preferred_effect_copy(
    data: &windows::Win32::System::Com::IDataObject,
) -> Result<(), String> {
    let format = unsafe { RegisterClipboardFormatW(windows::core::w!("Preferred DropEffect")) };
    if format == 0 {
        return Err("Windows couldn't register the clipboard format.".into());
    }
    let global = unsafe { GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of::<u32>()) }
        .map_err(|err| err.to_string())?;
    let target = unsafe { GlobalLock(global) }.cast::<u32>();
    if target.is_null() {
        return Err("Windows couldn't prepare the clipboard data.".into());
    }
    unsafe {
        target.write_unaligned(DROPEFFECT_COPY.0);
        let _ = GlobalUnlock(global);
    }
    let format_etc = FORMATETC {
        cfFormat: format as u16,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    };
    let mut medium = STGMEDIUM {
        tymed: TYMED_HGLOBAL.0 as u32,
        u: STGMEDIUM_0 { hGlobal: global },
        ..Default::default()
    };
    // With fRelease set, the data object owns the memory only on success.
    if let Err(err) = unsafe { data.SetData(&format_etc, &medium, true) } {
        unsafe { ReleaseStgMedium(&mut medium) };
        return Err(err.to_string());
    }
    Ok(())
}

fn open_device(device: &DeviceRef) -> Result<(String, IShellItem), String> {
    if is_device_id(&device.id) {
        if let Ok(item) = shell::item_from_parsing_name(&device.id) {
            return Ok((device.id.clone(), item));
        }
    }
    // Plugged into another port, the same phone has another ID. Reconnect by
    // name only when exactly one connected device has it.
    let mut matches = list_devices()?
        .into_iter()
        .filter(|candidate| candidate.name == device.name);
    match (matches.next(), matches.next()) {
        (Some(found), None) => shell::item_from_parsing_name(&found.id)
            .map(|item| (found.id, item))
            .map_err(|_| NOT_CONNECTED.into()),
        _ => Err(NOT_CONNECTED.into()),
    }
}

// Walks from the deepest remembered folder (or the device) down by name.
// Returns the folder and whether it started from a remembered item.
fn resolve_folder(
    device_id: &str,
    root: &IShellItem,
    names: &[&str],
    use_cache: bool,
) -> Result<(IShellItem, bool), String> {
    let mut depth = if use_cache { names.len() } else { 0 };
    let mut start = None;
    while depth > 0 {
        let path = device_path::from_segments(&names[..depth]);
        if let Some(item) =
            item_cache::get(device_id, &path).and_then(|ids| item_from_id_list(&ids).ok())
        {
            start = Some(item);
            break;
        }
        depth -= 1;
    }
    let from_cache = start.is_some();
    let mut folder = start.unwrap_or_else(|| root.clone());
    for (index, name) in names.iter().enumerate().skip(depth) {
        let parent = device_path::from_segments(&names[..index]);
        folder = find_child(device_id, &folder, &parent, name, true)
            .map_err(|_| NOT_RESPONDING.to_string())?
            .ok_or(FOLDER_MISSING)?;
    }
    Ok((folder, from_cache))
}

// Finds a child by name, remembering the siblings it passes on the way.
fn find_child(
    device_id: &str,
    folder: &IShellItem,
    folder_path: &str,
    name: &str,
    want_folder: bool,
) -> windows_core::Result<Option<IShellItem>> {
    let mut found = None;
    for_each_child(folder, |child| {
        let Some(item) = details(&child) else {
            return true;
        };
        if !device_path::is_valid_name(&item.name) {
            return true;
        }
        if let Some(ids) = id_list(&child) {
            item_cache::remember(device_id, device_path::child(folder_path, &item.name), ids);
        }
        if item.name == name && (!want_folder || item.is_dir) {
            found = Some(child);
            return false;
        }
        true
    })?;
    Ok(found)
}

fn read_folder(
    device_id: &str,
    folder: &IShellItem,
    path: &str,
) -> windows_core::Result<(Vec<DeviceEntry>, usize)> {
    let mut entries = Vec::new();
    let mut omitted = 0;
    for_each_child(folder, |child| {
        let item = details(&child).filter(|item| device_path::is_valid_name(&item.name));
        let Some(item) = item.filter(|_| entries.len() < MAX_ENTRIES) else {
            omitted += 1;
            return true;
        };
        let entry_path = device_path::child(path, &item.name);
        if let Some(ids) = id_list(&child) {
            item_cache::remember(device_id, entry_path.clone(), ids);
        }
        entries.push(DeviceEntry {
            name: item.name,
            path: entry_path,
            is_dir: item.is_dir,
            size: item.size,
            modified: item.modified,
        });
        true
    })?;
    Ok((entries, omitted))
}

#[cfg(test)]
mod tests;
