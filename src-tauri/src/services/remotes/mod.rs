// App-scoped connections are keyed by a saved profile, independently of tab lifetime.
mod browse;
mod cancellable_requests;
mod connection;
pub(crate) mod delete_recovery;
mod direct_events;
pub(crate) mod file;
pub(crate) mod open;
pub(crate) mod operations;
pub(crate) mod properties;
pub(crate) mod recovery;
pub(crate) mod recovery_review;
mod thumbnail;
pub(crate) mod thumbnail_commands;
pub(crate) mod transfer;
mod wire;

use crate::sync::MutexExt;
use browse::{check_path, read_directory, Entry};
use connection::Diagnostics;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{Emitter, Manager, Webview};
use tokio::sync::{watch, Mutex as AsyncMutex, Semaphore};
use wire::{Error, Wire};

const DISCONNECTED: &str = "The remote host is disconnected. Reconnect to browse it.";
type Sessions = HashMap<String, Arc<Session>>;
type OnExit = Arc<dyn Fn(Disconnected) + Send + Sync>;

struct Session {
    host: String,
    start_path: String,
    id: u32,
    home: OnceLock<String>,
    // Bulk reads and writes share the stream without taking the wire lock.
    pipe: wire::Pipe,
    wire: AsyncMutex<Wire>,
    diagnostics: Diagnostics,
    stop: watch::Sender<bool>,
    finished: watch::Receiver<bool>,
    thumbnail_slot: Semaphore,
    listing_requests: Arc<cancellable_requests::CancellableRequests>,
    thumbnail_requests: Arc<cancellable_requests::CancellableRequests>,
    // Set for app connections so upload stages are journalled; unset in tests.
    journal: OnceLock<recovery::RecoveryJournal>,
}
// A cancelled future can leave an incomplete SFTP packet on the stream.
struct RetireOnCancel {
    stop: watch::Sender<bool>,
    armed: bool,
}
impl Drop for RetireOnCancel {
    fn drop(&mut self) {
        if self.armed {
            self.stop.send_replace(true);
        }
    }
}

impl Session {
    // A timeout cancels a partially read SFTP frame. Retire that connection
    // before releasing the stream lock to another tab.
    async fn complete<T>(
        &self,
        job: impl std::future::Future<Output = wire::Result<T>>,
        timeout_secs: u64,
    ) -> Result<T, String> {
        if *self.stop.borrow() || *self.finished.borrow() {
            return Err(DISCONNECTED.into());
        }
        let mut guard = RetireOnCancel {
            stop: self.stop.clone(),
            armed: true,
        };
        let mut stopped = self.stop.subscribe();
        let mut finished = self.finished.clone();
        let outcome = tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(timeout_secs), job) => result,
            _ = stopped.wait_for(|stop| *stop) => {
                guard.armed = false;
                return Err(DISCONNECTED.into());
            }
            _ = finished.wait_for(|done| *done) => {
                guard.armed = false;
                return Err(DISCONNECTED.into());
            }
        };
        guard.armed = false;
        match outcome {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(Error::Transport(message))) => {
                self.stop.send_replace(true);
                if self.home.get().is_some() {
                    Err(connection::failure(&self.diagnostics, &message))
                } else {
                    Err(message)
                }
            }
            Ok(Err(error)) => Err(error.message().into()),
            Err(_) => {
                self.stop.send_replace(true);
                Err("The SFTP operation timed out. Reconnect to try again.".into())
            }
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct Remotes(Arc<Mutex<Sessions>>);

/// One connected session of a saved profile. Transfer and file helpers take
/// this instead of the separate `(remotes, profile, session)` triple, and its
/// methods fail when the profile has since reconnected under another session.
#[derive(Clone, Copy)]
pub(crate) struct ProfileSession<'a> {
    pub(crate) remotes: &'a Remotes,
    pub(crate) profile: &'a str,
    pub(crate) session: u32,
}

impl<'a> ProfileSession<'a> {
    pub(crate) fn new(remotes: &'a Remotes, profile: &'a str, session: u32) -> Self {
        Self {
            remotes,
            profile,
            session,
        }
    }

    fn current(&self) -> Result<Arc<Session>, String> {
        self.remotes.current(self.profile, Some(self.session))
    }

    async fn stat(&self, path: &str) -> Result<wire::Attrs, String> {
        self.remotes.stat(self.profile, self.session, path).await
    }

    async fn list(&self, path: &str) -> Result<Listing, String> {
        self.remotes
            .list(self.profile, path, Some(self.session))
            .await
    }

