//! Everything that wants the island, ranked (island/queue.ts). Any part of the engine may push,
//! update or remove. No clock and no timer inside: every call is told the time, the host asks for
//! `next_expiry` and calls `prune` then, so nothing runs when nothing is queued.
//!
//! Time stands still (`hold` / `release`) while the pointer is on the island and while the window
//! is out of sight: nothing leaves unseen. What waits for a look starts leaving when it gets one
//! (`mark_seen`).
use super::model::{present_activity, presentation_actions, Action, Activity, ActivityInput, Alert, Settings};
use indexmap::IndexMap;
use std::cmp::Ordering;
use std::collections::HashSet;

/// How long a non-persistent activity stays when it does not say.
pub const DEFAULT_TTL_MS: f64 = 8000.;
/// How many activities the queue keeps; past it, the lowest that are not persistent leave.
pub const DEFAULT_LIMIT: usize = 24;
/// When a pause ends, what was about to leave keeps at least this long.
pub const RESUME_FLOOR_MS: f64 = 1500.;
/// Endings kept, the oldest forgotten past it.
const ENDINGS_KEPT: usize = 200;

/// Why time stands still: the pointer is on the island, or the window is out of sight.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HoldReason {
    Pointer,
    Hidden,
}

/// How an activity left: the person closed it (×, an action that dismisses) or its time ran out
/// (seen and gone). One replaced by its group or removed by its owner leaves no ending: it is not
/// the person's answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    Closed,
    Expired,
}

/// Highest priority first; then the newest; then the last pushed.
pub fn rank(a: &Activity, b: &Activity) -> Ordering {
    b.priority.total_cmp(&a.priority).then(b.created_at.total_cmp(&a.created_at)).then(b.seq.cmp(&a.seq))
}

/// Some fields of a known activity changed (`IslandQueue.update`'s patches, the ones the engine makes).
#[derive(Clone, Debug, Default)]
pub struct Patch {
    pub alert: Option<Alert>,
    pub realert: bool,
    pub actions: Option<Vec<Action>>,
    /// `receipt: undefined`: this occurrence is no longer the ledger's to grant.
    pub clear_receipt: bool,
}

pub struct Queue {
    items: IndexMap<String, Activity>,
    seq: u64,
    alerts: u64,
    presented_seq: Option<u64>,
    version: u64,
    holds: HashSet<HoldReason>,
    /// How activities no longer queued ended, when it was the person's doing or their time.
    endings: IndexMap<String, Ending>,
    held_at: Option<f64>,
    /// Ranked: first is the main one.
    snap: Vec<Activity>,
    limit: usize,
    pub settings: Settings,
    /// What the person closed since the host last took them (`onClose`).
    pub closed: Vec<Activity>,
}

impl Default for Queue {
    fn default() -> Self {
        Queue::new(DEFAULT_LIMIT)
    }
}

impl Queue {
    pub fn new(limit: usize) -> Queue {
        Queue { items: IndexMap::new(), seq: 0, alerts: 0, presented_seq: None, version: 0, holds: HashSet::new(), endings: IndexMap::new(), held_at: None, snap: Vec::new(), limit, settings: Settings::default(), closed: Vec::new() }
    }

    fn expiry(input: &ActivityInput, now: f64, seen_at: Option<f64>) -> Option<f64> {
        if input.persistent {
            return None;
        }
        if let Some(ms) = input.until_seen_ms {
            return seen_at.map(|_| now + ms);
        }
        Some(now + input.ttl_ms.unwrap_or(DEFAULT_TTL_MS))
    }

    /// A timed notification has either a running deadline or a suspended visible-time budget.
    fn set_expiry(&self, a: &mut Activity, now: f64) {
        match a.presentation.as_ref().filter(|_| !a.persistent).map(|p| p.life_ms) {
            Some(life) => {
                let ms = a.ttl_ms.unwrap_or(life);
                let presented = Some(a.seq) == self.presented_seq;
                a.remaining_ms = (!presented).then_some(ms);
                a.expires_at = presented.then(|| self.held_at.unwrap_or(now) + ms);
            }
            None => {
                a.remaining_ms = None;
                a.expires_at = Queue::expiry(a, now, a.seen_at);
            }
        }
    }

