// Share pending renders across views and retire a view's interest on navigation.
use std::collections::{hash_map::Entry, HashMap, VecDeque};

use super::{ThumbJob, ThumbScope, ThumbView};

#[derive(Default)]
pub(super) struct ThumbQueue {
    pub(super) items: VecDeque<ThumbJob>,
    pub(super) paused: bool,
    generations: [u32; ThumbView::COUNT],
    active: [bool; ThumbView::COUNT],
    // Includes both waiting and running jobs. Only waiting jobs can be removed.
    interests: HashMap<String, Vec<Requester>>,
}

pub(super) struct Requester {
    pub(super) scope: ThumbScope,
    pub(super) path: String,
    pub(super) key: String,
    pub(super) signature: String,
}

impl ThumbQueue {
    pub(super) fn open_scope(&mut self, view: ThumbView) -> ThumbScope {
        let index = view.index();
        if self.active[index] {
            self.drop_interest(index);
        }
        self.active[index] = true;
        self.generations[index] = self.generations[index].wrapping_add(1);
        ThumbScope {
            view,
            generation: self.generations[index],
        }
    }

    pub(super) fn close_scope(&mut self, scope: ThumbScope) {
        if self.is_current(scope) {
            let index = scope.view.index();
            self.active[index] = false;
            self.drop_interest(index);
        }
    }

    pub(super) fn is_current(&self, scope: ThumbScope) -> bool {
        let index = scope.view.index();
        self.active[index] && self.generations[index] == scope.generation
    }

    fn drop_interest(&mut self, index: usize) {
        for requesters in self.interests.values_mut() {
            requesters.retain(|r| r.scope.view.index() != index);
        }
        self.items.retain(|job| {
            if self.interests[&job.id].is_empty() {
                self.interests.remove(&job.id);
                return false;
            }
            true
        });
    }

    pub(super) fn enqueue(&mut self, requester: Requester, job: ThumbJob) -> bool {
        // A view may have closed while the request was preparing to enqueue.
        if !self.is_current(requester.scope) {
            return false;
        }
        let index = requester.scope.view.index();
        match self.interests.entry(job.id.clone()) {
            Entry::Occupied(mut entry) => {
                let requesters = entry.get_mut();
                if let Some(previous) = requesters
                    .iter_mut()
                    .find(|r| r.scope.view.index() == index && r.path == requester.path)
                {
                    *previous = requester;
                } else {
                    requesters.push(requester);
                }
                false
            }
            Entry::Vacant(entry) => {
                entry.insert(vec![requester]);
                // Prioritize the latest requests so the current view fills sooner.
                self.items.push_front(job);
                true
            }
        }
    }

    pub(super) fn finish(&mut self, job: &ThumbJob) -> Vec<Requester> {
        self.interests
            .remove(&job.id)
            .expect("running thumb interests")
    }
}

#[cfg(test)]
mod tests;
