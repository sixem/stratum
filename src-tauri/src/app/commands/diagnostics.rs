// Commands for the error log: opening its folder and recording frontend errors.
use crate::app::log;

// Longest frontend message kept, so one runaway error can't flood the log.
const MAX_FRONTEND_MESSAGE: usize = 4_000;

#[tauri::command]
pub fn log_folder() -> Result<String, String> {
    let dir = log::log_dir().ok_or("The log folder isn't available.")?;
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("Couldn't create the log folder: {error}"))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn log_frontend_error(message: String) {
    let end = message
        .char_indices()
        .nth(MAX_FRONTEND_MESSAGE)
        .map_or(message.len(), |(index, _)| index);
    crate::app_log!("[frontend] {}", &message[..end]);
}
