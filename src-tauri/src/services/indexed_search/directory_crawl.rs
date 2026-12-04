// Parallel directory crawl for baseline scans.
//
// Each folder is opened relative to its parent's open handle without
// following reparse points, so a folder that is swapped for a junction during
// the scan is never traversed and no ancestor is reopened per folder. Listing
// threads only read the filesystem. Results reach the caller's callback on the
// calling thread, and a folder always arrives before any of its children, so
// callers can persist results in order and resume safely after an interruption.
use std::{
    ffi::OsStr,
    fs::File,
    io,
    mem::{size_of, MaybeUninit},
    os::windows::{
        ffi::OsStrExt,
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::Path,
    ptr,
    sync::{mpsc, Arc, Condvar, Mutex},
    thread,
};

use windows::Win32::System::Threading::{
    GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
};
use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            NtOpenFile, FILE_DIRECTORY_FILE, FILE_OPEN_FOR_BACKUP_INTENT, FILE_OPEN_REPARSE_POINT,
            FILE_SYNCHRONOUS_IO_NONALERT,
        },
    },
    Win32::{
        Foundation::{RtlNtStatusToDosError, ERROR_NO_MORE_FILES, UNICODE_STRING},
        Storage::FileSystem::{
            FileFullDirectoryInfo, FileFullDirectoryRestartInfo, GetFileInformationByHandleEx,
            FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_FULL_DIR_INFO, FILE_LIST_DIRECTORY,
            FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
            SYNCHRONIZE,
        },
        System::IO::IO_STATUS_BLOCK,
    },
};

use crate::{
    domain::indexed_search::IndexedEntryKind, platform::windows::file_names::plain_component,
};

use super::{
    catalog::{recursive_build::ScannedDirectory, CatalogEntryRecord},
    resumable_scan::{open_frontier, MAX_FRONTIER_DEPTH},
    scan::{can_descend_into, excluded_path},
};

/// More threads stop paying off once the writer becomes the bottleneck.
const MAX_LISTING_THREADS: usize = 4;
/// Bounds the listings waiting for the writer, and with them memory use.
const PENDING_RESULTS: usize = 256;
/// One request returns many entries; 64 KiB is the largest useful size.
const LIST_BUFFER_BYTES: usize = 64 * 1024;
const DIRECTORY_ACCESS: u32 = FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
// Other programs may keep renaming, writing and deleting while a folder is open.
const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

/// Where a crawl reads from and how it names what it finds.
pub(super) struct CrawlRoot<'a> {
    /// The volume GUID path (or a folder on it) that relative paths start from.
    pub(super) volume: &'a Path,
    /// The drive letter root used for the stored, logical paths.
    pub(super) drive_path: &'a str,
    pub(super) excluded_directory: Option<&'a Path>,
}

/// Lists every folder under `start` (relative to the root) and its descendants.
///
/// `on_listed` runs on the calling thread. Returning an error stops the crawl
/// and is returned unchanged. A failure to list the root itself is an error;
/// other folders that cannot be opened are reported with no entries.
pub(super) fn crawl(
    root: &CrawlRoot<'_>,
    start: Vec<String>,
    on_listed: &mut impl FnMut(ScannedDirectory) -> Result<(), String>,
) -> Result<(), String> {
    let queue = WorkQueue::default();
    let mut outstanding = start.len();
    queue.push(start.into_iter().map(|relative| PendingDirectory {
        depth: depth_of(&relative),
        relative,
        parent: None,
    }));
    let (sender, receiver) = mpsc::sync_channel(PENDING_RESULTS);

    thread::scope(|scope| {
        let mut started = 0;
        let mut spawn_error = None;
        for _ in 0..listing_threads() {
            let (queue, sender) = (&queue, sender.clone());
            let spawned = thread::Builder::new()
                .name("indexed-search-crawl".into())
                .spawn_scoped(scope, move || list_queued_directories(root, queue, sender));
            match spawned {
                Ok(_) => started += 1,
                Err(error) => spawn_error = Some(error),
            }
        }
        // Workers hold the only senders, so a closed channel means none remain.
        drop(sender);
        let result = if started == 0 {
            Err(format!(
                "Failed to start indexed-search crawl: {}",
                spawn_error.map_or_else(|| "no threads".into(), |error| error.to_string())
            ))
        } else {
            receive_listings(&queue, &receiver, &mut outstanding, on_listed)
        };
        // Release workers that wait for work or for space in the channel.
        queue.close();
        drop(receiver);
        result
    })
}

