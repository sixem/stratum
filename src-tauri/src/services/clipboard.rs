// A clipboard read captures the Shell's copy/move preference together with
// the file list and the Windows sequence number that identifies this selection.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipboardMode {
    #[default]
    Copy,
    Move,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileClipboard {
    pub paths: Vec<String>,
    pub mode: ClipboardMode,
    pub sequence: u32,
    // Items without filesystem paths, such as files copied from a phone in
    // Explorer. Paste stages them first; see `stage_clipboard_files`.
    pub virtual_files: bool,
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::{
    finish_file_cut, get_file_clipboard, set_clipboard_paths, set_clipboard_text,
    set_remote_clipboard,
};
