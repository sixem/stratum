// Materialize an explicitly opened remote file without modifying the server.
use super::{browse::check_path, file, manager, Remotes};
use crate::domain::filesystem::file_identity::{open_regular_for_removal, remove_by_handle};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};
use tauri::{Emitter, Manager, Webview};
use tokio::{io::AsyncWriteExt, sync::watch};

const RETENTION: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_JOBS: usize = 4;

#[derive(Clone, Default)]
pub(crate) struct OpenJobs(Arc<Mutex<HashMap<String, watch::Sender<bool>>>>);
impl OpenJobs {
    pub(crate) fn cancel_all(&self) {
        if let Ok(jobs) = self.0.lock() {
            for sender in jobs.values() {
                sender.send_replace(true);
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    id: String,
    state: &'static str,
    done: u64,
    total: u64,
    error: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Completed {
    filename: String,
    size: u64,
    sha256: String,
    #[serde(default)]
    source: Option<CopySource>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CopySource {
    profile_id: String,
    host: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalCopy {
    id: String,
    filename: String,
    local_path: PathBuf,
    modified_ms: Option<u64>,
    source: Option<CopySource>,
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|path| path.join("remote-open"))
        .map_err(|_| "Could not locate the local temporary folder.".into())
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
}

// Describe the configured SSH host without credentials. Escape remote filename
// bytes so Windows cannot interpret a literal #, ?, %, or backslash as URL syntax.
fn attachment_source(host: &str, path: &str) -> String {
    use std::fmt::Write;
    let host = host.rsplit('@').next().unwrap_or(host).replace('%', "%25");
    let mut url = if host.matches(':').count() > 1 && !host.starts_with('[') {
        format!("sftp://[{host}]")
    } else {
        format!("sftp://{host}")
    };
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            url.push(char::from(byte));
        } else {
            write!(url, "%{byte:02X}").expect("writing to a string");
        }
    }
    url
}

fn local_name(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or("file");
    let name: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_end_matches([' ', '.']);
    // Keep a useful extension when a remote name exceeds Windows' filename limit.
    let (base, extension) = match name.rsplit_once('.') {
        Some((base, ext)) if !base.is_empty() && ext.encode_utf16().count() <= 32 => {
            (base, &name[base.len()..])
        }
        _ => (name, ""),
    };
    let mut units = 0;
    let budget = 180 - extension.encode_utf16().count();
    let name = format!(
        "{}{}",
        base.chars()
            .take_while(|c| {
                units += c.len_utf16();
                units <= budget
            })
            .collect::<String>(),
        extension
    );
    let name = name.trim_end_matches([' ', '.']);
    let stem = name.split('.').next().unwrap_or("");
    if name.eq_ignore_ascii_case("completed.json") || name.eq_ignore_ascii_case("download.partial")
    {
        return format!("_{name}");
    }
    if name.is_empty()
        || matches!(
            stem.to_ascii_uppercase().as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
    {
        format!("_{name}")
    } else {
        name.to_owned()
    }
}

struct Staging {
    directory: PathBuf,
    retained: bool,
}
impl Drop for Staging {
    fn drop(&mut self) {
        if !self.retained {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

fn emit(app: &tauri::AppHandle, update: Update) {
    let _ = app.emit_to("main", "remote-open-progress", update);
}

async fn run(
    app: tauri::AppHandle,
    remotes: Remotes,
    profile: String,
    session: u32,
    path: String,
    host: String,
    id: String,
    mut cancel: watch::Receiver<bool>,
) {
    let mut done = 0u64;
    let mut total = 0u64;
    let result: Result<PathBuf, String> = async {
        let metadata = remotes.read_range(&profile, session, &path, 0, 0).await?;
        total = metadata.size;
        let base = root(&app)?;
        tokio::fs::create_dir_all(&base)
            .await
            .map_err(|e| format!("Could not create temporary folder: {e}"))?;
        let directory = base.join(&id);
        tokio::fs::create_dir(&directory)
            .await
            .map_err(|e| format!("Could not create temporary folder: {e}"))?;
        let mut staging = Staging {
            directory: directory.clone(),
            retained: false,
        };
        let filename = local_name(&path);
        let partial = directory.join("download.partial");
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)
            .await
            .map_err(|e| format!("Could not create local copy: {e}"))?;
        let mut hash = Sha256::new();
        emit(
            &app,
            Update {
                id: id.clone(),
                state: "downloading",
                done,
                total,
                error: None,
            },
        );
        while done < total {
            if *cancel.borrow_and_update() {
                return Err("Cancelled".into());
            }
            let length = (total - done).min(file::MAX_READ as u64) as usize;
            let chunk = remotes
                .read_range(&profile, session, &path, done, length)
                .await?;
            if chunk.size != metadata.size
                || chunk.modified != metadata.modified
                || chunk.bytes.len() != length
            {
                return Err("The remote file changed while downloading.".into());
            }
            file.write_all(&chunk.bytes)
                .await
                .map_err(|e| format!("Could not write local copy: {e}"))?;
            hash.update(&chunk.bytes);
            done += chunk.bytes.len() as u64;
            emit(
                &app,
                Update {
                    id: id.clone(),
                    state: "downloading",
                    done,
                    total,
                    error: None,
                },
            );
        }
        if *cancel.borrow_and_update() {
            return Err("Cancelled".into());
        }
        let final_metadata = remotes
            .read_range(&profile, session, &path, total, 0)
            .await?;
        if final_metadata.size != metadata.size || final_metadata.modified != metadata.modified {
            return Err("The remote file changed while downloading.".into());
        }
        if *cancel.borrow_and_update() {
            return Err("Cancelled".into());
        }
        file.flush()
            .await
            .map_err(|e| format!("Could not finish local copy: {e}"))?;
        drop(file);
        let target = directory.join(&filename);
        tokio::fs::rename(&partial, &target)
            .await
            .map_err(|e| format!("Could not finish local copy: {e}"))?;
        let source_url = attachment_source(&host, &path);
        let record = Completed {
            filename,
            size: total,
            sha256: format!("{:x}", hash.finalize()),
            source: Some(CopySource {
                profile_id: profile.clone(),
                host,
                path: path.clone(),
            }),
        };
        let serialized = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
        tokio::fs::write(directory.join("completed.json"), serialized)
            .await
            .map_err(|e| e.to_string())?;
        if *cancel.borrow_and_update() {
            return Err("Cancelled".into());
        }
        emit(
            &app,
            Update {
                id: id.clone(),
                state: "opening",
                done,
                total,
                error: None,
            },
        );
        let window = app
            .get_webview_window("main")
            .ok_or("The file manager window closed.")?;
        let local_path = target.clone();
        tokio::task::spawn_blocking(move || {
            let owner = window.hwnd().map_err(|e| e.to_string())?;
            crate::platform::windows::attachment::open(&local_path, &source_url, owner)
        })
        .await
        .map_err(|_| "Could not open the local copy.".to_owned())??;
        staging.retained = true;
        Ok(target)
    }
    .await;
    report_open_copy(&app.state(), &id, &profile, &path, &result);
    let (state, error) = match result {
        Ok(_) => ("done", None),
        Err(error) if error == "Cancelled" => ("cancelled", None),
        Err(error) => ("failed", Some(error)),
    };
    emit(
        &app,
        Update {
            id: id.clone(),
            state,
            done,
            total,
            error,
        },
    );
    if let Ok(mut jobs) = app.state::<OpenJobs>().0.lock() {
        jobs.remove(&id);
    }
}

// Download & open retains the user's local copy only after the native opener succeeds.
fn report_open_copy(
    events: &crate::services::operation_events::OperationEvents,
    id: &str,
    profile: &str,
    path: &str,
    result: &Result<PathBuf, String>,
) {
    use super::direct_events::{finish, DirectTransfer};
    let outcome = match result {
        Ok(target) => DirectTransfer::Downloaded(target),
        Err(error) if error == "Cancelled" => DirectTransfer::Cancelled,
        Err(_) => DirectTransfer::Failed,
    };
    finish(
        events,
        Some(id),
        profile,
        path,
        crate::services::operation_events::EntryKind::File,
        outcome,
    );
}

#[tauri::command]
pub(crate) fn remote_start_open(
    webview: Webview,
    id: String,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Invalid open request.".into());
    }
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let remotes = manager(&webview)?;
    let host = remotes.current(&profile_id, Some(session_id))?.host.clone();
    let jobs = webview.state::<OpenJobs>().inner().clone();
    let (sender, receiver) = watch::channel(false);
    {
        let mut active = jobs.0.lock().map_err(|_| "Could not start the download.")?;
        if active.len() >= MAX_JOBS || active.contains_key(&id) {
            return Err("Too many files are opening.".into());
        }
        active.insert(id.clone(), sender);
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn(run(
        app, remotes, profile_id, session_id, path, host, id, receiver,
    ));
    Ok(())
}

// Include older copies whose records predate source tracking.
fn list_copies_at(base: &std::path::Path) -> Result<Vec<LocalCopy>, String> {
    let entries = match fs::read_dir(base) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not read local copies: {error}")),
    };
    let mut copies = Vec::new();
    for entry in entries.flatten() {
        let id = entry.file_name().to_string_lossy().into_owned();
        if !valid_id(&id)
            || !entry
                .file_type()
                .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            continue;
        }
        let marker = entry.path().join("completed.json");
        if !fs::symlink_metadata(&marker).is_ok_and(|meta| {
            meta.is_file() && !meta.file_type().is_symlink() && meta.len() <= 65536
        }) {
            continue;
        }
        let Some(record) = fs::read(marker)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Completed>(&bytes).ok())
        else {
            continue;
        };
        if local_name(&record.filename) != record.filename {
            continue;
        }
        let local_path = entry.path().join(&record.filename);
        let Ok(metadata) = fs::symlink_metadata(&local_path) else {
            continue;
        };
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            continue;
        }
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
            .and_then(|time| u64::try_from(time.as_millis()).ok());
        copies.push(LocalCopy {
            id,
            filename: record.filename,
            local_path,
            modified_ms,
            source: record.source,
        });
    }
    copies.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(copies)
}

#[tauri::command]
pub(crate) async fn remote_local_copies(webview: Webview) -> Result<Vec<LocalCopy>, String> {
    manager(&webview)?;
    let base = root(webview.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || list_copies_at(&base))
        .await
        .map_err(|_| "Could not read local copies.".to_owned())?
}

#[tauri::command]
pub(crate) fn remote_cancel_open(webview: Webview, id: String) -> Result<(), String> {
    manager(&webview)?;
    let jobs = webview.state::<OpenJobs>();
    let active = jobs
        .0
        .lock()
        .map_err(|_| "Could not cancel the download.")?;
    if let Some(sender) = active.get(&id) {
        sender.send_replace(true);
    }
    Ok(())
}

// Clean old, unchanged copies and abandoned partial downloads. Edited copies survive.
pub(crate) fn cleanup(app: &tauri::AppHandle) {
    let Ok(base) = root(app) else {
        return;
    };
    cleanup_at(&base, SystemTime::now());
}

// Keep the same exclusive handle from the first byte checked through deletion.
fn remove_unchanged_copy(path: &Path, record: &Completed) -> io::Result<bool> {
    let mut file = open_regular_for_removal(path, 0)?;
    if file.metadata()?.len() != record.size {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    if format!("{:x}", hash.finalize()) != record.sha256 {
        return Ok(false);
    }
    remove_by_handle(&file)?;
    Ok(true)
}

fn cleanup_at(base: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !valid_id(&name)
            || !entry
                .file_type()
                .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            continue;
        }
        let dir = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta
            .modified()
            .ok()
            .and_then(|time| now.duration_since(time).ok())
            .is_some_and(|age| age >= RETENTION)
        {
            continue;
        }
        let marker = dir.join("completed.json");
        let record = fs::read(&marker)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Completed>(&bytes).ok());
        if let Some(record) = record {
            if local_name(&record.filename) != record.filename {
                continue;
            }
            // External applications may have created sidecar files. Never remove them.
            let Ok(contents) = fs::read_dir(&dir) else {
                continue;
            };
            if contents.into_iter().any(|entry| match entry {
                Ok(entry) => {
                    entry.file_name() != "completed.json"
                        && entry.file_name() != std::ffi::OsStr::new(&record.filename)
                }
                Err(_) => true,
            }) {
                continue;
            }
            let path = dir.join(&record.filename);
            if matches!(remove_unchanged_copy(&path, &record), Ok(true)) {
                let _ = fs::remove_file(marker);
                let _ = fs::remove_dir(dir);
            }
        } else if !marker.exists() {
            let partial = dir.join("download.partial");
            if fs::symlink_metadata(&partial)
                .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
            {
                let _ = fs::remove_file(partial);
            }
            let _ = fs::remove_dir(dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_origin_preserves_remote_names_without_the_login() {
        assert_eq!(
            attachment_source("user@my-alias", "/目录/a #?%\\.txt"),
            "sftp://my-alias/%E7%9B%AE%E5%BD%95/a%20%23%3F%25%5C.txt"
        );
        assert_eq!(
            attachment_source("user@fe80::1%4", "/a"),
            "sftp://[fe80::1%254]/a"
        );
        assert_eq!(attachment_source("[::1]", "/a"), "sftp://[::1]/a");
    }

    #[test]
    fn download_and_open_reports_only_a_retained_local_copy() {
        use crate::services::operation_events::{
            testing::Observed, EntryKind, ItemChange, Location, OperationEvents, TransferCounts,
            TransferOutcome,
        };
        let events = OperationEvents::default();
        let mut observed = Observed::subscribe(&events);
        let target = PathBuf::from(r"C:\temp\_bad_name.txt");
        let remote = "/data/bad:name.txt";
        report_open_copy(&events, "open", "host-id", remote, &Ok(target.clone()));
        observed.item(
            Some("open"),
            EntryKind::File,
            ItemChange::Copied {
                source: Location::sftp("host-id", remote),
                destination: Location::Local(target),
            },
        );
        observed.terminal(
            "open",
            TransferOutcome::Completed,
            TransferCounts {
                copied: 1,
                ..Default::default()
            },
        );
        report_open_copy(&events, "open", "host-id", remote, &Err("Cancelled".into()));
        observed.terminal(
            "open",
            TransferOutcome::Cancelled,
            TransferCounts::default(),
        );
        report_open_copy(
            &events,
            "open",
            "host-id",
            remote,
            &Err("opener failed".into()),
        );
        observed.terminal(
            "open",
            TransferOutcome::Failed,
            TransferCounts {
                failed: 1,
                ..Default::default()
            },
        );
    }

    #[test]
    fn safe_names_keep_extensions_and_avoid_windows_collisions() {
        assert_eq!(local_name("/a/completed.json"), "_completed.json");
        assert_eq!(local_name("/a/download.partial"), "_download.partial");
        assert_eq!(local_name("/a/CON.txt"), "_CON.txt");
        assert_eq!(local_name("/a/bad:name.txt"), "bad_name.txt");
        let long = local_name(&format!("/a/{}.txt", "a".repeat(220)));
        assert!(long.ends_with(".txt"));
        assert_eq!(long.encode_utf16().count(), 180);
    }

    #[test]
    fn local_copy_listing_includes_edits_and_older_records() {
        let base = std::env::temp_dir().join(format!("stratum-copy-list-{}", uuid::Uuid::new_v4()));
        let current = base.join("11111111-1111-1111-1111-111111111111");
        let older = base.join("22222222-2222-2222-2222-222222222222");
        fs::create_dir_all(&current).unwrap();
        fs::create_dir_all(&older).unwrap();
        fs::write(current.join("file.txt"), "edited contents").unwrap();
        fs::write(older.join("old.txt"), "old contents").unwrap();
        fs::write(
            current.join("completed.json"),
            serde_json::to_vec(&Completed {
                filename: "file.txt".into(),
                size: 0,
                sha256: "original hash".into(),
                source: Some(CopySource {
                    profile_id: "host-id".into(),
                    host: "server".into(),
                    path: "/folder/file.txt".into(),
                }),
            })
            .unwrap(),
        )
        .unwrap();
        fs::write(
            older.join("completed.json"),
            r#"{"filename":"old.txt","size":0,"sha256":"old"}"#,
        )
        .unwrap();

        let copies = list_copies_at(&base).unwrap();
        assert_eq!(copies.len(), 2);
        let edited = copies
            .iter()
            .find(|copy| copy.filename == "file.txt")
            .unwrap();
        assert_eq!(edited.source.as_ref().unwrap().path, "/folder/file.txt");
        assert_eq!(
            fs::read_to_string(&edited.local_path).unwrap(),
            "edited contents"
        );
        assert!(copies
            .iter()
            .find(|copy| copy.filename == "old.txt")
            .unwrap()
            .source
            .is_none());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn cleanup_removes_expired_unedited_copies_and_preserves_edits() {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let base = std::env::temp_dir().join(format!(
            "stratum-open-test-{:032x}",
            u128::from_le_bytes(random)
        ));
        let unchanged = base.join("11111111-1111-1111-1111-111111111111");
        let edited = base.join("22222222-2222-2222-2222-222222222222");
        let partial = base.join("33333333-3333-3333-3333-333333333333");
        let sidecar = base.join("44444444-4444-4444-4444-444444444444");
        let busy = base.join("55555555-5555-5555-5555-555555555555");
        for dir in [&unchanged, &edited, &partial, &sidecar, &busy] {
            fs::create_dir_all(dir).unwrap();
        }
        let original = b"original";
        let record = Completed {
            filename: "file.txt".into(),
            size: original.len() as u64,
            sha256: format!("{:x}", Sha256::digest(original)),
            source: None,
        };
        for dir in [&unchanged, &edited, &sidecar, &busy] {
            fs::write(dir.join("file.txt"), original).unwrap();
            fs::write(
                dir.join("completed.json"),
                serde_json::to_vec(&record).unwrap(),
            )
            .unwrap();
        }
        fs::write(edited.join("file.txt"), b"modified").unwrap();
        fs::write(sidecar.join("notes.txt"), b"keep this").unwrap();
        fs::write(partial.join("download.partial"), b"partial").unwrap();
        let editor = fs::File::options()
            .write(true)
            .open(busy.join("file.txt"))
            .unwrap();
        cleanup_at(
            &base,
            SystemTime::now() + RETENTION + Duration::from_secs(5),
        );
        assert!(!unchanged.exists());
        assert!(!partial.exists());
        assert_eq!(fs::read(edited.join("file.txt")).unwrap(), b"modified");
        assert_eq!(fs::read(sidecar.join("notes.txt")).unwrap(), b"keep this");
        assert_eq!(fs::read(busy.join("file.txt")).unwrap(), original);
        assert!(busy.join("completed.json").is_file());
        drop(editor);
        cleanup_at(
            &base,
            SystemTime::now() + RETENTION + Duration::from_secs(5),
        );
        assert!(!busy.exists());
        fs::remove_dir_all(base).unwrap();
    }
}
