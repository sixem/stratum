// Uploads write into a hidden stage beside their destination. Journal the
// outermost stage so an interrupted upload stays visible in Work and is
// removed on the next connection instead of being left behind untracked.
use super::super::{
    recovery::{ActiveMove, DestinationStage, RecoveryJournal},
    Session,
};

pub(crate) const UPLOAD_KIND: &str = "upload";

// The random part of a stage name doubles as its recovery ID.
pub(super) fn stage_id() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| "Could not create a temporary upload name.")?;
    Ok(format!("{:032x}", u128::from_le_bytes(random)))
}

pub(crate) fn upload_stage_path(folder: &str, id: &str) -> String {
    format!("{}/.stratum-upload-{id}.part", folder.trim_end_matches('/'))
}

pub(crate) fn replace_stage_path(folder: &str, id: &str) -> String {
    format!("{}/.stratum-replace-{id}", folder.trim_end_matches('/'))
}

// Stages nested inside another Stratum stage are removed with their root.
fn nested(folder: &str) -> bool {
    folder.split('/').any(|name| name.starts_with(".stratum-"))
}

pub(super) struct UploadTrack {
    journal: RecoveryJournal,
    id: String,
    // Hides the record from Work and reconnect cleanup while the upload runs.
    _active: ActiveMove,
}

impl UploadTrack {
    // Record the stage before creating it, so a dropped connection mid-request
    // still leaves a record. `origin` is the source host ("" for this PC) and path.
    pub(super) fn start(
        session: &Session,
        folder: &str,
        path: &str,
        id: &str,
        origin: (&str, &str),
    ) -> Result<Option<Self>, String> {
        let Some(journal) = session.journal.get() else {
            return Ok(None);
        };
        if nested(folder) {
            return Ok(None);
        }
        let active = ActiveMove::start(id)?;
        journal
            .track_destination(
                &DestinationStage {
                    id: id.into(),
                    kind: UPLOAD_KIND.into(),
                    host: session.host.clone(),
                    folder: folder.into(),
                    path: path.into(),
                    identity: None,
                },
                origin.0,
                origin.1,
            )
            .map_err(|error| format!("Could not save upload recovery: {error}"))?;
        Ok(Some(Self {
            journal: journal.clone(),
            id: id.into(),
            _active: active,
        }))
    }

    // Call once the stage is gone: published or removed.
    pub(super) fn finish(track: Option<Self>) {
        if let Some(track) = track {
            let _ = track.journal.clear_destination(&track.id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_outermost_stages_are_journalled() {
        assert!(!nested("/home/user/uploads"));
        assert!(nested("/home/user/.stratum-upload-0a.part/child"));
        assert!(nested("/srv/.stratum-move-copy-1f/inner"));
        assert!(nested("/srv/.stratum-replace-2b"));
        // A visible folder that merely contains the word is not a stage.
        assert!(!nested("/srv/my.stratum-files"));
    }

    #[test]
    fn stage_paths_embed_the_recovery_id() {
        let id = stage_id().unwrap();
        assert_eq!(id.len(), 32);
        assert_eq!(
            upload_stage_path("/home/user/", &id),
            format!("/home/user/.stratum-upload-{id}.part")
        );
        assert_eq!(
            replace_stage_path("/home/user", &id),
            format!("/home/user/.stratum-replace-{id}")
        );
    }
}
