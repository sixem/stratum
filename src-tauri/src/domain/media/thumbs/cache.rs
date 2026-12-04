// Resolve individual cache files on demand and trim old thumbnails in the background.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};

use crate::domain::media::thumbnail_encoding::ThumbnailEncoding;

use super::{
    CacheTrimState, ThumbnailState, TRIM_SCAN_INTERVAL_SECS, TRIM_SCAN_THRESHOLD_PERCENT,
    TRIM_UNKNOWN_SCAN_GROWTH_BYTES,
};

struct CacheEntry {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

// Leave room below the 85% scan threshold for the next renders.
const TRIM_TARGET_PERCENT: u64 = 80;

pub(super) fn resolve_cache_dir(app_handle: &AppHandle) -> PathBuf {
    app_handle
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("thumbs")
}

pub(super) fn has_thumbnail(path: &Path) -> bool {
    // Look up the final path, so interrupted writes and evicted files are cache misses.
    path.metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
}

// Find a cached thumbnail in any encoding. The encoding depends on the image's
// transparency, which is only known after it has been decoded.
pub(super) fn cached_thumbnail(stem: &Path) -> Option<PathBuf> {
    ThumbnailEncoding::ALL
        .into_iter()
        .map(|encoding| stem.with_extension(encoding.extension()))
        .find(|path| has_thumbnail(path))
}

pub(super) fn maybe_trim_cache(state: &ThumbnailState, limit_mb: u32, added_bytes: u64) {
    maybe_trim_cache_at(
        &state.cache_dir,
        &state.trim_state,
        &state.cache_maintenance,
        limit_mb,
        added_bytes,
    );
}

fn maybe_trim_cache_at(
    cache_dir: &Path,
    trim: &std::sync::Mutex<CacheTrimState>,
    maintenance_lock: &std::sync::Mutex<()>,
    limit_mb: u32,
    added_bytes: u64,
) {
    if limit_mb == 0 {
        return;
    }
    let limit_bytes = limit_mb as u64 * 1024 * 1024;
    let target = limit_bytes * TRIM_TARGET_PERCENT / 100;

    let now = SystemTime::now();
    let (_maintenance, pending_for_scan) = {
        let mut trim_state = trim.lock().expect("thumb trim lock");

        if added_bytes > 0 {
            trim_state.pending_growth_bytes =
                trim_state.pending_growth_bytes.saturating_add(added_bytes);
        }

        let pending_growth = trim_state.pending_growth_bytes;
        if pending_growth == 0 {
            return;
        }

        let (should_scan, force_scan) = match trim_state.approx_total_bytes {
            Some(approx_total) => {
                let projected_total = approx_total.saturating_add(pending_growth);
                let threshold = limit_bytes.saturating_mul(TRIM_SCAN_THRESHOLD_PERCENT) / 100;
                // If the last trim could not free space, retry after the cooldown
                // or another batch of growth, instead of retrying every renderer.
                let force = projected_total >= limit_bytes
                    && (approx_total < limit_bytes || pending_growth >= limit_bytes - target);
                (projected_total >= threshold, force)
            }
            None => {
                let unknown_threshold = TRIM_UNKNOWN_SCAN_GROWTH_BYTES.min(limit_bytes);
                (pending_growth >= unknown_threshold, false)
            }
        };

        if !should_scan {
            return;
        }

        if !force_scan {
            if let Some(previous) = trim_state.last_trim {
                if now.duration_since(previous).unwrap_or_default()
                    < Duration::from_secs(TRIM_SCAN_INTERVAL_SECS)
                {
                    return;
                }
            }
        }

        // Other renders keep their growth recorded and can continue without scanning.
        let Ok(maintenance) = maintenance_lock.try_lock() else {
            return;
        };
        trim_state.last_trim = Some(now);
        (maintenance, pending_growth)
    };

    let (mut entries, mut total) = collect_cache_entries(cache_dir);
    if total >= limit_bytes {
        entries.sort_unstable_by_key(|entry| entry.modified);
        let mut oldest_first = entries.into_iter();
        while let Some(entry) = oldest_first.next() {
            if total <= target || (oldest_first.len() == 0 && total <= limit_bytes) {
                break;
            }
            if fs::remove_file(&entry.path).is_ok() {
                total = total.saturating_sub(entry.size);
            }
        }
    }

    let mut trim_state = trim.lock().expect("thumb trim lock");
    trim_state.approx_total_bytes = Some(total);
    trim_state.pending_growth_bytes = trim_state
        .pending_growth_bytes
        .saturating_sub(pending_for_scan);
}

pub(super) fn get_cache_dir(app_handle: &AppHandle) -> PathBuf {
    resolve_cache_dir(app_handle)
}

pub(super) fn clear_cache(state: &ThumbnailState) -> Result<(), String> {
    let _maintenance = state
        .cache_maintenance
        .lock()
        .expect("thumb maintenance lock");
    state
        .cache_generation
        .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    if state.cache_dir.exists() {
        fs::remove_dir_all(&state.cache_dir).map_err(|err| err.to_string())?;
    }
    fs::create_dir_all(&state.cache_dir).map_err(|err| err.to_string())?;

    reset_trim_state(&state.trim_state);
    Ok(())
}

pub(super) fn get_cache_size(app_handle: &AppHandle) -> Result<u64, String> {
    let cache_dir = resolve_cache_dir(app_handle);
    let mut total = 0u64;
    // The settings view needs just the total. Avoid retaining file paths and timestamps.
    visit_cache_files(&cache_dir, |_, metadata| {
        total = total.saturating_add(metadata.len());
    });
    Ok(total)
}

fn reset_trim_state(trim_state: &std::sync::Mutex<CacheTrimState>) {
    let mut trim_state = trim_state.lock().expect("thumb trim lock");
    trim_state.last_trim = None;
    trim_state.approx_total_bytes = Some(0);
    trim_state.pending_growth_bytes = 0;
}

fn collect_cache_entries(cache_dir: &Path) -> (Vec<CacheEntry>, u64) {
    let mut entries = Vec::new();
    let mut total = 0u64;
    visit_cache_files(cache_dir, |entry, metadata| {
        let size = metadata.len();
        total = total.saturating_add(size);
        entries.push(CacheEntry {
            path: entry.path(),
            modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            size,
        });
    });
    (entries, total)
}

fn visit_cache_files(cache_dir: &Path, mut visit: impl FnMut(fs::DirEntry, fs::Metadata)) {
    let mut stack = vec![cache_dir.to_path_buf()];

    while let Some(dir) = stack.pop() {
        let read_dir = match fs::read_dir(&dir) {
            Ok(value) => value,
            Err(_) => continue,
        };
        for item in read_dir {
            let entry = match item {
                Ok(value) => value,
                Err(_) => continue,
            };
            let metadata = match entry.metadata() {
                Ok(value) => value,
                Err(_) => continue,
            };
            if metadata.is_dir() {
                stack.push(entry.path());
            } else {
                visit(entry, metadata);
            }
        }
    }
}

#[cfg(test)]
mod remote_cache_tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn one_trim_leaves_room_for_subsequent_writes() {
        let dir = std::env::temp_dir().join(format!("stratum-cache-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let limit = 1024 * 1024;
        let state = Mutex::new(CacheTrimState {
            last_trim: None,
            approx_total_bytes: Some(limit),
            pending_growth_bytes: 0,
        });
        let maintenance = Mutex::new(());
        for index in 0..1056 {
            fs::write(dir.join(index.to_string()), [0; 1024]).unwrap();
            if index >= 1024 {
                maybe_trim_cache_at(&dir, &state, &maintenance, 1, 1024);
            }
        }
        let (_, total) = collect_cache_entries(&dir);
        let trim = state.lock().unwrap();
        assert_eq!(trim.pending_growth_bytes, 31 * 1024);
        assert_eq!(
            total,
            trim.approx_total_bytes.unwrap() + trim.pending_growth_bytes
        );
        assert!(total < limit);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn trim_counts_nested_remote_thumbnails_and_honors_limit() {
        let mut random = [0; 8];
        getrandom::fill(&mut random).unwrap();
        let dir = std::env::temp_dir().join(format!(
            "stratum-cache-test-{:016x}",
            u64::from_le_bytes(random)
        ));
        fs::create_dir_all(dir.join("remote")).unwrap();
        fs::write(dir.join("local.webp"), vec![1; 700_000]).unwrap();
        fs::write(dir.join("remote").join("one.webp"), vec![2; 700_000]).unwrap();
        let state = Mutex::new(CacheTrimState {
            last_trim: None,
            approx_total_bytes: Some(0),
            pending_growth_bytes: 0,
        });
        let maintenance = Mutex::new(());
        maybe_trim_cache_at(&dir, &state, &maintenance, 1, 1_400_000);
        let (_, total) = collect_cache_entries(&dir);
        assert!(total <= 1024 * 1024);
        reset_trim_state(&state);
        assert_eq!(state.lock().unwrap().approx_total_bytes, Some(0));
        fs::remove_dir_all(dir).unwrap();
    }
}
