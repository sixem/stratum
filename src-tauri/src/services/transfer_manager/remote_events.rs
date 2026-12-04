// Report only the selected root published by an SFTP worker. Temporary stages,
// backup paths and directory-change notifications never enter the event stream.
use super::manager_state::{TransferOperationOutcome, TransferOperationResult};
use crate::services::operation_events::{ItemSuccess, Location, OperationEvents, Origin};
use crate::services::remotes::transfer::{
    BatchItemResult, BatchResult, Direction, RootOutcome, Transfer, TransferResult,
};

pub(super) type Settled<'a> = dyn FnMut(&Transfer, usize, &BatchItemResult) + 'a;

fn source(job: &Transfer, index: usize) -> Location {
    match &job.direction {
        Direction::Download { remote_path, .. } | Direction::Remote { remote_path, .. } => {
            Location::sftp(&job.profile, remote_path)
        }
        Direction::Upload { local_path, .. } => Location::Local(local_path.clone()),
        Direction::Rename {
            parent, entries, ..
        } => Location::sftp(
            &job.profile,
            format!("{}/{}", parent.trim_end_matches('/'), entries[index].name),
        ),
    }
}

fn destination(job: &Transfer, result: &TransferResult) -> Location {
    match &job.direction {
        Direction::Download { .. } => Location::Local(result.path.as_str().into()),
        Direction::Remote { dest_profile, .. } => Location::sftp(dest_profile, &result.path),
        Direction::Upload { .. } | Direction::Rename { .. } => {
            Location::sftp(&job.profile, &result.path)
        }
    }
}

pub(super) fn run(
    events: &OperationEvents,
    id: &str,
    jobs: &[Transfer],
    execute: impl FnOnce(&mut Settled<'_>) -> BatchResult,
) -> TransferOperationOutcome {
    let selected = jobs.iter().flat_map(|job| {
        let len = match &job.direction {
            Direction::Rename { entries, .. } => entries.len(),
            _ => 1,
        };
        (0..len).map(move |index| source(job, index))
    });
    let mut report = events.operation(Some(id), Origin::User, selected);
    let batch = execute(&mut |job, index, item| {
        if !events.has_subscribers() {
            return;
        }
        let Some(output) = &item.result else {
            return;
        };
        let (kind, change) = match item.outcome {
            RootOutcome::Copied(kind) => (
                kind,
                ItemSuccess::Copied {
                    destination: destination(job, output),
                },
            ),
            RootOutcome::Moved(kind) => (
                kind,
                ItemSuccess::Relocated {
                    destination: destination(job, output),
                },
            ),
            _ => return,
        };
        report.item_succeeded(&source(job, index), kind, || change);
    });
    report.finish_transfer(batch.status, batch.counts);
    TransferOperationOutcome::new(
        batch.status.into(),
        Ok(TransferOperationResult::RemoteBatch(batch)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::{
        operation_events::{
            testing::Observed, EntryKind, ItemChange, TransferCounts, TransferOutcome,
        },
        remotes::{transfer::ItemCompletion, Remotes},
    };

    #[test]
    fn exact_remote_names_and_retained_sources_survive_batch_reporting() {
        let events = OperationEvents::default();
        let mut seen = Observed::subscribe(&events);
        let path = r"/dir/ a\b ";
        let target = r"/elsewhere/ a\b ";
        let job = Transfer {
            remotes: Remotes::default(),
            profile: "profile-A".into(),
            session: 2,
            moving: true,
            direction: Direction::Remote {
                remote_path: path.into(),
                dest_profile: "profile-B".into(),
                dest_session: 3,
                remote_folder: "/elsewhere".into(),
            },
            expected: None,
            recovery: None,
            replace: false,
            source_changed: None,
        };
        for (completion, wire_status, expected, counts) in [
            (
                ItemCompletion::Confirmed(EntryKind::File),
                "moved",
                TransferOutcome::Completed,
                TransferCounts {
                    moved: 1,
                    ..Default::default()
                },
            ),
            (
                ItemCompletion::Incomplete,
                "failed",
                TransferOutcome::Failed,
                TransferCounts {
                    failed: 1,
                    ..Default::default()
                },
            ),
            (
                ItemCompletion::Cancelled,
                "cancelled",
                TransferOutcome::Cancelled,
                TransferCounts::default(),
            ),
        ] {
            let outcome = run(&events, "work", std::slice::from_ref(&job), |settled| {
                let output = TransferResult {
                    path: target.into(),
                    completion,
                    backup: None,
                    warning: Some("Cleanup needs attention".into()),
                    local_path: None,
                };
                let item = BatchItemResult::settled(0, true, Ok(output));
                settled(&job, 0, &item);
                BatchResult::finish(1, vec![item], None)
            });
            assert!(outcome.terminal_status == expected.into());
            assert_eq!(outcome.counts, Some(counts));
            let Ok(TransferOperationResult::RemoteBatch(batch)) = outcome.result else {
                panic!("missing batch report");
            };
            let wire = serde_json::to_value(&batch).unwrap();
            assert_eq!(wire["items"][0]["outcome"], wire_status);
            assert_eq!(wire["items"][0]["result"]["path"], target);
            assert_eq!(
                wire["items"][0]["result"]["warning"],
                "Cleanup needs attention"
            );
            assert_eq!(batch.counts, counts);
            assert_eq!(batch.status, expected);
            if expected == TransferOutcome::Completed {
                seen.item(
                    Some("work"),
                    EntryKind::File,
                    ItemChange::Moved {
                        source: Location::sftp("profile-A", path),
                        destination: Location::sftp("profile-B", target),
                    },
                );
            }
            seen.terminal("work", expected, counts);
        }
    }
}