    /// Only the occurrence actually drawn can spend its visible-time budget.
    pub fn present(&mut self, seq: Option<u64>, now: f64) {
        if seq == self.presented_seq {
            return;
        }
        self.presented_seq = seq;
        let at = self.held_at.unwrap_or(now);
        let mut changed = false;
        let ids: Vec<String> = self.items.keys().cloned().collect();
        for id in ids {
            let Some(a) = self.items.get_mut(&id) else { continue };
            if a.presentation.is_none() || a.persistent {
                continue;
            }
            if Some(a.seq) == seq && a.remaining_ms.is_some() {
                a.expires_at = Some(at + a.remaining_ms.take().unwrap_or_default());
            } else if Some(a.seq) != seq && a.expires_at.is_some() {
                let remaining = a.expires_at.unwrap_or_default() - at;
                if remaining > 0. {
                    a.expires_at = None;
                    a.remaining_ms = Some(remaining);
                } else {
                    self.items.shift_remove(&id);
                    self.end(&id, Ending::Expired);
                }
            } else {
                continue;
            }
            changed = true;
        }
        if changed {
            self.changed();
        }
    }

    /// Adds an activity, or replaces the one with the same id: it keeps its place in time
    /// (`created_at`) and its turn (`seq`), its time to live starts again, and it alerts again
    /// only when it says `realert`.
    pub fn push(&mut self, input: ActivityInput, now: f64) {
        let input = present_activity(input, &self.settings, now);
        let known = self.items.get(&input.id).filter(|previous| previous.occurrence == input.occurrence).cloned();
        if let Some(group) = &input.group {
            let others: Vec<String> = self.items.values().filter(|other| other.group.as_ref() == Some(group) && other.id != input.id).map(|other| other.id.clone()).collect();
            for other in others {
                self.items.shift_remove(&other);
            }
        }
        let alerting = input.alert.is_some() && (known.is_none() || input.realert);
        // Back with something new to look at: not seen any more.
        let seen_at = if alerting { None } else { known.as_ref().and_then(|k| k.seen_at) };
        let id = input.id.clone();
        let mut next = Activity {
            created_at: known.as_ref().map_or(now, |k| k.created_at),
            updated_at: now,
            revision: known.as_ref().map_or(0, |k| k.revision + 1),
            remaining_ms: None,
            expires_at: None,
            alerted_at: if alerting { Some(now) } else { known.as_ref().and_then(|k| k.alerted_at) },
            alert_seq: if alerting {
                self.alerts += 1;
                Some(self.alerts)
            } else {
                known.as_ref().and_then(|k| k.alert_seq)
            },
            seq: match &known {
                Some(k) => k.seq,
                None => {
                    self.seq += 1;
                    self.seq
                }
            },
            seen_at,
            input,
        };
        // A receipt already settled for this occurrence is not asked for again.
        if known.as_ref().is_some_and(|k| k.receipt.is_none()) {
            next.input.receipt = None;
        }
        self.set_expiry(&mut next, now);
        self.items.insert(id.clone(), next);
        self.endings.shift_remove(&id);
        self.trim();
        self.changed();
    }

    /// How an activity that is no longer queued ended, if the person or its time ended it.
    pub fn ending(&self, id: &str) -> Option<Ending> {
        if self.items.contains_key(id) { None } else { self.endings.get(id).copied() }
    }

    /// Forgets how an activity ended (its owner is done with it).
    pub fn forget(&mut self, id: &str) {
        self.endings.shift_remove(id);
    }

    fn end(&mut self, id: &str, how: Ending) {
        self.endings.shift_remove(id);
        self.endings.insert(id.to_string(), how);
        if self.endings.len() > ENDINGS_KEPT {
            self.endings.shift_remove_index(0);
        }
    }

    /// Changes some fields of a known activity; false when there is none.
    pub fn update(&mut self, id: &str, patch: Patch, now: f64) -> bool {
        let Some(known) = self.items.get_mut(id) else { return false };
        known.updated_at = now;
        known.revision += 1;
        if let Some(alert) = patch.alert {
            known.input.alert = alert;
        }
        if patch.realert {
            known.input.realert = true;
        }
        if patch.clear_receipt {
            known.input.receipt = None;
        }
        if patch.alert.is_some_and(Alert::is_some) && patch.realert {
            known.alerted_at = Some(now);
            self.alerts += 1;
            known.alert_seq = Some(self.alerts);
        }
        if let Some(actions) = patch.actions {
            if let Some(presentation) = known.input.presentation.as_mut() {
                presentation.actions = presentation_actions(&actions);
            }
            known.input.actions = actions;
        }
        self.changed();
        true
    }

