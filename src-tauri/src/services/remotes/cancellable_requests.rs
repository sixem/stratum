// Track cancellable operations independently of other requests on the session.
use crate::sync::MutexExt;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::{watch, Mutex as AsyncMutex, MutexGuard};

const MAX_REQUESTS: usize = 128;
const CANCELLED: &str = "Remote request cancelled.";

#[derive(Default)]
pub(super) struct CancellableRequests {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    next: u64,
    requests: HashMap<String, Request>,
}

struct Request {
    cancel: watch::Sender<bool>,
    started: bool,
}

pub(super) struct CancellableRequest {
    registry: Arc<CancellableRequests>,
    id: String,
    cancel: watch::Receiver<bool>,
}

impl CancellableRequests {
    pub fn register(&self) -> Result<String, String> {
        let mut state = self.state.lock_or_recover();
        if state.requests.len() >= MAX_REQUESTS {
            return Err("Too many remote requests.".into());
        }
        state.next = state
            .next
            .checked_add(1)
            .ok_or("Remote request limit reached.")?;
        let id = state.next.to_string();
        let (cancel, _) = watch::channel(false);
        state.requests.insert(
            id.clone(),
            Request {
                cancel,
                started: false,
            },
        );
        Ok(id)
    }

    pub fn start(self: &Arc<Self>, id: &str) -> Result<CancellableRequest, String> {
        let mut state = self.state.lock_or_recover();
        let request = state.requests.get_mut(id).ok_or(CANCELLED)?;
        if request.started {
            return Err("Remote request already started.".into());
        }
        request.started = true;
        Ok(CancellableRequest {
            registry: self.clone(),
            id: id.into(),
            cancel: request.cancel.subscribe(),
        })
    }

    pub fn cancel(&self, id: &str) {
        if let Some(request) = self.state.lock_or_recover().requests.remove(id) {
            request.cancel.send_replace(true);
        }
    }
}

impl CancellableRequest {
    pub fn checkpoint(&self) -> Result<(), String> {
        if *self.cancel.borrow() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    pub async fn cancelled(&mut self) {
        if !*self.cancel.borrow_and_update() {
            let _ = self.cancel.changed().await;
        }
    }

    pub async fn lock<'a, T>(
        &mut self,
        mutex: &'a AsyncMutex<T>,
    ) -> Result<MutexGuard<'a, T>, String> {
        tokio::select! {
            biased;
            _ = self.cancelled() => Err(CANCELLED.into()),
            guard = mutex.lock() => {
                self.checkpoint()?;
                Ok(guard)
            }
        }
    }
}

impl Drop for CancellableRequest {
    fn drop(&mut self) {
        self.registry
            .state
            .lock_or_recover()
            .requests
            .remove(&self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_scoped_and_can_precede_start() {
        let registry = Arc::new(CancellableRequests::default());
        let cancelled = registry.register().unwrap();
        let other = registry.register().unwrap();
        registry.cancel(&cancelled);
        assert!(registry.start(&cancelled).is_err());
        let active = registry.start(&other).unwrap();
        assert!(active.checkpoint().is_ok());
        registry.cancel(&other);
        assert!(active.checkpoint().is_err());
    }

    #[test]
    fn requests_are_bounded_and_cleaned_up() {
        let registry = Arc::new(CancellableRequests::default());
        let ids: Vec<_> = (0..MAX_REQUESTS)
            .map(|_| registry.register().unwrap())
            .collect();
        assert!(registry.register().is_err());
        let active = registry.start(&ids[0]).unwrap();
        assert!(registry.start(&ids[0]).is_err());
        drop(active);
        assert!(registry.register().is_ok());
        registry.cancel(&ids[1]);
        assert!(registry.register().is_ok());
    }

    #[test]
    fn cancelling_a_waiter_leaves_the_other_waiter_usable() {
        tauri::async_runtime::block_on(async {
            let registry = Arc::new(CancellableRequests::default());
            let first = registry.register().unwrap();
            let second = registry.register().unwrap();
            let mut first_request = registry.start(&first).unwrap();
            let mut second_request = registry.start(&second).unwrap();
            let wire = AsyncMutex::new(());
            let held = wire.lock().await;
            let wait_first = first_request.lock(&wire);
            let cancel = async {
                tokio::task::yield_now().await;
                registry.cancel(&first);
            };
            let (result, _) = tokio::join!(wait_first, cancel);
            assert!(result.is_err());
            drop(held);
            assert!(second_request.lock(&wire).await.is_ok());
        });
    }
}
