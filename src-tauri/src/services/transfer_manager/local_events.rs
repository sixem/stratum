// Settle local roots once for Work and events, even if cancellation interrupts IPC.
use super::manager_state::TransferOperationOutcome;
use crate::domain::filesystem::{self as fs, transfer::types::TransferJobStatus};
use crate::services::operation_events::{ItemSuccess, Location, OperationEvents, Origin};

pub(super) fn deleted(events: &OperationEvents, id: &str, roots: &[fs::RemovedRoot]) {
    if !events.has_subscribers() {
        return;
    }
    let selected = roots
        .iter()
        .map(|root| Location::Local((&root.path).into()));
    let mut report = events.operation(Some(id), Origin::User, selected);
    for root in roots {
        use crate::services::operation_events::DeleteMethod;
        report.item_succeeded(&Location::Local((&root.path).into()), root.kind, || {
            ItemSuccess::Deleted(if root.recycled {
                DeleteMethod::RecycleBin
            } else {
                DeleteMethod::Permanent
            })
        });
    }
}

pub(super) fn run_transfer(
    events: &OperationEvents,
    id: &str,
    paths: &[String],
    skipped: usize,
    run: impl FnOnce(&mut fs::RootReporter<'_>) -> TransferOperationOutcome,
) -> TransferOperationOutcome {
    let selected = paths.iter().map(|p| Location::Local(p.into()));
    let mut report = events.operation(Some(id), Origin::User, selected);
    let mut notify = |source: &std::path::Path, outcome: fs::RootOutcome<'_>| {
        let (kind, destination, moved) = match outcome {
            fs::RootOutcome::Copied((kind, path)) => (kind, path, false),
            fs::RootOutcome::Moved((kind, path)) => (kind, path, true),
            _ => return,
        };
        if events.has_subscribers() {
            report.item_succeeded(&Location::Local(source.into()), kind, || {
                let destination = Location::Local(destination.into());
                if moved {
                    ItemSuccess::Relocated { destination }
                } else {
                    ItemSuccess::Copied { destination }
                }
            });
        }
    };
    let mut roots = fs::RootReporter::new(skipped, &mut notify);
    let mut result = run(&mut roots);
    let (outcome, counts) = roots.finish(
        result.terminal_status == TransferJobStatus::Cancelled,
        result.result.is_err(),
    );
    result.terminal_status = outcome.into();
    result.counts = Some(counts);
    report.finish_transfer(outcome, counts);
    result
}
