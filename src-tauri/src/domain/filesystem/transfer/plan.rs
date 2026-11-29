// Preflight planning for copy operations.
// The planner walks the same manifest shape that execution uses so conflict
// detection stays aligned with Windows reparse-point handling.
use super::common::{
    destination_kind, entry_kind_for_transfer_kind, normalize_path_key, path_is_same_or_within,
    EntryKind,
};
use super::manifest::{build_copy_destination, build_manifest_root, validate_destination};
use crate::domain::filesystem::{CopyConflict, CopyConflictKind, CopyPlan};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn plan_manifest_entry(
    src: &Path,
    dest: &Path,
    source_kind: EntryKind,
    plan: &mut CopyPlan,
    planned: &mut HashMap<String, EntryKind>,
) -> Result<(), String> {
    let target_kind = destination_kind(dest, planned)?;
    let kind = match (source_kind, target_kind) {
        (EntryKind::File, Some(EntryKind::File)) => CopyConflictKind::FileToFile,
        (EntryKind::File, Some(EntryKind::Directory)) => CopyConflictKind::FileToDirectory,
        (EntryKind::Directory, Some(EntryKind::File)) => CopyConflictKind::DirectoryToFile,
        _ => {
            planned.insert(normalize_path_key(dest), source_kind);
            return Ok(());
        }
    };
    let destination_version = match super::OverwriteVersion::inspect(dest) {
        Ok((version, meta)) => {
            if Some(super::kind_from_metadata(dest, &meta)) != target_kind {
                return Err(format!(
                    "{} changed while checking conflicts. Try again.",
                    dest.display()
                ));
            }
            Some(version)
        }
        // Another source in this batch may be the first to occupy this name.
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Cannot inspect {}: {err}", dest.display())),
    };
    plan.conflicts.push(CopyConflict {
        source_path: src.to_string_lossy().into_owned(),
        destination_path: dest.to_string_lossy().into_owned(),
        destination_version,
        kind,
    });
    Ok(())
}

pub fn plan_copy_entries(paths: Vec<String>, destination: String) -> Result<CopyPlan, String> {
    let target_path = validate_destination(&destination)?;
    let mut plan = CopyPlan::default();
    let mut planned = HashMap::new();

    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }

        let source = PathBuf::from(trimmed);
        let destination = build_copy_destination(&source, &target_path)
            .ok_or_else(|| "Unable to resolve source name".to_string())?;
        let manifest = build_manifest_root(&source, &destination, &mut None)?;
        if manifest.kind.is_traversable_directory()
            && path_is_same_or_within(&manifest.destination, &manifest.source)
        {
            return Err("Destination is inside source".to_string());
        }

        plan.work.add(manifest.file_count, manifest.byte_count);
        for entry in manifest.entries {
            let source_kind = entry_kind_for_transfer_kind(entry.kind);
            plan_manifest_entry(
                &entry.source,
                &entry.destination,
                source_kind,
                &mut plan,
                &mut planned,
            )?;
        }
    }

    Ok(plan)
}
