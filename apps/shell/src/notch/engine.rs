//! The island's engine: one queue for the window, fed from what the window already knows, and the
//! machine that decides what shows (island/Island.tsx and notch/NotchIsland.tsx, without their
//! drawing; notch/limits.ts, notch/delivery.ts, island/useDeliveryPermit.ts). No window, no core
//! and no clock of its own: it is told the time, asks the core through `Effect`s its host sends,
//! and is told the answers (`reply`). What it shows now is `shown`: plain data for view.rs.
use super::bind::{notice_activity, standing_identity, moment_identity, Ask, Binder};
use super::derive::{Answer, Deriver, ElsewhereChat, Input, ProviderUpdate, Reminder, Standing};
use super::machine::{self, Event, ExpandedBy, State};
use super::model::{
    notification_allowed, usage_window_label, Act, Action, ActionTone, Activity, Alert, CallPhase, Data, Identity, Kind, Mode, Mute, NoticeData, Sender, Settings, Severity, UsageRow, DISMISS,
};
use super::queue::{Ending, HoldReason, Patch, Queue};
use super::words::{self, Badge, Ink, Level, Tick};
use cadrega_core_client::{Approval, Conversation, RunState};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// How long a button must itself have been in sight, unchanged, before it takes a press that
/// answers (pill/consent.ts `CONSENT_ARM_MS`).
pub const ARM_MS: f64 = 500.;
/// How long after a presentation the core did not answer it is told again (useDeliveryPermit.ts `confirm`).
const CONFIRM_AGAIN_MS: f64 = 500.;
/// The most a request may be to be drawn whole on the capsule's one line, beside its «Consenti».
pub const PILL_REQUEST_CHARS: usize = 64;
/// What the line needs beside the request itself, in px, and a monospace letter's width at the
/// line's 12 px (kinds/ask.tsx): a request that would not fit the column whole is not drawn there.
const LINE_REST_PX: f32 = 250.;
const LETTER_PX: f32 = 7.3;

pub fn fits_line(text: &str, room: Option<f32>) -> bool {
    room.is_none_or(|room| LINE_REST_PX + text.encode_utf16().count() as f32 * LETTER_PX <= room)
}

/// What the engine reads of the window at each pass.
pub struct Feed<'a> {
    pub now: f64,
    /// The conversation in front ("" for none, and while the window is out of sight).
    pub front: &'a str,
    pub conversations: &'a [Conversation],
    pub approvals: &'a [Approval],
    pub online: bool,
    pub linked: bool,
    pub elsewhere: &'a [ElsewhereChat],
    pub reminders: &'a [Reminder],
    pub reminder_next: Option<f64>,
}

