// Directory listing and lightweight metadata helpers live here.
// The listing scan precomputes a normalized name once per entry for search and sorting.
use super::super::{
    DirChildrenResult, EntryMeta, FileEntry, ListDirOptions, ListDirResult,
    ListDirWithParentResult, SortDir, SortKey, SortState,
};
use super::places::home_dir;
use super::sort::{compare_entry_fields, default_sort_state, normalize_name, EntrySortFields};
use crate::domain::file_search::{FileSearch, FileSearchFilters};
use crate::sync::MutexExt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, OnceLock};

const LIST_DIR_CANCEL_CHECK_INTERVAL: usize = 32;
const LIST_DIR_CANCEL_MESSAGE: &str = "Directory listing canceled";
const NAME_SNAPSHOT_ENTRY_LIMIT: usize = 100_000;
const NAME_SNAPSHOT_BYTE_LIMIT: usize = 32 * 1024 * 1024;

// Track the newest list_dir generation so older scans can stop early.
static LIST_DIR_LATEST_GENERATION: [AtomicU64; 2] = [AtomicU64::new(0), AtomicU64::new(0)];

#[derive(Clone)]
struct ScannedEntry {
    file_entry: FileEntry,
    normalized_name: String,
}

struct NameSnapshot {
    path: PathBuf,
    direction: SortDir,
    show_hidden: bool,
    generation: u64,
    entries: Vec<ScannedEntry>,
    total_count: usize,
    unsupported_name_count: usize,
}

fn name_snapshots() -> &'static [Mutex<Option<Arc<NameSnapshot>>>; 2] {
    static SNAPSHOTS: OnceLock<[Mutex<Option<Arc<NameSnapshot>>>; 2]> = OnceLock::new();
    SNAPSHOTS.get_or_init(|| [Mutex::new(None), Mutex::new(None)])
}

