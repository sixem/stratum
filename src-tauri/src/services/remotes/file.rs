// Bounded, positional reads on the shared SFTP connection.
mod download;
pub(super) use download::{download_to, ModifiedTime};

use super::wire::{
    put_string, Attrs, Call, Error, Fields, Pipe, Reply, Request, Result, Wire, PIPELINE,
};
use std::collections::VecDeque;

pub(crate) const MAX_READ: usize = 1024 * 1024;
pub(super) const CHUNK: usize = 64 * 1024;
pub(super) const WINDOW_BYTES: usize = super::wire::MAX_IN_FLIGHT * CHUNK;

pub(crate) struct FileRange {
    pub size: u64,
    pub modified: Option<u64>,
    pub bytes: Vec<u8>,
}

pub(super) async fn read_range(
    wire: &mut Wire,
    path: &str,
    offset: u64,
    length: usize,
) -> Result<FileRange> {
    if length > MAX_READ || offset.checked_add(length as u64).is_none() {
        return Err(Error::Request(
            "Remote read exceeds the allowed range.".into(),
        ));
    }
    let handle = open_regular(wire, path).await?;
    let result = async {
        let (size, modified) = metadata(wire, &handle).await?;
        let target = size.saturating_sub(offset).min(length as u64) as usize;
        let mut bytes = Vec::with_capacity(target);
        while bytes.len() < target {
            let count = (target - bytes.len()).min(WINDOW_BYTES);
            bytes.extend(read_window(wire, &handle, offset + bytes.len() as u64, count).await?);
        }
        Ok(FileRange {
            size,
            modified,
            bytes,
        })
    }
    .await;
    if !matches!(result, Err(Error::Transport(_))) {
        wire.close(&handle).await?;
    }
    result
}

pub(super) async fn open_regular(wire: &mut Wire, path: &str) -> Result<Vec<u8>> {
    open_regular_controlled(wire, path, &mut || Ok(())).await
}

pub(super) async fn open_regular_controlled(
    wire: &mut Wire,
    path: &str,
    checkpoint: &mut (dyn FnMut() -> Result<()> + Send),
) -> Result<Vec<u8>> {
    checkpoint()?;
    let packet = wire
        .path_request(Request::Lstat, path.as_bytes(), Reply::Attrs)
        .await?;
    if Fields(&packet).attrs()?.kind() != 0o100000 {
        return Err(Error::Request(
            "The remote path is not a regular file.".into(),
        ));
    }
    checkpoint()?;
    let mut payload = Vec::new();
    put_string(&mut payload, path.as_bytes());
    payload.extend_from_slice(&1u32.to_be_bytes());
    payload.extend_from_slice(&0u32.to_be_bytes());
    let packet = wire.request(Request::Open, &payload, Reply::Handle).await?;
    Ok(Fields(&packet).string()?.to_vec())
}

pub(super) async fn metadata(wire: &mut Wire, handle: &[u8]) -> Result<(u64, Option<u64>)> {
    let packet = wire
        .path_request(Request::Fstat, handle, Reply::Attrs)
        .await?;
    let attrs: Attrs = Fields(&packet).attrs()?;
    if attrs.kind() != 0o100000 {
        return Err(Error::Request(
            "The remote path is not a regular file.".into(),
        ));
    }
    let size = attrs
        .size
        .ok_or_else(|| Error::Request("The server did not provide the file size.".into()))?;
    Ok((size, attrs.modified))
}

// Check the path and open handle in one round trip before a copy window.
pub(super) async fn source_metadata(
    pipe: &Pipe,
    path: &str,
    handle: &[u8],
) -> Result<(Attrs, Attrs)> {
    let mut path_payload = Vec::new();
    put_string(&mut path_payload, path.as_bytes());
    let mut handle_payload = Vec::new();
    put_string(&mut handle_payload, handle);
    let named = pipe
        .start(Request::Lstat, &path_payload, Reply::Attrs)
        .await?;
    let opened = pipe
        .start(Request::Fstat, &handle_payload, Reply::Attrs)
        .await?;
    let named = named.finish().await;
    let opened = opened.finish().await;
    if let Err(error @ Error::Transport(_)) = opened {
        return Err(error);
    }
    let (named, opened) = (named?, opened?);
    Ok((Fields(&named).attrs()?, Fields(&opened).attrs()?))
}

