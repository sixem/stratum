use super::types::{TransferCounts, TransferJobStatus};
use serde::Serialize;

// Success carries the confirmed root's metadata for its item event. The IPC
// report exposes the outcome as a string and carries its paths separately.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RootOutcome<T> {
    Copied(#[serde(skip)] T),
    Moved(#[serde(skip)] T),
    Skipped,
    Failed,
    Cancelled,
    NotStarted,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TransferOutcome {
    #[default]
    Completed,
    Failed,
    Cancelled,
}

impl From<TransferOutcome> for TransferJobStatus {
    fn from(outcome: TransferOutcome) -> Self {
        match outcome {
            TransferOutcome::Completed => Self::Completed,
            TransferOutcome::Failed => Self::Failed,
            TransferOutcome::Cancelled => Self::Cancelled,
        }
    }
}

pub(crate) struct TransferTally {
    counts: TransferCounts,
    cancelled: bool,
}

impl TransferTally {
    pub(crate) fn new(skipped: usize) -> Self {
        Self {
            counts: TransferCounts {
                skipped,
                ..Default::default()
            },
            cancelled: false,
        }
    }

    pub(crate) fn record<T>(&mut self, outcome: &RootOutcome<T>) {
        match outcome {
            RootOutcome::Copied(_) => self.counts.copied += 1,
            RootOutcome::Moved(_) => self.counts.moved += 1,
            RootOutcome::Failed => self.counts.failed += 1,
            RootOutcome::Skipped => self.counts.skipped = self.counts.skipped.saturating_add(1),
            RootOutcome::Cancelled => self.cancelled = true,
            RootOutcome::NotStarted => {}
        }
    }

    pub(crate) fn finish(
        &self,
        cancelled: bool,
        job_failed: bool,
    ) -> (TransferOutcome, TransferCounts) {
        let status = if self.cancelled || cancelled {
            TransferOutcome::Cancelled
        } else if self.counts.failed > 0 || job_failed {
            TransferOutcome::Failed
        } else {
            TransferOutcome::Completed
        };
        (status, self.counts)
    }
}