/// A request for the core, sent by the host; its answer comes back by `reply`.
#[derive(Clone, Debug, PartialEq)]
pub struct Effect {
    pub id: u64,
    pub what: Wanted,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Wanted {
    Call { method: &'static str, params: Value },
    /// How much «Concedi» would give a tree: the host reads the tree and answers `{ "amount": n }`.
    More { root: String, budget: bool },
}

enum Pending {
    Reserve { id: String, seq: u64, identity: Identity },
    Presented { id: String, seq: u64, token: String },
    Suppress(String),
    Group(u64),
    More(u64),
    Limits,
    Settings,
    Versions,
    Names,
    /// Nothing waits for its answer (a release, a dismissal).
    Told,
}

struct Permit {
    seq: u64,
    token: String,
    until: f64,
    presented: bool,
    /// The settle was sent and not answered yet.
    settling: bool,
    /// A frame has been drawn with it: the capsule had its paint before the core records it.
    drawn: bool,
    /// Its presentation could not be told (no answer): told again then, while the grant holds.
    confirm_at: Option<f64>,
}

// ── What shows ───────────────────────────────────────────────────────────────────

/// Where a button is drawn: on the capsule's line, or in its open card. Each place's button is
/// one of its own (the web build's `IslandButton`, one mount each) with its own time in sight: a
/// «Consenti» seen on the line does not arm the card's as it opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Line,
    Card,
}

/// A button as it is drawn: its action as the queue held it then, and what arms it.
#[derive(Clone, Debug, PartialEq)]
pub struct Button {
    pub action: Action,
    /// Where it is drawn: a press says it, and is armed by that place's time in sight.
    pub slot: Slot,
    /// The card's first button is the full one.
    pub primary: bool,
    /// Whether it takes a press only once seen for `ARM_MS`, and whether it has been.
    pub guarded: bool,
    pub armed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Ring {
    /// The share of its time left, 0 to 1.
    pub left: f32,
    pub left_ms: f64,
    /// False while time stands still (the pointer over it).
    pub running: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub provider: String,
    pub label: String,
    pub ticks: [Tick; 5],
    pub pct: Option<(String, Level)>,
    pub rest: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Line {
    /// The subject in bold, then the state's word tinted and what happened.
    Text { subject: String, word: Option<(String, Option<Ink>)>, text: Option<(String, Option<Ink>)> },
    /// The limits: one segment per account.
    Usage(Vec<Segment>),
}

#[derive(Clone, Debug, PartialEq)]
pub struct UseRow {
    pub provider: String,
    pub label: String,
    pub pct: f64,
    pub level: Level,
    pub said: String,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Card {
    pub detail: Option<String>,
    pub code: Option<String>,
    /// A permission's request: its parts as the chat shows them (text, code), or cut (the whole
    /// text, three lines at most: it is only opened).
    pub request: Vec<(String, bool)>,
    pub request_cut: bool,
    pub note: Option<String>,
    pub usage: Vec<UseRow>,
    pub buttons: Vec<Button>,
}

/// The mark: who speaks, its badge, the ring of the time left.
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub sender: Sender,
    pub badge: Option<Badge>,
    pub ring: Option<Ring>,
    /// What the notification shows, in one string: the mark pulses once when it changes in place.
    pub shown_key: String,
}

/// The island as it is to be drawn now.
#[derive(Clone, Debug, PartialEq)]
pub struct Shown {
    pub mode: Mode,
    pub id: String,
    pub seq: u64,
    pub kind: Kind,
    pub severity: Option<Severity>,
    /// Read aloud and shown as a tooltip.
    pub label: String,
    pub mark: Mark,
    /// At rest: how many blocking requests wait, said when more than one.
    pub resting: usize,
    pub line: Line,
    /// A request drawn WHOLE on the line, beside the action that answers it.
    pub inline: Option<String>,
    /// The one thing to do, as coloured text on the line.
    pub action: Option<Button>,
    /// «+N»: how many more wait behind this one.
    pub waiting: usize,
    /// The ×.
    pub close: bool,
    /// Under the line, when the card is open.
    pub card: Option<Card>,
    /// An alert opened it (it closes again by itself).
    pub by_alert: bool,
}

/// What of the window the limits' words need, kept from the last pass.
#[derive(Default)]
struct LimitFacts {
    /// Per account, its chats stopped by a usage limit or held for quota.
    stopped: HashMap<String, u32>,
}

pub struct Engine {
    pub queue: Queue,
    feed_locale: u64,
    state: State,
    deriver: Deriver,
    binder: Binder,
    settings: Settings,
    /// The settings were read (or could not be): the engine waits for them before it says anything.
    ready: bool,
    settings_asked: bool,
    versions_asked: bool,
    /// The accounts' names as Settings › Providers shows them, by instance id: the catalog's,
    /// read once when first needed (an account needs the person, a provider has several).
    names: HashMap<String, String>,
    names_asked: bool,
    names_wanted: bool,
    names_read: bool,
    /// The ledger's limits answered before the accounts' names were read: said once they are.
    limits_held: Option<Value>,
    /// A first read of the settings or the versions that failed (the core not up yet) is asked again.
    retry_at: Option<f64>,
    retries: u32,
    retrying: Vec<bool>,
    /// One consumer for the lifetime of the island, for the core's ledger.
    consumer: String,
    receipts: bool,
    updates: Vec<ProviderUpdate>,
    needs: Vec<(String, String)>,
    usage: Option<Value>,
    linked: bool,
    facts: LimitFacts,
    limits_running: bool,
    limits_dirty: bool,
    limits_wake: Option<f64>,
    permit: Option<Permit>,
    reserving: Option<(String, u64)>,
    reserve_at: Option<f64>,
    suppressed: Vec<String>,
    next_effect: u64,
    effects: Vec<Effect>,
    pending: HashMap<u64, Pending>,
    synced: u64,
    pointer_on: bool,
    out_of_sight: bool,
    quiet: bool,
    hidden_held: bool,
    /// Each button drawn, by what it shows exactly, and since when it has been in sight.
    arming: HashMap<String, Option<f64>>,
    /// The permission each place shows now: its id and its exact text (consent.ts `consentShown`).
    consent: HashMap<String, (String, String)>,
    /// The deriver's own wake and «Non disturbare»'s end.
    feed_wake: Option<f64>,
    /// Something changed that the next pass must read.
    pub dirty: bool,
}

impl Engine {
    /// `receipts`: occurrences are claimed in the core's ledger before they show, so each is said
    /// once on the Mac. Off without a core to ask (a staged scene).
    pub fn new(receipts: bool, consumer: String) -> Engine {
        Engine {
            queue: Queue::default(),
            state: State::default(),
            deriver: Deriver::default(),
            binder: Binder::new(receipts),
            settings: Settings::default(),
            ready: !receipts,
            settings_asked: false,
            versions_asked: false,
            names: HashMap::new(),
            names_asked: false,
            names_wanted: false,
            names_read: false,
            limits_held: None,
            retry_at: None,
            retries: 0,
            retrying: Vec::new(),
            consumer,
            receipts,
            updates: Vec::new(),
            needs: Vec::new(),
            usage: None,
            linked: true,
            facts: LimitFacts::default(),
            limits_running: false,
            limits_dirty: false,
            limits_wake: None,
            permit: None,
            reserving: None,
            reserve_at: None,
            suppressed: Vec::new(),
            next_effect: 0,
            effects: Vec::new(),
            pending: HashMap::new(),
            synced: 0,
            pointer_on: false,
            out_of_sight: false,
            quiet: false,
            hidden_held: false,
            arming: HashMap::new(),
            consent: HashMap::new(),
            feed_wake: None,
            feed_locale: cadrega_i18n::locale_gen(),
            dirty: true,
        }
    }

    /// For the checks: the providers' usage as the engine holds it.
    #[cfg(test)]
    pub fn usage(&self) -> Option<&Value> {
        self.usage.as_ref()
    }

    /// Whether it claims each occurrence in the core's ledger (it was made with a core to ask).
    pub fn receipts(&self) -> bool {
        self.receipts
    }

    /// The settings as a scene or a check gives them, with no core to read them from.
    #[cfg(test)]
    pub fn set_settings(&mut self, settings: Settings) {
        self.settings = settings;
        self.ready = true;
        self.dirty = true;
    }

    /// Whether the next pass has something to read: a push, an answer, a press, or its own wake
    /// (the link's grace, a reminder come, «Non disturbare» over).
    pub fn feed_due(&self, now: f64) -> bool {
        self.dirty || self.feed_locale != cadrega_i18n::locale_gen() || self.feed_wake.is_some_and(|at| at <= now)
    }

    /// Whether motion is reduced by the engine itself: nothing arrives animated under «Non disturbare».
    pub fn calm(&self, now: f64) -> bool {
        self.settings.dnd_active(now)
    }

    fn want(&mut self, pending: Pending, what: Wanted) -> u64 {
        self.next_effect += 1;
        self.pending.insert(self.next_effect, pending);
        self.effects.push(Effect { id: self.next_effect, what });
        self.next_effect
    }

    fn call(&mut self, pending: Pending, method: &'static str, params: Value) -> u64 {
        self.want(pending, Wanted::Call { method, params })
    }

    /// What the engine asks of the core since the host last took them.
    pub fn take_effects(&mut self) -> Vec<Effect> {
        if self.receipts {
            if !self.settings_asked {
                self.settings_asked = true;
                self.call(Pending::Settings, "notifications.settings.read", json!({}));
            }
            if !self.versions_asked {
                self.versions_asked = true;
                self.call(Pending::Versions, "provider.versions", json!({ "check": false }));
            }
            if self.names_wanted && !self.names_asked {
                self.names_asked = true;
                self.call(Pending::Names, "models.list", Value::Null);
            }
        }
        std::mem::take(&mut self.effects)
    }

    // ── What the core pushes ─────────────────────────────────────────────────────

    /// A push of the core that the island reads by itself: the usage, the accounts' needs, the
    /// providers' versions, a change of Settings › Notifiche. Every push makes the next pass look again.
    pub fn pushed(&mut self, kind: &str, value: &Value) {
        self.dirty = true;
        match kind {
            "usage" => {
                self.usage = Some(value.get("snapshot").cloned().unwrap_or_else(|| value.clone()));
                self.limits_dirty = true;
            }
            "accounts" => {
                if let Some(needs) = value.get("needs").and_then(Value::as_object) {
                    self.needs = needs.iter().filter_map(|(account, need)| Some((account.clone(), need.as_str()?.to_string()))).collect();
                }
                // The accounts themselves changed (one renamed, added): their names are read again.
                if value.get("only").and_then(Value::as_str) != Some("needs") {
                    self.names_asked = false;
                }
            }
            "provider.versions" => self.read_versions(value.get("versions").unwrap_or(value)),
            "notifications.settings.changed" => self.settings_asked = false,
            "reset" => {
                self.settings_asked = false;
                self.versions_asked = false;
                self.limits_dirty = true;
            }
            _ => {}
        }
    }

    /// A first read that failed is asked again a little later, a few times: at the start the
    /// core may not answer yet, and nothing else would ask.
    fn retry(&mut self, now: f64, settings: bool) {
        if settings {
            self.settings_asked = true;
        }
        if self.retries < 5 {
            self.retries += 1;
            self.retry_at = Some(now + 2000. * self.retries as f64);
            self.retrying.push(settings);
        }
    }

    fn read_versions(&mut self, versions: &Value) {
        let Some(list) = versions.get("versions").and_then(Value::as_array) else { return };
        self.updates = list
            .iter()
            .filter(|v| v.get("newer").and_then(Value::as_bool) == Some(true))
            .filter_map(|v| {
                let text = |key: &str| v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
                Some(ProviderUpdate { provider: text("provider")?, label: text("label")?, installed: text("installed")?, latest: text("latest")?, via: text("via").unwrap_or_else(|| "cli".into()) })
            })
            .collect();
        self.dirty = true;
    }

    // ── The core's answers ───────────────────────────────────────────────────────

    pub fn reply(&mut self, effect: u64, result: Result<Value, String>, now: f64) {
        let Some(pending) = self.pending.remove(&effect) else { return };
        // An answer nothing waits for (a release, a dismissal, a suppression told) changes
        // nothing the next pass would read: no pass for it.
        if !matches!(pending, Pending::Told | Pending::Suppress(_)) {
            self.dirty = true;
        }
        match pending {
            Pending::Told => {}
            Pending::Settings => {
                match &result {
                    Ok(answer) => {
                        self.settings = Settings::read(answer.get("settings").unwrap_or(answer));
                        self.queue.settings = self.settings.clone();
                    }
                    Err(_) => self.retry(now, true),
                }
                // Read or not, the island goes on: with the defaults when the core has none to give.
                self.ready = true;
                self.limits_dirty = true;
            }
            Pending::Versions => match &result {
                Ok(answer) => self.read_versions(answer),
                Err(_) => self.retry(now, false),
            },
            Pending::Names => match &result {
                // Each account's name: the catalog's accounts, then its models'.
                Ok(catalog) => {
                    let mut names = HashMap::new();
                    for account in catalog.get("accounts").and_then(Value::as_array).into_iter().flatten() {
                        if let (Some(id), Some(name)) = (account.get("id").and_then(Value::as_str), account.get("name").and_then(Value::as_str)) {
                            names.insert(id.to_string(), name.to_string());
                        }
                    }
                    for model in catalog.get("models").and_then(Value::as_array).into_iter().flatten() {
                        let (Some(name), Some(provider)) = (model.get("accountName").and_then(Value::as_str), model.get("provider").and_then(Value::as_str)) else { continue };
                        names.entry(words::instance_id(provider, model.get("providerInstanceId").and_then(Value::as_str))).or_insert_with(|| name.to_string());
                    }
                    self.names = names;
                    self.names_read = true;
                    if let Some(held) = self.limits_held.take() {
                        self.limits_answer(&held, now);
                    }
                }
                // Not read: said with the accounts' own ids, and asked again when next wanted.
                Err(_) => {
                    self.names_wanted = false;
                    self.names_asked = false;
                    if let Some(held) = self.limits_held.take() {
                        self.limits_answer(&held, now);
                    }
                }
            },
            Pending::Group(ask) => match result {
                Ok(answer) => self.binder.granted(ask, answer.get("granted").and_then(Value::as_bool) == Some(true), answer.get("count").and_then(Value::as_u64).map(|n| n as u32), &mut self.queue, now),
                Err(_) => self.binder.refused(ask),
            },
            Pending::More(ask) => match result {
                Ok(answer) => self.binder.offered(ask, answer.get("amount").and_then(Value::as_f64), &mut self.queue, now),
                Err(_) => self.binder.refused(ask),
            },
            Pending::Suppress(key) => {
                if result.is_err() {
                    self.suppressed.retain(|k| *k != key);
                }
            }
            Pending::Limits => {
                self.limits_running = false;
                match result {
                    // A limit is said with its account's name: the catalog's, read first.
                    Ok(answer) if !self.names_read && answer.get("events").and_then(Value::as_array).is_some_and(|e| !e.is_empty()) => {
                        self.names_wanted = true;
                        self.limits_wake = answer.get("nextWake").and_then(Value::as_f64);
                        self.limits_held = Some(answer);
                    }
                    Ok(answer) => self.limits_answer(&answer, now),
                    Err(_) => self.limits_wake = Some(now + 5000.),
                }
            }
            Pending::Reserve { id, seq, identity } => {
                self.reserving = None;
                let same = self.queue.get(&id).is_some_and(|a| a.seq == seq);
                match result {
                    Err(_) => self.reserve_at = Some(now + 1000.),
                    Ok(grant) => {
                        let until = grant.get("until").and_then(Value::as_f64);
                        match grant.get("token").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                            Some(token) => {
                                if !same || self.out_of_sight {
                                    self.call(Pending::Told, "notifications.settle", json!({ "token": token, "consumer": self.consumer, "status": "release" }));
                                } else if !self.queue.get(&id).is_some_and(|a| self.allowed(a, now)) {
                                    self.suppress(Some(identity));
                                    self.queue.remove(&id);
                                } else if until.is_none_or(|until| until <= now) {
                                    self.reserve_at = Some(now + 50.);
                                } else {
                                    self.permit = Some(Permit { seq, token: token.to_string(), until: until.unwrap_or(now), presented: false, settling: false, drawn: false, confirm_at: None });
                                    // What stays shows itself again now that this window may say it.
                                    if let Some(alert) = self.queue.get(&id).filter(|a| a.persistent && a.alert.is_some()).map(|a| a.alert) {
                                        self.queue.update(&id, Patch { alert: Some(alert), realert: true, ..Patch::default() }, now);
                                    }
                                }
                            }
                            None if same => match until {
                                Some(until) => self.reserve_at = Some(now + (until - now).clamp(50., 1000.)),
                                None => self.queue.delivered_elsewhere(&id, grant.get("suppressed").and_then(Value::as_bool) == Some(true), now),
                            },
                            None => {}
                        }
                    }
                }
            }
            Pending::Presented { id, seq, token } => {
                if let Some(permit) = self.permit.as_mut().filter(|p| p.token == token) {
                    permit.settling = false;
                }
                if !self.queue.get(&id).is_some_and(|a| a.seq == seq) {
                    return;
                }
                match result {
                    Ok(answer) if answer.get("saved").and_then(Value::as_bool) == Some(true) => {
                        self.queue.update(&id, Patch { clear_receipt: true, ..Patch::default() }, now);
                    }
                    // Not saved: the grant is no longer this window's to say it, so it is claimed
                    // again (useDeliveryPermit.ts `setRetry`); presented, it is not given back.
                    Ok(_) => {
                        if self.permit.as_ref().is_some_and(|p| p.token == token) {
                            self.permit = None;
                        }
                    }
                    // Not answered: told again in a moment while the grant holds, claimed again after.
                    Err(_) => {
                        if let Some(permit) = self.permit.as_mut().filter(|p| p.token == token) {
                            if now < permit.until {
                                permit.confirm_at = Some(now + CONFIRM_AGAIN_MS);
                            } else {
                                self.permit = None;
                            }
                        }
                    }
                }
            }
        }
    }

    // ── Delivery (notch/delivery.ts) ─────────────────────────────────────────────

    /// Whether an occurrence may be presented now, by the settings.
    fn allowed(&self, activity: &Activity, now: f64) -> bool {
        let config = &self.settings;
        if !notification_allowed(activity.topic(), config, now) {
            return false;
        }
        let reset = activity.notification_topic.as_deref() == Some("limit-reset");
        if reset && !config.limit_reset {
            return false;
        }
        let Some(window) = &activity.limit_cycle else { return true };
        (reset || window.resets_at.is_none_or(|at| at > now)) && !config.muted.iter().any(|m| m.key() == window.key() && (m.resets_at.is_none() || m.resets_at == window.resets_at))
    }

    /// Tells the ledger an occurrence is not to be said (turned off, silenced), once.
    fn suppress(&mut self, identity: Option<Identity>) {
        let Some(identity) = identity.filter(|_| self.receipts) else { return };
        let key = json!([identity.key, identity.occurrence]).to_string();
        if self.suppressed.contains(&key) {
            return;
        }
        self.suppressed.push(key.clone());
        if self.suppressed.len() > 4096 {
            self.suppressed.remove(0);
        }
        self.call(Pending::Suppress(key), "notifications.claim", json!({ "consumer": self.consumer, "key": identity.key, "occurrence": identity.occurrence, "suppressed": true }));
    }

    /// Acquire only for the front occurrence; acknowledge after its first visible frame
    /// (useDeliveryPermit.ts). Whether the candidate may be drawn.
    fn admit(&mut self, candidate: Option<&Activity>, visible: bool, now: f64) -> bool {
        let Some((candidate, identity)) = candidate.and_then(|c| Some((c, c.receipt.clone()?))).filter(|_| self.receipts) else {
            self.release_permit(None);
            // Nothing to claim: a claim's retry has nothing left to wait for (the permission
            // answered meanwhile, the occurrence said).
            self.reserve_at = None;
            return true;
        };
        self.release_permit(Some(candidate.seq));
        if !self.allowed(candidate, now) {
            self.suppress(Some(identity));
            let (id, seq) = (candidate.id.clone(), candidate.seq);
            if self.queue.get(&id).is_some_and(|a| a.seq == seq) {
                self.queue.remove(&id);
            }
            return false;
        }
        if !visible {
            // Out of sight a grant not yet presented is given back (useDeliveryPermit.ts, its
            // effect's end when `visible` turns false): another window may say it meanwhile, and
            // none is held here for nothing. Back in sight, it is claimed again.
            self.release_permit(None);
            return false;
        }
        if let Some(permit) = self.permit.as_mut().filter(|p| p.seq == candidate.seq) {
            if permit.until <= now {
                self.permit = None;
            } else {
                // Its first frame drawn, the core is told it was presented; told again a moment
                // after one that had no answer.
                if permit.drawn && !permit.settling && (!permit.presented || permit.confirm_at.is_some_and(|at| at <= now)) {
                    permit.presented = true;
                    permit.settling = true;
                    permit.confirm_at = None;
                    let token = permit.token.clone();
                    let (id, seq, consumer) = (candidate.id.clone(), candidate.seq, self.consumer.clone());
                    self.call(Pending::Presented { id, seq, token: token.clone() }, "notifications.settle", json!({ "token": token, "consumer": consumer, "status": "presented" }));
                }
                return true;
            }
        }
        if self.reserving.is_none() && self.reserve_at.is_none_or(|at| at <= now) {
            self.reserve_at = None;
            self.reserving = Some((candidate.id.clone(), candidate.seq));
            let params = json!({ "consumer": self.consumer, "key": identity.key, "occurrence": identity.occurrence });
            self.call(Pending::Reserve { id: candidate.id.clone(), seq: candidate.seq, identity }, "notifications.claim", params);
        }
        false
    }

    /// The grant held for another occurrence than `keep` is given back; one the person closed at
    /// once (a click on the capsule also proves presentation) is recorded as presented.
    fn release_permit(&mut self, keep: Option<u64>) {
        let Some(permit) = self.permit.take_if(|p| Some(p.seq) != keep) else { return };
        if permit.presented {
            return;
        }
        let closed = self.state.activities.iter().find(|a| a.seq == permit.seq).is_some_and(|a| self.queue.ending(&a.id) == Some(Ending::Closed));
        let status = if closed { "presented" } else { "release" };
        self.call(Pending::Told, "notifications.settle", json!({ "token": permit.token, "consumer": self.consumer, "status": status }));
    }

    /// A frame was drawn with what `shown` gave: the grant's capsule had its paint.
    pub fn drawn(&mut self) {
        if let Some(permit) = self.permit.as_mut().filter(|p| !p.drawn) {
            permit.drawn = true;
            self.dirty = true;
        }
    }

    // ── The limits (notch/limits.ts) ─────────────────────────────────────────────

    fn limits_run(&mut self, now: f64) {
        if !self.receipts || !self.ready {
            return;
        }
        if self.limits_wake.is_some_and(|at| at <= now) {
            self.limits_wake = None;
            self.limits_dirty = true;
        }
        if !self.limits_dirty || self.limits_running {
            return;
        }
        self.limits_dirty = false;
        let gone: Vec<(String, Option<Identity>)> = self
            .queue
            .activities()
            .iter()
            .filter(|a| {
                a.limit_cycle.as_ref().is_some_and(|u| {
                    (u.resets_at.is_some_and(|at| at <= now) && a.notification_topic.as_deref() != Some("limit-reset")) || self.settings.muted.iter().any(|m| m.key() == u.key() && m.resets_at.is_none_or(|at| at > now))
                })
            })
            .map(|a| (a.id.clone(), a.receipt.clone()))
            .collect();
        for (id, receipt) in gone {
            self.suppress(receipt);
            self.queue.remove(&id);
        }
        if !self.linked {
            return;
        }
        self.limits_running = true;
        self.call(Pending::Limits, "notifications.limits", json!({}));
    }

    fn limits_answer(&mut self, result: &Value, now: f64) {
        self.limits_wake = result.get("nextWake").and_then(Value::as_f64);
        let events: Vec<&Value> = result.get("events").and_then(Value::as_array).map(|e| e.iter().collect()).unwrap_or_default();
        let pending: HashSet<&str> = events.iter().filter_map(|e| e.get("occurrence").and_then(Value::as_str)).collect();
        let stale: Vec<String> = self.queue.activities().iter().filter(|a| a.receipt.as_ref().is_some_and(|r| r.key == "limit" && !pending.contains(r.occurrence.as_str()))).map(|a| a.id.clone()).collect();
        for id in stale {
            self.queue.remove(&id);
        }
        for event in events {
            let Some(cycle) = event.get("cycle").and_then(Mute::read) else { continue };
            let stage = event.get("stage").and_then(Value::as_str).unwrap_or("near");
            let occurrence = event.get("occurrence").and_then(Value::as_str).filter(|o| !o.is_empty()).map(str::to_string);
            let pct = event.get("cycle").and_then(|c| c.get("pct")).and_then(Value::as_f64).unwrap_or(0.);
            let receipt = occurrence.as_ref().map(|occurrence| Identity { key: "limit".into(), occurrence: occurrence.clone() });
            let config = &self.settings;
            if !config.enabled || !config.category(super::model::Category::Limits) || config.dnd_active(now) || config.muted.iter().any(|m| m.key() == cycle.key() && (m.resets_at.is_none() || m.resets_at == cycle.resets_at)) {
                self.suppress(receipt);
                continue;
            }
            let count = self.facts.stopped.get(&cycle.account).copied().unwrap_or(0);
            let label = self.names.get(&cycle.account).cloned().unwrap_or_else(|| cycle.account.clone());
            let accounts = self.usage.as_ref().and_then(|u| u.get("accounts")).and_then(Value::as_array);
            let of_provider = accounts.map_or(0, |list| list.iter().filter(|a| a.get("provider").and_then(Value::as_str) == Some(cycle.provider.as_str())).count());
            let subject = if of_provider > 1 { label.clone() } else { words::provider_label(&cycle.provider) };
            let title = match stage {
                "reset" => cadrega_i18n::t("shell.notch.limitReset").to_string(),
                "reached" => cadrega_i18n::t("shell.notch.limitReached").to_string(),
                _ => cadrega_i18n::tf("shell.notch.limitAt", &[("value", &(pct.round() as i64).to_string())]),
            };
            let reading = accounts
                .and_then(|list| list.iter().find(|a| a.get("instanceId").and_then(Value::as_str) == Some(cycle.account.as_str())))
                .and_then(|a| a.get("limits")?.get("windows")?.as_array()?.iter().find(|w| w.get("id").and_then(Value::as_str) == Some(cycle.window.as_str())));
            let window_label = usage_window_label(&cycle.window, reading.and_then(|w| w.get("kind")).and_then(Value::as_str), reading.and_then(|w| w.get("windowMinutes")).and_then(Value::as_f64));
            let source = cycle.key();
            let id = match &occurrence {
                Some(occurrence) => format!("limit:{occurrence}"),
                None => json!([source, cycle.resets_at, stage]).to_string(),
            };
            if let Some(known) = self.queue.get(&id) && (stage == "reset" || known.presentation.as_ref().and_then(|p| p.usage.first()).is_some_and(|u| u.resets_at == cycle.resets_at)) {
                continue;
            }
            let mut actions = vec![Action::new("providers", cadrega_i18n::t("common.open"), Act::OpenProviders(Some(cycle.account.clone()))).compact()];
            if stage != "reset" {
                actions.push(Action::new("mute", cadrega_i18n::t("shell.notch.mute"), Act::Mute(cycle.clone())));
            }
            let usage = if stage == "reset" { Vec::new() } else { vec![UsageRow { provider: cycle.provider.clone(), account: cycle.account.clone(), label: label.clone(), pct, window: cycle.window.clone(), window_label, resets_at: cycle.resets_at }] };
            let data = NoticeData {
                source: Some(source),
                count: Some(count.max(1)),
                topic: format!("limit-{stage}"),
                title,
                chat_name: Some(subject),
                sender: Some(Sender::Provider { provider: cycle.provider.clone(), account: Some(cycle.account.clone()), account_label: Some(label) }),
                usage,
                ..NoticeData::default()
            };
            let mut activity = notice_activity(data, Some(id), occurrence, actions);
            activity.receipt = receipt;
            activity.limit_cycle = Some(cycle);
            self.queue.push(activity, now);
        }
    }

    // ── A pass over what the window knows (NotchIsland.tsx `run`) ─────────────────

    /// Reads the window again: what stands, what just happened. `say_moments`: false while another
    /// surface of this window says them (its page, while it holds a call): they are not kept for later.
    pub fn feed(&mut self, feed: &Feed, say_moments: bool) {
        let now = feed.now;
        self.feed_locale = cadrega_i18n::locale_gen();
        self.dirty = false;
        if self.linked != feed.linked {
            self.linked = feed.linked;
            self.limits_dirty = true;
        }
        if !self.ready {
            return;
        }
        self.queue.settings = self.settings.clone();
        // An account needs the person, or a provider has several: their names are the catalog's.
        if !self.needs.is_empty() || self.usage.as_ref().and_then(|u| u.get("accounts")).and_then(Value::as_array).is_some_and(|a| a.len() > 1) {
            self.names_wanted = true;
        }
        self.facts.stopped.clear();
        for c in feed.conversations {
            let stopped = (c.state == RunState::Failed && c.resume.as_ref().and_then(|r| r.failure.as_ref()).is_some_and(|f| f.class == "usage_limit")) || c.orchestra_held.as_ref().is_some_and(|h| h.reason == "quota");
            if stopped {
                *self.facts.stopped.entry(words::instance_id(super::derive::provider_id(c.provider), c.provider_instance_id.as_deref())).or_default() += 1;
            }
        }
        let mut answer: Answer = self.deriver.update(&Input {
            now,
            orchestra_each: self.settings.orchestra_each,
            front: feed.front,
            conversations: feed.conversations,
            approvals: feed.approvals,
            online: feed.online,
            linked: feed.linked,
            updates: &self.updates,
            needs: &self.needs,
            account_names: &self.names,
            elsewhere: feed.elsewhere,
            reminders: feed.reminders,
            reminder_next: feed.reminder_next,
        });
        let dnd = self.settings.dnd_active(now);
        // What the settings no longer let be said leaves; under «Non disturbare» nothing arrives animated.
        let queued: Vec<(String, bool, Option<Identity>, bool)> = self
            .queue
            .activities()
            .iter()
            .map(|a| {
                let ended_call = !self.settings.enabled && matches!(&a.data, Data::Call(call) if call.phase == CallPhase::Ended);
                (a.id.clone(), !notification_allowed(a.topic(), &self.settings, now) || ended_call, a.receipt.clone(), dnd && a.presentation.is_some() && a.alert.is_some())
            })
            .collect();
        for (id, refused, receipt, calm) in queued {
            if refused {
                self.suppress(receipt);
                self.queue.remove(&id);
            } else if calm {
                self.queue.update(&id, Patch { alert: Some(Alert::Off), ..Patch::default() }, now);
            }
        }
        let (standing, refused): (Vec<Standing>, Vec<Standing>) = answer.standing.into_iter().partition(|s| notification_allowed(s.topic(), &self.settings, now));
        for s in &refused {
            self.suppress(standing_identity(s));
        }
        answer.standing = standing;
        let (moments, refused): (Vec<_>, Vec<_>) = answer.moments.into_iter().partition(|m| notification_allowed(&m.notice.topic, &self.settings, now));
        for m in &refused {
            self.suppress(moment_identity(m));
        }
        answer.moments = if say_moments { moments } else { Vec::new() };
        self.binder.apply(answer, &mut self.queue, now);
        for (ask, what) in std::mem::take(&mut self.binder.asks) {
            match what {
                Ask::Group { key, occurrence, cooldown, count } => {
                    let mut params = json!({ "key": key, "occurrence": occurrence, "consumer": self.consumer, "cooldown": cooldown });
                    if let Some(count) = count {
                        params["count"] = json!(count);
                    }
                    self.call(Pending::Group(ask), "notifications.group", params);
                }
                Ask::More { root, budget } => {
                    self.want(Pending::More(ask), Wanted::More { root, budget });
                }
            }
        }
        // Its one wake (the link's grace, the next reminder), and the end of «Non disturbare».
        // (One already past is this very pass: nothing more to wait for there.)
        self.feed_wake = [self.deriver.wake_at(), if dnd { self.settings.dnd_until } else { None }].into_iter().flatten().filter(|at| *at > now).min_by(f64::total_cmp);
    }

    // ── The host (Island.tsx) ────────────────────────────────────────────────────

    fn dispatch(&mut self, event: Event) {
        self.state = machine::reduce(std::mem::take(&mut self.state), event);
    }

    fn sync(&mut self, now: f64) {
        if self.queue.version() != self.synced {
            self.synced = self.queue.version();
            self.dispatch(Event::Sync { activities: self.queue.activities().to_vec(), now });
        }
    }

    /// Moves the island to `now`: what expired leaves, an alert's time ends, the window's sight
    /// and the layers over it are heard, the occurrence in front is admitted. `away`: the window
    /// is out of sight; `quiet`: a menu or a modal confirmation is open under it.
    pub fn step(&mut self, now: f64, away: bool, quiet: bool) {
        if self.retry_at.is_some_and(|at| at <= now) {
            self.retry_at = None;
            for settings in std::mem::take(&mut self.retrying) {
                if settings { self.settings_asked = false } else { self.versions_asked = false }
            }
        }
        self.limits_run(now);
        self.sync(now);
        // The clock: what expires leaves on time; the machine wakes when an alert's time is up.
        if self.queue.next_expiry().is_some_and(|at| at <= now) {
            self.queue.prune(now);
            self.sync(now);
        }
        if machine::next_wake(&self.state).is_some_and(|at| at <= now) {
            self.dispatch(Event::Tick { now });
        }
        if quiet != self.quiet {
            self.quiet = quiet;
            self.dispatch(Event::Quiet { on: quiet, now });
            if quiet && self.pointer_on {
                self.pointer_on = false;
                self.queue.release(HoldReason::Pointer, now);
            }
        }
        // Time stands still while the window is out of sight.
        let out_of_sight = away || quiet;
        if out_of_sight != self.out_of_sight {
            self.out_of_sight = out_of_sight;
            if out_of_sight {
                self.queue.hold(HoldReason::Hidden, now);
                self.dispatch(Event::Hold { now });
                self.hidden_held = true;
            } else if std::mem::take(&mut self.hidden_held) {
                self.queue.release(HoldReason::Hidden, now);
                if !self.pointer_on {
                    self.dispatch(Event::Release { now });
                }
            }
        }
        self.sync(now);
        let candidate = machine::view(&self.state);
        let admitted = self.admit(candidate.main.as_ref(), !out_of_sight, now);
        self.sync(now);
        let main = if admitted { machine::view(&self.state).main } else { None };
        self.queue.present(if out_of_sight { None } else { main.as_ref().map(|a| a.seq) }, now);
        // Seen: its card is open, or the pointer is on the island while it is in front.
        if let Some(main) = main.as_ref().filter(|_| !out_of_sight && (self.state.mode == Mode::Expanded || self.state.held)) {
            self.queue.mark_seen(&main.id, now);
        }
        self.sync(now);
        // Out of sight no button arms: its time in sight starts again when it is back.
        if out_of_sight {
            self.arming.values_mut().for_each(|seen| *seen = None);
        }
    }

    /// When the engine next needs to be moved by itself, or none: nothing polls. Only what is
    /// still to come: `step` has just moved it to `now`, and what it did not take then (a claim's
    /// retry with nothing left to claim, a grant held out of sight) waits for an answer or for
    /// the window's sight, which bring their own frame; asked for now, it would be asked for at
    /// every frame, forever.
    pub fn wake_at(&self, now: f64) -> Option<f64> {
        let admitted = self.permit.is_some() || !self.receipts || machine::view(&self.state).main.is_none_or(|a| a.receipt.is_none());
        let arming = self.arming.values().flatten().map(|seen| seen + ARM_MS);
        [
            self.queue.next_expiry(),
            if admitted { machine::next_wake(&self.state) } else { None },
            self.feed_wake,
            self.limits_wake,
            self.retry_at,
            self.reserve_at,
            self.permit.as_ref().map(|p| p.until),
            self.permit.as_ref().and_then(|p| p.confirm_at),
        ]
        .into_iter()
        .flatten()
        .chain(arming)
        .filter(|at| *at > now)
        .min_by(f64::total_cmp)
    }

    fn view(&self) -> machine::View {
        machine::view(&self.state)
    }

    /// Whether the occurrence in front may be drawn: not one still waiting for the ledger's grant.
    fn admitted(&self, main: &Activity, now: f64) -> bool {
        !self.receipts || main.receipt.is_none() || self.permit.as_ref().is_some_and(|p| p.seq == main.seq && p.until > now)
    }

    /// The pointer came onto the island, or left it: time stands still under it.
    pub fn pointer(&mut self, on: bool, now: f64) {
        if on == self.pointer_on || (on && self.quiet) {
            return;
        }
        self.pointer_on = on;
        if on {
            self.queue.hold(HoldReason::Pointer, now);
            self.dispatch(Event::Hold { now });
        } else {
            self.queue.release(HoldReason::Pointer, now);
            if !self.out_of_sight {
                self.dispatch(Event::Release { now });
            }
        }
        self.sync(now);
        self.dirty = true;
    }

    /// A press on the capsule's body: its card opens, or closes.
    pub fn toggle(&mut self, now: f64) {
        if self.view().main.is_some() {
            self.dispatch(Event::Toggle { id: None, now });
        }
    }

    /// A press beside the island while its card is open: it closes.
    pub fn outside(&mut self, now: f64) -> bool {
        if self.state.mode != Mode::Expanded {
            return false;
        }
        self.dispatch(Event::Collapse { now });
        true
    }

    /// «+N»: the next waiting activity comes in front.
    pub fn next(&mut self, now: f64) {
        let Some(main) = self.view().main else { return };
        let all = &self.state.activities;
        if all.len() < 2 {
            return;
        }
        let i = all.iter().position(|a| a.id == main.id).unwrap_or(0);
        let id = all[(i + 1) % all.len()].id.clone();
        self.dispatch(Event::Focus { id, now });
    }

    /// The one rule for every button: a press acts on what was drawn when it was pressed. `id` and
    /// `seq` are the occurrence the button was drawn for, `drawn` the action as it showed it. Gone,
    /// another occurrence, or an action that no longer shows the same: nothing runs. A button that
    /// answers (`guarded`) acts only once it has been in sight, unchanged, for `ARM_MS`. What runs
    /// is given back for the shell to do.
    pub fn press(&mut self, id: &str, seq: u64, drawn: &Action, slot: Slot, now: f64) -> Option<Act> {
        let current = self.queue.get(id).filter(|a| a.seq == seq)?.clone();
        if drawn.id == DISMISS {
            if current.dismissible {
                self.queue.dismiss(id);
                self.sync(now);
            }
            return None;
        }
        let action = current.actions.iter().find(|a| a.id == drawn.id)?;
        if action.disabled || action.face() != drawn.face() {
            return None;
        }
        if super::model::action_needs_arming(drawn.id) && !self.armed(&arm_key(id, seq, slot, drawn), now) {
            return None;
        }
        // «Rifiuta» and «Consenti» answer only the permission drawn there, while it still is.
        if let (Data::Ask(ask), Act::Resolve { .. }) = (&current.data, &drawn.run) && self.consent.get(&place(&ask.conversation_id)) != Some(&(ask.approval_id.clone(), ask.request.text())) {
            return None;
        }
        // An action that dismisses is the person closing it: the queue keeps that it was closed.
        if drawn.dismisses {
            self.queue.close(id);
        } else if drawn.collapses.unwrap_or(drawn.tone != ActionTone::Toggle) {
            self.dispatch(Event::Collapse { now });
        }
        self.sync(now);
        self.dirty = true;
        Some(drawn.run.clone())
    }

    /// What the person closed since the host last asked, for the limits' ledger (`queue.onClose`).
    pub fn take_closed(&mut self) {
        for a in std::mem::take(&mut self.queue.closed) {
            let (Some(row), Some(topic)) = (a.presentation.as_ref().and_then(|p| p.usage.first()), a.notification_topic.as_deref()) else { continue };
            if topic != "limit-near" && topic != "limit-reached" {
                continue;
            }
            let cycle = json!({ "provider": row.provider, "account": row.account, "label": row.label, "pct": row.pct, "window": row.window, "windowLabel": row.window_label, "resetsAt": row.resets_at, "stage": if topic == "limit-near" { "near" } else { "reached" } });
            self.call(Pending::Told, "notifications.dismiss", json!({ "cycle": cycle }));
        }
    }

    fn armed(&mut self, key: &str, now: f64) -> bool {
        if self.out_of_sight {
            return false;
        }
        match self.arming.get_mut(key) {
            // In sight now, and never seen in sight before this press: it arms from here.
            Some(seen @ None) => {
                *seen = Some(now);
                false
            }
            Some(Some(seen)) => now - *seen >= ARM_MS,
            None => false,
        }
    }

    // ── What shows now ───────────────────────────────────────────────────────────

    /// The island as it is to be drawn at `now`, in a column `room` px wide; none while nothing
    /// shows (nothing queued, making way, or the occurrence in front not yet the ledger's to say).
    pub fn shown(&mut self, now: f64, room: Option<f32>) -> Option<Shown> {
        let view = self.view();
        let main = view.main.filter(|main| !self.quiet && self.admitted(main, now))?;
        let mode = view.mode;
        let expanded = mode == Mode::Expanded;
        let waiting = self.queue.activities().len().saturating_sub(1);
        let in_sight = !self.out_of_sight;
        let mut drawn: Vec<String> = Vec::new();
        let mut button = |engine: &mut Engine, action: &Action, primary: bool, slot: Slot| {
            let key = arm_key(&main.id, main.seq, slot, action);
            // A button arms from the moment it is seen: drawn out of sight, from when it is seen.
            let seen = engine.arming.entry(key.clone()).or_insert(None);
            if in_sight && seen.is_none() {
                *seen = Some(now);
            }
            let armed = in_sight && seen.is_some_and(|at| now - at >= ARM_MS);
            drawn.push(key);
            let guarded = super::model::action_needs_arming(action.id);
            Button { action: action.clone(), slot, primary, guarded, armed: !guarded || armed }
        };
        let shown = match (&main.data, &main.presentation) {
            (Data::Call(call), _) => {
                let status = words::call_status(call, now);
                let time = match (call.phase, call.started_at) {
                    (CallPhase::Live, Some(started)) => Some(words::format_duration(now - started)),
                    _ => None,
                };
                let text = match time {
                    Some(time) => format!("{status} · {time}"),
                    None => status,
                };
                let buttons = main.actions.iter().enumerate().map(|(i, a)| button(self, a, i == 0, Slot::Card)).collect();
                Shown {
                    mode,
                    id: main.id.clone(),
                    seq: main.seq,
                    kind: main.kind,
                    severity: None,
                    label: main.label.clone(),
                    mark: Mark { sender: Sender::Cadrega, badge: None, ring: None, shown_key: format!("{}\u{0}{:?}", main.seq, call.phase) },
                    resting: 0,
                    line: Line::Text { subject: call.title.clone(), word: None, text: Some((text, None)) },
                    inline: None,
                    action: None,
                    waiting,
                    close: main.dismissible,
                    card: expanded.then(|| Card { buttons, ..Card::default() }),
                    by_alert: self.state.expanded_by == Some(ExpandedBy::Alert),
                }
            }
            (_, None) => return None,
            (data, Some(p)) => {
                // The kind's own words where the presentation's are not the ones to show.
                let (subject, word, text, detail) = match data {
                    Data::Later(later) => (cadrega_i18n::t("shell.notch.reminder").to_string(), None, Some(match &later.note { Some(note) => format!("{}: «{note}»", later.chat), None => later.chat.clone() }), p.detail.clone()),
                    Data::Update(update) => (update.provider.clone(), None, Some(words::update_text(update)), Some(words::update_body(update))),
                    _ => (p.subject.clone(), p.word.clone(), Some(p.text.clone()).filter(|t| !t.is_empty()), p.detail.clone()),
                };
                let line = if p.usage.is_empty() {
                    Line::Text { subject, word: word.clone().map(|w| (w, words::word_tone(p.severity))), text: text.clone().map(|t| (t, words::text_tone(p.severity))) }
                } else {
                    let alone = p.usage.len() == 1;
                    Line::Usage(
                        p.usage
                            .iter()
                            .map(|u| {
                                let (pct, rest) = words::usage_words(u, now, alone);
                                Segment { provider: u.provider.clone(), label: u.label.clone(), ticks: words::ticks(u.pct, p.limit_threshold), pct: pct.map(|pct| (pct, words::usage_level(u.pct, p.limit_threshold))), rest }
                            })
                            .collect(),
                    )
                };
                // The time left, from the queue's clock: none for what stays and for what has no clock.
                let stays = main.persistent || p.severity == Severity::Block;
                let ring = main.expires_at.filter(|_| !stays && mode != Mode::Minimal).map(|expires_at| {
                    let left_ms = (expires_at - self.queue.paused_at().unwrap_or(now)).max(0.);
                    Ring { left: words::ring_left(left_ms, p.life_ms), left_ms, running: self.queue.paused_at().is_none() }
                });
                let sender = if p.usage.len() > 1 { Sender::Usage } else { p.sender.clone() };
                let pcts: Vec<String> = p.usage.iter().map(|u| (u.pct.round() as i64).to_string()).collect();
                let shown_key = [main.seq.to_string(), match &line { Line::Text { subject, .. } => subject.clone(), Line::Usage(_) => p.subject.clone() }, word.unwrap_or_default(), text.unwrap_or_default(), p.count.to_string(), pcts.join("\u{0}")].join("\u{0}");
                // On the capsule, a permission short enough to be read whole in one line, and the
                // «Consenti» that answers it; otherwise the presentation's own compact action.
                let ask = match data {
                    Data::Ask(ask) => Some(ask),
                    _ => None,
                };
                let request_text = ask.map(|a| a.request.text()).unwrap_or_default();
                let inline = ask.filter(|_| !expanded && mode != Mode::Minimal).and_then(|a| {
                    let allow = main.actions.iter().find(|x| x.id == "allow" && !x.disabled)?;
                    (!a.question && a.request.fits && !request_text.is_empty() && !request_text.contains('\n') && request_text.encode_utf16().count() <= PILL_REQUEST_CHARS && fits_line(&request_text, room)).then(|| allow.clone())
                });
                let compact = inline.clone().or_else(|| {
                    let first = p.actions.iter().find(|a| a.compact && !a.disabled)?;
                    main.actions.iter().find(|a| a.id == first.id && !a.disabled).cloned()
                });
                let action = compact.filter(|_| mode == Mode::Compact).map(|a| button(self, &a, false, Slot::Line));
                let card = expanded.then(|| {
                    // The presentation's actions as the activity's own, in the presentation's order.
                    let mut ordered: Vec<&Action> = p.actions.iter().filter_map(|a| main.actions.iter().find(|x| x.id == a.id)).collect();
                    // «Apri e rispondi» opens the chat as «Apri» does: one of the two.
                    if ordered.iter().any(|a| a.id == "answer") {
                        ordered.retain(|a| a.id != "open");
                    }
                    let (request, request_cut) = match ask.filter(|a| !a.question && !request_text.is_empty()) {
                        Some(a) if a.request.whole => (a.request.parts.clone(), false),
                        Some(_) => (vec![(request_text.clone(), true)], true),
                        None => (Vec::new(), false),
                    };
                    let note = ask.filter(|a| !a.question).and_then(|a| {
                        if !a.request.whole {
                            Some(cadrega_i18n::t("shell.notch.longRequestDecideInThe").to_string())
                        } else if !a.request.fits {
                            Some(cadrega_i18n::t("shell.notch.containsInvisibleCharactersDecideIn").to_string())
                        } else {
                            None
                        }
                    });
                    Card {
                        detail: detail.clone().filter(|d| !d.is_empty()),
                        // A permission or a question has its request in place of the presentation's
                        // code (layer.tsx `Card`: `code: undefined` with a request): a question's
                        // words are not said again under the line as code.
                        code: p.code.clone().filter(|c| !c.is_empty() && ask.is_none()),
                        request,
                        request_cut,
                        note,
                        usage: p.usage.iter().map(|u| UseRow { provider: u.provider.clone(), label: u.label.clone(), pct: u.pct, level: words::usage_level(u.pct, p.limit_threshold), said: words::usage_detail(u, now) }).collect(),
                        buttons: ordered.iter().enumerate().map(|(i, a)| button(self, a, i == 0, Slot::Card)).collect(),
                    }
                });
                // What «Rifiuta» and «Consenti» may answer: this permission, as drawn here.
                if let Some(ask) = ask.filter(|_| in_sight && main.actions.iter().any(|a| a.id == "allow") && (expanded || inline.is_some())) {
                    self.consent.insert(place(&ask.conversation_id), (ask.approval_id.clone(), request_text.clone()));
                }
                Shown {
                    mode,
                    id: main.id.clone(),
                    seq: main.seq,
                    kind: main.kind,
                    severity: Some(p.severity),
                    label: main.label.clone(),
                    mark: Mark { sender, badge: words::badge_of(p.severity), ring, shown_key },
                    resting: if mode == Mode::Minimal { view.resting_count } else { 0 },
                    line,
                    inline: inline.map(|_| request_text),
                    action,
                    waiting,
                    close: p.dismissible,
                    card,
                    by_alert: self.state.expanded_by == Some(ExpandedBy::Alert),
                }
            }
        };
        self.arming.retain(|key, _| drawn.contains(key));
        Some(shown)
    }

    /// For the checks: the machine's mode and what is in front.
    #[cfg(test)]
    pub fn mode(&self) -> Mode {
        if self.quiet { Mode::Hidden } else { self.view().mode }
    }

    #[cfg(test)]
    pub fn front_id(&self) -> Option<String> {
        self.view().main.map(|a| a.id.clone())
    }
}

fn arm_key(id: &str, seq: u64, slot: Slot, action: &Action) -> String {
    let place = match slot {
        Slot::Line => "line",
        Slot::Card => "card",
    };
    format!("{id}#{seq}\u{0}{place}\u{0}{}", action.face())
}

/// Where a consent is drawn: the island's row for that chat.
fn place(conversation: &str) -> String {
    format!("notch:{conversation}")
}