fn receive_listings(
    queue: &WorkQueue,
    receiver: &mpsc::Receiver<Result<Listing, String>>,
    outstanding: &mut usize,
    on_listed: &mut impl FnMut(ScannedDirectory) -> Result<(), String>,
) -> Result<(), String> {
    while *outstanding > 0 {
        let listing = receiver
            .recv()
            .map_err(|_| "The indexed-search crawl stopped unexpectedly.".to_string())??;
        *outstanding -= 1;
        // Queue children before the callback so listing continues while the
        // caller writes. Their results can only arrive after this one.
        if let Some(handle) = listing.handle {
            let depth = listing.depth + 1;
            *outstanding += listing.directory.children.len();
            queue.push(
                listing
                    .directory
                    .children
                    .iter()
                    .map(|relative| PendingDirectory {
                        relative: relative.clone(),
                        depth,
                        parent: Some(Arc::clone(&handle)),
                    }),
            );
        }
        on_listed(listing.directory)?;
    }
    Ok(())
}

struct PendingDirectory {
    relative: String,
    depth: usize,
    /// The open parent, or `None` for folders resumed from saved progress.
    parent: Option<Arc<File>>,
}

/// One listed folder, plus its handle while its children wait to be opened.
struct Listing {
    directory: ScannedDirectory,
    depth: usize,
    handle: Option<Arc<File>>,
}

#[derive(Default)]
struct WorkQueue {
    state: Mutex<QueueState>,
    available: Condvar,
}

#[derive(Default)]
struct QueueState {
    // Last in, first out keeps the crawl depth-first, which bounds how many
    // parent handles stay open at once.
    pending: Vec<PendingDirectory>,
    closed: bool,
}

impl WorkQueue {
    fn push(&self, items: impl IntoIterator<Item = PendingDirectory>) {
        let mut state = self.state.lock().expect("indexed search crawl queue");
        state.pending.extend(items);
        drop(state);
        self.available.notify_all();
    }

    fn pop(&self) -> Option<PendingDirectory> {
        let mut state = self.state.lock().expect("indexed search crawl queue");
        loop {
            if state.closed {
                return None;
            }
            if let Some(item) = state.pending.pop() {
                return Some(item);
            }
            state = self
                .available
                .wait(state)
                .expect("indexed search crawl queue");
        }
    }

    fn close(&self) {
        let mut state = self.state.lock().expect("indexed search crawl queue");
        state.closed = true;
        state.pending.clear();
        drop(state);
        self.available.notify_all();
    }
}

fn listing_threads() -> usize {
    thread::available_parallelism().map_or(1, |count| count.get().clamp(1, MAX_LISTING_THREADS))
}

fn list_queued_directories(
    root: &CrawlRoot<'_>,
    queue: &WorkQueue,
    sender: mpsc::SyncSender<Result<Listing, String>>,
) {
    // Match the indexing worker, so foreground work keeps priority for CPU and I/O.
    if let Err(error) =
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) }
    {
        crate::app_log!("[indexed-search] could not enter background processing mode: {error}");
    }
    let mut buffer = vec![0u64; LIST_BUFFER_BYTES / size_of::<u64>()];
    while let Some(item) = queue.pop() {
        let listing = list_directory(root, item, &mut buffer);
        // The receiver is gone once the crawl has stopped.
        if sender.send(listing).is_err() {
            return;
        }
    }
}

