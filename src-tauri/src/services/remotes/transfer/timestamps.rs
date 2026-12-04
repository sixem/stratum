// Preserve modification times at the precision provided by SFTP v3.
use super::super::wire::{put_string, Error, Fields, Reply, Request, Result, Wire};

pub(super) async fn preserve(
    wire: &mut Wire,
    entry: &[u8],
    directory: bool,
    modified: u64,
) -> Result<()> {
    let seconds = u32::try_from(modified / 1000)
        .map_err(|_| Error::Request("The modification time is outside the SFTP range.".into()))?;
    let (stat, setstat) = if directory {
        (Request::Lstat, Request::Setstat)
    } else {
        (Request::Fstat, Request::Fsetstat)
    };
    let current = wire.path_request(stat, entry, Reply::Attrs).await?;
    let attrs = Fields(&current).attrs()?;
    let expected_kind = if directory { 0o040000 } else { 0o100000 };
    if attrs.kind() != expected_kind {
        return Err(Error::Request(
            "The staged destination changed type.".into(),
        ));
    }
    if attrs.modified == Some(u64::from(seconds) * 1000) {
        return Ok(());
    }
    // SFTP v3 sets access and modification times together. Retain the
    // destination's access time rather than inventing one.
    let accessed = attrs.accessed.ok_or_else(|| {
        Error::Request("The destination server did not report an access time.".into())
    })?;
    let mut payload = Vec::new();
    put_string(&mut payload, entry);
    payload.extend_from_slice(&8u32.to_be_bytes());
    payload.extend_from_slice(&accessed.to_be_bytes());
    payload.extend_from_slice(&seconds.to_be_bytes());
    wire.request(setstat, &payload, Reply::Status).await?;
    let current = wire.path_request(stat, entry, Reply::Attrs).await?;
    let attrs = Fields(&current).attrs()?;
    if attrs.kind() != expected_kind || attrs.modified != Some(u64::from(seconds) * 1000) {
        return Err(Error::Request(
            "The destination did not preserve the modification time.".into(),
        ));
    }
    Ok(())
}
