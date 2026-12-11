// Lock helpers that recover from poisoning instead of panicking.
//
// A std `Mutex` becomes "poisoned" when a thread panics while holding it. Calling
// `lock().unwrap()` after that panics too, so one bug in a background worker would
// otherwise take down every later caller of the same lock (thumbnails, indexing,
// transfers). The state behind Stratum's locks is queues, caches and progress
// counters, which stay usable after a panic, so these helpers log the poisoning
// once, clear it, and hand back the guard.
use std::panic::Location;
use std::sync::{Condvar, Mutex, MutexGuard, WaitTimeoutResult};
use std::time::Duration;

pub trait MutexExt<T> {
    // Like `lock().unwrap()`, but a poisoned lock is logged, cleared and reused.
    fn lock_or_recover(&self) -> MutexGuard<'_, T>;
}

impl<T> MutexExt<T> for Mutex<T> {
    #[track_caller]
    fn lock_or_recover(&self) -> MutexGuard<'_, T> {
        let caller = Location::caller();
        self.lock().unwrap_or_else(|poisoned| {
            log_recovery(caller);
            self.clear_poison();
            poisoned.into_inner()
        })
    }
}

pub trait CondvarExt {
    // Like `wait(guard).unwrap()`, with the same recovery as `lock_or_recover`.
    fn wait_or_recover<'a, T>(&self, guard: MutexGuard<'a, T>) -> MutexGuard<'a, T>;

    // Like `wait_timeout(guard, timeout).unwrap()`, with the same recovery.
    fn wait_timeout_or_recover<'a, T>(
        &self,
        guard: MutexGuard<'a, T>,
        timeout: Duration,
    ) -> (MutexGuard<'a, T>, WaitTimeoutResult);
}

impl CondvarExt for Condvar {
    #[track_caller]
    fn wait_or_recover<'a, T>(&self, guard: MutexGuard<'a, T>) -> MutexGuard<'a, T> {
        let caller = Location::caller();
        self.wait(guard).unwrap_or_else(|poisoned| {
            log_recovery(caller);
            poisoned.into_inner()
        })
    }

    #[track_caller]
    fn wait_timeout_or_recover<'a, T>(
        &self,
        guard: MutexGuard<'a, T>,
        timeout: Duration,
    ) -> (MutexGuard<'a, T>, WaitTimeoutResult) {
        let caller = Location::caller();
        self.wait_timeout(guard, timeout)
            .unwrap_or_else(|poisoned| {
                log_recovery(caller);
                poisoned.into_inner()
            })
    }
}

// Names the caller, so the log shows which lock a panic left poisoned.
fn log_recovery(at: &Location<'_>) {
    crate::app_log!(
        "[lock] Recovered a lock poisoned by an earlier panic at {}:{}",
        at.file(),
        at.line()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_poisoned_mutex_is_recovered_and_cleared() {
        let shared = Arc::new(Mutex::new(1));
        let poisoner = Arc::clone(&shared);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.lock().unwrap();
            panic!("poison the lock");
        })
        .join();
        assert!(shared.is_poisoned());

        *shared.lock_or_recover() += 1;
        assert!(!shared.is_poisoned());
        assert_eq!(*shared.lock_or_recover(), 2);
    }
}
