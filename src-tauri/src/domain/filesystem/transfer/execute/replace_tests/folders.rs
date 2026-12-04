// Exercise real directory aliases and retained folder backups through paste and drop.
use super::*;
use crate::domain::filesystem::plan_copy_entries;

#[test]
fn same_volume_folder_overwrite_never_enumerates_the_source() {
    use crate::domain::filesystem::transfer::{
        job_plan::{plan_transfer_job, TransferProgressKind},
        manifest::DIRECTORY_WALKS,
    };
    let f = Fixture::new();
    fs::create_dir(&f.source).unwrap();
    fs::create_dir(&f.destination).unwrap();
    fs::write(f.destination.join("old"), b"original").unwrap();
    for n in 0..512 {
        fs::write(f.source.join(n.to_string()), b"file").unwrap();
    }
    let paths = vec![f.source.to_str().unwrap().to_owned()];
    let target = f.target.to_str().unwrap();
    let options = TransferOptions {
        mode: Some(TransferMode::Move),
        reviewed_overwrites: Some(
            [(
                f.source.clone(),
                ReviewedDestination {
                    destination_path: f.destination.clone(),
                    destination_version: OverwriteVersion::read(&f.destination).unwrap(),
                },
            )]
            .into(),
        ),
        ..Default::default()
    };
    DIRECTORY_WALKS.set(0);
    let plan = plan_transfer_job(&paths, target, Some(&options), None).unwrap();
    assert!(plan.progress_kind == TransferProgressKind::Roots);
    assert_eq!(plan.work.files_total, None);
    assert_eq!(DIRECTORY_WALKS.get(), 0);
    let report = transfer_entries(paths, target.into(), Some(options), None, None).unwrap();
    assert_eq!(DIRECTORY_WALKS.get(), 0);
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(report.moved, 1);
    assert_eq!(fs::read_dir(&f.destination).unwrap().count(), 512);
    assert_eq!(
        fs::read(report.folder_backups[0].join("old")).unwrap(),
        b"original"
    );
    assert!(!f.source.exists());
}
fn alias(link: &Path, directory: &Path) {
    #[cfg(windows)]
    {
        let result = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(link)
            .arg(directory)
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(directory, link).unwrap();
}

#[test]
fn alias_cannot_turn_a_copy_or_move_into_replacement_of_its_source_tree() {
    let f = Fixture::new();
    let source = f.destination.join("middle/item");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("selected"), b"selected").unwrap();
    fs::write(f.destination.join("sibling"), b"sibling").unwrap();
    let link = f.root.join("alias");
    alias(&link, &f.target);
    let approved = OverwriteVersion::read(&link.join("item")).unwrap();
    let paths = vec![source.to_string_lossy().into_owned()];
    let target = link.to_string_lossy().into_owned();
    assert!(plan_copy_entries(paths.clone(), target.clone()).is_err());
    let paste = copy_entries(
        paths.clone(),
        target.clone(),
        Some(CopyOptions {
            decisions: vec![overwrite(
                &source,
                &link.join("item"),
                Some(approved.clone()),
            )],
            work: None,
        }),
        None,
        None,
    )
    .unwrap();
    assert_eq!(paste.copied, 0);
    for mode in [TransferMode::Copy, TransferMode::Move] {
        let report = transfer_entries(
            paths.clone(),
            target.clone(),
            Some(TransferOptions {
                mode: Some(mode),
                reviewed_overwrites: Some(
                    [(
                        source.clone(),
                        ReviewedDestination {
                            destination_path: link.join("item"),
                            destination_version: approved.clone(),
                        },
                    )]
                    .into(),
                ),
                ..Default::default()
            }),
            None,
            None,
        )
        .unwrap();
        assert_eq!(report.copied + report.moved, 0);
        assert!(report.failures[0].contains("contains the source"));
    }
    assert_eq!(fs::read(source.join("selected")).unwrap(), b"selected");
    assert_eq!(fs::read(f.destination.join("sibling")).unwrap(), b"sibling");
}

#[test]
fn alias_into_a_deep_descendant_rejects_an_unoccupied_destination() {
    let f = Fixture::new();
    let child = f.source.join("deep").join("child");
    fs::create_dir_all(&child).unwrap();
    let link = f.root.join("alias");
    alias(&link, &child);
    let paths = vec![f.source.to_string_lossy().into_owned()];
    let target = link.to_string_lossy().into_owned();
    assert!(plan_copy_entries(paths.clone(), target.clone()).is_err());
    let report = transfer_entries(
        paths,
        target,
        Some(TransferOptions {
            mode: Some(TransferMode::Copy),
            ..Default::default()
        }),
        None,
        None,
    )
    .unwrap();
    assert!(report.failures[0].contains("inside source"));
    assert!(!child.join("item").exists());
}

