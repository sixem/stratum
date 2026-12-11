// Hard-delete helpers for permanently removing filesystem entries.
use super::transfer::delete_discovery::DeleteDiscoveryPlan;
use super::{DeleteIdentities, DeleteReport, TransferControlCallback, TransferProgressCallback};

#[cfg(windows)]
mod verified;

#[cfg(target_os = "windows")]
use super::transfer::native_delete_windows::{shell_delete_entries, ShellDeleteMode};

pub(crate) fn delete_entries(
    paths: Vec<String>,
    discovery: Option<&DeleteDiscoveryPlan>,
    expected_identities: Option<&DeleteIdentities>,
    mut on_progress: Option<&mut TransferProgressCallback>,
    mut on_control: Option<&mut TransferControlCallback>,
) -> Result<DeleteReport, String> {
    #[cfg(target_os = "windows")]
    {
        if let Some(expected) = expected_identities {
            return verified::delete(&paths, expected, discovery, on_progress, on_control);
        }
        let skipped = skipped_delete_paths(&paths);
        let report = shell_delete_entries(
            discovery,
            paths,
            ShellDeleteMode::Permanent,
            &mut on_progress,
            &mut on_control,
        )?;
        Ok(DeleteReport {
            removed_roots: report.removed_roots,
            deleted: report.completed_paths.len(),
            skipped,
            cancelled: report.cancelled,
            failures: report.failures,
        })
    }
}

fn skipped_delete_paths(paths: &[String]) -> usize {
    paths.iter().filter(|path| path.trim().is_empty()).count()
}
