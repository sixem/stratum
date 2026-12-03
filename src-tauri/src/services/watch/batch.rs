// Coalesces native folder notifications into one bounded update per window.
//
// A large copy produces a create event and several write events for every
// file. Forwarding each one would flood the webview with IPC messages and
// take the indexed-search lock thousands of times per second, so the watch
// callback only hands events to a per-watch thread that merges them.
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

/// How long a batch stays open after its first event.
pub(super) const WATCH_BATCH_WINDOW: Duration = Duration::from_millis(100);
/// Past this many distinct entries the UI re-lists the folder instead of
/// checking each path.
pub(super) const WATCH_BATCH_PATH_LIMIT: usize = 1024;

/// One native notification, already classified by the watch callback.
pub(super) enum WatchSignal {
    /// Entries were created, removed or otherwise changed in the folder.
    Changed {
        paths: Vec<String>,
        /// True when the event only reports file content or size changes.
        written: bool,
        /// Direct children the indexed search should refresh.
        indexed: Vec<String>,
    },
    /// An event that must reach the UI in order, such as a rename or a rescan.
    /// Pending changes are delivered first, unless `discard_pending` says the
    /// immediate event already covers them. The sender has already checked that
    /// the watch was active, because a stopped watch still reports its failure.
    Immediate {
        flush: Box<dyn FnOnce() + Send>,
        discard_pending: bool,
    },
}

/// The merged contents of one window.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct WatchBatch {
    /// Entries whose existence or kind may have changed.
    pub structural: BTreeSet<String>,
    /// Entries that were only written to during the window.
    pub written: BTreeSet<String>,
    /// Too many entries changed to list them individually.
    pub overflow: bool,
    /// Indexed search paths are never capped: one locked call per window is cheap.
    pub indexed_structural: BTreeSet<String>,
    pub indexed_written: BTreeSet<String>,
}

impl WatchBatch {
    pub fn is_empty(&self) -> bool {
        !self.overflow
            && self.structural.is_empty()
            && self.written.is_empty()
            && self.indexed_structural.is_empty()
            && self.indexed_written.is_empty()
    }

    pub fn has_ui_changes(&self) -> bool {
        self.overflow || !self.structural.is_empty() || !self.written.is_empty()
    }

    pub fn add(&mut self, paths: Vec<String>, written: bool, indexed: Vec<String>) {
        // A change that names no entry can only be handled by listing again.
        if paths.is_empty() && !written {
            self.overflow = true;
        }
        if !self.overflow {
            for path in paths {
                if written {
                    if !self.structural.contains(&path) {
                        self.written.insert(path);
                    }
                } else {
                    // A structural change supersedes earlier writes to the same entry.
                    self.written.remove(&path);
                    self.structural.insert(path);
                }
            }
            if self.structural.len() + self.written.len() > WATCH_BATCH_PATH_LIMIT {
                self.overflow = true;
                self.structural.clear();
                self.written.clear();
            }
        }
        for path in indexed {
            if written {
                if !self.indexed_structural.contains(&path) {
                    self.indexed_written.insert(path);
                }
            } else {
                self.indexed_written.remove(&path);
                self.indexed_structural.insert(path);
            }
        }
    }
}

/// Starts the merge thread for one watch. The thread ends when every sender is
/// dropped, which happens when the watcher (and its callback) is dropped.
pub(super) fn spawn_watch_batcher(
    active: Arc<AtomicBool>,
    deliver: impl Fn(WatchBatch) + Send + 'static,
) -> Result<Sender<WatchSignal>, String> {
    let (sender, receiver) = mpsc::channel();
    thread::Builder::new()
        .name("stratum-dir-watch".into())
        .spawn(move || run_watch_batcher(&receiver, &active, WATCH_BATCH_WINDOW, &deliver))
        .map_err(|error| format!("Could not start the folder watch thread: {error}"))?;
    Ok(sender)
}

fn run_watch_batcher(
    receiver: &Receiver<WatchSignal>,
    active: &AtomicBool,
    window: Duration,
    deliver: &dyn Fn(WatchBatch),
) {
    let mut batch = WatchBatch::default();
    let mut deadline: Option<Instant> = None;
    loop {
        let signal = match deadline {
            // Idle: block until the next event without waking periodically.
            None => match receiver.recv() {
                Ok(signal) => signal,
                Err(_) => return,
            },
            Some(due) => match receiver.recv_timeout(due.saturating_duration_since(Instant::now()))
            {
                Ok(signal) => signal,
                Err(RecvTimeoutError::Timeout) => {
                    deadline = None;
                    deliver_batch(&mut batch, active, deliver);
                    continue;
                }
                Err(RecvTimeoutError::Disconnected) => {
                    deliver_batch(&mut batch, active, deliver);
                    return;
                }
            },
        };
        match signal {
            WatchSignal::Changed {
                paths,
                written,
                indexed,
            } => {
                batch.add(paths, written, indexed);
                deadline.get_or_insert_with(|| Instant::now() + window);
            }
            WatchSignal::Immediate {
                flush,
                discard_pending,
            } => {
                if discard_pending {
                    batch = WatchBatch::default();
                } else {
                    deliver_batch(&mut batch, active, deliver);
                }
                deadline = None;
                flush();
            }
        }
    }
}

