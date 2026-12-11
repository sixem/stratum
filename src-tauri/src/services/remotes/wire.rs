// SFTP v3 framing over an authenticated OpenSSH subsystem. Requests share the
// stream and replies are matched by id. Remote strings and counts are bounded
// before allocating.
use crate::sync::MutexExt;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{mpsc, oneshot};

pub(super) const MAX_PACKET: usize = 512 * 1024;
pub(super) const MAX_IN_FLIGHT: usize = 4;
// Reads or writes a bulk transfer keeps outstanding: 32 x 64 KB matches
// OpenSSH's default 2 MB channel window.
pub(super) const PIPELINE: usize = 32;
// SSH File Transfer Protocol v3 (draft-ietf-secsh-filexfer-02).
// Requests are limited to the operations used by browsing and file transfers.
#[repr(u8)]
#[derive(Copy, Clone)]
pub(super) enum Request {
    Init = 1,
    Open = 3,
    Close = 4,
    Read = 5,
    Write = 6,
    Lstat = 7,
    Fstat = 8,
    Setstat = 9,
    Fsetstat = 10,
    OpenDir = 11,
    ReadDir = 12,
    Remove = 13,
    Mkdir = 14,
    Rmdir = 15,
    Realpath = 16,
    Stat = 17,
    Rename = 18,
    Readlink = 19,
}
#[repr(u8)]
#[derive(Copy, Clone, PartialEq)]
pub(super) enum Reply {
    Version = 2,
    Status = 101,
    Handle = 102,
    Data = 103,
    Name = 104,
    Attrs = 105,
}
pub(super) type Result<T> = std::result::Result<T, Error>;
pub(super) enum Error {
    Transport(String), // The next frame cannot be trusted; discard the session.
    Request(String),   // The server rejected this operation; the session is usable.
    NotFound,
    Eof,
}
impl Error {
    pub(super) fn message(&self) -> &str {
        match self {
            Self::Transport(s) | Self::Request(s) => s,
            Self::NotFound => "The remote path does not exist.",
            Self::Eof => "The server reached the end of the file.",
        }
    }
}
fn invalid() -> Error {
    Error::Transport("Invalid SFTP response.".into())
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Transport("The SSH connection closed.".into())
    }
}

pub(super) fn put_string(bytes: &mut Vec<u8>, value: &[u8]) {
    bytes.extend_from_slice(&(value.len() as u32).to_be_bytes());
    bytes.extend_from_slice(value);
}

pub(super) struct Fields<'a>(pub &'a [u8]);
impl<'a> Fields<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let (value, rest) = self.0.split_at_checked(count).ok_or_else(invalid)?;
        self.0 = rest;
        Ok(value)
    }
    pub fn number(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    pub fn string(&mut self) -> Result<&'a [u8]> {
        let size = self.number()? as usize;
        self.take(size)
    }
    pub fn attrs(&mut self) -> Result<Attrs> {
        let flags = self.number()?;
        if flags & !0x8000000f != 0 {
            return Err(invalid());
        }
        let size = if flags & 1 != 0 {
            Some(u64::from_be_bytes(self.take(8)?.try_into().unwrap()))
        } else {
            None
        };
        if flags & 2 != 0 {
            self.take(8)?;
        }
        let mode = if flags & 4 != 0 {
            Some(self.number()?)
        } else {
            None
        };
        let (accessed, modified) = if flags & 8 != 0 {
            (Some(self.number()?), Some(u64::from(self.number()?) * 1000))
        } else {
            (None, None)
        };
        if flags & 0x80000000 != 0 {
            let count = self.number()?;
            for _ in 0..count {
                self.string()?;
                self.string()?;
            }
        }
        Ok(Attrs {
            mode,
            size,
            accessed,
            modified,
        })
    }
}
pub(super) struct Attrs {
    pub mode: Option<u32>,
    pub size: Option<u64>,
    pub accessed: Option<u32>,
    pub modified: Option<u64>,
}
impl Attrs {
    pub fn kind(&self) -> u32 {
        self.mode.unwrap_or_default() & 0o170000
    }
}

// Replies are matched to requests by id on a reader task, so callers never hold
// the stream across a round trip. A writer task sends whole packets, so a cancelled
// caller can no longer leave half a frame on the stream.
type Waiter = oneshot::Sender<Result<Vec<u8>>>;

#[derive(Default)]
struct Pending {
    waiters: HashMap<u32, Waiter>,
    version: Option<Waiter>,
    failure: Option<String>,
}

