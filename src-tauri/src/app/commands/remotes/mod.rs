// Remote folder (SFTP) commands. Each one checks that the caller is the main
// window, gathers the app state it needs and hands off to services::remotes.
pub mod open;
pub mod operations;
pub mod recovery;
pub mod session;
pub mod thumbnails;
pub mod transfer;

use crate::services::remotes::Remotes;
use tauri::{Manager, Webview};

// Remote folders belong to the main window only.
pub(super) fn manager(webview: &Webview) -> Result<Remotes, String> {
    if webview.label() != "main" {
        return Err("Remote folders are available in the main window.".into());
    }
    Ok(webview.state::<Remotes>().inner().clone())
}