#[test]
fn folder_replacement_keeps_nested_edits_and_existing_backups() {
    for mode in [TransferMode::Copy, TransferMode::Move] {
        let f = Fixture::new();
        fs::create_dir(&f.source).unwrap();
        fs::write(f.source.join("incoming"), b"new").unwrap();
        fs::create_dir_all(f.destination.join("nested")).unwrap();
        let notes = f.destination.join("nested/notes");
        fs::write(&notes, b"original").unwrap();
        let approved = OverwriteVersion::read(&f.destination).unwrap();
        fs::write(&notes, b"edited after approval").unwrap();
        fs::create_dir(f.target.join("item (backup)")).unwrap();
        fs::write(f.target.join("item (backup)/keep"), b"older backup").unwrap();
        let report = transfer_entries(
            vec![f.source.to_string_lossy().into_owned()],
            f.target.to_string_lossy().into_owned(),
            Some(TransferOptions {
                mode: Some(mode),
                reviewed_overwrites: Some(
                    [(
                        f.source.clone(),
                        ReviewedDestination {
                            destination_path: f.destination.clone(),
                            destination_version: approved,
                        },
                    )]
                    .into(),
                ),
                ..Default::default()
            }),
            None,
            None,
        )
        .unwrap();
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.copied + report.moved, 1);
        assert_eq!(report.folder_backups, [f.target.join("item (backup 2)")]);
        assert_eq!(
            fs::read(report.folder_backups[0].join("nested/notes")).unwrap(),
            b"edited after approval"
        );
        assert_eq!(
            fs::read(f.target.join("item (backup)/keep")).unwrap(),
            b"older backup"
        );
        assert_eq!(fs::read(f.destination.join("incoming")).unwrap(), b"new");
    }
}

#[test]
fn changing_the_target_alias_during_copy_leaves_both_locations_intact() {
    let f = Fixture::new();
    fs::write(&f.source, b"incoming").unwrap();
    fs::create_dir(&f.destination).unwrap();
    fs::write(f.destination.join("keep"), b"original").unwrap();
    let other = f.root.join("other");
    fs::create_dir_all(other.join("item")).unwrap();
    fs::write(other.join("item/keep"), b"unrelated").unwrap();
    let link = f.root.join("alias");
    alias(&link, &f.target);
    let destination = link.join("item");
    let version = OverwriteVersion::read(&destination).unwrap();
    let target = link.to_string_lossy().into_owned();
    let new_target = other.clone();
    let mut changed = false;
    let mut rebind = move |update: TransferProgressUpdate| {
        if update.current_path.is_some() && !changed {
            #[cfg(windows)]
            fs::remove_dir(&link).unwrap();
            #[cfg(unix)]
            fs::remove_file(&link).unwrap();
            alias(&link, &new_target);
            changed = true;
        }
    };
    let report = copy_entries(
        vec![f.source.to_string_lossy().into_owned()],
        target,
        Some(CopyOptions {
            decisions: vec![overwrite(&f.source, &destination, Some(version))],
            work: None,
        }),
        Some(&mut rebind),
        None,
    )
    .unwrap();
    assert_eq!(report.copied, 0);
    assert!(
        report.failures[0].contains("destination folder changed"),
        "{:?}",
        report.failures
    );
    assert_eq!(fs::read(f.destination.join("keep")).unwrap(), b"original");
    assert_eq!(fs::read(other.join("item/keep")).unwrap(), b"unrelated");
    f.assert_no_stage();
    assert_eq!(fs::read_dir(&other).unwrap().count(), 1);
}

#[test]
fn pasting_back_into_the_same_folder_through_an_alias_makes_a_duplicate() {
    let f = Fixture::new();
    fs::write(&f.source, b"original").unwrap();
    let link = f.root.join("alias");
    alias(&link, f.source.parent().unwrap());
    let report = copy_entries(
        vec![f.source.to_string_lossy().into_owned()],
        link.to_string_lossy().into_owned(),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(report.copied, 1);
    assert_eq!(fs::read(link.join("item (1)")).unwrap(), b"original");
    assert_eq!(fs::read(&f.source).unwrap(), b"original");
}

#[test]
fn a_folder_with_a_full_length_name_stays_recoverable_at_the_reported_path() {
    let f = Fixture::new();
    let name = "x".repeat(255);
    let source = f.root.join(&name);
    let destination = f.target.join(&name);
    fs::write(&source, b"replacement").unwrap();
    fs::create_dir(&destination).unwrap();
    fs::write(destination.join("notes"), b"keep").unwrap();
    let report = copy_entries(
        vec![source.to_string_lossy().into_owned()],
        f.target.to_string_lossy().into_owned(),
        Some(CopyOptions {
            decisions: vec![overwrite(
                &source,
                &destination,
                Some(OverwriteVersion::read(&destination).unwrap()),
            )],
            work: None,
        }),
        None,
        None,
    )
    .unwrap();
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(report.folder_backups.len(), 1);
    assert_eq!(
        fs::read(report.folder_backups[0].join("notes")).unwrap(),
        b"keep"
    );
    assert_eq!(fs::read(&destination).unwrap(), b"replacement");
}
