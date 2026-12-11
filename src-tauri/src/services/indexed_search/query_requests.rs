// Each indexed query owns its cancellation state and SQLite connection.
use crate::sync::MutexExt;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use rusqlite::{Connection, InterruptHandle};

use super::service::IndexedSearchHandle;

const MAX_REQUESTS: usize = 128;
const CANCELLED: &str = "Indexed search cancelled.";

#[derive(Default)]
pub(super) struct QueryRequests {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    next: u64,
    requests: HashMap<String, Entry>,
}

struct Entry {
    cancellation: Arc<QueryCancellation>,
    started: bool,
}

#[derive(Default)]
pub(super) struct QueryCancellation {
    cancelled: AtomicBool,
    interrupt: Mutex<Option<InterruptHandle>>,
}

pub(crate) struct QueryRequest {
    registry: Arc<QueryRequests>,
    id: String,
    pub(super) cancellation: Arc<QueryCancellation>,
}

impl QueryCancellation {
    pub(super) fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(handle) = self.interrupt.lock_or_recover().as_ref() {
            handle.interrupt();
        }
    }

    pub(super) fn attach(self: &Arc<Self>, connection: &mut Connection) -> Result<(), String> {
        let mut handle = self.interrupt.lock_or_recover();
        self.check()?;
        let cancellation = self.clone();
        connection
            .progress_handler(
                1000,
                Some(move || cancellation.cancelled.load(Ordering::Acquire)),
            )
            .map_err(|error| format!("Failed to configure indexed-search cancellation: {error}"))?;
        *handle = Some(connection.get_interrupt_handle());
        Ok(())
    }
}

impl QueryRequests {
    fn register(&self) -> Result<String, String> {
        let mut state = self.state.lock_or_recover();
        if state.requests.len() >= MAX_REQUESTS {
            return Err("Too many indexed-search requests.".into());
        }
        state.next = state
            .next
            .checked_add(1)
            .ok_or("Indexed-search request limit reached.")?;
        let id = state.next.to_string();
        state.requests.insert(
            id.clone(),
            Entry {
                cancellation: Arc::default(),
                started: false,
            },
        );
        Ok(id)
    }

    fn start(self: &Arc<Self>, id: &str) -> Result<QueryRequest, String> {
        let mut state = self.state.lock_or_recover();
        let entry = state.requests.get_mut(id).ok_or(CANCELLED)?;
        if entry.started {
            return Err("Indexed-search request already started.".into());
        }
        entry.started = true;
        Ok(QueryRequest {
            registry: self.clone(),
            id: id.into(),
            cancellation: entry.cancellation.clone(),
        })
    }

    fn cancel(&self, id: &str) {
        let entry = self.state.lock_or_recover().requests.remove(id);
        if let Some(entry) = entry {
            entry.cancellation.cancel();
        }
    }
}

impl Drop for QueryRequest {
    fn drop(&mut self) {
        self.registry
            .state
            .lock_or_recover()
            .requests
            .remove(&self.id);
    }
}

impl IndexedSearchHandle {
    pub fn begin_query_request(&self) -> Result<String, String> {
        self.inner.query_requests.register()
    }

    pub fn cancel_query_request(&self, id: &str) {
        self.inner.query_requests.cancel(id);
    }

    pub(crate) fn start_query_request(
        &self,
        id: Option<&str>,
    ) -> Result<Option<QueryRequest>, String> {
        id.map(|id| self.inner.query_requests.start(id)).transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_scoped_and_cleans_up_requests() {
        let requests = Arc::new(QueryRequests::default());
        let first = requests.register().unwrap();
        let second = requests.register().unwrap();
        let running = requests.start(&first).unwrap();
        let other = requests.start(&second).unwrap();
        requests.cancel(&first);
        assert!(running.cancellation.check().is_err());
        assert!(other.cancellation.check().is_ok());
        drop(other);
        assert!(requests.state.lock().unwrap().requests.is_empty());
        let before_start = requests.register().unwrap();
        requests.cancel(&before_start);
        assert!(requests.start(&before_start).is_err());
    }

    #[test]
    fn registrations_are_bounded_and_released() {
        let requests = Arc::new(QueryRequests::default());
        let ids = (0..MAX_REQUESTS)
            .map(|_| requests.register().unwrap())
            .collect::<Vec<_>>();
        assert!(requests.register().is_err());
        let running = requests.start(&ids[0]).unwrap();
        assert!(requests.start(&ids[0]).is_err());
        drop(running);
        assert!(requests.register().is_ok());
        requests.cancel(&ids[1]);
        assert!(requests.register().is_ok());
    }

    #[test]
    fn cancelling_one_connection_does_not_interrupt_another() {
        let cancelled = Arc::new(QueryCancellation::default());
        let active = Arc::new(QueryCancellation::default());
        let mut first = Connection::open_in_memory().unwrap();
        let mut second = Connection::open_in_memory().unwrap();
        cancelled.attach(&mut first).unwrap();
        active.attach(&mut second).unwrap();
        cancelled.cancel();
        let long_query = "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x + 1 FROM n WHERE x < 1000000) SELECT sum(x) FROM n";
        assert!(first
            .query_row(long_query, [], |row| row.get::<_, i64>(0))
            .is_err());
        assert_eq!(
            second
                .query_row("SELECT 42", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            42
        );
    }

    #[test]
    fn interrupt_stops_an_in_flight_sqlite_query() {
        use rusqlite::functions::FunctionFlags;
        use std::{sync::mpsc, time::Duration};
        let cancellation = Arc::new(QueryCancellation::default());
        let worker_cancellation = cancellation.clone();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut connection = Connection::open_in_memory().unwrap();
            worker_cancellation.attach(&mut connection).unwrap();
            connection
                .create_scalar_function(
                    "wait_for_cancel",
                    0,
                    FunctionFlags::SQLITE_UTF8,
                    move |_| {
                        entered_tx.send(()).unwrap();
                        resume_rx.recv_timeout(Duration::from_secs(5)).unwrap();
                        Ok(1i64)
                    },
                )
                .unwrap();
            connection.query_row(
                "WITH RECURSIVE n(x) AS (VALUES(wait_for_cancel()) UNION ALL SELECT x + 1 FROM n WHERE x < 1000000) SELECT sum(x) FROM n",
                [], |row| row.get::<_, i64>(0),
            )
        });
        entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        cancellation.cancel();
        resume_tx.send(()).unwrap();
        assert!(worker.join().unwrap().is_err());
    }
}
