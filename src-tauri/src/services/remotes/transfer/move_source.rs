// Track exactly what was copied before removing a staged remote source.
use super::Remotes;
use crate::services::remotes::{
    browse,
    file::{download_to, ModifiedTime},
    wire::{Fields, Reply, Request},
    Session,
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};

mod permissions;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    kind: u32,
    mode: u32,
    size: Option<u64>,
    modified: u64,
}
type Snapshot = BTreeMap<String, Stamp>;

fn stamp(attrs: &crate::services::remotes::wire::Attrs) -> Result<Stamp, String> {
    let kind = attrs.kind();
    if !matches!(kind, 0o100000 | 0o040000) {
        return Err("The source contains a link or special file.".into());
    }
    if kind == 0o100000 && attrs.size.is_none() {
        return Err("The server did not provide a file size.".into());
    }
    Ok(Stamp {
        kind,
        mode: attrs
            .mode
            .ok_or("The server did not provide a file mode.")?,
        size: attrs.size,
        modified: attrs
            .modified
            .ok_or("The server did not provide a modification time.")?,
    })
}

async fn snapshot(
    remotes: &Remotes,
    profile: &str,
    session: u32,
    root: &str,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<Snapshot, String> {
    let mut found = Snapshot::new();
    let mut pending = vec![(root.to_owned(), 0usize)];
    while let Some((path, depth)) = pending.pop() {
        checkpoint()?;
        if depth > 64 || found.len() >= 100_000 {
            return Err("The source folder is too large or deeply nested.".into());
        }
        let attrs = remotes.stat(profile, session, &path).await?;
        let value = stamp(&attrs)?;
        if value.kind == 0o040000 {
            let listing = remotes.list(profile, &path, Some(session)).await?;
            if listing.path != path || listing.omitted_entries != 0 {
                return Err("A source folder changed or contains unsupported names.".into());
            }
            for entry in listing.entries {
                pending.push((entry.path, depth + 1));
            }
        }
        found.insert(path, value);
    }
    Ok(found)
}

struct SourceEntry {
    stamp: Stamp,
    digest: Option<[u8; 32]>,
}

pub(in crate::services::remotes) struct CopiedSource {
    entries: BTreeMap<String, SourceEntry>,
}

// Only move jobs request a digest. A file receives one only after the copy succeeds.
pub(super) struct FileDigest<'a> {
    digest: Sha256,
    entry: &'a mut SourceEntry,
}

impl FileDigest<'_> {
    pub(super) fn update(&mut self, bytes: &[u8]) {
        self.digest.update(bytes);
    }

    pub(super) fn finish(self) {
        self.entry.digest = Some(self.digest.finalize().into());
    }
}

impl CopiedSource {
    pub async fn capture(
        remotes: &Remotes,
        profile: &str,
        session: u32,
        root: &str,
        checkpoint: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<Self, String> {
        let entries = snapshot(remotes, profile, session, root, checkpoint)
            .await?
            .into_iter()
            .map(|(path, stamp)| {
                (
                    path,
                    SourceEntry {
                        stamp,
                        digest: None,
                    },
                )
            })
            .collect();
        Ok(Self { entries })
    }

    pub(super) fn file(&mut self, path: &str) -> Result<FileDigest<'_>, String> {
        let entry = self
            .entries
            .get_mut(path)
            .filter(|entry| entry.stamp.kind == 0o100000 && entry.digest.is_none())
            .ok_or("The source tree changed while it was being copied.")?;
        Ok(FileDigest {
            digest: Sha256::new(),
            entry,
        })
    }

    pub async fn remove(
        self,
        remotes: &Remotes,
        profile: &str,
        id: u32,
        root: &str,
        session: &Arc<Session>,
        checkpoint: &mut dyn FnMut() -> Result<(), String>,
        begin_removal: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let current = snapshot(remotes, profile, id, root, checkpoint).await?;
        if current.len() != self.entries.len()
            || self
                .entries
                .iter()
                .any(|(path, entry)| current.get(path) != Some(&entry.stamp))
        {
            return Err("The source changed while it was being copied.".into());
        }
        let mut paths: Vec<_> = self.entries.into_iter().collect();
        // Verify the entire tree before the first unlink. Files go first, followed by deepest directories.
        paths.sort_by(|(a, left), (b, right)| {
            (left.stamp.kind == 0o040000)
                .cmp(&(right.stamp.kind == 0o040000))
                .then_with(|| b.len().cmp(&a.len()))
        });
        for (path, entry) in paths
            .iter()
            .skip(1)
            .take_while(|(_, entry)| entry.stamp.kind == 0o100000)
        {
            verify_contents(remotes, profile, id, path, entry, checkpoint).await?;
        }
        let mut begin_removal = Some(begin_removal);
        for (index, (path, entry)) in paths.into_iter().enumerate() {
            // Verification can be paused or cancelled until deletion actually begins.
            let mut check = || if index == 0 { checkpoint() } else { Ok(()) };
            check()?;
            let expected = &entry.stamp;
            if expected.kind == 0o100000 {
                // SFTP v3 has no conditional unlink. Check the actual bytes again at this file's turn.
                verify_contents(remotes, profile, id, &path, &entry, &mut check).await?;
            }
            let parent = path
                .rsplit_once('/')
                .map(|(p, _)| if p.is_empty() { "/" } else { p })
                .ok_or("Invalid source path.")?;
            let mut wire = session.wire.lock().await;
            session
                .complete(
                    async {
                        if browse::canonical(&mut wire, parent).await? != parent {
                            return Err(crate::services::remotes::wire::Error::Request(
                                "A source folder changed.".into(),
                            ));
                        }
                        let packet = wire
                            .path_request(Request::Lstat, path.as_bytes(), Reply::Attrs)
                            .await?;
                        let current = Fields(&packet).attrs()?;
                        // Removing children changes directory times, so only files can
                        // be compared again after deletion starts. Rmdir refuses new children.
                        if current.mode != Some(expected.mode)
                            || (expected.kind == 0o100000
                                && stamp(&current).ok().as_ref() != Some(expected))
                        {
                            return Err(crate::services::remotes::wire::Error::Request(
                                "The source changed; remaining items were kept.".into(),
                            ));
                        }
                        // Commit the journal boundary after the last safety check and
                        // before sending the first REMOVE or RMDIR to the server.
                        if let Some(begin) = begin_removal.take() {
                            begin().map_err(crate::services::remotes::wire::Error::Request)?;
                        }
                        wire.path_request(
                            if expected.kind == 0o040000 {
                                Request::Rmdir
                            } else {
                                Request::Remove
                            },
                            path.as_bytes(),
                            Reply::Status,
                        )
                        .await?;
                        Ok(())
                    },
                    60,
                )
                .await?;
        }
        Ok(())
    }
}

async fn verify_contents(
    remotes: &Remotes,
    profile: &str,
    id: u32,
    path: &str,
    entry: &SourceEntry,
    checkpoint: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    let expected = entry
        .digest
        .ok_or("The source does not have a confirmed copy.")?;
    let mut digest = Sha256::new();
    download_to(
        remotes,
        profile,
        id,
        path,
        &mut tokio::io::sink(),
        ModifiedTime::Required,
        checkpoint,
        |_, _, bytes| digest.update(bytes),
    )
    .await?;
    if <[u8; 32]>::from(digest.finalize()) != expected {
        return Err(format!(
            "The contents of {path} changed while copying. The remaining source was kept."
        ));
    }
    Ok(())
}