fn list_directory(
    root: &CrawlRoot<'_>,
    item: PendingDirectory,
    buffer: &mut [u64],
) -> Result<Listing, String> {
    let is_root = item.relative.is_empty();
    let root_error = |error: io::Error| {
        format!(
            "Failed to read indexed-search drive root {}: {error}",
            root.drive_path
        )
    };
    let opened = match &item.parent {
        Some(parent) => open_child(parent, last_component(&item.relative)),
        None => open_resumed(root.volume, &item.relative),
    };
    let handle = match opened {
        Ok(handle) => handle,
        Err(error) if is_root => return Err(root_error(error)),
        // A folder may have been removed or replaced since its parent was read.
        Err(_) => return Ok(Listing::empty(item)),
    };

    let logical = Path::new(root.drive_path).join(&item.relative);
    let mut records = Vec::new();
    let mut children = Vec::new();
    let listed = for_each_entry(&handle, buffer, |name, attributes, size| {
        let Ok(name) = String::from_utf16(name) else {
            return;
        };
        let path = logical.join(&name);
        if excluded_path(&path, root.excluded_directory) {
            return;
        }
        let is_directory = attributes & FILE_ATTRIBUTE_DIRECTORY != 0;
        let kind = if is_directory {
            IndexedEntryKind::Directory
        } else {
            IndexedEntryKind::File
        };
        let Some(record) = CatalogEntryRecord::from_path(&path, kind, Some(size)) else {
            return;
        };
        records.push(record);
        if is_directory
            && attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && plain_component(&name)
            && item.depth < MAX_FRONTIER_DEPTH
        {
            children.push(if is_root {
                name
            } else {
                format!("{}\\{name}", item.relative)
            });
        }
    });
    if let Err(error) = listed {
        if is_root {
            return Err(root_error(error));
        }
        // Keep what was read. The change journal reconciles the rest.
    }
    Ok(Listing {
        directory: ScannedDirectory {
            relative: item.relative,
            records,
            children,
        },
        depth: item.depth,
        handle: Some(Arc::new(handle)),
    })
}

impl Listing {
    fn empty(item: PendingDirectory) -> Self {
        Self {
            directory: ScannedDirectory {
                relative: item.relative,
                records: Vec::new(),
                children: Vec::new(),
            },
            depth: item.depth,
            handle: None,
        }
    }
}

fn depth_of(relative: &str) -> usize {
    if relative.is_empty() {
        0
    } else {
        relative.split('\\').count()
    }
}

fn last_component(relative: &str) -> &str {
    relative.rsplit('\\').next().unwrap_or(relative)
}

/// Reopens a folder from saved progress. Its ancestors stay pinned while it
/// opens, so none of them can be swapped for a junction in between.
fn open_resumed(volume: &Path, relative: &str) -> io::Result<File> {
    let (path, _pinned, _depth) = open_frontier(volume, relative)
        .ok_or_else(|| io::Error::other("The indexed-search folder is redirected or missing."))?;
    let directory = File::options()
        .access_mode(DIRECTORY_ACCESS)
        .share_mode(SHARE_ALL)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    ensure_plain_directory(directory)
}