fn read_changed(error: Error) -> Error {
    match error {
        Error::Eof => Error::Request("The remote file changed during reading.".into()),
        other => other,
    }
}

// Sequential reads of one open handle with up to PIPELINE requests in flight.
// Callers take bytes in order while later requests are still on the wire.
pub(super) struct ReadStream<'a> {
    pipe: &'a Pipe,
    handle: &'a [u8],
    next: u64,
    end: u64,
    queue: VecDeque<(u64, usize, Call)>,
}

impl<'a> ReadStream<'a> {
    pub fn new(pipe: &'a Pipe, handle: &'a [u8], offset: u64, length: u64) -> Self {
        Self {
            pipe,
            handle,
            next: offset,
            end: offset.saturating_add(length),
            queue: VecDeque::with_capacity(PIPELINE),
        }
    }

    async fn issue(&self, offset: u64, length: usize) -> Result<Call> {
        let mut payload = Vec::with_capacity(self.handle.len() + 16);
        put_string(&mut payload, self.handle);
        payload.extend_from_slice(&offset.to_be_bytes());
        payload.extend_from_slice(&(length as u32).to_be_bytes());
        self.pipe.start(Request::Read, &payload, Reply::Data).await
    }

    async fn chunk(&mut self) -> Result<Vec<u8>> {
        while self.queue.len() < PIPELINE && self.next < self.end {
            let length = (self.end - self.next).min(CHUNK as u64) as usize;
            let call = self.issue(self.next, length).await?;
            self.queue.push_back((self.next, length, call));
            self.next += length as u64;
        }
        let (start, length, call) = self
            .queue
            .pop_front()
            .ok_or_else(|| Error::Request("Remote read exceeds the allowed range.".into()))?;
        let reply = call.finish().await.map_err(read_changed)?;
        let data = Fields(&reply).string()?;
        if data.is_empty() || data.len() > length {
            return Err(Error::Transport("Invalid SFTP file data.".into()));
        }
        // A server may return a short DATA packet. Reissue only the missing tail,
        // ahead of the requests that are already in flight.
        if data.len() < length {
            let rest = start + data.len() as u64;
            let call = self.issue(rest, length - data.len()).await?;
            self.queue.push_front((rest, length - data.len(), call));
        }
        Ok(data.to_vec())
    }

    // Exactly `length` bytes. Blocks are CHUNK multiples, so chunks never straddle them.
    pub async fn read(&mut self, length: usize) -> Result<Vec<u8>> {
        let mut bytes = Vec::with_capacity(length);
        while bytes.len() < length {
            bytes.extend(self.chunk().await?);
        }
        if bytes.len() != length {
            return Err(Error::Transport("Invalid SFTP file data.".into()));
        }
        Ok(bytes)
    }
}

pub(super) async fn read_window(
    wire: &mut Wire,
    handle: &[u8],
    offset: u64,
    length: usize,
) -> Result<Vec<u8>> {
    let mut bytes = vec![0; length];
    let mut ranges: Vec<_> = (0..length)
        .step_by(CHUNK)
        .map(|start| start..length.min(start + CHUNK))
        .collect();
    // A server may return a short DATA packet. Reissue only the missing tails.
    while !ranges.is_empty() {
        let requests = ranges
            .iter()
            .map(|range| {
                let mut payload = Vec::new();
                put_string(&mut payload, handle);
                payload.extend_from_slice(&(offset + range.start as u64).to_be_bytes());
                payload.extend_from_slice(&(range.len() as u32).to_be_bytes());
                (Request::Read, payload)
            })
            .collect::<Vec<_>>();
        let replies = wire
            .window(&requests, Reply::Data)
            .await
            .map_err(|e| match e {
                Error::Eof => Error::Request("The remote file changed during reading.".into()),
                other => other,
            })?;
        for (range, reply) in ranges.iter_mut().zip(replies) {
            let data = Fields(&reply).string()?;
            if data.is_empty() || data.len() > range.len() {
                return Err(Error::Transport("Invalid SFTP file data.".into()));
            }
            let end = range.start + data.len();
            bytes[range.start..end].copy_from_slice(data);
            range.start = end;
        }
        ranges.retain(|range| !range.is_empty());
    }
    Ok(bytes)
}