struct Shared {
    packets: mpsc::Sender<Vec<u8>>,
    seq: AtomicU32,
    pending: Mutex<Pending>,
    #[cfg(test)]
    request_counts: Mutex<[usize; 256]>,
}

impl Shared {
    fn fail(&self, message: &str) {
        let mut pending = self.pending.lock_or_recover();
        pending.failure.get_or_insert_with(|| message.to_owned());
        let mut waiters: Vec<_> = pending.waiters.drain().map(|(_, waiter)| waiter).collect();
        waiters.extend(pending.version.take());
        drop(pending);
        for waiter in waiters {
            let _ = waiter.send(Err(Error::Transport(message.to_owned())));
        }
    }
    fn closed() -> Error {
        Error::Transport("The SSH connection closed.".into())
    }
    async fn send(&self, kind: u8, number: u32, payload: &[u8]) -> Result<()> {
        #[cfg(test)]
        {
            self.request_counts.lock_or_recover()[kind as usize] += 1;
        }
        let mut packet = Vec::with_capacity(9 + payload.len());
        packet.extend_from_slice(&((5 + payload.len()) as u32).to_be_bytes());
        packet.push(kind);
        packet.extend_from_slice(&number.to_be_bytes());
        packet.extend_from_slice(payload);
        self.packets.send(packet).await.map_err(|_| Self::closed())
    }
}

async fn receive(output: &mut BufReader<ChildStdout>) -> Result<Vec<u8>> {
    let size = output.read_u32().await? as usize;
    if !(5..=MAX_PACKET).contains(&size) {
        return Err(invalid());
    }
    let mut reply = vec![0; size];
    output.read_exact(&mut reply).await?;
    Ok(reply)
}

async fn write_packets(
    shared: Weak<Shared>,
    mut input: ChildStdin,
    mut packets: mpsc::Receiver<Vec<u8>>,
) {
    while let Some(packet) = packets.recv().await {
        if input.write_all(&packet).await.is_err() {
            if let Some(shared) = shared.upgrade() {
                shared.fail(Shared::closed().message());
            }
            return;
        }
    }
}

async fn read_replies(shared: Weak<Shared>, mut output: BufReader<ChildStdout>) {
    loop {
        let reply = receive(&mut output).await;
        let Some(shared) = shared.upgrade() else {
            return;
        };
        let reply = match reply {
            Ok(reply) => reply,
            Err(error) => return shared.fail(error.message()),
        };
        let waiter = {
            let mut pending = shared.pending.lock_or_recover();
            if reply[0] == Reply::Version as u8 {
                pending.version.take()
            } else {
                let number = u32::from_be_bytes(reply[1..5].try_into().unwrap());
                pending.waiters.remove(&number)
            }
        };
        match waiter {
            // The caller may have been cancelled; its reply is simply discarded.
            Some(waiter) => drop(waiter.send(Ok(reply))),
            None => return shared.fail(invalid().message()),
        }
    }
}

// A reply that has been requested but not yet awaited.
pub(super) struct Call {
    reply: oneshot::Receiver<Result<Vec<u8>>>,
    expected: Reply,
}

impl Call {
    pub async fn finish(self) -> Result<Vec<u8>> {
        let reply = self.reply.await.map_err(|_| Shared::closed())??;
        decode(reply, self.expected)
    }
}

// A lock-free handle for pipelined requests on the same SFTP stream.
#[derive(Clone)]
pub(super) struct Pipe(Arc<Shared>);

impl Pipe {
    pub async fn start(&self, kind: Request, payload: &[u8], expected: Reply) -> Result<Call> {
        let (sender, reply) = oneshot::channel();
        let number = self.0.seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        {
            let mut pending = self.0.pending.lock_or_recover();
            if let Some(failure) = &pending.failure {
                return Err(Error::Transport(failure.clone()));
            }
            if pending.waiters.insert(number, sender).is_some() {
                return Err(Error::Transport(
                    "Too many SFTP requests are pending.".into(),
                ));
            }
        }
        // Remove the waiter if the packet never reaches the writer.
        struct Unsent<'a>(&'a Shared, u32, bool);
        impl Drop for Unsent<'_> {
            fn drop(&mut self) {
                if !self.2 {
                    self.0.pending.lock_or_recover().waiters.remove(&self.1);
                }
            }
        }
        let mut unsent = Unsent(&self.0, number, false);
        self.0.send(kind as u8, number, payload).await?;
        unsent.2 = true;
        Ok(Call { reply, expected })
    }
    pub async fn request(&self, kind: Request, payload: &[u8], expected: Reply) -> Result<Vec<u8>> {
        self.start(kind, payload, expected).await?.finish().await
    }
    #[cfg(test)]
    pub fn request_counts(&self) -> [usize; 256] {
        *self.0.request_counts.lock_or_recover()
    }
}

