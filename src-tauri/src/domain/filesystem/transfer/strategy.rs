// Root-level transfer strategy classification.
// This keeps cheap move/copy decisions separate from recursive manifest work so
// simple same-volume moves do not pay a full tree walk up front.
use super::common::{
    check_transfer_control, existing_entry_kind, inspect_path, path_exists, same_drive, same_path,
    TransferEntryKind,
};
use super::manifest::build_transfer_destination;
use crate::domain::filesystem::{TransferControlCallback, TransferMode, TransferOptions};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub(crate) struct TransferRootStrategy {
    pub kind: super::common::TransferEntryKind,
    pub source: PathBuf,
    pub destination: PathBuf,
    pub should_move: bool,
    pub overwrite: bool,
    pub reviewed_version: Option<super::OverwriteVersion>,
    pub use_fast_move: bool,
}

// A queued plan may already contain two approvals for the original destination.
// Resolve these before the first root executes, including for direct Work callers.
pub(super) fn superseded_reviews(
    paths: &[&str],
    target: &Path,
    options: Option<&TransferOptions>,
) -> Result<HashSet<usize>, String> {
    let mut skipped = HashSet::new();
    let Some(reviews) = options
        .and_then(|o| o.reviewed_overwrites.as_ref())
        .filter(|r| r.len() > 1)
    else {
        return Ok(skipped);
    };
    let approved: Vec<_> = paths
        .iter()
        .enumerate()
        .filter_map(|(index, path)| {
            let source = Path::new(path);
            let name = source.file_name()?.to_str()?;
            let review = reviews.get(source)?;
            (review.destination_path.parent() == Some(target)
                && review.destination_path.file_name() == source.file_name())
            .then_some((index, name))
        })
        .collect();
    let names = approved
        .iter()
        .map(|(_, name)| (*name).to_owned())
        .collect();
    let aliases = super::drop_names::equivalent(target, names)
        .map_err(|err| format!("Could not compare names in {}: {err}", target.display()))?;
    let mut last = HashMap::new();
    for (index, name) in approved {
        let key = aliases.get(name).map_or(name, String::as_str);
        if let Some(earlier) = last.insert(key, index) {
            skipped.insert(earlier);
        }
    }
    Ok(skipped)
}

// A merge applies only to a plain folder landing on a plain folder. Anything
// else takes the ordinary path, which refuses an occupied name.
pub(crate) fn merges_into_existing(
    strategy: &TransferRootStrategy,
    options: Option<&TransferOptions>,
) -> bool {
    let Some(options) = options else {
        return false;
    };
    strategy.kind == TransferEntryKind::Directory
        && !same_path(&strategy.source, &strategy.destination)
        && options.protected_folder.is_none()
        && options.expected_sources.is_none()
        && options
            .merge_folders
            .as_ref()
            .is_some_and(|folders| folders.contains(&strategy.source))
        && matches!(
            existing_entry_kind(&strategy.destination),
            Ok(Some(TransferEntryKind::Directory))
        )
}