    /// Another surface finished this occurrence. Keep unresolved requests available at rest.
    pub fn delivered_elsewhere(&mut self, id: &str, suppressed: bool, now: f64) {
        if !suppressed && self.get(id).is_some_and(|a| a.kind == super::model::Kind::Ask) {
            self.update(id, Patch { clear_receipt: true, alert: Some(Alert::Off), ..Patch::default() }, now);
        } else if self.items.shift_remove(id).is_some() {
            self.end(id, Ending::Expired);
            self.changed();
        }
    }

    /// Its owner takes it away (over, answered elsewhere, replaced): no ending is kept.
    pub fn remove(&mut self, id: &str) -> bool {
        if self.items.shift_remove(id).is_none() {
            return false;
        }
        self.endings.shift_remove(id);
        self.changed();
        true
    }

    /// The person closed it through one of its actions (one that dismisses), dismissible or not.
    pub fn close(&mut self, id: &str) -> bool {
        let Some(a) = self.items.shift_remove(id) else { return false };
        self.closed.push(a);
        self.end(id, Ending::Closed);
        self.changed();
        true
    }

    /// The person saw it: what waited for a look starts leaving.
    pub fn mark_seen(&mut self, id: &str, now: f64) -> bool {
        let Some(known) = self.items.get_mut(id).filter(|a| a.seen_at.is_none()) else { return false };
        known.seen_at = Some(now);
        if known.presentation.is_none() && !known.persistent && let Some(ms) = known.until_seen_ms {
            known.expires_at = Some(now + ms);
        }
        self.changed();
        true
    }

    /// What the person may do: removes only what says it is dismissible.
    pub fn dismiss(&mut self, id: &str) -> bool {
        if !self.items.get(id).is_some_and(|a| a.dismissible) {
            return false;
        }
        self.close(id)
    }

    /// Stops time for a reason; it runs again when no reason is left.
    pub fn hold(&mut self, reason: HoldReason, now: f64) {
        if self.holds.contains(&reason) {
            return;
        }
        if self.holds.is_empty() {
            self.held_at = Some(now);
        }
        self.holds.insert(reason);
        self.changed();
    }

    pub fn release(&mut self, reason: HoldReason, now: f64) {
        if !self.holds.remove(&reason) || !self.holds.is_empty() {
            return;
        }
        let held_at = self.held_at.take().unwrap_or(now);
        for a in self.items.values_mut() {
            let Some(expires_at) = a.expires_at else { continue };
            // Each gets back the time it stood still, no more: what came during the pause counts from when it came.
            let since = if a.presentation.is_some() { held_at } else { held_at.max(a.updated_at).max(a.seen_at.unwrap_or(0.)) };
            let paused = (now - since).max(0.);
            a.expires_at = Some(if a.presentation.is_some() { expires_at + paused } else { (expires_at + paused).max(now + RESUME_FLOOR_MS) });
        }
        self.changed();
    }

    /// Since when time stands still, if it does.
    pub fn paused_at(&self) -> Option<f64> {
        self.held_at
    }

    pub fn get(&self, id: &str) -> Option<&Activity> {
        self.items.get(id)
    }

    /// Removes what has expired; their ids. Nothing leaves while time stands still.
    pub fn prune(&mut self, now: f64) -> Vec<String> {
        if !self.holds.is_empty() {
            return Vec::new();
        }
        let gone: Vec<String> = self.items.values().filter(|a| a.expires_at.is_some_and(|at| at <= now)).map(|a| a.id.clone()).collect();
        for id in &gone {
            self.items.shift_remove(id);
            self.end(id, Ending::Expired);
        }
        if !gone.is_empty() {
            self.changed();
        }
        gone
    }

    /// The next moment something expires, or none (also while time stands still).
    pub fn next_expiry(&self) -> Option<f64> {
        if !self.holds.is_empty() {
            return None;
        }
        self.items.values().filter_map(|a| a.expires_at).min_by(f64::total_cmp)
    }

    /// The ranked activities: first is the main one.
    pub fn activities(&self) -> &[Activity] {
        &self.snap
    }

    /// Moves at every change: what reads the queue reads it again only then.
    pub fn version(&self) -> u64 {
        self.version
    }

    fn trim(&mut self) {
        if self.items.len() <= self.limit {
            return;
        }
        let mut lowest: Vec<Activity> = self.items.values().filter(|a| !a.persistent).cloned().collect();
        lowest.sort_by(rank);
        while self.items.len() > self.limit {
            let Some(last) = lowest.pop() else { break };
            self.items.shift_remove(&last.id);
        }
    }

    fn changed(&mut self) {
        self.version += 1;
        self.snap = self.items.values().cloned().collect();
        self.snap.sort_by(rank);
    }
}