fn deliver_batch(batch: &mut WatchBatch, active: &AtomicBool, deliver: &dyn Fn(WatchBatch)) {
    let batch = std::mem::take(batch);
    if !batch.is_empty() && active.load(Ordering::Acquire) {
        deliver(batch);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn changed(paths: &[&str], written: bool) -> WatchSignal {
        WatchSignal::Changed {
            paths: paths.iter().map(|path| path.to_string()).collect(),
            written,
            indexed: paths.iter().map(|path| path.to_string()).collect(),
        }
    }

    fn set(paths: &[&str]) -> BTreeSet<String> {
        paths.iter().map(|path| path.to_string()).collect()
    }

    #[test]
    fn writes_merge_into_one_batch_and_yield_to_structural_changes() {
        let mut batch = WatchBatch::default();
        for _ in 0..50 {
            batch.add(vec!["a".into(), "b".into()], true, vec!["a".into()]);
        }
        batch.add(vec!["b".into(), "c".into()], false, vec!["a".into()]);
        batch.add(vec!["c".into()], true, vec![]);
        assert_eq!(batch.structural, set(&["b", "c"]));
        assert_eq!(batch.written, set(&["a"]));
        assert_eq!(batch.indexed_structural, set(&["a"]));
        assert!(batch.indexed_written.is_empty());
        assert!(!batch.overflow);
    }

    #[test]
    fn too_many_paths_collapse_into_an_overflow_batch() {
        let mut batch = WatchBatch::default();
        for index in 0..=WATCH_BATCH_PATH_LIMIT {
            batch.add(
                vec![format!("file-{index}")],
                false,
                vec![format!("file-{index}")],
            );
        }
        assert!(batch.overflow);
        assert!(batch.structural.is_empty());
        assert_eq!(batch.indexed_structural.len(), WATCH_BATCH_PATH_LIMIT + 1);
        batch.add(vec!["late".into()], false, vec![]);
        assert!(batch.structural.is_empty());
        assert!(batch.has_ui_changes());

        let mut unnamed = WatchBatch::default();
        unnamed.add(Vec::new(), false, Vec::new());
        assert!(unnamed.overflow);
    }

    #[test]
    fn a_burst_is_delivered_once_and_immediate_events_keep_their_order() {
        let (sender, receiver) = mpsc::channel();
        let active = AtomicBool::new(true);
        let delivered = Arc::new(Mutex::new(Vec::<String>::new()));
        for index in 0..200 {
            sender
                .send(changed(&[&format!("f{}", index % 20)], index % 2 == 0))
                .unwrap();
        }
        let log = delivered.clone();
        sender
            .send(WatchSignal::Immediate {
                flush: Box::new(move || log.lock().unwrap().push("rename".into())),
                discard_pending: false,
            })
            .unwrap();
        sender.send(changed(&["after"], false)).unwrap();
        let log = delivered.clone();
        sender
            .send(WatchSignal::Immediate {
                flush: Box::new(move || log.lock().unwrap().push("rescan".into())),
                discard_pending: true,
            })
            .unwrap();
        sender.send(changed(&["last"], false)).unwrap();
        drop(sender);
        let log = delivered.clone();
        run_watch_batcher(&receiver, &active, Duration::from_secs(60), &move |batch| {
            let total = batch.structural.len() + batch.written.len();
            log.lock().unwrap().push(format!("batch:{total}"));
        });
        // "after" is dropped because the rescan already covers it.
        assert_eq!(
            *delivered.lock().unwrap(),
            ["batch:20", "rename", "rescan", "batch:1"]
        );
    }

    #[test]
    fn an_inactive_watch_delivers_nothing() {
        let (sender, receiver) = mpsc::channel();
        sender.send(changed(&["a"], false)).unwrap();
        drop(sender);
        let active = AtomicBool::new(false);
        run_watch_batcher(&receiver, &active, Duration::ZERO, &|_| {
            panic!("a stopped watch delivered a batch")
        });
    }
}
