// Operation execution for planned transfer jobs.
// The coordinator hands us a planned job and a concrete operation, and we own the per-operation run details.
// Local operations run here; SFTP jobs run in job_execution/remote.rs.
#[cfg(windows)]
#[path = "job_execution/remote.rs"]
mod remote;

use super::control::TransferJobControlHandle;
use super::manager_events::TransferEventEmitter;
use super::manager_state::{
    TransferManagerInner, TransferOperation, TransferOperationOutcome, TransferOperationResult,
};
use super::progress_dispatch::TransferProgressDispatcher;
use crate::domain::filesystem as fs;
use crate::domain::filesystem::transfer::job_plan::PlannedTransferJob;
use crate::domain::filesystem::transfer::types::TransferJobStatus;
use crate::domain::media::conversion_jobs;
use std::sync::{Arc, Mutex};

/// The planned job an operation runs for, and where its progress is reported.
#[derive(Clone, Copy)]
struct JobContext<'a> {
    inner: &'a Arc<TransferManagerInner>,
    job_id: &'a str,
    plan: &'a PlannedTransferJob,
    event_emitter: &'a TransferEventEmitter,
}

pub(super) fn run_operation(
    inner: &Arc<TransferManagerInner>,
    job_id: &str,
    plan: &PlannedTransferJob,
    event_emitter: &TransferEventEmitter,
    control: TransferJobControlHandle,
    operation: TransferOperation,
) -> TransferOperationOutcome {
    let context = JobContext {
        inner,
        job_id,
        plan,
        event_emitter,
    };
    match operation {
        #[cfg(windows)]
        TransferOperation::Remote(job) => super::remote_events::run(
            &inner.events,
            job_id,
            std::slice::from_ref(&job),
            |settled| remote::execute_remote_job(context, control, &job, settled),
        ),
        #[cfg(windows)]
        TransferOperation::RemoteBatch(batch) => {
            super::remote_events::run(&inner.events, job_id, &batch.items, |settled| {
                remote::execute_remote_batch(context, control, &batch, settled)
            })
        }
        #[cfg(windows)]
        TransferOperation::RemoteDelete(job) => {
            remote::execute_remote_delete(context, control, job)
        }
        TransferOperation::Copy {
            paths,
            destination,
            options,
        } => execute_copy_job(context, control, paths, destination, options),
        TransferOperation::Transfer {
            paths,
            destination,
            options,
            #[cfg(windows)]
                drop_stage: _drop_stage,
        } => execute_transfer_job(context, control, paths, destination, options),
        TransferOperation::Delete {
            paths,
            expected_identities,
        } => execute_delete_job(context, control, paths, expected_identities),
        TransferOperation::Trash { paths, identities } => {
            execute_trash_job(context, control, paths, identities)
        }
        TransferOperation::Conversion { items } => execute_conversion_job(context, control, items),
    }
}

pub(super) fn terminal_status_for_error(error: &str) -> TransferJobStatus {
    #[cfg(windows)]
    let cancelled = crate::services::remotes::transfer::is_cancelled_error(error);
    if cancelled {
        TransferJobStatus::Cancelled
    } else {
        TransferJobStatus::Failed
    }
}

fn execute_copy_job(
    context: JobContext<'_>,
    control: TransferJobControlHandle,
    paths: Vec<String>,
    destination: String,
    options: Option<fs::CopyOptions>,
) -> TransferOperationOutcome {
    let JobContext { inner, job_id, .. } = context;
    run_with_progress_dispatcher(context, move |callback| {
        let mut on_control = move || control.checkpoint();
        super::local_events::run_transfer(&inner.events, job_id, &paths, 0, |on_root| {
            let result = fs::transfer::copy_entries_reported(
                &inner.overwrites,
                &paths,
                destination,
                options,
                Some(callback),
                Some(&mut on_control),
                on_root,
            )
            .map(TransferOperationResult::Copy);

            TransferOperationOutcome::new(completed_status_for_result(&result), result)
        })
    })
}

fn execute_transfer_job(
    context: JobContext<'_>,
    control: TransferJobControlHandle,
    paths: Vec<String>,
    destination: String,
    options: Option<fs::TransferOptions>,
) -> TransferOperationOutcome {
    let JobContext { inner, job_id, .. } = context;
    run_with_progress_dispatcher(context, move |callback| {
        let mut on_control = move || control.checkpoint();
        let skipped = options.as_ref().map_or(0, |o| o.skipped_by_prompt);
        super::local_events::run_transfer(&inner.events, job_id, &paths, skipped, |on_root| {
            match fs::transfer::transfer_entries_reported(
                &inner.overwrites,
                &paths,
                destination,
                options,
                Some(callback),
                Some(&mut on_control),
                on_root,
            ) {
                Ok(report) => TransferOperationOutcome::new(
                    if report.cancelled {
                        TransferJobStatus::Cancelled
                    } else {
                        TransferJobStatus::Completed
                    },
                    Ok(TransferOperationResult::Transfer(report)),
                ),
                Err(error) => {
                    TransferOperationOutcome::new(terminal_status_for_error(&error), Err(error))
                }
            }
        })
    })
}

