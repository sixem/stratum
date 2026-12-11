// Windows' own progress dialog for staging that has no other visible progress.
//
// Reading files from a device such as a phone happens before Stratum's managed
// transfer starts, so the transfer queue cannot show it. The shell progress
// dialog (IProgressDialog) gives that step a byte count, a time estimate and a
// Cancel button.
//
// The dialog lives on its own STA thread, which polls shared counters a few
// times a second. Staging only updates those counters, so the budget stays
// `Send` and a slow read from the device never delays the dialog's updates.
use super::DropDataError;
use crate::platform::windows::com::StaComGuard;
use crate::sync::MutexExt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use windows::core::HSTRING;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Shell::{
    CLSID_ProgressDialog, IProgressDialog, PROGDLG_AUTOTIME, PROGDLG_MARQUEEPROGRESS,
    PROGDLG_NOMINIMIZE,
};

const POLL_INTERVAL: Duration = Duration::from_millis(200);
// Zero means the total is unknown and the bar runs as a marquee.
const UNKNOWN_TOTAL: u64 = 0;

#[derive(Default)]
struct Shared {
    completed: AtomicU64,
    cancelled: AtomicBool,
    item: Mutex<Option<String>>,
}

enum Command {
    Start { total: u64 },
    Stop,
}

pub(in crate::platform::windows::dragdrop) struct StagingProgress {
    shared: Arc<Shared>,
    commands: mpsc::Sender<Command>,
    thread: Option<JoinHandle<()>>,
    started: bool,
}

impl StagingProgress {
    /// Prepares a dialog owned by `owner`. Nothing is shown until `start`.
    pub(in crate::platform::windows::dragdrop) fn new(owner: HWND, title: &str) -> Self {
        let shared = Arc::<Shared>::default();
        let (commands, receiver) = mpsc::channel();
        // Window handles are plain values; the dialog thread only passes it on.
        let owner = owner.0 as usize;
        let title = title.to_owned();
        let thread_shared = Arc::clone(&shared);
        let thread = thread::Builder::new()
            .name("staging-progress".into())
            .spawn(move || run_dialog(HWND(owner as _), &title, &thread_shared, &receiver))
            .ok();
        Self {
            shared,
            commands,
            thread,
            started: false,
        }
    }

    /// Shows the dialog. A known total gives a progress bar and time estimate;
    /// otherwise the bar runs as a marquee. Windows waits a moment before
    /// showing the dialog, so a quick read never flashes it.
    pub(in crate::platform::windows::dragdrop) fn start(&mut self, total: Option<u64>) {
        if !self.started {
            self.started = true;
            let total = total.unwrap_or(UNKNOWN_TOTAL);
            let _ = self.commands.send(Command::Start { total });
        }
    }

    /// Names the item being read on the dialog's second line.
    pub(in crate::platform::windows::dragdrop) fn begin_item(&self, name: &str) {
        *self.shared.item.lock_or_recover() = Some(name.to_owned());
    }

    /// Counts bytes written and reports whether the user pressed Cancel.
    pub(in crate::platform::windows::dragdrop) fn advance(
        &self,
        bytes: u64,
    ) -> Result<(), DropDataError> {
        self.shared.completed.fetch_add(bytes, Ordering::Relaxed);
        if self.shared.cancelled.load(Ordering::Relaxed) {
            return Err(DropDataError::Cancelled);
        }
        Ok(())
    }
}

impl Drop for StagingProgress {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

// Owns the COM dialog for its whole life. Failures only lose the dialog;
// the read itself carries on without it.
fn run_dialog(owner: HWND, title: &str, shared: &Shared, commands: &mpsc::Receiver<Command>) {
    let Ok(Command::Start { total }) = commands.recv() else {
        return;
    };
    let Ok(_apartment) = StaComGuard::new() else {
        return;
    };
    let Ok(dialog) = (unsafe {
        CoCreateInstance::<_, IProgressDialog>(&CLSID_ProgressDialog, None, CLSCTX_INPROC_SERVER)
    }) else {
        return;
    };
    let flags = PROGDLG_NOMINIMIZE
        | if total == UNKNOWN_TOTAL {
            PROGDLG_MARQUEEPROGRESS
        } else {
            PROGDLG_AUTOTIME
        };
    unsafe {
        let _ = dialog.SetTitle(&HSTRING::from(title));
        let _ = dialog.SetLine(1, &HSTRING::from("Reading copied files"), false, None);
        let _ = dialog.SetCancelMsg(&HSTRING::from("Cancelling..."), None);
        if dialog
            .StartProgressDialog(Some(owner), None, flags, None)
            .is_err()
        {
            return;
        }
    }

    let mut shown_item = None;
    loop {
        if total != UNKNOWN_TOTAL {
            let completed = shared.completed.load(Ordering::Relaxed).min(total);
            unsafe {
                let _ = dialog.SetProgress64(completed, total);
            }
        }
        let item = shared.item.lock_or_recover().clone();
        if item != shown_item {
            if let Some(name) = &item {
                unsafe {
                    let _ = dialog.SetLine(2, &HSTRING::from(name.as_str()), true, None);
                }
            }
            shown_item = item;
        }
        if unsafe { dialog.HasUserCancelled() }.as_bool() {
            shared.cancelled.store(true, Ordering::Relaxed);
        }
        match commands.recv_timeout(POLL_INTERVAL) {
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    unsafe {
        let _ = dialog.StopProgressDialog();
    }
}
