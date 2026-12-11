// Keeps the search index in step with commands that change the filesystem.
use super::workers::run_blocking;
use crate::services::indexed_search;

// Asks the search index to recheck paths a command changed. A failure only
// delays the index, so it is logged instead of failing the command.
pub(super) fn queue_index_reconcile(
    indexed_search: indexed_search::IndexedSearchHandle,
    paths: Vec<String>,
    context: &'static str,
) {
    if let Err(error) = indexed_search.queue_reconcile_paths(paths) {
        crate::app_log!("Indexed-search queue failed after {context}: {error}");
    }
}

// Runs a filesystem command on a blocking worker and, when it succeeds, queues
// `reconcile_paths` for the search index.
pub(super) async fn run_then_reconcile<T, F>(
    indexed_search: indexed_search::IndexedSearchHandle,
    reconcile_paths: Vec<String>,
    context: &'static str,
    command: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let result = run_blocking(command).await?;
    queue_index_reconcile(indexed_search, reconcile_paths, context);
    Ok(result)
}
