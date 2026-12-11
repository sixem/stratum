// Windows facts and preferences that predate the settings store.
use serde::{Deserialize, Serialize};
use std::fs;
use tauri::Manager;
#[cfg(target_os = "windows")]
use windows::core::w;
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::WIN32_ERROR;
#[cfg(target_os = "windows")]
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexingLaunchPreferences {
    pub indexed_search_enabled: bool,
}

#[tauri::command]
pub fn is_windows_11() -> bool {
    #[cfg(target_os = "windows")]
    {
        query_windows_build_number().is_some_and(|build| build >= 22000)
    }
}

// Also used for the startup line in the error log.
#[cfg(target_os = "windows")]
pub(crate) fn query_windows_build_number() -> Option<u32> {
    let mut buffer = [0u16; 32];
    let mut buffer_size = std::mem::size_of_val(&buffer) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            w!("CurrentBuildNumber"),
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut buffer_size),
        )
    };
    if status != WIN32_ERROR(0) {
        return None;
    }

    let value_len = (buffer_size as usize / std::mem::size_of::<u16>()).saturating_sub(1);
    String::from_utf16(&buffer[..value_len])
        .ok()?
        .parse::<u32>()
        .ok()
}

// Read the old preference for profiles that do not have an explicit saved setting yet.
#[tauri::command]
pub fn get_indexing_launch_preferences(
    app: tauri::AppHandle,
) -> Result<Option<IndexingLaunchPreferences>, String> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Failed to resolve the app data directory: {error}"))?
        .join("settings")
        .join("indexing-launch.json");
    let raw = match fs::read_to_string(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Failed to read indexing launch preferences {}: {error}",
                path.display()
            ))
        }
    };

    serde_json::from_str(&raw).map(Some).map_err(|error| {
        format!(
            "Failed to parse indexing launch preferences {}: {error}",
            path.display()
        )
    })
}
