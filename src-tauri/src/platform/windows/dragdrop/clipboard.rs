// Stage virtual files from the Windows clipboard so Paste can copy them.
//
// Explorer offers no file paths for items that live outside the filesystem,
// such as a phone connected in File Transfer (MTP) mode. Their clipboard data
// carries Shell IDList and FileGroupDescriptor formats instead, the same ones
// such a source offers in a drag. Paste reuses the drop staging pipeline: the
// items are read into a private temporary folder, retained for the WebView
// like a dropped stage, and copied by a managed transfer that consumes it.
// Reading from a device can take a while before that transfer exists, so this
// step shows Windows' own progress dialog with a Cancel button.
use super::{
    data::DropDataError,
    data::{supports_hdrop, supports_virtual_drop},
    materialize_virtual_drop,
    staging::StagingProgress,
    IncomingDrops,
};
use crate::platform::windows::{com::StaComGuard, file_names::has_ambiguous_trailing_space};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Ole::{OleGetClipboard, OleInitialize, OleUninitialize};

/// Staged clipboard items, offered to the WebView like a dropped stage.
pub struct StagedClipboard {
    pub paths: Vec<String>,
    pub stage: u64,
}

// OleGetClipboard needs OLE, not only COM, on the calling thread.
struct OleGuard(#[allow(dead_code)] StaComGuard);

impl OleGuard {
    fn new() -> Result<Self, String> {
        let com = StaComGuard::new()?;
        unsafe { OleInitialize(None) }.map_err(|err| err.to_string())?;
        Ok(Self(com))
    }
}

impl Drop for OleGuard {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

/// Reads virtual clipboard items into a retained stage for `label`, showing
/// progress in a dialog owned by `owner`. Returns `None` when the clipboard
/// holds ordinary file paths or no files, so the caller can use the regular
/// path-based paste, and also when the user cancels the read.
/// Blocks while the source provides the data; call it from a worker thread.
pub fn stage_clipboard_files(
    incoming: &IncomingDrops,
    label: &str,
    owner: Option<HWND>,
) -> Result<Option<StagedClipboard>, String> {
    let generation = incoming
        .generation(label)
        .ok_or("This window is not ready to receive files yet.")?;
    let _ole = OleGuard::new()?;
    let data = unsafe { OleGetClipboard() }
        .map_err(|err| format!("Windows clipboard is unavailable: {err}"))?;
    if supports_hdrop(&data) || !supports_virtual_drop(&data) {
        return Ok(None);
    }

    let progress = || owner.map(|owner| StagingProgress::new(owner, "Stratum"));
    let files = match materialize_virtual_drop(&data, &incoming.staging_slots, progress) {
        Ok(files) => files,
        Err(DropDataError::Cancelled) => return Ok(None),
        Err(error) => return Err(error.clipboard_message().into()),
    };
    let Some(stage) = files.stage else {
        // Virtual sources always produce a stage. Direct paths take the normal route.
        return Ok(None);
    };
    if files
        .paths
        .iter()
        .any(|path| has_ambiguous_trailing_space(path))
    {
        return Err("The clipboard contains a name ending in a space that Windows cannot preserve. Rename it and try again.".into());
    }
    let stage = incoming
        .retain(label, generation, stage, &files.paths)
        .ok_or("The window was reloaded while reading the clipboard. Paste again.")?;
    Ok(Some(StagedClipboard {
        paths: files.paths,
        stage,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Needs virtual files on the clipboard: copy a photo or video from a phone
    // in Explorer first. The progress dialog appears over the desktop. Run with:
    // cargo test stages_virtual_clipboard_items -- --ignored --nocapture
    #[test]
    #[ignore = "needs virtual files on the Windows clipboard"]
    fn stages_virtual_clipboard_items() {
        let drops = IncomingDrops::default();
        drops.subscribe("main");
        let desktop = unsafe { windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow() };
        let staged = stage_clipboard_files(&drops, "main", Some(desktop))
            .unwrap()
            .expect("the clipboard should hold virtual files");
        for path in &staged.paths {
            let metadata = std::fs::metadata(path).unwrap();
            println!("{path}: {} bytes", metadata.len());
            assert!(metadata.len() > 0 || metadata.is_dir());
        }
        drops.release("main", staged.stage);
        assert!(staged
            .paths
            .iter()
            .all(|path| !std::path::Path::new(path).exists()));
    }
}
