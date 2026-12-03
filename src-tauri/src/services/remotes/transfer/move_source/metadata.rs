// Verify published metadata before retiring a remote source.
use super::CopiedSource;
use crate::services::remotes::{
    browse::check_path,
    transfer::{Direction, Transfer},
    wire::{put_string, Error, Fields, Reply, Request, MAX_IN_FLIGHT},
};

impl CopiedSource {
    pub(in crate::services::remotes::transfer) async fn verify_destination_metadata(
        &self,
        job: &Transfer,
        source: &str,
        destination: &str,
        checkpoint: &mut dyn FnMut() -> Result<(), String>,
    ) -> Result<(), String> {
        let Direction::Remote {
            dest_profile,
            dest_session,
            ..
        } = &job.direction
        else {
            return Ok(());
        };
        let session = job.remotes.current(dest_profile, Some(*dest_session))?;
        let mut entries = self.entries.iter().peekable();
        while entries.peek().is_some() {
            checkpoint()?;
            let mut requests = Vec::with_capacity(MAX_IN_FLIGHT);
            let mut expected = Vec::with_capacity(MAX_IN_FLIGHT);
            for (path, entry) in entries.by_ref().take(MAX_IN_FLIGHT) {
                let suffix = path
                    .strip_prefix(source)
                    .filter(|s| s.is_empty() || s.starts_with('/'))
                    .ok_or("Invalid moved source path.")?;
                let target = format!("{destination}{suffix}");
                check_path(&target, false).map_err(|e| e.message().to_owned())?;
                let mut payload = Vec::new();
                put_string(&mut payload, target.as_bytes());
                requests.push((Request::Lstat, payload));
                expected.push((target, entry.stamp.mode, entry.stamp.modified));
            }
            let mut wire = session.wire.lock().await;
            session
                .complete(
                    async {
                        let replies = wire.window(&requests, Reply::Attrs).await?;
                        for (reply, (target, mode, modified)) in replies.iter().zip(expected) {
                            let attrs = Fields(reply).attrs()?;
                            if attrs.mode != Some(mode) {
                                return Err(Error::Request(format!(
                                    "Could not verify the published permissions at {target}."
                                )));
                            }
                            if attrs.modified != Some(modified) {
                                return Err(Error::Request(format!(
                                    "Could not verify the published modification time at {target}."
                                )));
                            }
                        }
                        Ok(())
                    },
                    60,
                )
                .await?;
        }
        Ok(())
    }
}
