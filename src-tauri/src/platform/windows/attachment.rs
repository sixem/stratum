// Let Windows apply its attachment policy to a retained download and its first launch.
use super::com::StaComGuard;
use std::path::Path;
use windows::{
    core::{GUID, HRESULT, HSTRING, PCWSTR},
    Win32::{
        Foundation::{CloseHandle, ERROR_CANCELLED, HANDLE, HWND},
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        UI::Shell::{AttachmentServices, IAttachmentExecute},
    },
};

// Windows associates attachment prompt preferences with the calling application.
const STRATUM_ATTACHMENT_CLIENT: GUID = GUID::from_u128(0x209b717e_43f4_4dcc_a9dc_ea4afdf6f1fa);

fn saved_attachment(path: &Path, source: &str) -> windows::core::Result<IAttachmentExecute> {
    unsafe {
        let attachment: IAttachmentExecute =
            CoCreateInstance(&AttachmentServices, None, CLSCTX_INPROC_SERVER)?;
        attachment.SetClientGuid(&STRATUM_ATTACHMENT_CLIENT)?;
        attachment.SetLocalPath(&HSTRING::from(path.as_os_str()))?;
        attachment.SetSource(&HSTRING::from(source))?;
        attachment.Save()?;
        Ok(attachment)
    }
}

pub(crate) fn open(
    path: &Path,
    source: &str,
    owner: HWND,
    before_launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let _com = StaComGuard::new()?;
    let attachment = saved_attachment(path, source).map_err(open_error)?;
    before_launch()?;
    let mut process = HANDLE::default();
    // Request synchronous dispatch on this worker, which has no message loop.
    let result = unsafe { attachment.Execute(owner, PCWSTR::null(), Some(&mut process)) };
    if !process.is_invalid() {
        let _ = unsafe { CloseHandle(process) };
    }
    result.map_err(open_error)
}

fn open_error(error: windows::core::Error) -> String {
    if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
        "Cancelled".into()
    } else {
        format!("Windows could not open this attachment: {error}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "runs the local Windows attachment policy on a disposable text file"]
    fn attachment_manager_checks_the_download_with_its_sftp_source() {
        let _com = StaComGuard::new().unwrap();
        let path =
            std::env::temp_dir().join(format!("stratum-attachment-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&path, b"attachment check").unwrap();
        let source = "sftp://files.example.test/folder/notes.txt";
        let result = saved_attachment(&path, source);
        let zone = std::fs::read(format!("{}:Zone.Identifier", path.display()));
        std::fs::remove_file(path).unwrap();
        result.unwrap();
        if let Ok(zone) = zone {
            let policy = String::from_utf8_lossy(&zone);
            assert!(policy.contains("ZoneId="));
            if policy.contains("HostUrl=") {
                assert!(policy.contains(source), "{policy}");
            }
        }
    }
}
