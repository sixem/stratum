// Turns transfer requests from the remote pane into queue jobs. The Tauri
// commands that submit them live in app/commands/remotes/transfer.rs.
use super::{
    direction_for, preflight, staged_upload_paths, BatchItemFinished, BatchRequestItem,
    BatchResult, Direction, Transfer, TransferBatch, TransferRequest,
};
use crate::platform::windows::dragdrop::DropStage;
use crate::services::remotes::{
    directory_change_notifier, recovery::RecoveryJournal, ProfileSession,
};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

impl TransferBatch {
    // Checks every item and builds its job. `take_stage` claims the dropped
    // temporary files a batch uploads from, when there are any.
    pub(crate) fn prepare(
        app: &AppHandle,
        source: ProfileSession<'_>,
        items: Vec<BatchRequestItem>,
        transfer_id: &str,
        moving: bool,
        journal: RecoveryJournal,
        take_stage: Option<impl FnOnce(&[String]) -> Result<DropStage, String>>,
    ) -> Result<TransferBatch, String> {
        if items.is_empty() || items.len() > 100_000 {
            return Err("Select between 1 and 100000 items.".into());
        }
        let ProfileSession {
            remotes,
            profile: profile_id,
            session: session_id,
        } = source;
        source.current()?;
        let stage = take_stage
            .map(|take| {
                let paths = staged_upload_paths(&items, moving)?;
                take(&paths).map(Arc::new)
            })
            .transpose()?;
        let notify = directory_change_notifier(app.clone(), profile_id.to_owned(), session_id);
        let mut jobs = Vec::with_capacity(items.len());
        for item in items {
            let direction = direction_for(item.request)?;
            if matches!(&direction, Direction::Rename { .. }) {
                return Err("Invalid batch item.".into());
            }
            if moving && !matches!(&direction, Direction::Upload { .. }) && item.expected.is_none()
            {
                return Err("The remote selection is unavailable. Refresh and try again.".into());
            }
            if let Direction::Remote {
                dest_profile,
                dest_session,
                ..
            } = &direction
            {
                remotes.current(dest_profile, Some(*dest_session))?;
                if moving && dest_profile == profile_id && *dest_session == session_id {
                    return Err("Use a same-host move for this destination.".into());
                }
            }
            let needs_journal = matches!(&direction, Direction::Remote { .. })
                || (moving && matches!(&direction, Direction::Download { .. }));
            jobs.push(Transfer {
                remotes: remotes.clone(),
                profile: profile_id.to_owned(),
                session: session_id,
                direction,
                replace: false,
                moving,
                recovery: needs_journal.then(|| journal.clone()),
                expected: item.expected,
                source_changed: moving.then(|| notify.clone()),
            });
        }
        let item_app = app.clone();
        let event_id = transfer_id.to_owned();
        let item_finished = Arc::new(move |index| {
            let _ = item_app.emit_to(
                "main",
                "remote-transfer-batch-item",
                BatchItemFinished {
                    transfer_id: event_id.clone(),
                    index,
                },
            );
        });
        let decision_app = app.clone();
        let decision_id = transfer_id.to_owned();
        let request_decision = Arc::new(move |indices| {
            preflight::request_decision(&decision_app, &decision_id, indices)
        });
        Ok(TransferBatch {
            _drop_stage: stage,
            items: jobs,
            request_decision,
            item_finished,
        })
    }
}

// Local paths a finished batch created or removed, for the search index.
pub(crate) fn changed_local_paths(
    result: &BatchResult,
    jobs: &[Transfer],
    moving: bool,
) -> Vec<String> {
    let mut changed = Vec::new();
    for item in &result.items {
        let Some(output) = &item.result else { continue };
        let Some(job) = jobs.get(item.index) else {
            continue;
        };
        if matches!(&job.direction, Direction::Download { .. }) {
            changed.push(output.path.clone());
            if let Some(backup) = &output.backup {
                changed.push(backup.clone());
            }
        }
        if moving {
            if let Direction::Upload { local_path, .. } = &job.direction {
                changed.push(local_path.to_string_lossy().into_owned());
            }
        }
    }
    changed
}

// A same-host rename queued as a single move job.
pub(crate) fn rename_job(
    app: &AppHandle,
    source: ProfileSession<'_>,
    request: TransferRequest,
) -> Result<Transfer, String> {
    source.current()?;
    let direction = match direction_for(request)? {
        direction @ Direction::Rename { .. } => direction,
        _ => return Err("Invalid move request.".to_owned()),
    };
    Ok(Transfer {
        remotes: source.remotes.clone(),
        profile: source.profile.to_owned(),
        session: source.session,
        direction,
        replace: false,
        moving: true,
        recovery: None,
        expected: None,
        source_changed: Some(directory_change_notifier(
            app.clone(),
            source.profile.to_owned(),
            source.session,
        )),
    })
}