pub(super) struct Wire {
    pipe: Pipe,
    initialized: bool,
}
impl Wire {
    pub fn new(input: ChildStdin, output: ChildStdout) -> Self {
        let (packets, queue) = mpsc::channel(64);
        let shared = Arc::new(Shared {
            packets,
            seq: AtomicU32::new(0),
            pending: Mutex::default(),
            #[cfg(test)]
            request_counts: Mutex::new([0; 256]),
        });
        tauri::async_runtime::spawn(write_packets(Arc::downgrade(&shared), input, queue));
        tauri::async_runtime::spawn(read_replies(
            Arc::downgrade(&shared),
            BufReader::new(output),
        ));
        Self {
            pipe: Pipe(shared),
            initialized: false,
        }
    }
    pub fn pipe(&self) -> &Pipe {
        &self.pipe
    }
    #[cfg(test)]
    pub fn request_counts(&self) -> [usize; 256] {
        self.pipe.request_counts()
    }
    pub async fn init(&mut self) -> Result<()> {
        if !self.initialized {
            let (sender, version) = oneshot::channel();
            {
                let mut pending = self.pipe.0.pending.lock_or_recover();
                if let Some(failure) = &pending.failure {
                    return Err(Error::Transport(failure.clone()));
                }
                pending.version = Some(sender);
            }
            self.pipe.0.send(Request::Init as u8, 3, &[]).await?;
            let response = version.await.map_err(|_| Shared::closed())??;
            if response[..5] != [Reply::Version as u8, 0, 0, 0, 3] {
                return Err(Error::Transport(
                    "This server did not negotiate SFTP v3.".into(),
                ));
            }
            self.initialized = true;
        }
        Ok(())
    }
    pub async fn request(
        &mut self,
        kind: Request,
        payload: &[u8],
        expected: Reply,
    ) -> Result<Vec<u8>> {
        self.pipe.request(kind, payload, expected).await
    }

    // Send a small batch together and return every reply in request order.
    pub async fn window(
        &mut self,
        requests: &[(Request, Vec<u8>)],
        expected: Reply,
    ) -> Result<Vec<Vec<u8>>> {
        if requests.len() > MAX_IN_FLIGHT {
            return Err(Error::Request("SFTP window is too large.".into()));
        }
        let mut calls = Vec::with_capacity(requests.len());
        for (kind, payload) in requests {
            calls.push(self.pipe.start(*kind, payload, expected).await?);
        }
        let mut replies = Vec::with_capacity(calls.len());
        for call in calls {
            let result = call.finish().await;
            if let Err(error @ Error::Transport(_)) = result {
                return Err(error);
            }
            replies.push(result);
        }
        replies.into_iter().collect()
    }

    pub async fn path_request(
        &mut self,
        kind: Request,
        path: &[u8],
        expected: Reply,
    ) -> Result<Vec<u8>> {
        let mut payload = Vec::new();
        put_string(&mut payload, path);
        self.request(kind, &payload, expected).await
    }
    pub async fn close(&mut self, handle: &[u8]) -> Result<()> {
        self.path_request(Request::Close, handle, Reply::Status)
            .await?;
        Ok(())
    }
}

fn decode(mut reply: Vec<u8>, expected: Reply) -> Result<Vec<u8>> {
    let ty = reply[0];
    if ty == Reply::Status as u8 {
        let mut fields = Fields(&reply[5..]);
        return match fields.number()? {
            0 if expected == Reply::Status => Ok(vec![]),
            1 => Err(Error::Eof),
            2 => Err(Error::NotFound),
            3 => Err(Error::Request(
                "Permission denied by the remote server.".into(),
            )),
            6 | 7 => Err(Error::Transport("The remote connection was lost.".into())),
            _ => Err(Error::Request(
                "The SFTP server could not complete this request.".into(),
            )),
        };
    }
    if ty != expected as u8 {
        return Err(invalid());
    }
    reply.drain(..5);
    Ok(reply)
}
