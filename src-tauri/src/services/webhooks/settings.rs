// Operations the settings UI performs on webhooks: list and edit hooks, send a
// test, and review or resolve failed deliveries. They can block on SQLite, so
// callers run them on a blocking worker. The Tauri commands live in
// app/commands/webhooks.rs.
use super::{
    payload::EVENT_TYPES,
    store::{Edit, Hook},
    work::Work,
    Webhooks,
};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    hooks: Vec<Hook>,
    event_types: &'static [&'static str],
}

impl Webhooks {
    fn engine(&self) -> Result<&super::Engine, String> {
        self.0.as_ref().map_err(Clone::clone)
    }

    pub(crate) fn settings(&self) -> Result<Settings, String> {
        Ok(Settings {
            hooks: self.engine()?.core.store()?.hooks.clone(),
            event_types: EVENT_TYPES,
        })
    }

    pub(crate) fn save(&self, edit: Edit) -> Result<(), String> {
        self.engine()?.configure(|db| db.save(edit))
    }

    pub(crate) fn remove(&self, id: &str) -> Result<(), String> {
        self.engine()?.configure(|db| db.remove(id))
    }

    pub(crate) fn send_test(&self, id: &str) -> Result<(), String> {
        let core = &self.engine()?.core;
        core.store()?.test_event(id)?;
        core.wake.notify_one();
        Ok(())
    }

    // Unresolved deliveries, plus the latest capture or delivery problem.
    pub(crate) fn work(&self) -> Result<Work, String> {
        let core = &self.engine()?.core;
        let mut work = core.store()?.work()?;
        work.error = core
            .errors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .flatten()
            .next()
            .cloned();
        Ok(work)
    }

    pub(crate) fn retry(&self, id: i64) -> Result<(), String> {
        let core = &self.engine()?.core;
        core.store()?.retry(id)?;
        core.wake.notify_one();
        (core.changed)();
        Ok(())
    }

    pub(crate) fn retry_all(&self) -> Result<usize, String> {
        let core = &self.engine()?.core;
        let count = core.store()?.retry_all()?;
        core.wake.notify_one();
        (core.changed)();
        Ok(count)
    }

    pub(crate) fn dismiss_failed(&self) -> Result<(), String> {
        let core = &self.engine()?.core;
        core.store()?.dismiss_failed()?;
        (core.changed)();
        Ok(())
    }

    pub(crate) fn dismiss(&self, id: Option<i64>) -> Result<(), String> {
        let core = &self.engine()?.core;
        core.store()?.dismiss(id)?;
        (core.changed)();
        Ok(())
    }
}
