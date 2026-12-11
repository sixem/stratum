// Browsing requests the remote pane makes on a connected session: connect,
// list, resolve links and read properties. The Tauri commands live in
// app/commands/remotes/session.rs.
use super::browse::{self, check_path, LinkTarget};
use super::properties::{self, Properties};
use super::{recovery::RecoveryJournal, Connected, Listing, OnExit, Remotes, DISCONNECTED};

impl Remotes {
    // Connects (or reuses) the session for a profile and returns its start folder.
    pub(crate) async fn open_session(
        &self,
        profile_id: &str,
        host: &str,
        start_path: &str,
        on_exit: OnExit,
        journal: RecoveryJournal,
    ) -> Result<Connected, String> {
        self.connect_journalled(profile_id, host, start_path, on_exit, Some(journal))
            .await
    }

    pub(crate) async fn close_session(&self, profile_id: &str) {
        self.disconnect(profile_id).await;
    }

    // A listing with an id can be cancelled through cancel_listing.
    pub(crate) async fn listing(
        &self,
        profile_id: &str,
        path: &str,
        session_id: Option<u32>,
        listing_id: Option<&str>,
    ) -> Result<Listing, String> {
        match listing_id {
            Some(id) => {
                self.list_view(profile_id, path, session_id.ok_or(DISCONNECTED)?, id)
                    .await
            }
            None => self.list(profile_id, path, session_id).await,
        }
    }

    pub(crate) fn begin_listing(
        &self,
        profile_id: &str,
        session_id: u32,
    ) -> Result<String, String> {
        self.current(profile_id, Some(session_id))?
            .listing_requests
            .register()
    }

    pub(crate) fn cancel_listing(&self, profile_id: &str, session_id: u32, listing_id: &str) {
        if let Ok(session) = self.current(profile_id, Some(session_id)) {
            session.listing_requests.cancel(listing_id);
        }
    }

    // Where a symbolic link finally points, following every hop.
    pub(crate) async fn resolve_target(
        &self,
        profile_id: &str,
        session_id: u32,
        path: &str,
    ) -> Result<LinkTarget, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(profile_id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(browse::resolve_target(&mut wire, path), 20)
            .await
    }

    // The immediate target of a symbolic link.
    pub(crate) async fn link_target(
        &self,
        profile_id: &str,
        session_id: u32,
        path: &str,
    ) -> Result<LinkTarget, String> {
        check_path(path, false).map_err(|e| e.message().to_owned())?;
        let session = self.current(profile_id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(browse::link_target(&mut wire, path), 20)
            .await
    }

    pub(crate) async fn properties(
        &self,
        profile_id: &str,
        session_id: u32,
        path: &str,
    ) -> Result<Properties, String> {
        check_path(path, false).map_err(|error| error.message().to_owned())?;
        let session = self.current(profile_id, Some(session_id))?;
        let mut wire = session.wire.lock().await;
        session
            .complete(properties::inspect(&mut wire, path), 20)
            .await
    }
}
