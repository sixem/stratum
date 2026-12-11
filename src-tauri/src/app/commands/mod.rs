// Tauri command surface grouped by functional area. lib.rs registers each
// command by its module path.
pub mod backup;
pub mod clipboard;
#[cfg(windows)]
pub mod devices;
pub mod diagnostics;
pub mod dragdrop;
pub mod filesystem;
mod index_reconcile;
pub mod indexed_search;
pub mod media;
pub mod open;
pub mod remotes;
pub mod shell_menu;
pub mod system;
#[cfg(windows)]
pub mod terminal;
pub mod transfers;
pub mod updates;
pub mod webhooks;
mod workers;