/// Opens a child folder by name inside its already open parent.
fn open_child(parent: &File, name: &str) -> io::Result<File> {
    let mut units: Vec<u16> = OsStr::new(name).encode_wide().collect();
    let bytes = u16::try_from(units.len() * size_of::<u16>())
        .map_err(|_| io::Error::other("Invalid folder name length"))?;
    let object_name = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: units.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle() as isize,
        ObjectName: &object_name,
        Attributes: 0,
        SecurityDescriptor: ptr::null(),
        SecurityQualityOfService: ptr::null(),
    };
    let mut handle = 0;
    let mut status_block = MaybeUninit::<IO_STATUS_BLOCK>::uninit();
    let status = unsafe {
        NtOpenFile(
            &mut handle,
            DIRECTORY_ACCESS,
            &attributes,
            status_block.as_mut_ptr(),
            SHARE_ALL,
            FILE_DIRECTORY_FILE
                | FILE_OPEN_REPARSE_POINT
                | FILE_OPEN_FOR_BACKUP_INTENT
                | FILE_SYNCHRONOUS_IO_NONALERT,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    ensure_plain_directory(unsafe { File::from_raw_handle(handle as _) })
}

fn ensure_plain_directory(directory: File) -> io::Result<File> {
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || !can_descend_into(&metadata) {
        return Err(io::Error::other("The indexed-search folder is redirected."));
    }
    Ok(directory)
}

/// Reads the folder's entries in large batches and reports each name with its
/// attributes and size. The `.` and `..` entries are skipped.
fn for_each_entry(
    directory: &File,
    buffer: &mut [u64],
    mut visit: impl FnMut(&[u16], u32, i64),
) -> io::Result<()> {
    let buffer_bytes = std::mem::size_of_val(buffer);
    let mut class = FileFullDirectoryRestartInfo;
    loop {
        let ok = unsafe {
            GetFileInformationByHandleEx(
                directory.as_raw_handle() as isize,
                class,
                buffer.as_mut_ptr().cast(),
                buffer_bytes as u32,
            )
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                return Ok(());
            }
            return Err(error);
        }
        class = FileFullDirectoryInfo;

        let base = buffer.as_ptr().cast::<u8>();
        let name_offset = std::mem::offset_of!(FILE_FULL_DIR_INFO, FileName);
        let mut offset = 0usize;
        loop {
            if offset + name_offset > buffer_bytes {
                return Err(io::Error::other("Invalid folder listing"));
            }
            // Windows aligns every entry to 8 bytes inside the u64 buffer.
            let entry = unsafe { &*base.add(offset).cast::<FILE_FULL_DIR_INFO>() };
            let name_length = entry.FileNameLength as usize / size_of::<u16>();
            if offset + name_offset + entry.FileNameLength as usize > buffer_bytes {
                return Err(io::Error::other("Invalid folder listing"));
            }
            let name = unsafe {
                std::slice::from_raw_parts(
                    base.add(offset + name_offset).cast::<u16>(),
                    name_length,
                )
            };
            if name != [u16::from(b'.')] && name != [u16::from(b'.'), u16::from(b'.')] {
                visit(name, entry.FileAttributes, entry.EndOfFile);
            }
            if entry.NextEntryOffset == 0 {
                break;
            }
            offset += entry.NextEntryOffset as usize;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::HashSet,
        fs,
        path::PathBuf,
        sync::atomic::{AtomicUsize, Ordering},
    };

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let root = std::env::temp_dir().join(format!(
                "stratum-directory-crawl-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed),
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn root(&self) -> CrawlRoot<'_> {
            CrawlRoot {
                volume: &self.0,
                drive_path: r"X:\",
                excluded_directory: None,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn crawl_lists_every_folder_after_its_parent() {
        let fixture = Fixture::new();
        for first in 0..6 {
            for second in 0..6 {
                let folder = fixture
                    .0
                    .join(format!("a{first}"))
                    .join(format!("b{second}"));
                fs::create_dir_all(&folder).unwrap();
                fs::write(folder.join("leaf.txt"), "12345").unwrap();
            }
        }
        let mut listed = HashSet::new();
        let mut entries = Vec::new();
        crawl(&fixture.root(), vec![String::new()], &mut |directory| {
            let parent = directory
                .relative
                .rsplit_once('\\')
                .map_or("", |(parent, _)| parent);
            assert!(
                directory.relative.is_empty() || listed.contains(parent),
                "{} arrived before its parent",
                directory.relative
            );
            listed.insert(directory.relative);
            entries.extend(directory.records);
            Ok(())
        })
        .unwrap();

        assert_eq!(listed.len(), 1 + 6 + 36);
        assert_eq!(entries.len(), 6 + 36 + 36);
        let leaf = entries
            .iter()
            .find(|entry| entry.path == r"X:\a5\b5\leaf.txt")
            .unwrap();
        assert_eq!(leaf.size_bytes, Some(5));
        assert_eq!(leaf.normalized_name, "leaf.txt");
    }

    #[test]
    fn crawl_reports_an_unreadable_root_and_stops_on_a_callback_error() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.0.join("child")).unwrap();
        let missing = fixture.0.join("missing");
        let unreadable = CrawlRoot {
            volume: &missing,
            ..fixture.root()
        };
        assert!(crawl(&unreadable, vec![String::new()], &mut |_| Ok(())).is_err());

        let mut calls = 0;
        let result = crawl(&fixture.root(), vec![String::new()], &mut |_| {
            calls += 1;
            Err("stop".to_string())
        });
        assert_eq!(result, Err("stop".to_string()));
        assert_eq!(calls, 1);
    }
}
