// Remembers the Shell ID list of each device item a listing has shown, keyed
// by device and display path. Opening a subfolder, copying or dragging then
// binds the item directly instead of listing every folder above it again,
// which can take seconds on a phone. An entry can go stale when the phone's
// files change; callers fall back to looking the item up by name.
use crate::sync::MutexExt;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

// About 400 bytes per item: a few large camera folders fit comfortably.
const MAX_ITEMS: usize = 40_000;

type Items = HashMap<(String, String), Arc<[u8]>>;

fn items() -> &'static Mutex<Items> {
    static ITEMS: OnceLock<Mutex<Items>> = OnceLock::new();
    ITEMS.get_or_init(Default::default)
}

pub(super) fn get(device_id: &str, path: &str) -> Option<Arc<[u8]>> {
    items()
        .lock_or_recover()
        .get(&(device_id.to_owned(), path.to_owned()))
        .cloned()
}

pub(super) fn remember(device_id: &str, path: String, id_list: Box<[u8]>) {
    let mut items = items().lock_or_recover();
    if items.len() >= MAX_ITEMS {
        // Starting over is cheap: the next visit looks folders up by name.
        items.clear();
    }
    items.insert((device_id.to_owned(), path), id_list.into());
}

/// Drops every remembered item of a device, after one of them failed to open.
pub(super) fn forget_device(device_id: &str) {
    items()
        .lock_or_recover()
        .retain(|(device, _), _| device != device_id);
}