fn execute_delete_job(
    context: JobContext<'_>,
    control: TransferJobControlHandle,
    paths: Vec<String>,
    expected_identities: Option<fs::DeleteIdentities>,
) -> TransferOperationOutcome {
    let JobContext {
        inner,
        job_id,
        plan,
        ..
    } = context;
    run_with_progress_dispatcher(context, move |callback| {
        let mut on_control = move || control.checkpoint();
        match fs::delete_entries(
            paths,
            plan.delete_discovery.as_ref(),
            expected_identities.as_ref(),
            Some(callback),
            Some(&mut on_control),
        ) {
            Ok(report) => {
                super::local_events::deleted(&inner.events, job_id, &report.removed_roots);
                TransferOperationOutcome::new(
                    if report.cancelled {
                        TransferJobStatus::Cancelled
                    } else {
                        TransferJobStatus::Completed
                    },
                    Ok(TransferOperationResult::Delete(report)),
                )
            }
            Err(error) => {
                TransferOperationOutcome::new(terminal_status_for_error(&error), Err(error))
            }
        }
    })
}

fn execute_trash_job(
    context: JobContext<'_>,
    control: TransferJobControlHandle,
    paths: Vec<String>,
    identities: fs::DeleteIdentities,
) -> TransferOperationOutcome {
    let JobContext {
        inner,
        job_id,
        plan,
        ..
    } = context;
    run_with_progress_dispatcher(context, move |callback| {
        let mut on_control = move || control.checkpoint();
        match fs::trash_entries(
            paths,
            identities,
            plan.delete_discovery.as_ref(),
            Some(callback),
            Some(&mut on_control),
        ) {
            Ok(report) => {
                super::local_events::deleted(&inner.events, job_id, &report.removed_roots);
                TransferOperationOutcome::new(
                    if report.cancelled {
                        TransferJobStatus::Cancelled
                    } else {
                        TransferJobStatus::Completed
                    },
                    Ok(TransferOperationResult::Trash(report)),
                )
            }
            Err(error) => {
                TransferOperationOutcome::new(terminal_status_for_error(&error), Err(error))
            }
        }
    })
}

fn execute_conversion_job(
    context: JobContext<'_>,
    control: TransferJobControlHandle,
    items: Vec<conversion_jobs::ConversionJobItem>,
) -> TransferOperationOutcome {
    let JobContext { inner, .. } = context;
    run_with_progress_dispatcher(context, move |callback| {
        let mut on_control = move || control.checkpoint();
        let result = conversion_jobs::convert_items(
            &inner.overwrites,
            items,
            Some(callback),
            Some(&mut on_control),
        );
        let terminal_status = match &result {
            Ok(report) if report.converted == 0 && report.failed > 0 => TransferJobStatus::Failed,
            _ => completed_status_for_result(&result),
        };

        TransferOperationOutcome::new(
            terminal_status,
            result.map(TransferOperationResult::Conversion),
        )
    })
}

fn run_with_progress_dispatcher<F, R>(context: JobContext<'_>, run: F) -> R
where
    F: FnOnce(&mut fs::TransferProgressCallback) -> R,
{
    let JobContext {
        inner,
        job_id,
        plan,
        event_emitter,
    } = context;
    let dispatcher = Arc::new(Mutex::new(TransferProgressDispatcher::new(
        Arc::clone(inner),
        job_id.to_string(),
        plan.progress_kind,
        event_emitter.clone(),
    )));
    let progress_task = TransferProgressDispatcher::start_flush_task(&dispatcher);
    let callback_dispatcher = Arc::clone(&dispatcher);
    let mut callback = move |update: fs::TransferProgressUpdate| {
        if let Ok(mut dispatcher) = callback_dispatcher.lock() {
            let flush_snapshot = update.flush_snapshot;
            dispatcher.handle_update(update);
            if flush_snapshot {
                dispatcher.flush_all();
            }
        }
    };

    let outcome = run(&mut callback);

    progress_task.abort();
    if let Ok(mut dispatcher) = dispatcher.lock() {
        dispatcher.flush_all();
    }

    outcome
}

fn completed_status_for_result<T>(result: &Result<T, String>) -> TransferJobStatus {
    match result {
        Ok(_) => TransferJobStatus::Completed,
        Err(error) => terminal_status_for_error(error),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn cancellation_with_recovery_remains_cancelled() {
        let message = format!(
            "{}{}",
            crate::services::remotes::transfer::RECOVERY_CANCELLED_PREFIX,
            "/srv/file"
        );
        assert!(matches!(
            terminal_status_for_error(&message),
            TransferJobStatus::Cancelled
        ));
    }
}