    async fn exists(&self, path: &str) -> Result<bool, String> {
        self.remotes.exists(self.profile, self.session, path).await
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Disconnected {
    profile_id: String,
    session_id: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connected {
    path: String,
    session_id: u32,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Listing {
    path: String,
    session_id: u32,
    entries: Vec<Entry>,
    omitted_entries: usize,
}

impl Remotes {
    pub(crate) fn clear(&self, label: &str) {
        if label == "main" {
            for (_, session) in self.0.lock_or_recover().drain() {
                session.stop.send_replace(true);
            }
        }
    }
    fn get_or_start(
        &self,
        id: &str,
        host: &str,
        start: &str,
        on_exit: OnExit,
        journal: Option<recovery::RecoveryJournal>,
    ) -> Result<Arc<Session>, String> {
        if id.is_empty() || id.len() > 128 || !connection::valid_host(host) {
            return Err("Invalid SSH profile or destination.".into());
        }
        check_path(start, true).map_err(|e| e.message().to_owned())?;
        let mut sessions = self.0.lock_or_recover();
        if let Some(session) = sessions.get(id) {
            if session.host != host || session.start_path != start {
                return Err("Disconnect before editing this remote host.".into());
            }
            if *session.stop.borrow() {
                return Err(DISCONNECTED.into());
            }
            return Ok(session.clone());
        }
        if sessions.len() >= 32 {
            return Err("Disconnect a host before opening another connection.".into());
        }
        let (mut child, wire, diagnostics) = connection::spawn(host)?;
        let process_id = child.id().ok_or("SSH could not start.")?;
        let (stop, mut stopping) = watch::channel(false);
        let (finish, finished) = watch::channel(false);
        let session = Arc::new(Session {
            host: host.into(),
            start_path: start.into(),
            id: process_id,
            home: OnceLock::new(),
            pipe: wire.pipe().clone(),
            wire: AsyncMutex::new(wire),
            diagnostics,
            stop,
            finished,
            thumbnail_slot: Semaphore::new(1),
            listing_requests: Arc::default(),
            thumbnail_requests: Arc::default(),
            journal: journal.map(OnceLock::from).unwrap_or_default(),
        });
        sessions.insert(id.into(), session.clone());
        let registry = Arc::downgrade(&self.0);
        let id = id.to_owned();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _=child.wait()=>{},
                _=stopping.changed()=>{ let _=child.kill().await; }
            }
            if let Some(registry) = registry.upgrade() {
                let mut peers = registry.lock_or_recover();
                if peers.get(&id).is_some_and(|s| s.id == process_id) {
                    peers.remove(&id);
                }
            }
            finish.send_replace(true);
            on_exit(Disconnected {
                profile_id: id,
                session_id: process_id,
            });
        });
        Ok(session)
    }
    #[cfg(test)]
    async fn connect(
        &self,
        id: &str,
        host: &str,
        start: &str,
        on_exit: OnExit,
    ) -> Result<Connected, String> {
        self.connect_journalled(id, host, start, on_exit, None)
            .await
    }
    async fn connect_journalled(
        &self,
        id: &str,
        host: &str,
        start: &str,
        on_exit: OnExit,
        journal: Option<recovery::RecoveryJournal>,
    ) -> Result<Connected, String> {
        let session = self.get_or_start(id, host, start, on_exit, journal)?;
        let mut wire = session.wire.lock().await;
        let path = session
            .complete(
                async {
                    if let Some(path) = session.home.get() {
                        return Ok(path.clone());
                    }
                    wire.init().await?;
                    let (path, _, _) = read_directory(&mut wire, start, true).await?;
                    let _ = session.home.set(path.clone());
                    Ok(path)
                },
                18,
            )
            .await;
        // A failed initial probe should never leave an unaffiliated SSH child.
        let path = match path {
            Ok(path) => path,
            Err(error) => {
                session.stop.send_replace(true);
                return Err(session.diagnostics.connection_error(&error).await);
            }
        };
        Ok(Connected {
            path,
            session_id: session.id,
        })
    }
    fn current(&self, id: &str, expected: Option<u32>) -> Result<Arc<Session>, String> {
        self.0
            .lock_or_recover()
            .get(id)
            .filter(|s| s.home.get().is_some() && expected.is_none_or(|pid| pid == s.id))
            .cloned()
            .ok_or_else(|| DISCONNECTED.into())
    }
    async fn list(&self, id: &str, path: &str, expected: Option<u32>) -> Result<Listing, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(id, expected)?;
        let mut wire = session.wire.lock().await;
        let (path, entries, omitted_entries) = session
            .complete(read_directory(&mut wire, path, false), 60)
            .await?;
        Ok(Listing {
            path,
            entries,
            session_id: session.id,
            omitted_entries,
        })
    }
    async fn list_view(
        &self,
        id: &str,
        path: &str,
        expected: u32,
        request_id: &str,
    ) -> Result<Listing, String> {
        let session = self.current(id, Some(expected))?;
        let mut request = session.listing_requests.start(request_id)?;
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let mut wire = request.lock(&session.wire).await?;
        let (path, entries, omitted_entries) = session
            .complete(
                browse::read_directory_controlled(&mut wire, path, false, &mut || {
                    request.checkpoint().map_err(Error::Request)
                }),
                60,
            )
            .await?;
        request.checkpoint()?;
        Ok(Listing {
            path,
            entries,
            session_id: session.id,
            omitted_entries,
        })
    }
    async fn list_for_transfer(
        &self,
        id: &str,
        path: &str,
        expected: u32,
        checkpoint: &mut (dyn FnMut() -> Result<(), String> + Send),
    ) -> Result<Listing, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(id, Some(expected))?;
        let mut wire = session.wire.lock().await;
        let (path, entries, omitted_entries) = session
            .complete(
                browse::read_directory_controlled(&mut wire, path, false, &mut || {
                    checkpoint().map_err(Error::Request)
                }),
                60,
            )
            .await?;
        Ok(Listing {
            path,
            entries,
            session_id: session.id,
            omitted_entries,
        })
    }
    async fn stat(&self, id: &str, session_id: u32, path: &str) -> Result<wire::Attrs, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(
                async {
                    let packet = wire
                        .path_request(wire::Request::Lstat, path.as_bytes(), wire::Reply::Attrs)
                        .await?;
                    wire::Fields(&packet).attrs()
                },
                60,
            )
            .await
    }
    async fn exists(&self, id: &str, session_id: u32, path: &str) -> Result<bool, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(
                async {
                    match wire
                        .path_request(wire::Request::Lstat, path.as_bytes(), wire::Reply::Attrs)
                        .await
                    {
                        Ok(_) => Ok(true),
                        Err(wire::Error::NotFound) => Ok(false),
                        Err(error) => Err(error),
                    }
                },
                60,
            )
            .await
    }
    // The caller may cancel by dropping the future. An interrupted packet retires
    // the session, while cancellation before the stream is acquired leaves it usable.
    #[allow(dead_code)]
    pub(crate) async fn read_range(
        &self,
        id: &str,
        session_id: u32,
        path: &str,
        offset: u64,
        length: usize,
    ) -> Result<file::FileRange, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(file::read_range(&mut wire, path, offset, length), 60)
            .await
    }

    async fn disconnect(&self, id: &str) {
        let session = self.0.lock_or_recover().get(id).cloned();
        if let Some(session) = session {
            let mut finished = session.finished.clone();
            session.stop.send_replace(true);
            let _ = finished.wait_for(|done| *done).await;
        }
    }
}
fn manager(webview: &Webview) -> Result<Remotes, String> {
    if webview.label() != "main" {
        return Err("Remote folders are available in the main window.".into());
    }
    Ok(webview.state::<Remotes>().inner().clone())
}
#[tauri::command]
pub(crate) async fn remote_connect(
    webview: Webview,
    profile_id: String,
    host: String,
    start_path: String,
) -> Result<Connected, String> {
    let peers = manager(&webview)?;
    let journal = recovery::RecoveryJournal::for_webview(&webview)?;
    let app = webview.app_handle().clone();
    peers
        .connect_journalled(
            &profile_id,
            &host,
            &start_path,
            Arc::new(move |event| {
                let _ = app.emit_to("main", "remote-disconnected", event);
            }),
            Some(journal),
        )
        .await
}
#[tauri::command]
pub(crate) async fn remote_disconnect(webview: Webview, profile_id: String) -> Result<(), String> {
    manager(&webview)?.disconnect(&profile_id).await;
    Ok(())
}
#[tauri::command]
pub(crate) async fn remote_list(
    webview: Webview,
    profile_id: String,
    path: String,
    session_id: Option<u32>,
    listing_id: Option<String>,
) -> Result<Listing, String> {
    let remotes = manager(&webview)?;
    match listing_id {
        Some(id) => {
            remotes
                .list_view(&profile_id, &path, session_id.ok_or(DISCONNECTED)?, &id)
                .await
        }
        None => remotes.list(&profile_id, &path, session_id).await,
    }
}
#[tauri::command]
pub(crate) fn remote_begin_listing(
    webview: Webview,
    profile_id: String,
    session_id: u32,
) -> Result<String, String> {
    manager(&webview)?
        .current(&profile_id, Some(session_id))?
        .listing_requests
        .register()
}
#[tauri::command]
pub(crate) fn remote_cancel_listing(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    listing_id: String,
) -> Result<(), String> {
    if let Ok(session) = manager(&webview)?.current(&profile_id, Some(session_id)) {
        session.listing_requests.cancel(&listing_id);
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn remote_resolve_target(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<browse::LinkTarget, String> {
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let session = manager(&webview)?.current(&profile_id, Some(session_id))?;
    let mut wire = session.wire.lock().await;
    session
        .complete(browse::resolve_target(&mut wire, &path), 20)
        .await
}
#[tauri::command]
pub(crate) async fn remote_link_target(
    webview: Webview,
    profile_id: String,
    session_id: u32,
    path: String,
) -> Result<browse::LinkTarget, String> {
    check_path(&path, false).map_err(|e| e.message().to_owned())?;
    let session = manager(&webview)?.current(&profile_id, Some(session_id))?;
    let mut wire = session.wire.lock().await;
    session
        .complete(browse::link_target(&mut wire, &path), 20)
        .await
}
#[cfg(test)]
mod tests;
