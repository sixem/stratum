// End-to-end coverage for parent-folder matches in paged search and Quick Move.
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::domain::indexed_search::{
    IndexedEntryKind, IndexedFolderPageQuery, IndexedFolderScope, IndexedPathPage,
    IndexedPathPageQuery, IndexedPathQuery,
};

use super::super::{CatalogEntryRecord, IndexedCatalogStore};

struct TestCatalog {
    directory: PathBuf,
    store: IndexedCatalogStore,
}

impl TestCatalog {
    fn new(paths: &[(&str, IndexedEntryKind)]) -> Self {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("current time")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "stratum-parent-match-test-{}-{timestamp}",
            std::process::id()
        ));
        fs::create_dir(&directory).expect("create test directory");
        let store = IndexedCatalogStore::open(directory.join("catalog.db")).unwrap();
        store
            .connect()
            .unwrap()
            .execute(
                "INSERT INTO indexed_drive_catalog_state (drive_path, lifecycle_state, volume_id)
                 VALUES ('C:\\', 'ready', 'test-volume')",
                [],
            )
            .unwrap();
        let entries: Vec<_> = paths
            .iter()
            .map(|&(path, kind)| {
                let (_, name) = path.rsplit_once('\\').unwrap();
                CatalogEntryRecord::new(path.into(), name.to_lowercase(), kind)
            })
            .collect();
        let mut writer = store.begin_write().unwrap();
        writer.insert_batch(&entries).unwrap();
        writer.finish().unwrap();
        Self { directory, store }
    }

    // Read every page of a search, one result at a time to cross each tier boundary.
    fn search(&self, query: &str) -> Vec<String> {
        self.read_all(|cursor| {
            self.store.query_page(
                IndexedPathPageQuery {
                    search: IndexedPathQuery {
                        query: query.into(),
                        limit: Some(1),
                    },
                    cursor,
                },
                &volumes(),
            )
        })
    }

    fn quick_move(&self, query: &str) -> Vec<String> {
        self.read_all(|cursor| {
            self.store.query_folder_page(
                IndexedFolderPageQuery {
                    search: query.into(),
                    limit: Some(1),
                    cursor,
                    scope: IndexedFolderScope {
                        scope_roots: None,
                        max_depth: None,
                    },
                },
                &volumes(),
            )
        })
    }

    fn read_all(
        &self,
        page: impl Fn(Option<String>) -> Result<IndexedPathPage, String>,
    ) -> Vec<String> {
        let mut cursor = None;
        let mut paths = Vec::new();
        loop {
            let response = page(cursor).unwrap();
            paths.extend(response.matches.into_iter().map(|entry| entry.path));
            let Some(next) = response.next_cursor else {
                return paths;
            };
            cursor = Some(next);
        }
    }
}

impl Drop for TestCatalog {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

fn volumes() -> [(String, String); 1] {
    [("C:\\".into(), "test-volume".into())]
}

fn catalog() -> TestCatalog {
    use IndexedEntryKind::{Directory, File};
    TestCatalog::new(&[
        (r"C:\Pointers", Directory),
        (r"C:\Pointers\Keys", Directory),
        (r"C:\Pointers\Keys\notes.txt", File),
        (r"C:\Pointers\Archive", Directory),
        (r"C:\Pointers\Archive\old keys.txt", File),
        (r"C:\Pointers keys", Directory),
        (r"C:\Keys\Pointers", Directory),
        (r"C:\Other\Keys", Directory),
    ])
}

#[test]
fn parent_folder_matches_follow_every_name_match() {
    let catalog = catalog();
    assert_eq!(
        catalog.search("pointers keys"),
        [
            r"C:\Pointers keys",
            r"C:\Pointers\Keys",
            r"C:\Pointers\Archive\old keys.txt",
        ]
    );
    assert_eq!(
        catalog.search("point arch keys"),
        [r"C:\Pointers\Archive\old keys.txt"]
    );
    // Parent words keep their order and the last word stays on the item's name.
    assert!(catalog.search("archive pointers keys").is_empty());
    assert_eq!(
        catalog.search("keys notes"),
        [r"C:\Pointers\Keys\notes.txt"]
    );
}

#[test]
fn quick_move_lists_parent_folder_matches_for_folders_only() {
    let catalog = catalog();
    assert_eq!(
        catalog.quick_move("pointers keys"),
        [r"C:\Pointers keys", r"C:\Pointers\Keys"]
    );
}

#[test]
fn parent_folder_matches_need_a_plain_parent_word_and_an_indexed_name_word() {
    let catalog = catalog();
    // Two letters give the trigram index nothing to narrow the name with.
    assert_eq!(catalog.search("pointers ke"), [r"C:\Pointers keys"]);
    assert_eq!(catalog.search("point* keys"), [r"C:\Pointers keys"]);
}
