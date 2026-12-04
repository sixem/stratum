// Collect a standard-token baseline that survives restarts.
//
// Several threads list folders while this thread saves them in batches. Each
// batch commits its folders' entries together with the folders still left to
// list, so an interrupted scan resumes from the last batch.
use std::{
    fs::File,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use crate::platform::windows::file_names::plain_component;

use super::{
    catalog::{recursive_build::RecursiveBuild, IndexedCatalogStore},
    directory_crawl::{crawl, CrawlRoot},
    scan::{ensure_scan_not_cancelled, DriveScanCapture, DriveScanSummary, FILESYSTEM_SCAN_SOURCE},
    watched_paths::{has_exact_name, pin_directory},
};

/// Folders nested deeper than this are indexed but not traversed.
pub(super) const MAX_FRONTIER_DEPTH: usize = 512;
/// Entries saved per transaction. Larger batches spend less time committing.
const BATCH_ENTRIES: usize = 32_768;
/// Save at least this often so progress survives an interruption.
const BATCH_INTERVAL: Duration = Duration::from_secs(1);

pub(super) fn scan(
    catalog: &IndexedCatalogStore,
    capture: &DriveScanCapture<'_>,
    started_at: u64,
    should_cancel: &impl Fn() -> bool,
    validate_mount: &impl Fn() -> Result<(), String>,
) -> Result<Option<DriveScanSummary>, String> {
    ensure_scan_not_cancelled(should_cancel)?;
    validate_mount()?;
    let Some(mut build) = RecursiveBuild::open(
        catalog,
        capture.drive_path,
        capture.volume_id,
        started_at,
        capture.checkpoint,
    )?
    else {
        // A complete snapshot must stay readable until its atomic refresh
        // publishes; never expose chunks written for its replacement.
        return Ok(None);
    };
    let resumed_at = build.entries;
    if resumed_at > 0 {
        crate::app_log!(
            "[indexed-search] scan: resuming {} with {resumed_at} durable entries",
            capture.drive_path
        );
    }
    build.clear_interrupted_directory(should_cancel)?;
    let pending = build.pending_directories()?;
    let root = CrawlRoot {
        volume: Path::new(capture.volume_guid),
        drive_path: capture.drive_path,
        excluded_directory: capture.excluded_directory,
    };
    let mut batch = Vec::new();
    let mut batch_entries = 0;
    let mut last_write = Instant::now();
    crawl(&root, pending, &mut |directory| {
        ensure_scan_not_cancelled(should_cancel)?;
        batch_entries += directory.records.len() + 1;
        batch.push(directory);
        if batch_entries >= BATCH_ENTRIES || last_write.elapsed() >= BATCH_INTERVAL {
            validate_mount()?;
            build.write_batch(&batch)?;
            batch.clear();
            batch_entries = 0;
            last_write = Instant::now();
        }
        Ok(())
    })?;
    if !batch.is_empty() {
        ensure_scan_not_cancelled(should_cancel)?;
        validate_mount()?;
        build.write_batch(&batch)?;
    }
    build.publish(FILESYSTEM_SCAN_SOURCE, || {
        ensure_scan_not_cancelled(should_cancel)?;
        validate_mount()
    })?;
    crate::app_log!(
        "[indexed-search] scan: recursive baseline complete drive={} entries={} resumed_at={resumed_at}",
        capture.drive_path, build.entries
    );
    Ok(Some(DriveScanSummary {
        entries_indexed: build.entries,
        checkpoint: build.checkpoint,
    }))
}

/// Opens a saved folder by path while pinning every ancestor, so none can be
/// swapped for a junction meanwhile. Used where no parent handle is open.
pub(super) fn open_frontier(volume: &Path, relative: &str) -> Option<(PathBuf, Vec<File>, usize)> {
    let mut path = volume.to_path_buf();
    let mut pinned = Vec::new();
    if !relative.is_empty() {
        for component in relative.split('\\') {
            if !plain_component(component) || pinned.len() == MAX_FRONTIER_DEPTH {
                return None;
            }
            path.push(component);
            let directory = pin_directory(&path).ok()?;
            if !has_exact_name(&path).ok()? {
                return None;
            }
            pinned.push(directory);
        }
    }
    let depth = pinned.len();
    Some((path, pinned, depth))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{domain::indexed_search::IndexedPathQuery, services::indexed_search::windows};
    use std::{
        fs,
        process::Command,
        time::{SystemTime, UNIX_EPOCH},
    };

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "stratum-resumable-scan-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn resumable_scan_uses_guid_paths_and_skips_a_junction_installed_after_checkpoint() {
        let fixture = Fixture::new();
        let source = fixture.0.join("source");
        fs::create_dir(&source).unwrap();
        fs::create_dir(source.join("redirected")).unwrap();
        fs::create_dir(source.join("ordinary")).unwrap();
        fs::create_dir(fixture.0.join("other")).unwrap();
        fs::write(fixture.0.join("other").join("outside.txt"), "").unwrap();
        fs::write(source.join("durable-root.txt"), "").unwrap();
        fs::write(source.join("ordinary").join("ordinary-child.txt"), "").unwrap();

        let root = source.ancestors().last().unwrap();
        let drive = root.to_str().unwrap().to_ascii_uppercase();
        let physical_volume = windows::discover_drive(&drive);
        let guid = physical_volume.volume_guid.unwrap();
        let volume_id = physical_volume.volume_identity.unwrap();
        let physical_root = Path::new(&guid).join(source.strip_prefix(root).unwrap());
        let capture = DriveScanCapture {
            drive_path: &drive,
            volume_guid: physical_root.to_str().unwrap(),
            volume_id: &volume_id,
            checkpoint: None,
            excluded_directory: None,
        };
        let store = IndexedCatalogStore::open(fixture.0.join("catalog.db")).unwrap();
        let stop_after_root = || {
            store.connect().unwrap().query_row(
                "SELECT EXISTS(SELECT 1 FROM indexed_recursive_builds WHERE completed_entries > 0)",
                [],
                |row| row.get(0),
            ).unwrap()
        };
        assert!(matches!(
            scan(&store, &capture, 1, &stop_after_root, &|| Ok(())),
            Err(error) if error == super::super::scan::SCAN_CANCELLED_MESSAGE
        ));
        assert!(store.load_ready_drive_snapshots().unwrap().is_empty());

        fs::remove_file(source.join("durable-root.txt")).unwrap();
        fs::remove_dir(source.join("redirected")).unwrap();
        let junction = Command::new("cmd.exe")
            .current_dir(&fixture.0)
            .args(["/d", "/c", "mklink", "/j", "source\\redirected", "other"])
            .output()
            .unwrap();
        assert!(
            junction.status.success(),
            "{}",
            String::from_utf8_lossy(&junction.stderr)
        );

        let scan = scan(&store, &capture, 2, &|| false, &|| Ok(()))
            .unwrap()
            .unwrap();
        assert_eq!(scan.entries_indexed, 4);
        let search = |name: &str| {
            store
                .query(
                    IndexedPathQuery {
                        query: name.into(),
                        limit: Some(10),
                    },
                    &[(drive.clone(), volume_id.clone())],
                )
                .unwrap()
        };
        // The completed root survives reopening, while only the pending
        // ordinary directory is traversed in the second invocation.
        assert_eq!(search("durable-root").len(), 1);
        assert_eq!(search("ordinary-child").len(), 1);
        assert!(search("outside").is_empty());

        // Refreshes of a published index use the other baseline scanner.
        // It should replace the saved rows and still skip the junction target.
        fs::write(source.join("fresh-root.txt"), "").unwrap();
        let refreshed =
            super::super::scan::scan_drive_into_catalog(&store, &capture, &|| false, &|| Ok(()))
                .unwrap();
        assert_eq!(refreshed.entries_indexed, 4);
        assert_eq!(search("fresh-root").len(), 1);
        assert!(search("durable-root").is_empty());
        assert!(search("outside").is_empty());
    }
}