pub(crate) fn classify_transfer_root(
    raw_path: &str,
    target_path: &Path,
    options: Option<&TransferOptions>,
    on_control: &mut Option<&mut TransferControlCallback>,
) -> Result<Option<TransferRootStrategy>, String> {
    check_transfer_control(on_control)?;

    if raw_path.trim().is_empty() {
        return Ok(None);
    }

    let source = PathBuf::from(raw_path);
    let destination = match build_transfer_destination(&source, target_path) {
        Some(destination) => destination,
        None => return Ok(None),
    };
    let inspection = inspect_path(&source)?;
    super::overlap::check(&source, inspection.kind, &destination)?;

    let should_move = match options
        .and_then(|value| value.mode)
        .unwrap_or(TransferMode::Auto)
    {
        TransferMode::Copy => false,
        TransferMode::Move => true,
        TransferMode::Auto => same_drive(&source, target_path),
    };
    // Each reviewed version belongs to a specific incoming source and destination.
    let reviewed = options.and_then(|value| value.reviewed_overwrites.as_ref());
    let reviewed_version = reviewed
        .and_then(|choices| choices.get(&source))
        .filter(|choice| choice.destination_path == destination)
        .map(|choice| choice.destination_version.clone());
    let overwrite = if reviewed.is_some() {
        reviewed_version.is_some()
    } else {
        match options.and_then(|value| value.overwrite_paths.as_ref()) {
            Some(paths) => paths.contains(&destination),
            None => options.and_then(|value| value.overwrite).unwrap_or(false),
        }
    };
    let use_fast_move = should_move
        && if path_exists(&destination) {
            // Moving the approved target aside is safe only when the source can be
            // renamed on its volume. A mount point can cross a drive-letter boundary.
            overwrite
                && crate::domain::filesystem::file_identity::same_volume(&source, &destination)
                    .unwrap_or(false)
        } else {
            same_drive(&source, target_path)
        };

    Ok(Some(TransferRootStrategy {
        kind: inspection.kind,
        source,
        destination,
        should_move,
        overwrite,
        reviewed_version,
        use_fast_move,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

    struct TestDir {
        path: PathBuf,
    }

    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "stratum-transfer-strategy-test-{}-{}",
                std::process::id(),
                TEST_COUNTER.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).expect("failed to create test directory");
            Self { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn paste_plans_conflicts_and_copies_the_exact_selected_name() {
        use super::super::{execute::copy_entries, job_plan::plan_copy_job, plan_copy_entries};
        let temp = TestDir::new();
        let root = temp.path();
        let name = "notes.txt\u{a0}";
        let source = root.join(name);
        let target = root.join("target\u{a0}");
        let sibling_target = root.join("target");
        fs::create_dir(&target).unwrap();
        fs::create_dir(&sibling_target).unwrap();
        fs::write(root.join("notes.txt"), b"unselected").unwrap();
        fs::write(&source, b"selected").unwrap();
        let paths = vec![source.to_str().unwrap().to_owned()];
        let destination = target.to_str().unwrap().to_owned();
        let existing = target.join(name);
        fs::write(&existing, b"conflict").unwrap();
        let preflight = plan_copy_entries(paths.clone(), destination.clone()).unwrap();
        assert_eq!(preflight.work.byte_count, 8);
        let [conflict] = preflight.conflicts.as_slice() else {
            panic!("expected one conflict")
        };
        assert_eq!(Path::new(&conflict.source_path), source);
        assert_eq!(Path::new(&conflict.destination_path), existing);
        let work = plan_copy_job(&paths, &destination, None, None)
            .unwrap()
            .work;
        assert_eq!(work.bytes_total, Some(8));
        fs::remove_file(&existing).unwrap();
        let report = copy_entries(paths, destination, None, None, None).unwrap();
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(fs::read(existing).unwrap(), b"selected");
        assert_eq!(fs::read_dir(sibling_target).unwrap().count(), 0);
        assert!(!target.join("notes.txt").exists());
    }

    #[test]
    fn classify_transfer_root_marks_simple_same_volume_move_as_fast() {
        let temp = TestDir::new();
        let source = temp.path().join("alpha.txt");
        let destination_dir = temp.path().join("dest");
        fs::create_dir_all(&destination_dir).expect("failed to create destination directory");
        fs::write(&source, b"hello").expect("failed to create source file");

        let mut on_control: Option<&mut TransferControlCallback> = None;
        let strategy = classify_transfer_root(
            source.to_string_lossy().as_ref(),
            &destination_dir,
            None,
            &mut on_control,
        )
        .expect("strategy should classify")
        .expect("strategy should return a root");

        assert!(strategy.should_move);
        assert!(strategy.use_fast_move);
        assert_eq!(strategy.destination, destination_dir.join("alpha.txt"));
    }

    #[test]
    fn classify_transfer_root_uses_fallback_when_destination_exists() {
        let temp = TestDir::new();
        let source = temp.path().join("alpha.txt");
        let destination_dir = temp.path().join("dest");
        let destination = destination_dir.join("alpha.txt");
        fs::create_dir_all(&destination_dir).expect("failed to create destination directory");
        fs::write(&source, b"hello").expect("failed to create source file");
        fs::write(&destination, b"existing").expect("failed to create conflicting destination");

        let mut on_control: Option<&mut TransferControlCallback> = None;
        let strategy = classify_transfer_root(
            source.to_string_lossy().as_ref(),
            &destination_dir,
            None,
            &mut on_control,
        )
        .expect("strategy should classify")
        .expect("strategy should return a root");

        assert!(strategy.should_move);
        assert!(!strategy.use_fast_move);
    }

    #[test]
    fn classify_transfer_root_rejects_destination_inside_source() {
        let temp = TestDir::new();
        let source = temp.path().join("source");
        let nested_destination = source.join("nested");
        fs::create_dir_all(&nested_destination).expect("failed to create nested destination");

        let mut on_control: Option<&mut TransferControlCallback> = None;
        let error = classify_transfer_root(
            source.to_string_lossy().as_ref(),
            &nested_destination,
            None,
            &mut on_control,
        )
        .expect_err("nested destination should be rejected");

        assert_eq!(error, "destination is inside source");
    }

    #[test]
    fn approved_replace_leaves_a_later_unapproved_collision_intact() {
        use super::super::execute::transfer_entries;
        use crate::domain::filesystem::TransferProgressUpdate;

        let temp = TestDir::new();
        let target = temp.path().join("target");
        fs::create_dir(&target).unwrap();
        let approved = temp.path().join("approved.txt");
        let unapproved = temp.path().join("late.txt");
        fs::write(&approved, b"replacement").unwrap();
        fs::write(&unapproved, b"second source").unwrap();
        fs::write(target.join("approved.txt"), b"original").unwrap();
        let late = target.join("late.txt");
        let mut after_first_root = move |update: TransferProgressUpdate| {
            if update.processed == 1 && !late.exists() {
                fs::write(&late, b"arrived during transfer").unwrap();
            }
        };

        let options = serde_json::from_value(serde_json::json!({
            "mode": "copy",
            "overwritePaths": [target.join("approved.txt")]
        }))
        .unwrap();
        let report = transfer_entries(
            vec![approved, unapproved]
                .into_iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
            target.to_string_lossy().into_owned(),
            Some(options),
            Some(&mut after_first_root),
            None,
        )
        .unwrap();

        assert_eq!(report.copied, 1);
        assert_eq!(report.failures.len(), 1);
        assert_eq!(
            fs::read(target.join("approved.txt")).unwrap(),
            b"replacement"
        );
        assert_eq!(
            fs::read(target.join("late.txt")).unwrap(),
            b"arrived during transfer"
        );
        assert_eq!(
            fs::read(temp.path().join("late.txt")).unwrap(),
            b"second source"
        );
    }

    #[test]
    fn replacing_a_file_with_itself_leaves_its_contents_and_reports_failure() {
        use super::super::execute::transfer_entries;

        let temp = TestDir::new();
        let source = temp.path().join("original.txt");
        fs::write(&source, b"original").unwrap();
        let report = transfer_entries(
            vec![source.to_string_lossy().into_owned()],
            temp.path().to_string_lossy().into_owned(),
            Some(TransferOptions {
                mode: Some(TransferMode::Move),
                overwrite_paths: Some([source.clone()].into_iter().collect()),
                ..Default::default()
            }),
            None,
            None,
        )
        .unwrap();

        assert_eq!(report.moved, 0);
        assert!(report.moved_entries.is_empty());
        assert_eq!(report.failures.len(), 1);
        assert_eq!(fs::read(source).unwrap(), b"original");
    }
}
