// One record per selected root, including roots left untouched after cancellation.
use super::{EntryKind, ItemCompletion, TransferResult};
use crate::domain::filesystem::transfer::{
    outcome::{self, TransferOutcome, TransferTally},
    types::TransferCounts,
    TRANSFER_CANCELLED_MESSAGE,
};

// Some interrupted moves carry recovery details after the cancellation marker.
pub(crate) fn is_cancelled_error(error: &str) -> bool {
    error == TRANSFER_CANCELLED_MESSAGE
        || error.starts_with(super::RECOVERY_CANCELLED_PREFIX)
        || error
            .strip_prefix(TRANSFER_CANCELLED_MESSAGE)
            .is_some_and(|suffix| suffix.starts_with(' '))
}

fn diagnostic(error: String) -> Option<String> {
    if error == TRANSFER_CANCELLED_MESSAGE {
        return None;
    }
    if let Some(location) = error.strip_prefix(super::RECOVERY_CANCELLED_PREFIX) {
        return Some(format!(
            "Move cancelled. Reconnect to restore the original. It may be at {location}."
        ));
    }
    Some(error)
}

pub(crate) type RootOutcome = outcome::RootOutcome<EntryKind>;

#[derive(Clone, Debug, serde::Serialize)]
pub(crate) struct BatchItemResult {
    pub index: usize,
    pub outcome: RootOutcome,
    // Present when publication is confirmed. A published move can still fail
    // or be cancelled during source cleanup. Only Moved confirms removal.
    pub result: Option<TransferResult>,
    pub error: Option<String>,
}

impl BatchItemResult {
    pub(crate) fn settled(
        index: usize,
        moving: bool,
        execution: Result<TransferResult, String>,
    ) -> Self {
        match execution {
            Ok(result) => {
                let outcome = match result.completion {
                    ItemCompletion::Confirmed(kind) if moving => RootOutcome::Moved(kind),
                    ItemCompletion::Confirmed(kind) => RootOutcome::Copied(kind),
                    ItemCompletion::Incomplete => RootOutcome::Failed,
                    ItemCompletion::Cancelled => RootOutcome::Cancelled,
                };
                Self {
                    index,
                    outcome,
                    result: Some(result),
                    error: None,
                }
            }
            Err(error) => Self {
                index,
                outcome: if is_cancelled_error(&error) {
                    RootOutcome::Cancelled
                } else {
                    RootOutcome::Failed
                },
                result: None,
                error: diagnostic(error),
            },
        }
    }

    pub(crate) fn skipped(index: usize) -> Self {
        Self {
            index,
            outcome: RootOutcome::Skipped,
            result: None,
            error: None,
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub(crate) struct BatchResult {
    pub items: Vec<BatchItemResult>,
    pub counts: TransferCounts,
    pub status: TransferOutcome,
    pub error: Option<String>,
}

impl BatchResult {
    // Settled items arrive once in selection order. A stop between items
    // leaves the rest unattempted; they are neither failures nor user skips.
    pub(crate) fn finish(
        total: usize,
        mut items: Vec<BatchItemResult>,
        error: Option<String>,
    ) -> Self {
        debug_assert!(items.len() <= total);
        let mut tally = TransferTally::new(0);
        for item in &items {
            tally.record(&item.outcome);
        }
        let (status, counts) = tally.finish(
            error.as_deref().is_some_and(is_cancelled_error),
            error.is_some(),
        );
        items.extend((items.len()..total).map(|index| BatchItemResult {
            index,
            outcome: RootOutcome::NotStarted,
            result: None,
            error: None,
        }));
        Self {
            items,
            counts,
            status,
            error: error.and_then(diagnostic),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_batch_counts_only_confirmed_moves_and_retains_unattempted_roots() {
        let published = |index, moving, completion| {
            BatchItemResult::settled(
                index,
                moving,
                Ok(TransferResult {
                    completion,
                    path: format!("/out/{index}"),
                    warning: Some("Check temporary files".into()),
                    backup: None,
                    local_path: None,
                }),
            )
        };
        let report = BatchResult::finish(
            6,
            vec![
                published(0, true, ItemCompletion::Confirmed(EntryKind::File)),
                published(1, false, ItemCompletion::Confirmed(EntryKind::Directory)),
                BatchItemResult::skipped(2),
                published(3, true, ItemCompletion::Incomplete),
                published(4, true, ItemCompletion::Cancelled),
            ],
            None,
        );
        assert_eq!(report.status, TransferOutcome::Cancelled);
        assert_eq!(
            report.counts,
            TransferCounts {
                moved: 1,
                copied: 1,
                skipped: 1,
                failed: 1
            }
        );
        assert_eq!(
            report.items.iter().map(|i| i.outcome).collect::<Vec<_>>(),
            [
                RootOutcome::Moved(EntryKind::File),
                RootOutcome::Copied(EntryKind::Directory),
                RootOutcome::Skipped,
                RootOutcome::Failed,
                RootOutcome::Cancelled,
                RootOutcome::NotStarted
            ]
        );
        assert!(report.items[3].result.is_some() && report.items[4].result.is_some());
        assert!(report.items[5].result.is_none());
    }

    #[test]
    fn job_failure_and_cancellation_preserve_diagnostics_without_inventing_item_failures() {
        let failed = BatchResult::finish(2, vec![], Some("Destination unavailable".into()));
        assert_eq!(failed.counts, TransferCounts::default());
        assert_eq!(failed.status, TransferOutcome::Failed);
        assert_eq!(failed.error.as_deref(), Some("Destination unavailable"));
        assert!(failed
            .items
            .iter()
            .all(|item| item.outcome == RootOutcome::NotStarted));
        let cancelled = BatchResult::finish(2, vec![], Some(TRANSFER_CANCELLED_MESSAGE.into()));
        assert_eq!(cancelled.status, TransferOutcome::Cancelled);
        assert!(cancelled.error.is_none());
        let item = BatchItemResult::settled(
            0,
            true,
            Err(format!(
                "{}{}",
                super::super::RECOVERY_CANCELLED_PREFIX,
                "/staged"
            )),
        );
        assert_eq!(item.outcome, RootOutcome::Cancelled);
        assert!(item.result.is_none());
        assert!(item
            .error
            .unwrap()
            .contains("Reconnect to restore the original"));
    }
}
