// Helpers for commands that block or must run on the window's UI thread.
//
// Commands are async so they never stall the WebView, but filesystem, Shell and
// device calls block. These run such work on Tauri's blocking pool and turn a
// panicked or cancelled worker into the command's error text.
use tauri::Window;

// Runs fallible blocking work and returns its result.
pub(crate) async fn run_blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|error| error.to_string())?
}

// Runs blocking work that cannot fail by itself; only a failed worker is an error.
pub(crate) async fn run_blocking_value<T: Send + 'static>(
    job: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|error| error.to_string())
}

// Runs work on the window's UI thread and waits for it. OLE drags and the
// clipboard belong to that thread's apartment. `closed` is the error when the
// window goes away before the work runs.
#[cfg(windows)]
pub(crate) async fn run_on_ui_thread<T: Send + 'static>(
    window: &Window,
    closed: &'static str,
    job: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(job());
        })
        .map_err(|error| error.to_string())?;
    rx.recv().await.unwrap_or_else(|| Err(closed.into()))
}