type ScanGeneration = (&'static AtomicU64, u64);

fn start_list_dir_generation(
    pane: super::super::FilePane,
    generation: Option<u64>,
) -> Result<Option<ScanGeneration>, String> {
    let generation = match generation {
        Some(value) => value,
        None => return Ok(None),
    };

    // fetch_max keeps the newest generation when requests overlap.
    let latest = &LIST_DIR_LATEST_GENERATION[pane as usize];
    let previous = latest.fetch_max(generation, AtomicOrdering::Relaxed);
    if previous > generation {
        return Err(LIST_DIR_CANCEL_MESSAGE.into());
    }
    Ok(Some((latest, generation)))
}

fn is_list_dir_generation_stale(generation: Option<ScanGeneration>) -> bool {
    match generation {
        Some((latest, value)) => latest.load(AtomicOrdering::Relaxed) != value,
        None => false,
    }
}

fn should_cancel_list_dir(generation: Option<ScanGeneration>, scanned: usize) -> bool {
    if !scanned.is_multiple_of(LIST_DIR_CANCEL_CHECK_INTERVAL) {
        return false;
    }
    is_list_dir_generation_stale(generation)
}

// Items Windows marks hidden, which Explorer leaves out unless asked. This also covers
// the hidden system junctions in a profile folder, such as "Application Data".
#[cfg(windows)]
fn is_hidden(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

fn scan_dir_entry(
    entry: fs::DirEntry,
    name: String,
    include_meta: bool,
    name_query: &str,
    filters: &FileSearchFilters,
) -> Option<ScannedEntry> {
    let normalized_name = normalize_name(&name);
    if !normalized_name.contains(name_query) {
        return None;
    }

    // Check kind before metadata so a size search never has to stat folders
    // or names and extensions that will be excluded anyway.
    let file_type = entry.file_type().ok()?;
    #[cfg(windows)]
    let is_dir = {
        use std::os::windows::fs::FileTypeExt;
        file_type.is_dir() || file_type.is_symlink_dir()
    };
    if filters.has_filters()
        && ((is_dir && filters.has_size()) || !filters.matches_type(&normalized_name, is_dir))
    {
        return None;
    }

    // Pull metadata once when needed so we can derive is_dir + size/modified without
    // a second syscall.
    let metadata = if include_meta || filters.has_size() {
        entry.metadata().ok()
    } else {
        None
    };
    let (size, modified) = if !is_dir {
        match metadata.as_ref() {
            Some(meta) => (
                Some(meta.len()),
                meta.modified().ok().and_then(super::super::to_epoch_ms),
            ),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    if !filters.matches_size(size) {
        return None;
    }

    Some(ScannedEntry {
        file_entry: FileEntry {
            name,
            path: entry.path().into_os_string().into_string().ok()?,
            is_dir,
            size,
            modified,
        },
        normalized_name,
    })
}

pub fn list_dir(path: String, options: Option<ListDirOptions>) -> Result<ListDirResult, String> {
    let target = if path.trim().is_empty() {
        home_dir().ok_or_else(|| "Unable to resolve home directory".to_string())?
    } else {
        PathBuf::from(path)
    };
    #[cfg(windows)]
    if crate::platform::windows::file_names::has_unsupported_component(&target) {
        return Err("This folder path contains a name Windows cannot address reliably.".into());
    }
    let options = options.unwrap_or_default();
    let generation = start_list_dir_generation(options.pane, options.generation)?;
    let sort = options.sort.unwrap_or_else(default_sort_state);
    let search = FileSearch::parse(options.search.as_deref().unwrap_or_default());
    let fast = options.fast.unwrap_or(false);
    // For size/modified sorts we need file metadata, but keep folders name-sorted.
    let include_meta =
        options.include_meta.unwrap_or(false) || (!fast && !matches!(sort.key, SortKey::Name));
    let query = ListQuery {
        name_query: normalize_name(&search.name_query),
        filters: search.filters,
        target,
        pane: options.pane as usize,
        generation,
        sort,
        show_hidden: options.show_hidden.unwrap_or(true),
        include_meta,
        snapshot_generation: options.snapshot_generation,
    };
    // A name-only listing can be kept and filtered again without a new scan.
    let name_only = query.generation.is_some()
        && query.sort.key == SortKey::Name
        && !query.include_meta
        && !query.filters.has_filters();

    // Only reuse a complete listing explicitly identified by this pane. A
    // forced refresh or a metadata-dependent query always scans the folder.
    if name_only {
        if let Some(result) = query.list_from_snapshot() {
            return result;
        }
    }

    let capture_snapshot = options.capture_name_snapshot.unwrap_or(false) && name_only;
    let mut scan = query.scan(capture_snapshot)?;
    if is_list_dir_generation_stale(query.generation) {
        return Err(LIST_DIR_CANCEL_MESSAGE.into());
    }
    sort_scanned(&mut scan.items, &query.sort);

    // Navigation can change while a large result is being sorted.
    if is_list_dir_generation_stale(query.generation) {
        return Err(LIST_DIR_CANCEL_MESSAGE.into());
    }
    query.store_snapshot(&scan);
    let Scan {
        items,
        total_count,
        unsupported_name_count,
        capture_snapshot,
    } = scan;
    Ok(ListDirResult {
        entries: items
            .into_iter()
            .filter(|item| !capture_snapshot || item.normalized_name.contains(&query.name_query))
            .map(|item| item.file_entry)
            .collect(),
        total_count,
        unsupported_name_count,
    })
}

// The resolved options of one list_dir call.
struct ListQuery {
    target: PathBuf,
    pane: usize,
    generation: Option<ScanGeneration>,
    sort: SortState,
    filters: FileSearchFilters,
    name_query: String,
    show_hidden: bool,
    include_meta: bool,
    snapshot_generation: Option<u64>,
}

// What one directory scan found. While `capture_snapshot` holds, `items` keeps
// every name, so the listing can be cached and filtered later.
struct Scan {
    items: Vec<ScannedEntry>,
    total_count: usize,
    unsupported_name_count: usize,
    capture_snapshot: bool,
}

impl ListQuery {
    // Filters this pane's cached listing when it matches the request exactly.
    fn list_from_snapshot(&self) -> Option<Result<ListDirResult, String>> {
        let snapshot_generation = self.snapshot_generation?;
        let snapshot = name_snapshots()[self.pane].lock_or_recover().clone()?;
        if snapshot.generation != snapshot_generation
            || snapshot.path != self.target
            || snapshot.direction != self.sort.dir
            || snapshot.show_hidden != self.show_hidden
        {
            return None;
        }
        let mut entries = Vec::new();
        for (index, entry) in snapshot.entries.iter().enumerate() {
            if should_cancel_list_dir(self.generation, index) {
                return Some(Err(LIST_DIR_CANCEL_MESSAGE.into()));
            }
            if entry.normalized_name.contains(&self.name_query) {
                entries.push(entry.file_entry.clone());
            }
        }
        if is_list_dir_generation_stale(self.generation) {
            return Some(Err(LIST_DIR_CANCEL_MESSAGE.into()));
        }
        Some(Ok(ListDirResult {
            entries,
            total_count: snapshot.total_count,
            unsupported_name_count: snapshot.unsupported_name_count,
        }))
    }

    // Reads the folder once. A snapshot capture stops, and the name filter is
    // applied, as soon as the listing grows past the snapshot limits.
    fn scan(&self, mut capture_snapshot: bool) -> Result<Scan, String> {
        let entries = fs::read_dir(&self.target).map_err(|err| err.to_string())?;
        let mut items = Vec::new();
        let mut total_count = 0;
        let mut unsupported_name_count = 0;
        let mut snapshot_bytes = 0usize;

        for (scanned, entry) in entries.enumerate() {
            if should_cancel_list_dir(self.generation, scanned) {
                return Err(LIST_DIR_CANCEL_MESSAGE.into());
            }
            let entry = match entry {
                Ok(value) => value,
                Err(_) => continue,
            };
            // On Windows the attributes come with the directory read, so this adds no file access.
            if !self.show_hidden && entry.metadata().is_ok_and(|metadata| is_hidden(&metadata)) {
                continue;
            }
            total_count += 1;
            // Only expose names that both JSON and the Windows Shell can address exactly.
            let Ok(name) = entry.file_name().into_string() else {
                unsupported_name_count += 1;
                continue;
            };
            #[cfg(windows)]
            if !crate::platform::windows::file_names::plain_component(&name) {
                unsupported_name_count += 1;
                continue;
            }

            if let Some(scanned_entry) = scan_dir_entry(
                entry,
                name,
                self.include_meta,
                if capture_snapshot {
                    ""
                } else {
                    &self.name_query
                },
                &self.filters,
            ) {
                if capture_snapshot {
                    snapshot_bytes = snapshot_bytes
                        .saturating_add(std::mem::size_of::<ScannedEntry>())
                        .saturating_add(scanned_entry.file_entry.name.len())
                        .saturating_add(scanned_entry.file_entry.path.len())
                        .saturating_add(scanned_entry.normalized_name.len());
                }
                items.push(scanned_entry);
                if capture_snapshot
                    && (items.len() > NAME_SNAPSHOT_ENTRY_LIMIT
                        || snapshot_bytes > NAME_SNAPSHOT_BYTE_LIMIT)
                {
                    capture_snapshot = false;
                    items.retain(|item| item.normalized_name.contains(&self.name_query));
                }
            }
        }
        Ok(Scan {
            items,
            total_count,
            unsupported_name_count,
            capture_snapshot,
        })
    }

    // Keeps a complete name-sorted listing for this pane, unless a newer
    // listing has started since.
    fn store_snapshot(&self, scan: &Scan) {
        let Some((_, value)) = self
            .generation
            .filter(|_| scan.capture_snapshot && scan.items.len() <= NAME_SNAPSHOT_ENTRY_LIMIT)
        else {
            return;
        };
        let mut slot = name_snapshots()[self.pane].lock_or_recover();
        if !is_list_dir_generation_stale(self.generation) {
            *slot = Some(Arc::new(NameSnapshot {
                path: self.target.clone(),
                direction: self.sort.dir,
                show_hidden: self.show_hidden,
                generation: self.snapshot_generation.unwrap_or(value),
                entries: scan.items.clone(),
                total_count: scan.total_count,
                unsupported_name_count: scan.unsupported_name_count,
            }));
        }
    }
}

fn sort_scanned(items: &mut [ScannedEntry], sort: &SortState) {
    if items.len() > 1 {
        items.sort_by(|left, right| {
            compare_entry_fields(
                EntrySortFields {
                    is_dir: left.file_entry.is_dir,
                    name: &left.file_entry.name,
                    normalized_name: &left.normalized_name,
                    size: left.file_entry.size,
                    modified: left.file_entry.modified,
                },
                EntrySortFields {
                    is_dir: right.file_entry.is_dir,
                    name: &right.file_entry.name,
                    normalized_name: &right.normalized_name,
                    size: right.file_entry.size,
                    modified: right.file_entry.modified,
                },
                sort,
            )
        });
    }
}

pub fn list_dir_with_parent(
    path: String,
    options: Option<ListDirOptions>,
) -> Result<ListDirWithParentResult, String> {
    let path_copy = path.clone();
    let result = list_dir(path, options)?;
    let parent_path = parent_dir(path_copy);
    Ok(ListDirWithParentResult {
        entries: result.entries,
        total_count: result.total_count,
        unsupported_name_count: result.unsupported_name_count,
        parent_path,
    })
}

pub fn stat_entries(paths: Vec<String>) -> Vec<EntryMeta> {
    let mut results = Vec::with_capacity(paths.len());

    for path in paths {
        if path.trim().is_empty() {
            continue;
        }
        let (size, modified) = match fs::metadata(&path) {
            Ok(metadata) => {
                let is_dir = metadata.is_dir();
                let size = if is_dir { None } else { Some(metadata.len()) };
                let modified = metadata.modified().ok().and_then(super::super::to_epoch_ms);
                (size, modified)
            }
            Err(_) => (None, None),
        };

        results.push(EntryMeta {
            path,
            size,
            modified,
        });
    }

    results
}

/// Returns listing rows for the given direct children of `folder` that still
/// exist. The folder watch uses this to update a displayed listing in place
/// instead of reading the whole folder again. Paths outside the folder and
/// missing entries are left out. An existing name the listing would hide sets
/// `unsupported`, because only a full listing can count it. Hidden items count as
/// missing when `show_hidden` is false, like the listing.
pub fn stat_dir_children(
    folder: String,
    paths: Vec<String>,
    show_hidden: bool,
) -> DirChildrenResult {
    let folder = Path::new(&folder);
    let mut unsupported = false;
    let entries = paths
        .into_iter()
        .filter_map(|path| {
            let name = direct_child_name(folder, Path::new(&path))?.to_owned();
            // Match the listing scan, which reads entries without following links.
            let metadata = fs::symlink_metadata(&path).ok()?;
            if !show_hidden && is_hidden(&metadata) {
                return None;
            }
            #[cfg(windows)]
            if !crate::platform::windows::file_names::plain_component(&name) {
                unsupported = true;
                return None;
            }
            let file_type = metadata.file_type();
            #[cfg(windows)]
            let is_dir = {
                use std::os::windows::fs::FileTypeExt;
                file_type.is_dir() || file_type.is_symlink_dir()
            };
            let (size, modified) = if is_dir {
                (None, None)
            } else {
                (
                    Some(metadata.len()),
                    metadata.modified().ok().and_then(super::super::to_epoch_ms),
                )
            };
            Some(FileEntry {
                name,
                path,
                is_dir,
                size,
                modified,
            })
        })
        .collect();
    DirChildrenResult {
        entries,
        unsupported,
    }
}

fn direct_child_name<'a>(folder: &Path, path: &'a Path) -> Option<&'a str> {
    let mut components = path.strip_prefix(folder).ok()?.components();
    match (components.next(), components.next()) {
        (Some(std::path::Component::Normal(name)), None) => name.to_str(),
        _ => None,
    }
}

pub fn parent_dir(path: String) -> Option<String> {
    let target = Path::new(&path);
    target
        .parent()
        .map(|parent| parent.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::filesystem::FilePane;

    struct TestFolder(PathBuf);
    impl Drop for TestFolder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn test_folder() -> TestFolder {
        let root = TestFolder(std::env::temp_dir().join(format!(
            "stratum-listing-{}-{}",
            std::process::id(),
            getrandom::u64().unwrap()
        )));
        fs::create_dir(&root.0).unwrap();
        root
    }

    #[test]
    fn stat_dir_children_returns_only_existing_direct_children() {
        let root = test_folder();
        let folder = root.0.to_str().unwrap().to_owned();
        fs::write(root.0.join("file.txt"), b"abc").unwrap();
        fs::create_dir(root.0.join("sub")).unwrap();
        let child = |name: &str| root.0.join(name).to_str().unwrap().to_owned();
        let nested = root.0.join("sub").join("deep.txt");
        fs::write(&nested, b"x").unwrap();
        let result = stat_dir_children(
            folder.clone(),
            vec![
                child("file.txt"),
                child("sub"),
                child("missing.txt"),
                nested.to_str().unwrap().to_owned(),
                folder,
            ],
            true,
        );
        assert!(!result.unsupported);
        let entries = result.entries;
        assert_eq!(entries.len(), 2);
        assert_eq!(
            (entries[0].name.as_str(), entries[0].is_dir, entries[0].size),
            ("file.txt", false, Some(3))
        );
        assert!(entries[0].modified.is_some());
        assert_eq!(
            (entries[1].name.as_str(), entries[1].is_dir, entries[1].size),
            ("sub", true, None)
        );
    }

    #[cfg(windows)]
    #[test]
    fn ambiguous_windows_names_are_hidden_and_cannot_rename_a_sibling() {
        use crate::domain::filesystem::{rename_entry, validate_batch_rename, BatchRenameRequest};
        let root = test_folder();
        let exact = fs::canonicalize(&root.0).unwrap();
        let sibling = root.0.join("notes.txt");
        fs::write(&sibling, b"ordinary").unwrap();
        for name in ["notes.txt.", "notes.txt ", "NUL.txt"] {
            fs::write(exact.join(name), name.as_bytes()).unwrap();
        }
        let folder = root.0.to_str().unwrap().to_owned();
        for pane in [FilePane::Main, FilePane::Bottom] {
            let listed = list_dir_with_parent(
                folder.clone(),
                Some(ListDirOptions {
                    pane,
                    ..Default::default()
                }),
            )
            .unwrap();
            assert_eq!((listed.total_count, listed.unsupported_name_count), (4, 3));
            assert_eq!(listed.entries.len(), 1);
            assert_eq!(Path::new(&listed.entries[0].path), sibling);
        }
        for name in ["notes.txt.", "notes.txt ", "NUL.txt"] {
            let path = root.0.join(name).to_str().unwrap().to_owned();
            let request = BatchRenameRequest {
                path: path.clone(),
                next_name: "renamed.txt".into(),
            };
            assert!(validate_batch_rename(vec![request])[0].is_some());
            assert!(rename_entry(path, "renamed.txt".into(), None).is_err());
            assert_eq!(fs::read(exact.join(name)).unwrap(), name.as_bytes());
        }
        assert_eq!(fs::read(&sibling).unwrap(), b"ordinary");
        assert!(!root.0.join("renamed.txt").exists());
        // Remove the fixture through its exact native path.
        fs::remove_dir_all(exact).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn unrepresentable_names_cannot_address_the_replacement_character_sibling() {
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;

        let root = test_folder();
        let invalid = OsString::from_wide(&[0x61, 0xd800, 0x2e, 0x74, 0x78, 0x74]);
        let invalid = root.0.join(invalid);
        let sibling = root.0.join("a�.txt");
        fs::write(&invalid, b"unrepresentable").unwrap();
        fs::write(&sibling, b"literal replacement").unwrap();
        let folder = root.0.to_str().unwrap().to_owned();
        let options = |query, generation, snapshot_generation| ListDirOptions {
            sort: None,
            search: query,
            fast: Some(true),
            include_meta: None,
            generation: Some(generation),
            snapshot_generation,
            capture_name_snapshot: Some(true),
            pane: FilePane::Main,
            show_hidden: None,
        };
        let listed = list_dir_with_parent(folder.clone(), Some(options(None, 1, None))).unwrap();
        assert_eq!((listed.total_count, listed.unsupported_name_count), (2, 1));
        assert_eq!(listed.entries.len(), 1);
        let cached = list_dir(folder.clone(), Some(options(Some("�".into()), 2, Some(1)))).unwrap();
        assert_eq!((cached.total_count, cached.unsupported_name_count), (2, 1));
        assert_eq!(cached.entries.len(), 1);
        assert_eq!(cached.entries[0].path, listed.entries[0].path);
        assert_eq!(Path::new(&listed.entries[0].path), sibling);
        assert_eq!(
            fs::read(&listed.entries[0].path).unwrap(),
            b"literal replacement"
        );
        fs::remove_file(&listed.entries[0].path).unwrap();
        let refreshed = list_dir(folder, None).unwrap();
        assert_eq!(
            (refreshed.total_count, refreshed.unsupported_name_count),
            (1, 1)
        );
        assert!(refreshed.entries.is_empty());
        assert_eq!(fs::read(invalid).unwrap(), b"unrepresentable");
    }

    #[cfg(windows)]
    #[test]
    fn hidden_items_are_left_out_only_when_asked() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN};
        let root = test_folder();
        let folder = root.0.to_str().unwrap().to_owned();
        fs::write(root.0.join("shown.txt"), b"a").unwrap();
        let hidden = root.0.join("secret.txt");
        fs::write(&hidden, b"b").unwrap();
        let wide: Vec<u16> = hidden.as_os_str().encode_wide().chain([0]).collect();
        assert_ne!(
            unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_HIDDEN) },
            0
        );
        let names = |show_hidden| {
            let listed = list_dir(
                folder.clone(),
                Some(ListDirOptions {
                    show_hidden,
                    ..Default::default()
                }),
            )
            .unwrap();
            let names: Vec<_> = listed.entries.into_iter().map(|entry| entry.name).collect();
            (names, listed.total_count)
        };
        assert_eq!(names(None).1, 2);
        assert_eq!(names(Some(false)), (vec!["shown.txt".to_owned()], 1));
        let path = hidden.to_str().unwrap().to_owned();
        assert!(stat_dir_children(folder.clone(), vec![path.clone()], false)
            .entries
            .is_empty());
        assert_eq!(stat_dir_children(folder, vec![path], true).entries.len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn lists_a_junction_as_a_navigable_folder() {
        let root = test_folder();
        fs::create_dir(root.0.join("target")).unwrap();
        fs::write(root.0.join("target").join("inside.txt"), b"inside").unwrap();
        let result = std::process::Command::new("cmd.exe")
            .current_dir(&root.0)
            .args(["/d", "/c", "mklink", "/j", "alias", "target"])
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        let entries = list_dir(root.0.to_str().unwrap().into(), None)
            .unwrap()
            .entries;
        let alias = entries.iter().find(|entry| entry.name == "alias").unwrap();
        assert!(alias.is_dir);
        assert_eq!(
            list_dir(alias.path.clone(), None).unwrap().entries[0].name,
            "inside.txt"
        );
    }

    #[test]
    fn filters_by_size_and_type_even_in_fast_name_order() {
        let root = test_folder();
        fs::write(root.0.join("Concert small.mp4"), [0; 12]).unwrap();
        fs::write(root.0.join("Concert live.MP4"), [0; 17]).unwrap();
        fs::write(root.0.join("Concert notes.txt"), [0; 24]).unwrap();
        fs::create_dir(root.0.join("Concert folder.mp4")).unwrap();

        for pane in [FilePane::Main, FilePane::Bottom] {
            let list = |search: &str| {
                list_dir(
                    root.0.to_str().unwrap().into(),
                    Some(ListDirOptions {
                        sort: None,
                        search: Some(search.to_string()),
                        fast: Some(true),
                        include_meta: None,
                        generation: None,
                        snapshot_generation: None,
                        capture_name_snapshot: None,
                        pane,
                        show_hidden: None,
                    }),
                )
                .unwrap()
            };
            let result = list(">12B type:video concert");
            assert_eq!(result.total_count, 4);
            assert_eq!(result.entries.len(), 1);
            assert_eq!(result.entries[0].name, "Concert live.MP4");
            assert_eq!(result.entries[0].size, Some(17));

            assert_eq!(list("ext:mp4").entries.len(), 2);
            assert!(list("type:folder").entries[0].is_dir);
            assert!(list("type:folder >=0B").entries.is_empty());
            assert_eq!(list("concert").entries.len(), 4);
        }
    }

    #[test]
    fn name_search_reuses_only_the_matching_complete_snapshot() {
        let root = test_folder();
        fs::write(root.0.join("Alpha.txt"), b"first").unwrap();
        fs::write(root.0.join("日本語.txt"), b"text").unwrap();
        fs::write(root.0.join("Beta.mp4"), b"video").unwrap();
        fs::create_dir(root.0.join("Art")).unwrap();
        let list = |search: &str,
                    generation: u64,
                    snapshot_generation: Option<u64>,
                    direction: SortDir| {
            list_dir(
                root.0.to_string_lossy().into_owned(),
                Some(ListDirOptions {
                    sort: Some(super::super::super::SortState {
                        key: SortKey::Name,
                        dir: direction,
                    }),
                    search: Some(search.into()),
                    fast: Some(true),
                    include_meta: None,
                    generation: Some(generation),
                    snapshot_generation,
                    capture_name_snapshot: Some(true),
                    pane: FilePane::Bottom,
                    show_hidden: None,
                }),
            )
            .unwrap()
        };
        let initial = list("", 100, None, SortDir::Asc);
        assert_eq!(initial.total_count, 4);
        fs::remove_file(root.0.join("Alpha.txt")).unwrap();
        fs::write(root.0.join("Added.txt"), b"new").unwrap();
        let cached = list("a", 101, Some(100), SortDir::Asc);
        assert!(cached.entries.iter().any(|entry| entry.name == "Alpha.txt"));
        assert!(!cached.entries.iter().any(|entry| entry.name == "Added.txt"));
        assert_eq!(cached.total_count, 4);

        // Structured filters and changed sort order must scan, not use a
        // snapshot that cannot answer those queries.
        let typed = list("type:video", 102, Some(100), SortDir::Asc);
        assert_eq!(typed.entries.len(), 1);
        assert_eq!(typed.entries[0].name, "Beta.mp4");
        let descending = list("a", 103, Some(100), SortDir::Desc);
        assert!(descending
            .entries
            .iter()
            .any(|entry| entry.name == "Added.txt"));
        assert!(!descending
            .entries
            .iter()
            .any(|entry| entry.name == "Alpha.txt"));

        // The watcher/refresh path requests a fresh listing and gives later
        // name searches a new snapshot generation.
        list("", 104, None, SortDir::Asc);
        let refreshed = list("a", 105, Some(104), SortDir::Asc);
        assert!(refreshed
            .entries
            .iter()
            .any(|entry| entry.name == "Added.txt"));
        assert!(!refreshed
            .entries
            .iter()
            .any(|entry| entry.name == "Alpha.txt"));
        let unicode = list("日本", 106, Some(104), SortDir::Asc);
        assert_eq!(unicode.entries[0].name, "日本語.txt");
        let sized = list(">4B", 107, Some(104), SortDir::Asc);
        assert_eq!(sized.entries.len(), 1);
        assert_eq!(sized.entries[0].name, "Beta.mp4");

        // A first filtered scan can capture the complete folder for a later
        // unrelated name query without exposing the other entries yet.
        let filtered = list("Beta", 108, None, SortDir::Asc);
        assert_eq!(filtered.entries.len(), 1);
        let another_name = list("日本", 109, Some(108), SortDir::Asc);
        assert_eq!(another_name.entries[0].name, "日本語.txt");
    }
}
