// Exercise restart, visibility, and remount boundaries with a disposable DB.
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use super::*;
use crate::domain::indexed_search::{IndexedEntryKind, IndexedPathQuery};

const DRIVE: &str = r"C:\";
const VOLUME: &str = "fixture-volume";

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "stratum-recursive-build-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn catalog(&self) -> IndexedCatalogStore {
        IndexedCatalogStore::open(self.0.join("catalog.db")).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn record(path: &str, kind: IndexedEntryKind) -> CatalogEntryRecord {
    let name = path.rsplit('\\').next().unwrap().to_ascii_lowercase();
    CatalogEntryRecord::new(path.to_owned(), name, kind)
}

fn listed(relative: &str, records: Vec<CatalogEntryRecord>, children: &[&str]) -> ScannedDirectory {
    ScannedDirectory {
        relative: relative.into(),
        records,
        children: children.iter().map(|child| (*child).into()).collect(),
    }
}

// Earlier versions saved large folders in parts, straight into the catalog,
// and marked the folder as interrupted until its last part was saved.
fn save_legacy_partial_folder(
    catalog: &IndexedCatalogStore,
    relative: &str,
    record: &CatalogEntryRecord,
    child: &str,
) {
    let connection = catalog.connect().unwrap();
    super::super::writer::insert_records(&connection, std::slice::from_ref(record), true).unwrap();
    connection
        .execute(
            "INSERT INTO indexed_recursive_directories VALUES (?1, ?2)",
            [DRIVE, child],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE indexed_recursive_builds SET active_dir = ?2 WHERE drive_path = ?1",
            [DRIVE, relative],
        )
        .unwrap();
}

fn find(catalog: &IndexedCatalogStore, name: &str, volume: &str) -> Vec<String> {
    catalog
        .query(
            IndexedPathQuery {
                query: name.into(),
                limit: Some(10),
            },
            &[(DRIVE.into(), volume.into())],
        )
        .unwrap()
        .into_iter()
        .map(|record| record.path)
        .collect()
}

#[test]
fn interrupted_first_scan_keeps_finished_directories_and_hides_all_staged_rows() {
    let fixture = Fixture::new();
    let catalog = fixture.catalog();
    let first_checkpoint = JournalCheckpoint {
        journal_id: 42,
        next_usn: 256,
    };
    let mut scan = RecursiveBuild::open(&catalog, DRIVE, VOLUME, 1, Some(first_checkpoint))
        .unwrap()
        .unwrap();
    scan.clear_interrupted_directory(&|| false).unwrap();
    assert_eq!(scan.pending_directories().unwrap(), [""]);
    scan.write_batch(&[listed(
        "",
        vec![
            record(r"C:\done.txt", IndexedEntryKind::File),
            record(r"C:\pending", IndexedEntryKind::Directory),
        ],
        &["pending"],
    )])
    .unwrap();
    assert_eq!(scan.pending_directories().unwrap(), ["pending"]);
    save_legacy_partial_folder(
        &catalog,
        "pending",
        &record(r"C:\pending\obsolete.txt", IndexedEntryKind::File),
        r"pending\stale-child",
    );
    assert!(catalog.load_ready_drive_snapshots().unwrap().is_empty());
    assert!(find(&catalog, "done", VOLUME).is_empty());
    drop(scan);
    drop(catalog);

    let catalog = fixture.catalog();
    let later_checkpoint = JournalCheckpoint {
        next_usn: 512,
        ..first_checkpoint
    };
    let mut scan = RecursiveBuild::open(&catalog, DRIVE, VOLUME, 2, Some(later_checkpoint))
        .unwrap()
        .unwrap();
    assert_eq!(scan.entries, 2);
    scan.clear_interrupted_directory(&|| false).unwrap();
    assert_eq!(scan.pending_directories().unwrap(), ["pending"]);
    scan.write_batch(&[listed(
        "pending",
        vec![record(r"C:\pending\current.txt", IndexedEntryKind::File)],
        &[],
    )])
    .unwrap();
    assert!(scan.pending_directories().unwrap().is_empty());
    assert!(scan
        .publish("recursive fallback", || Err("drive changed".into()))
        .is_err());
    assert!(catalog.load_ready_drive_snapshots().unwrap().is_empty());
    assert!(find(&catalog, "current", VOLUME).is_empty());
    scan.publish("recursive fallback", || Ok(())).unwrap();

    let snapshots = catalog.load_ready_drive_snapshots().unwrap();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].entry_count, Some(3));
    assert_eq!(snapshots[0].journal_checkpoint, Some(first_checkpoint));
    assert_eq!(find(&catalog, "done", VOLUME), [r"C:\done.txt"]);
    assert_eq!(
        find(&catalog, "current", VOLUME),
        [r"C:\pending\current.txt"]
    );
    assert!(find(&catalog, "obsolete", VOLUME).is_empty());
    assert!(RecursiveBuild::open(&catalog, DRIVE, VOLUME, 3, None)
        .unwrap()
        .is_none());
}

#[test]
fn a_replacement_volume_discards_partial_rows_and_invalidates_the_old_attempt() {
    let fixture = Fixture::new();
    let catalog = fixture.catalog();
    let mut original = RecursiveBuild::open(&catalog, DRIVE, VOLUME, 1, None)
        .unwrap()
        .unwrap();
    original.clear_interrupted_directory(&|| false).unwrap();
    original
        .write_batch(&[listed(
            "",
            vec![record(r"C:\former.txt", IndexedEntryKind::File)],
            &[],
        )])
        .unwrap();

    let replacement_volume = "replacement-volume";
    let mut replacement = RecursiveBuild::open(&catalog, DRIVE, replacement_volume, 2, None)
        .unwrap()
        .unwrap();
    assert!(original.publish("recursive fallback", || Ok(())).is_err());
    assert!(original
        .write_batch(&[listed("", Vec::new(), &[])])
        .is_err());
    replacement.clear_interrupted_directory(&|| false).unwrap();
    assert_eq!(replacement.pending_directories().unwrap(), [""]);
    replacement
        .write_batch(&[listed(
            "",
            vec![record(r"C:\replacement.txt", IndexedEntryKind::File)],
            &[],
        )])
        .unwrap();
    replacement
        .publish("recursive fallback", || Ok(()))
        .unwrap();

    assert!(find(&catalog, "former", VOLUME).is_empty());
    assert!(find(&catalog, "former", replacement_volume).is_empty());
    assert_eq!(
        find(&catalog, "replacement", replacement_volume),
        [r"C:\replacement.txt"]
    );
}
