// Phone and other portable device (MTP) commands. Device work blocks while
// the device answers, so each call runs on a blocking worker with its own COM
// apartment and gives up after a timeout: an unplugged or stalled phone fails
// the request instead of leaving a pane loading forever.
use super::workers::{run_blocking, run_on_ui_thread};
use crate::platform::drag;
use crate::platform::windows::com::StaComGuard;
use crate::platform::windows::portable_devices::{self, DeviceFolder, DeviceRef, PortableDevice};
use std::time::Duration;

const LIST_DEVICES_TIMEOUT: Duration = Duration::from_secs(15);
// Phones list about a thousand files a second; allow for very large folders.
const LIST_FOLDER_TIMEOUT: Duration = Duration::from_secs(90);
const SELECTION_TIMEOUT: Duration = Duration::from_secs(60);
const TIMED_OUT: &str =
    "The phone took too long to answer. Check that it's unlocked, then try again.";

async fn on_device_worker<T: Send + 'static>(
    timeout: Duration,
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let task = run_blocking(move || {
        let _com = StaComGuard::new()?;
        job()
    });
    // On timeout the worker finishes in the background once the device answers.
    tokio::time::timeout(timeout, task)
        .await
        .unwrap_or_else(|_| Err(TIMED_OUT.into()))
}

#[tauri::command]
pub async fn list_portable_devices() -> Result<Vec<PortableDevice>, String> {
    on_device_worker(LIST_DEVICES_TIMEOUT, portable_devices::list_devices).await
}

#[tauri::command]
pub async fn list_device_folder(device: DeviceRef, path: String) -> Result<DeviceFolder, String> {
    on_device_worker(LIST_FOLDER_TIMEOUT, move || {
        portable_devices::list_folder(&device, &path)
    })
    .await
}

/// Opens a device file with its default app, through a temporary copy.
#[tauri::command]
pub async fn open_device_item(
    window: tauri::Window,
    device: DeviceRef,
    path: String,
) -> Result<(), String> {
    // A window handle is a plain value; rebuild it on the worker.
    let owner = window.hwnd().ok().map(|hwnd| hwnd.0 as isize);
    on_device_worker(SELECTION_TIMEOUT, move || {
        let owner = owner.map(|hwnd| windows::Win32::Foundation::HWND(hwnd as *mut _));
        portable_devices::open_item(&device, &path, owner)
    })
    .await
}

/// Copies items from a device folder to the Windows clipboard. Paste reads
/// them from the phone, in Stratum or any other app.
#[tauri::command]
pub async fn copy_device_items(
    window: tauri::Window,
    device: DeviceRef,
    paths: Vec<String>,
) -> Result<(), String> {
    let id_lists = on_device_worker(SELECTION_TIMEOUT, move || {
        portable_devices::selection(&device, &paths)
    })
    .await?;
    run_on_ui_thread(
        &window,
        "The window closed before the copy finished.",
        move || {
            drag::prepare_shell_item_drag(&id_lists)
                .and_then(|prepared| portable_devices::publish_to_clipboard(&prepared))
        },
    )
    .await
}

/// Starts dragging items out of a device folder. The drop target reads them
/// from the phone; Stratum never moves or deletes them.
#[tauri::command]
pub async fn start_device_drag(
    window: tauri::Window,
    device: DeviceRef,
    paths: Vec<String>,
    id: Option<u64>,
) -> Result<drag::DragOutcome, String> {
    if drag::start_was_canceled(id) {
        return Ok(drag::DragOutcome::None);
    }
    let id_lists = on_device_worker(SELECTION_TIMEOUT, move || {
        portable_devices::selection(&device, &paths)
    })
    .await?;
    if drag::start_was_canceled(id) {
        return Ok(drag::DragOutcome::None);
    }
    let source = window.clone();
    // The OLE gesture belongs to the window's STA, like a local drag.
    run_on_ui_thread(&window, "Drag canceled", move || {
        drag::prepare_shell_item_drag(&id_lists)
            .and_then(|prepared| drag::start_drag(prepared, source.hwnd().ok(), id, false))
    })
    .await
}
