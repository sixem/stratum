// A flushed intent maps both sides of an overwrite before the destination name is vacated.
use crate::domain::filesystem::{staging::rename_new, EntryIdentity};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, TryLockError},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use uuid::Uuid;

mod restore;

#[derive(Clone)]
pub(crate) struct OverwriteJournal {
    directory: PathBuf,
    review: Arc<Mutex<()>>,
}

#[derive(Serialize, Deserialize)]
struct Intent {
    destination: PathBuf,
    // A conversion can retire an original at a different path or on another volume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    conversion_output: Option<PathBuf>,
    stage: PathBuf,
    incoming: PathBuf,
    parent_id: EntryIdentity,
    stage_id: EntryIdentity,
    original_id: EntryIdentity,
    incoming_id: EntryIdentity,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverwriteNotice {
    pub(super) id: String,
    pub(super) destination: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    conversion_output: Option<PathBuf>,
    pub(super) previous: Option<PathBuf>,
    pub(super) incoming: Option<PathBuf>,
    message: String,
}

pub(crate) struct PendingOverwrite {
    path: PathBuf,
    _lock: File,
}

impl PendingOverwrite {
    // Dropping the lock alone leaves the intent for the next startup.
    pub(crate) fn finish(self) -> io::Result<()> {
        fs::remove_file(&self.path)
    }
}

impl OverwriteJournal {
    pub(crate) fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            review: Default::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn for_test() -> Self {
        Self::new(
            std::env::temp_dir().join(format!("stratum-overwrite-journal-{}", std::process::id())),
        )
    }

    pub(super) fn begin(
        &self,
        destination: &Path,
        stage: &Path,
        incoming: &Path,
        original_id: EntryIdentity,
    ) -> io::Result<PendingOverwrite> {
        self.record(destination, stage, incoming, original_id, None)
    }

    pub(crate) fn begin_conversion(
        &self,
        original: &Path,
        stage: &Path,
        incoming: &Path,
        original_id: EntryIdentity,
        output: &Path,
    ) -> io::Result<PendingOverwrite> {
        self.record(original, stage, incoming, original_id, Some(output.into()))
    }

    fn record(
        &self,
        destination: &Path,
        stage: &Path,
        incoming: &Path,
        original_id: EntryIdentity,
        conversion_output: Option<PathBuf>,
    ) -> io::Result<PendingOverwrite> {
        let intent = Intent {
            destination: destination.into(),
            conversion_output,
            stage: stage.into(),
            incoming: std::path::absolute(incoming)?,
            parent_id: EntryIdentity::read(stage.parent().ok_or(io::ErrorKind::InvalidInput)?)?,
            stage_id: EntryIdentity::read(stage)?,
            original_id,
            incoming_id: EntryIdentity::read(incoming)?,
        };
        let bytes = serde_json::to_vec(&intent)?;
        fs::create_dir_all(&self.directory)?;
        let path = self.directory.join(format!("{}.json", Uuid::new_v4()));
        let temporary = path.with_extension("tmp");
        let mut file = File::create_new(&temporary)?;
        let publish = (|| -> io::Result<()> {
            file.try_lock()?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            rename_new(&temporary, &path)
        })();
        if let Err(error) = publish {
            drop(file);
            let _ = fs::remove_file(temporary);
            return Err(error);
        }
        Ok(PendingOverwrite { path, _lock: file })
    }

    // Work and startup share this pass. A live writer keeps its intent locked.
    pub(crate) fn recover(&self) -> io::Result<Vec<OverwriteNotice>> {
        let _review = self.lock_review()?;
        let entries = match fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(err) => return Err(err),
        };
        let mut notices = Vec::new();
        for entry in entries {
            let path = entry?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|name| name.to_str())
                .and_then(|id| Uuid::parse_str(id).ok())
            else {
                continue;
            };
            let id = id.to_string();
            match self.review_record(&id, &path) {
                Ok(Some(notice)) => notices.push(notice),
                Ok(None) => {}
                Err(error) => notices.push(OverwriteNotice {
                    id,
                    destination: path,
                    conversion_output: None,
                    previous: None,
                    incoming: None,
                    message: format!("Could not read the recovery record: {error}"),
                }),
            }
        }
        Ok(notices)
    }

    fn review_record(&self, id: &str, path: &Path) -> io::Result<Option<OverwriteNotice>> {
        let Some(file) = lock_record(path)? else {
            return Ok(None);
        };
        let intent: Intent = serde_json::from_reader(&file)?;
        let mut notice = OverwriteNotice {
            id: id.into(),
            destination: intent.destination.clone(),
            conversion_output: intent.conversion_output.clone(),
            previous: Some(intent.stage.join(intent.backup_name())),
            incoming: Some(intent.incoming.clone()),
            message: String::new(),
        };
        match intent.restore(&mut notice) {
            Ok(true) => {
                PendingOverwrite {
                    path: path.into(),
                    _lock: file,
                }
                .finish()?;
                Ok(None)
            }
            Ok(false) => Ok(Some(notice)),
            Err(error) => {
                notice.message = format!("Could not verify the overwrite locations: {error}");
                Ok(Some(notice))
            }
        }
    }

    pub(crate) fn acknowledge(&self, id: Uuid) -> io::Result<()> {
        let _review = self.lock_review()?;
        let path = self.directory.join(format!("{id}.json"));
        match lock_record(&path)? {
            Some(_file) => fs::remove_file(path),
            None if !path.try_exists()? => Ok(()),
            None => Err(io::Error::other("The overwrite is still running.")),
        }
    }

    fn lock_review(&self) -> io::Result<std::sync::MutexGuard<'_, ()>> {
        self.review
            .lock()
            .map_err(|_| io::Error::other("Overwrite recovery is unavailable"))
    }
}

fn lock_record(path: &Path) -> io::Result<Option<File>> {
    let file = match File::options().read(true).write(true).open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(err)) => Err(err),
    }
}
