// OS-level helpers for opening paths and properties.
#[cfg(target_os = "windows")]
use crate::domain::media::file_icons::HandlerIconCache;
#[cfg(target_os = "windows")]
use crate::platform::windows::com::StaComGuard;
use serde::Serialize;
use std::collections::HashSet;
#[cfg(target_os = "windows")]
use std::ffi::OsStr;
#[cfg(target_os = "windows")]
use std::iter::once;
#[cfg(target_os = "windows")]
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
#[cfg(target_os = "windows")]
use std::time::Duration;

#[cfg(target_os = "windows")]
use windows::core::{BOOL, PCWSTR, PWSTR};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{CloseHandle, FALSE, HWND, LPARAM, TRUE};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
#[cfg(target_os = "windows")]
use windows::Win32::System::Threading::{GetProcessId, WaitForInputIdle};
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::{
    BHID_DataObject, IAssocHandler, ILCreateFromPathW, ILFree, SHAssocEnumHandlers,
    SHCreateShellItemArrayFromIDLists, SHMultiFileProperties, ShellExecuteExW,
    ASSOC_FILTER_RECOMMENDED, SEE_MASK_FLAG_DDEWAIT, SEE_MASK_FLAG_NO_UI, SEE_MASK_INVOKEIDLIST,
    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
    SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOWNORMAL,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWithHandler {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_path: Option<String>,
}

pub fn open_path(path: String) -> Result<(), String> {
    if path.is_empty() {
        return Err("Empty path".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        open_path_windows(&path)
    }

    #[cfg(not(target_os = "windows"))]
    {
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(|err| err.to_string())
    }
}

pub fn open_path_properties(paths: Vec<String>) -> Result<(), String> {
    let normalized = normalize_property_paths(paths);
    if normalized.is_empty() {
        return Err("No paths provided".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        open_properties_windows(&normalized)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Properties view is not supported on this platform.".to_string())
    }
}

pub fn list_open_with_handlers(
    path: String,
    app_local_data: Option<&Path>,
) -> Result<Vec<OpenWithHandler>, String> {
    if path.is_empty() {
        return Err("Empty path".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        list_open_with_handlers_windows(&path, app_local_data)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app_local_data;
        Ok(Vec::new())
    }
}

pub fn open_path_with_handler(path: String, handler_id: String) -> Result<(), String> {
    if path.is_empty() {
        return Err("Empty path".to_string());
    }
    let normalized_handler_id = handler_id.trim();
    if normalized_handler_id.is_empty() {
        return Err("Missing Open With handler id".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        open_path_with_handler_windows(&path, normalized_handler_id)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Open with is not supported on this platform.".to_string())
    }
}

pub fn open_path_with_dialog(path: String) -> Result<(), String> {
    if path.is_empty() {
        return Err("Empty path".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        open_with_dialog_windows(&path)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Open with is not supported on this platform.".to_string())
    }
}

#[cfg(target_os = "windows")]
fn executable_working_directory(path: &Path) -> Option<&Path> {
    // Only direct file launches have an executable directory to supply.
    // Shell URLs, shortcuts, and associated documents keep Windows' defaults.
    if path.is_absolute()
        && path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        && path.is_file()
    {
        return path.parent();
    }
    None
}

#[cfg(target_os = "windows")]
fn open_path_windows(path: &str) -> Result<(), String> {
    let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(once(0)).collect();
    let working_directory = executable_working_directory(Path::new(path)).map(|directory| {
        directory
            .as_os_str()
            .encode_wide()
            .chain(once(0))
            .collect::<Vec<_>>()
    });
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_DDEWAIT | SEE_MASK_FLAG_NO_UI,
        lpFile: PCWSTR(wide.as_ptr()),
        // Programs can resolve sibling assets without inheriting Stratum's cwd.
        lpDirectory: working_directory
            .as_ref()
            .map_or_else(PCWSTR::null, |directory| PCWSTR(directory.as_ptr())),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };

    unsafe { ShellExecuteExW(&mut info).map_err(|err| err.to_string())? };

    let process = info.hProcess;
    if !process.is_invalid() {
        let pid = unsafe { GetProcessId(process) };
        if pid != 0 {
            let _ = unsafe { AllowSetForegroundWindow(pid) };
            let _ = unsafe { WaitForInputIdle(process, 650) };
            // Best-effort activation so the target app takes focus once.
            for _ in 0..5 {
                if focus_process_window(pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(70));
            }
        }
        let _ = unsafe { CloseHandle(process) };
    }

    Ok(())
}

fn normalize_property_paths(paths: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .filter(|path| !path.is_empty() && seen.insert(path.clone()))
        .collect()
}

#[cfg(target_os = "windows")]
fn list_open_with_handlers_windows(
    path: &str,
    app_local_data: Option<&Path>,
) -> Result<Vec<OpenWithHandler>, String> {
    let _com = StaComGuard::new()?;
    let Some(extension) = path_to_extension(path) else {
        return Ok(Vec::new());
    };
    enumerate_open_with_handlers(&extension, app_local_data)
}

#[cfg(target_os = "windows")]
fn open_path_with_handler_windows(path: &str, handler_id: &str) -> Result<(), String> {
    let _com = StaComGuard::new()?;
    let extension = path_to_extension(path)
        .ok_or_else(|| "This file has no extension, so no app handlers were found.".to_string())?;
    let assoc_handler = find_open_with_handler(&extension, handler_id)?;
    let data_object = create_data_object_for_path(path)?;
    unsafe {
        assoc_handler
            .Invoke(&data_object)
            .map_err(|err| err.to_string())?
    };
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_with_dialog_windows(path: &str) -> Result<(), String> {
    let wide_path: Vec<u16> = OsStr::new(path).encode_wide().chain(once(0)).collect();
    let verb: Vec<u16> = OsStr::new("openas").encode_wide().chain(once(0)).collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_INVOKEIDLIST,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wide_path.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };

    unsafe { ShellExecuteExW(&mut info).map_err(|err| err.to_string())? };
    Ok(())
}

#[cfg(target_os = "windows")]
fn enumerate_open_with_handlers(
    extension: &str,
    app_local_data: Option<&Path>,
) -> Result<Vec<OpenWithHandler>, String> {
    let wide_extension: Vec<u16> = OsStr::new(extension).encode_wide().chain(once(0)).collect();
    let assoc_handlers = unsafe {
        SHAssocEnumHandlers(PCWSTR(wide_extension.as_ptr()), ASSOC_FILTER_RECOMMENDED)
            .map_err(|err| err.to_string())?
    };
    let mut handlers = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut icons = app_local_data.map(HandlerIconCache::new);

    loop {
        let mut slot: [Option<IAssocHandler>; 1] = [None];
        if unsafe { assoc_handlers.Next(&mut slot, None) }.is_err() {
            break;
        }
        let Some(assoc_handler) = slot[0].take() else {
            break;
        };
        let id = read_pwstr_with_free(unsafe {
            assoc_handler.GetName().map_err(|err| err.to_string())?
        });
        if id.is_empty() || !seen_ids.insert(id.clone()) {
            continue;
        }
        let label = match unsafe { assoc_handler.GetUIName() } {
            Ok(value) => {
                let ui_name = read_pwstr_with_free(value);
                if ui_name.is_empty() {
                    id.clone()
                } else {
                    ui_name
                }
            }
            Err(_) => id.clone(),
        };
        let icon_path = icons
            .as_mut()
            .and_then(|cache| open_with_handler_icon(&assoc_handler, cache));
        handlers.push(OpenWithHandler {
            id,
            label,
            icon_path,
        });
    }

    if let Some(cache) = icons {
        cache.trim();
    }
    Ok(handlers)
}

#[cfg(target_os = "windows")]
fn open_with_handler_icon(
    assoc_handler: &IAssocHandler,
    cache: &mut HandlerIconCache,
) -> Option<String> {
    let mut path = PWSTR::null();
    let mut index = 0;
    let result = unsafe { assoc_handler.GetIconLocation(&mut path, &mut index) };
    let location = read_pwstr_with_free(path);
    result.ok()?;
    cache.get(&location, index)
}

#[cfg(target_os = "windows")]
fn find_open_with_handler(extension: &str, handler_id: &str) -> Result<IAssocHandler, String> {
    let wide_extension: Vec<u16> = OsStr::new(extension).encode_wide().chain(once(0)).collect();
    let assoc_handlers = unsafe {
        SHAssocEnumHandlers(PCWSTR(wide_extension.as_ptr()), ASSOC_FILTER_RECOMMENDED)
            .map_err(|err| err.to_string())?
    };

    loop {
        let mut slot: [Option<IAssocHandler>; 1] = [None];
        if unsafe { assoc_handlers.Next(&mut slot, None) }.is_err() {
            break;
        }
        let Some(assoc_handler) = slot[0].take() else {
            break;
        };
        let current_id = read_pwstr_with_free(unsafe {
            assoc_handler.GetName().map_err(|err| err.to_string())?
        });
        if current_id == handler_id {
            return Ok(assoc_handler);
        }
    }

    Err("The selected app is no longer available for this file type.".to_string())
}

#[cfg(target_os = "windows")]
fn create_data_object_for_path(path: &str) -> Result<IDataObject, String> {
    let wide_path: Vec<u16> = OsStr::new(path).encode_wide().chain(once(0)).collect();
    let pidl = unsafe { ILCreateFromPathW(PCWSTR(wide_path.as_ptr())) };
    if pidl.is_null() {
        return Err("Unable to resolve the selected path.".to_string());
    }

    let pidls = [pidl as *const windows::Win32::UI::Shell::Common::ITEMIDLIST];
    let result = (|| -> Result<IDataObject, String> {
        let shell_items = unsafe {
            SHCreateShellItemArrayFromIDLists(pidls.as_slice()).map_err(|err| err.to_string())?
        };
        unsafe {
            shell_items
                .BindToHandler(None, &BHID_DataObject)
                .map_err(|err| err.to_string())
        }
    })();

    unsafe {
        ILFree(Some(pidl as *const _));
    }
    result
}

#[cfg(target_os = "windows")]
fn path_to_extension(path: &str) -> Option<String> {
    let extension = Path::new(path).extension()?.to_str()?;
    if extension.is_empty() {
        return None;
    }
    Some(format!(".{}", extension.to_ascii_lowercase()))
}

#[cfg(target_os = "windows")]
fn read_pwstr_with_free(value: PWSTR) -> String {
    if value.is_null() {
        return String::new();
    }
    let text = unsafe { String::from_utf16_lossy(value.as_wide()) };
    unsafe {
        CoTaskMemFree(Some(value.0 as *const _));
    }
    text
}

#[cfg(target_os = "windows")]
fn open_properties_windows(paths: &[String]) -> Result<(), String> {
    if paths.len() == 1 {
        return open_properties_windows_single(paths[0].as_str());
    }
    open_properties_windows_multi(paths)
}

#[cfg(target_os = "windows")]
fn open_properties_windows_single(path: &str) -> Result<(), String> {
    let wide_path: Vec<u16> = OsStr::new(path).encode_wide().chain(once(0)).collect();
    let verb: Vec<u16> = OsStr::new("properties")
        .encode_wide()
        .chain(once(0))
        .collect();
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_INVOKEIDLIST,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wide_path.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };

    unsafe { ShellExecuteExW(&mut info).map_err(|err| err.to_string())? };
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_properties_windows_multi(paths: &[String]) -> Result<(), String> {
    let wide_paths: Vec<Vec<u16>> = paths
        .iter()
        .map(|path| OsStr::new(path).encode_wide().chain(once(0)).collect())
        .collect();
    let mut pidls: Vec<*const windows::Win32::UI::Shell::Common::ITEMIDLIST> =
        Vec::with_capacity(wide_paths.len());

    let result = (|| -> Result<(), String> {
        for wide_path in &wide_paths {
            let pidl = unsafe { ILCreateFromPathW(PCWSTR(wide_path.as_ptr())) };
            if pidl.is_null() {
                return Err("Unable to resolve one or more selected paths.".to_string());
            }
            pidls.push(pidl as *const _);
        }

        let shell_items = unsafe {
            SHCreateShellItemArrayFromIDLists(pidls.as_slice()).map_err(|err| err.to_string())?
        };
        let data_object: IDataObject = unsafe {
            shell_items
                .BindToHandler(None, &BHID_DataObject)
                .map_err(|err| err.to_string())?
        };
        unsafe { SHMultiFileProperties(&data_object, 0).map_err(|err| err.to_string())? };
        Ok(())
    })();

    for pidl in pidls {
        unsafe { ILFree(Some(pidl)) };
    }

    result
}

#[cfg(target_os = "windows")]
fn focus_process_window(process_id: u32) -> bool {
    struct EnumState {
        pid: u32,
        hwnd: HWND,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut EnumState);
        let mut window_pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut window_pid));
        if window_pid == state.pid && IsWindowVisible(hwnd).as_bool() {
            state.hwnd = hwnd;
            return FALSE;
        }
        TRUE
    }

    let mut state = EnumState {
        pid: process_id,
        hwnd: HWND(std::ptr::null_mut()),
    };
    let _ = unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut state as *mut _ as isize)) };
    if state.hwnd.0.is_null() {
        return false;
    }

    unsafe {
        let _ = ShowWindow(state.hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(state.hwnd);
    }
    true
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn properties_and_handler_lookup_preserve_filename_whitespace() {
        let plain = r"C:\work\notes.txt".to_owned();
        let spaced = format!("{plain}\u{a0}");
        assert_eq!(
            normalize_property_paths(vec![
                spaced.clone(),
                plain.clone(),
                spaced.clone(),
                String::new()
            ]),
            [spaced.clone(), plain]
        );
        assert_eq!(path_to_extension(&spaced).as_deref(), Some(".txt\u{a0}"));
    }

    #[test]
    fn only_absolute_executable_files_use_their_parent_as_working_directory() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let folder =
            std::env::temp_dir().join(format!("stratum exe launch {}-{nonce}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let executable = folder.join("Relative Asset Probe.EXE");
        let executable_directory = folder.join("Directory.exe");
        let shortcut = folder.join("Program.lnk");
        fs::write(&executable, []).unwrap();
        fs::create_dir(&executable_directory).unwrap();
        fs::write(&shortcut, []).unwrap();

        let actual = [
            executable_working_directory(&executable),
            executable_working_directory(&executable_directory),
            executable_working_directory(&shortcut),
            executable_working_directory(Path::new(r"relative\Program.exe")),
            executable_working_directory(Path::new("shell:RecycleBinFolder")),
            executable_working_directory(Path::new("https://example.com/Program.exe")),
        ];
        fs::remove_dir_all(&folder).unwrap();

        assert_eq!(
            actual,
            [Some(folder.as_path()), None, None, None, None, None]
        );
    }
}
