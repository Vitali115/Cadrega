//! How a chat's timeline window is filled: the timeline half of `Client`
//! (packages/client/src/index.ts: select, the pages before and after, the records and turns
//! kept, the events held back while a page loads, the lanes) and `LaneWindow` (lane.ts), as a
//! reducer with no I/O.
//!
//! What the TypeScript awaits is a numbered `Request` here: the caller sends it (to the core, or
//! the event stream for `Watch`) and hands back its answer with `answer`; the reducer goes on as
//! the TypeScript goes on after its `await`, and asks in the same order, so the numbers are the
//! same. Pushes arrive with `push` and are applied by `drain`, once a frame, as the web client's
//! `requestAnimationFrame` does. Time is given (`warm`, `answer`) where the TypeScript reads
//! `Date.now()`.
//!
//! Left out: the composer's context indicator (`reduceContext`), the outbox, approvals, the
//! sidebar's list of chats (only each chat's running run is kept, which the window protects),
//! folder leases and the other pushes the window does not read.
pub const PAGE_RETRY_MS: f64 = 2000.;

use crate::disclosure::CutSide;
use crate::items::{Merged, is_item_event, merge_item_event};
use crate::window::{Direction, Keep, TIMELINE_PAGE, TIMELINE_WINDOW, cut_runs, fit_window};
use cadrega_core_client::{Event, Item, Page, Push, SavedEvent, Turn, TurnStatus};
use indexmap::IndexMap;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// The last pages of chats kept to show at once, and how long one read needs no reading again.
pub const WARM_KEPT: usize = 8;
pub const WARM_FRESH: f64 = 3000.0;
/// Events held back while a page loads, in UTF-16 units of their JSON, before reading again.
pub const LOADING_BYTES: usize = 2_000_000;
/// Pushes waiting for a frame before the window is read again from a bootstrap.
pub const PENDING_PUSHES: usize = 200;

/// A moment no window has had yet (`Timeline::revision`): one clock for them all, so two windows
/// (the one in front and one made again after a reconnection, or one held apart to lay a chat
/// out ahead) never stand at the same revision by chance.
fn stamp() -> u64 {
    static CLOCK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    CLOCK.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

#[cfg(test)]
thread_local! {
    /// How many `drain`s got past their first line (the tests' count: one with nothing pushed
    /// must do no work at all).
    static DRAINS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// The event stream follows this conversation ("" none); answered once it does.
    Watch { conversation: String },
    Page { conversation: String, scope: String, before: Option<u64>, after: Option<u64> },
    Executions { conversation: String },
    Scopes { client_id: String, conversation: String, scopes: Vec<String> },
    Bootstrap,
}

impl Command {
    /// As the TypeScript sends it (`Watch` is the transport's, not a command).
    pub fn to_json(&self) -> Value {
        match self {
            Command::Watch { conversation } => json!({ "method": "watch", "conversationId": conversation }),
            Command::Page { conversation, scope, before, after } => {
                let mut page = json!({ "method": "timeline.page", "conversationId": conversation, "scope": scope, "limit": TIMELINE_PAGE, "wholeRuns": true });
                if let Some(before) = before {
                    page["before"] = json!(before);
                }
                if let Some(after) = after {
                    page["after"] = json!(after);
                }
                page
            }
            Command::Executions { conversation } => json!({ "method": "executions.list", "conversationId": conversation }),
            Command::Scopes { client_id, conversation, scopes } => json!({ "method": "events.scopes", "clientId": client_id, "conversationId": conversation, "scopes": scopes }),
            Command::Bootstrap => json!({ "method": "bootstrap" }),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub id: u64,
    pub command: Command,
}

/// Where an error of a select goes: to its caller, or to the window's `error`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Origin {
    Caller,
    Error,
}

#[derive(Debug, Clone)]
enum Waiting {
    SelectWatch { generation: u64, id: String, same: bool, origin: Origin },
    SelectPage { generation: u64, id: String, same: bool, origin: Origin },
    Executions { generation: u64 },
    Older { generation: u64 },
    Newer { generation: u64 },
    Warm { id: String, rest: Vec<String> },
    Bootstrap { serial: u64 },
    Scopes { open: Option<Opening> },
    Lane { scope: String, serial: u64, generation: u64, direction: Direction },
    /// A lane closed before its page was asked: the TypeScript still asks for it.
    Orphan,
}

/// A lane to open once the core knows of it: the one made then, by its serial, kept or not.
#[derive(Debug, Clone)]
struct Opening {
    scope: String,
    serial: u64,
    conversation: String,
}

/// The numbered requests of a window and its lanes.
#[derive(Debug, Clone, Default)]
pub struct Requests {
    next: u64,
    pub out: Vec<Request>,
    waiting: HashMap<u64, Waiting>,
}

impl Requests {
    fn ask(&mut self, command: Command, waiting: Waiting) -> u64 {
        self.next += 1;
        self.out.push(Request { id: self.next, command });
        self.waiting.insert(self.next, waiting);
        self.next
    }
}

/// One agent's timeline: the same bounded, sliding window as the root chat, with its own
/// records, cursors and layout clock, fed only by the events of its scope.
#[derive(Debug, Clone)]
pub struct LaneWindow {
    pub conversation: String,
    pub scope: String,
    serial: u64,
    pub ids: Vec<String>,
    pub items: IndexMap<String, Item>,
    /// Structure only: starts, metadata and completion.
    pub layout: u64,
    pub before: Option<u64>,
    pub after: Option<u64>,
    pub live: bool,
    pub error: Option<String>,
    pub cut: IndexMap<String, CutSide>,
    pub window: usize,
    pub follow_tail: bool,
    loading: bool,
    buffer: Vec<SavedEvent>,
    buffer_bytes: usize,
    generation: u64,
    paging: bool,
}

impl LaneWindow {
    fn new(conversation: String, scope: String, serial: u64) -> Self {
        LaneWindow {
            conversation,
            scope,
            serial,
            ids: Vec::new(),
            items: IndexMap::new(),
            layout: 0,
            before: None,
            after: None,
            live: true,
            error: None,
            cut: IndexMap::new(),
            window: TIMELINE_WINDOW,
            follow_tail: true,
            loading: false,
            buffer: Vec::new(),
            buffer_bytes: 0,
            generation: 0,
            paging: false,
        }
    }

    fn page_command(&self, before: Option<u64>, after: Option<u64>) -> Command {
        Command::Page { conversation: self.conversation.clone(), scope: self.scope.clone(), before, after }
    }

    fn open(&mut self, requests: &mut Requests) {
        self.generation += 1;
        self.loading = true;
        self.buffer.clear();
        self.buffer_bytes = 0;
        self.follow_tail = true;
        self.live = true;
        let waiting = Waiting::Lane { scope: self.scope.clone(), serial: self.serial, generation: self.generation, direction: Direction::Latest };
        requests.ask(self.page_command(None, None), waiting);
    }

    /// The lane's tail again.
    pub fn latest(&mut self, requests: &mut Requests) {
        self.open(requests);
    }

    pub fn older(&mut self, requests: &mut Requests) {
        let Some(before) = self.before.filter(|_| !self.paging && !self.loading) else { return };
        self.paging = true;
        let waiting = Waiting::Lane { scope: self.scope.clone(), serial: self.serial, generation: self.generation, direction: Direction::Older };
        requests.ask(self.page_command(Some(before), None), waiting);
    }

    pub fn newer(&mut self, requests: &mut Requests) {
        let Some(after) = self.after.filter(|_| !self.paging && !self.loading) else { return };
        self.paging = true;
        self.loading = true;
        let waiting = Waiting::Lane { scope: self.scope.clone(), serial: self.serial, generation: self.generation, direction: Direction::Newer };
        requests.ask(self.page_command(None, Some(after)), waiting);
    }

    fn answered(&mut self, generation: u64, direction: Direction, answer: Result<Page, String>, requests: &mut Requests) {
        let current = generation == self.generation;
        match direction {
            Direction::Latest => {
                match answer {
                    Ok(page) if current => self.merge_page(&page, Direction::Latest),
                    Err(error) if current => self.error = Some(cadrega_i18n::tf("shell.worklog.errorDetail", &[("error", &(error).to_string())])),
                    _ => {}
                }
                if current {
                    self.loading = false;
                    let buffered = std::mem::take(&mut self.buffer);
                    self.buffer_bytes = 0;
                    self.apply(buffered, requests);
                }
            }
            Direction::Older => {
                if let (Ok(page), true) = (&answer, current) {
                    self.merge_page(page, Direction::Older);
                }
                self.paging = false;
            }
            Direction::Newer => {
                if current && let Ok(page) = &answer {
                    self.merge_page(page, Direction::Newer);
                }
                self.paging = false;
                if current {
                    self.loading = false;
                    let buffered = std::mem::take(&mut self.buffer);
                    self.buffer_bytes = 0;
                    self.apply(buffered, requests);
                }
            }
        }
    }

    fn merge_page(&mut self, page: &Page, direction: Direction) {
        if direction == Direction::Latest {
            self.items.clear();
        }
        for item in &page.items {
            match self.items.get_mut(&item.id) {
                None => {
                    self.items.insert(item.id.clone(), item.clone());
                }
                Some(existing) if existing.seq < item.seq => *existing = item.clone(),
                Some(_) => {}
            }
        }
        let all = sorted(&self.items);
        let range = fit_window(&all, if direction == Direction::Older { Keep::Head } else { Keep::Tail }, self.window, None);
        let kept: Vec<&Item> = all[range].to_vec();
        let keep: HashSet<&str> = kept.iter().map(|i| i.id.as_str()).collect();
        let trimmed = all.len() > kept.len();
        let (first, last) = (kept.first().map(|i| i.order), kept.last().map(|i| i.order));
        let cut = cut_runs(&self.cut, page, direction, &kept);
        let ids: Vec<String> = kept.iter().map(|i| i.id.clone()).collect();
        let gone: Vec<String> = self.items.keys().filter(|id| !keep.contains(id.as_str())).cloned().collect();
        for id in gone {
            self.items.shift_remove(&id);
        }
        if direction == Direction::Newer {
            if trimmed {
                self.before = first;
            }
            self.after = page.after;
        } else {
            self.before = page.before;
            if direction == Direction::Latest {
                self.after = None;
            } else if trimmed {
                self.after = last;
            }
        }
        self.live = self.after.is_none();
        self.cut = cut;
        self.ids = ids;
        self.layout += 1;
    }

    /// Events of this scope, in journal order, already batched by the window's frame.
    fn apply(&mut self, events: Vec<SavedEvent>, requests: &mut Requests) {
        if events.is_empty() {
            return;
        }
        if self.loading {
            for e in events {
                self.buffer_bytes += e.json_len;
                self.buffer.push(e);
            }
            if self.buffer_bytes > LOADING_BYTES {
                self.open(requests);
            }
            return;
        }
        let mut changed: IndexMap<String, Item> = IndexMap::new();
        let mut ids = self.ids.clone();
        let (mut ids_changed, mut layout_changed) = (false, false);
        for e in &events {
            let id = e.item_id().unwrap_or_default().to_owned();
            let merged = merge_item_event(changed.get(&id).or_else(|| self.items.get(&id)), e);
            let merged = match merged {
                Merged::Stale | Merged::Missing => continue,
                Merged::Resync => {
                    self.open(requests);
                    return;
                }
                Merged::Item(item) => *item,
            };
            match &e.event {
                Event::ItemStart(_) => {
                    if !self.live {
                        continue;
                    }
                    if !self.items.contains_key(&id) {
                        self.items.insert(id.clone(), merged.clone());
                        ids.push(id.clone());
                        ids_changed = true;
                    }
                }
                Event::ItemUpdate(_) | Event::ItemComplete(_) => layout_changed = true,
                _ => {}
            }
            changed.insert(id, merged);
        }
        for (id, item) in changed {
            if let Some(slot) = self.items.get_mut(&id) {
                *slot = item;
            }
        }
        if ids_changed {
            // As in the chat: old runs leave only while the view follows the tail.
            if ids.len() > self.window && self.follow_tail {
                let all: Vec<&Item> = ids.iter().map(|id| &self.items[id]).collect();
                let protect = all.last().map(|i| i.run_id.clone());
                let range = fit_window(&all, Keep::Tail, self.window, protect.as_deref());
                if range.len() < all.len() {
                    let kept: Vec<String> = all[range].iter().map(|i| i.id.clone()).collect();
                    let first = self.items[&kept[0]].order;
                    let keep: HashSet<&String> = kept.iter().collect();
                    let gone: Vec<String> = ids.iter().filter(|id| !keep.contains(id)).cloned().collect();
                    for id in gone {
                        self.items.shift_remove(&id);
                    }
                    ids = kept;
                    self.before = Some(first);
                }
            }
            self.ids = ids;
        }
        if layout_changed {
            self.layout += 1;
        }
    }

    fn dispose(&mut self) {
        self.generation += 1;
        self.items.clear();
        self.ids.clear();
        self.buffer.clear();
    }
}

fn sorted(items: &IndexMap<String, Item>) -> Vec<&Item> {
    let mut all: Vec<&Item> = items.values().collect();
    all.sort_by_key(|i| i.order);
    all
}

/// A chat's timeline window, as the web client keeps it.
#[derive(Debug, Clone)]
pub struct Timeline {
    /// Records kept in memory; whole runs leave past it.
    pub window: usize,
    /// The view follows the tail. Only then does a full window let old runs go as the live turn
    /// grows; a reader elsewhere keeps everything, and the live turn keeps arriving.
    pub follow_tail: bool,
    /// This window's connection, for `events.scopes`.
    pub client_id: Option<String>,
    pub ids: Vec<String>,
    pub items: IndexMap<String, Item>,
    /// By run.
    pub turns: IndexMap<String, Turn>,
    /// WorkspaceDiff by run (None: asked for, not known).
    pub diffs: IndexMap<String, Option<Value>>,
    pub before: Option<u64>,
    /// Newer records exist past the loaded window: it has slid away from the tail.
    pub after: Option<u64>,
    pub live: bool,
    /// Runs the window holds only in part, and which end of them is missing.
    pub cut: IndexMap<String, CutSide>,
    /// ExecutionSummary of the open conversation, kept whole.
    pub executions: Vec<Value>,
    /// Layout changes only: text growing never moves it.
    pub layout: u64,
    /// Moves when the chat in front gains an image.
    pub media_revision: u64,
    /// Moves whenever what the window shows may have changed: its records (their text growing
    /// too), turns, agents, lanes, its shape. A frame that finds it where it was knows that none
    /// of the records it reads changed (native.rs reads every block's signature again only
    /// then). A stamp (`stamp`), never repeated by another window.
    pub revision: u64,
    pub error: Option<String>,
    /// Errors the TypeScript throws to the caller of select, older and newer.
    pub thrown: Vec<String>,
    pub lanes: IndexMap<String, LaneWindow>,
    pub requests: Requests,
    active: String,
    generation: u64,
    loading: bool,
    loading_events: Vec<SavedEvent>,
    loading_bytes: usize,
    paging: bool,
    pending: Vec<Push>,
    lane_holds: HashMap<String, usize>,
    lane_serial: u64,
    warm_pages: IndexMap<String, Page>,
    warmed_at: HashMap<String, f64>,
    /// Each chat's running run, from bootstrap and `conversation` events.
    runs: IndexMap<String, Option<String>>,
    conversation_pushes: HashMap<String, u64>,
    conversation_serial: u64,
    read: PageRead,
}

/// Bound to the selected root window. Stream outcomes advance only together with
/// the events the window drains. A reset fences the old page, even while its RPC travels.
#[derive(Clone, Copy, Debug)]
enum PageRead {
    FreshRequired,
    Uncommitted,
    RetryAt(f64),
    Loading(u64),
    Ready { page: u64, through: u64 },
}

impl Default for Timeline {
    fn default() -> Self {
        Timeline::new(None)
    }
}

impl Timeline {
    pub fn new(client_id: Option<String>) -> Self {
        Timeline {
            window: TIMELINE_WINDOW,
            follow_tail: true,
            client_id,
            ids: Vec::new(),
            items: IndexMap::new(),
            turns: IndexMap::new(),
            diffs: IndexMap::new(),
            before: None,
            after: None,
            live: true,
            cut: IndexMap::new(),
            executions: Vec::new(),
            layout: 0,
            media_revision: 0,
            revision: stamp(),
            error: None,
            thrown: Vec::new(),
            lanes: IndexMap::new(),
            requests: Requests::default(),
            active: String::new(),
            generation: 0,
            loading: false,
            loading_events: Vec::new(),
            loading_bytes: 0,
            paging: false,
            pending: Vec::new(),
            lane_holds: HashMap::new(),
            lane_serial: 0,
            warm_pages: IndexMap::new(),
            warmed_at: HashMap::new(),
            runs: IndexMap::new(),
            conversation_pushes: HashMap::new(),
            conversation_serial: 0,
            read: PageRead::FreshRequired,
        }
    }

    /// The conversation in front ("" for a new chat).
    pub fn selected(&self) -> &str {
        &self.active
    }

    /// Distinguishes a return to the same conversation from its previous selection.
    pub fn selection_generation(&self) -> u64 {
        self.generation
    }

    /// The latest committed ending in the selected page and its applied stream.
    pub fn displayed_outcome(&self) -> Option<u64> {
        match self.read { PageRead::Ready { through, .. } => Some(through), _ => None }
    }

    /// The selected latest page's own marker, before later stream outcomes.
    pub fn page_outcome(&self) -> Option<u64> {
        match self.read { PageRead::Ready { page, .. } => Some(page), _ => None }
    }

    /// Called by a placed front. Only the selected chat can retry, at most once per deadline.
    pub fn retry_latest(&mut self, front: &str, now: f64) -> Option<f64> {
        let PageRead::RetryAt(at) = self.read else { return None };
        if front != self.active || front.is_empty() { return None; }
        if now < at { return Some(at); }
        self.latest();
        None
    }

    pub fn invalidate_read(&mut self) { self.read = PageRead::FreshRequired; }

    /// The transport was retired. Keep the displayed rows, release every pending request.
    pub fn disconnect(&mut self) {
        self.invalidate_read();
        self.requests.waiting.clear();
        self.requests.out.clear();
        self.paging = false;
    }

    pub fn discard(&mut self, id: u64) {
        self.requests.waiting.remove(&id);
    }

    /// A select's page is on its way: the window is not the chat's yet (or not its latest).
    pub fn loading(&self) -> bool {
        self.loading
    }

    /// A page before or after the window is on its way (`older`, `newer`).
    pub fn paging(&self) -> bool {
        self.paging
    }

    /// The records in the window, in order.
    pub fn records(&self) -> Vec<&Item> {
        self.ids.iter().filter_map(|id| self.items.get(id)).collect()
    }

    /// Requests made since the last call, to send.
    pub fn take_requests(&mut self) -> Vec<Request> {
        std::mem::take(&mut self.requests.out)
    }

    fn active_run(&self) -> Option<String> {
        self.runs.get(&self.active).cloned().flatten()
    }

    /// Another conversation in front, or the same one's latest page.
    pub fn select(&mut self, id: &str) {
        self.select_from(id, Origin::Caller);
    }

    fn select_from(&mut self, id: &str, origin: Origin) {
        // Returning to the tail of the open conversation keeps the old window on screen until
        // the latest page replaces it.
        let same = !id.is_empty() && id == self.active;
        self.revision = stamp();
        self.read = PageRead::Loading(0);
        self.active = id.to_owned();
        self.paging = false;
        self.generation += 1;
        if !same {
            // Images that came while another chat was in front are read again.
            self.media_revision += 1;
            self.follow_tail = true;
            self.live = true;
            self.items.clear();
            self.turns.clear();
            self.diffs.clear();
            self.ids.clear();
            self.before = None;
            self.after = None;
            self.cut.clear();
            self.executions.clear();
            for lane in self.lanes.values_mut() {
                lane.dispose();
            }
            self.lanes.clear();
            self.lane_holds.clear();
            // A chat read a moment ago shows at once; the fresh page follows.
            if let Some(warm) = self.warm_pages.get(id).cloned().filter(|_| !id.is_empty()) {
                self.merge_page(&warm, Direction::Latest);
            }
        }
        self.loading = !id.is_empty();
        self.loading_events.clear();
        self.loading_bytes = 0;
        let generation = self.generation;
        self.requests.ask(Command::Watch { conversation: id.to_owned() }, Waiting::SelectWatch { generation, id: id.to_owned(), same, origin });
    }

    /// Back to the live tail of the open conversation.
    pub fn latest(&mut self) {
        let active = self.active.clone();
        self.select(&active);
    }

    /// Whether a chat's latest page is held from a read ahead.
    pub fn has_warm(&self, id: &str) -> bool {
        self.warm_pages.contains_key(id)
    }

    /// When a chat's page held from a read ahead was read (ms), if one is.
    pub fn warm_at(&self, id: &str) -> Option<f64> {
        self.warm_pages.contains_key(id).then(|| self.warmed_at.get(id).copied().unwrap_or(0.0))
    }

    /// The window `select` shows at once for `id` from its page read ahead, as a timeline
    /// apart that asks nothing: what a view lays out before the chat comes in front. None
    /// when no page is held.
    pub fn warm_window(&self, id: &str) -> Option<Timeline> {
        let page = self.warm_pages.get(id)?;
        let mut window = Timeline::new(self.client_id.clone());
        window.active = id.to_owned();
        window.merge_page(page, Direction::Latest);
        Some(window)
    }

    /// Reads the latest page of chats that may come in front next, unless just read.
    pub fn warm(&mut self, ids: &[String], now: f64) {
        self.warm_from(ids.to_vec(), now);
    }

    /// Reads a chat's latest page again whatever its age, the chat selected or not: what a view
    /// shows of a chat it does not follow (the shell's side chats in the Panoramica, pictured
    /// from their page) is brought up to date by one read, when the view says so.
    pub fn warm_now(&mut self, id: &str) {
        if id.is_empty() {
            return;
        }
        let command = Command::Page { conversation: id.to_owned(), scope: "root".into(), before: None, after: None };
        self.requests.ask(command, Waiting::Warm { id: id.to_owned(), rest: Vec::new() });
    }

    fn warm_from(&mut self, mut ids: Vec<String>, now: f64) {
        while !ids.is_empty() {
            let id = ids.remove(0);
            if id.is_empty() || id == self.active || now - self.warmed_at.get(&id).copied().unwrap_or(0.0) < WARM_FRESH {
                continue;
            }
            let command = Command::Page { conversation: id.clone(), scope: "root".into(), before: None, after: None };
            self.requests.ask(command, Waiting::Warm { id, rest: ids });
            return;
        }
    }

    fn remember_page(&mut self, id: &str, page: Page, now: f64) {
        self.warm_pages.shift_remove(id);
        self.warm_pages.insert(id.to_owned(), page);
        self.warmed_at.insert(id.to_owned(), now);
        while self.warm_pages.len() > WARM_KEPT {
            let (oldest, _) = self.warm_pages.shift_remove_index(0).unwrap();
            self.warmed_at.remove(&oldest);
        }
    }

    pub fn older(&mut self) {
        let Some(before) = self.before.filter(|b| *b != 0) else { return };
        if self.active.is_empty() || self.paging || self.loading {
            return;
        }
        self.paging = true;
        let command = Command::Page { conversation: self.active.clone(), scope: "root".into(), before: Some(before), after: None };
        self.requests.ask(command, Waiting::Older { generation: self.generation });
    }

    /// Slides a detached window forward; at the tail it rejoins the live turn.
    pub fn newer(&mut self) {
        let Some(after) = self.after.filter(|a| *a != 0) else { return };
        if self.active.is_empty() || self.paging || self.loading {
            return;
        }
        self.paging = true;
        // As in select: what the core saves after this read arrives as events.
        self.loading = true;
        let command = Command::Page { conversation: self.active.clone(), scope: "root".into(), before: None, after: Some(after) };
        self.requests.ask(command, Waiting::Newer { generation: self.generation });
    }

    /// A view takes a lane, opening it the first time; each `lane` wants its `close_lane`.
    pub fn lane(&mut self, scope: &str) {
        if !self.lanes.contains_key(scope) {
            self.revision = stamp();
            self.lane_serial += 1;
            self.lanes.insert(scope.to_owned(), LaneWindow::new(self.active.clone(), scope.to_owned(), self.lane_serial));
            let open = Some(Opening { scope: scope.to_owned(), serial: self.lane_serial, conversation: self.active.clone() });
            if !self.sync_scopes(open.clone()) {
                self.open_lane(open);
            }
        }
        *self.lane_holds.entry(scope.to_owned()).or_default() += 1;
    }

    /// A view lets a lane go; the last one to go closes it.
    pub fn close_lane(&mut self, scope: &str) {
        if !self.lanes.contains_key(scope) {
            return;
        }
        let holds = self.lane_holds.get(scope).copied().unwrap_or(1).saturating_sub(1);
        if holds > 0 {
            self.lane_holds.insert(scope.to_owned(), holds);
            return;
        }
        self.lane_holds.remove(scope);
        if let Some(mut lane) = self.lanes.shift_remove(scope) {
            lane.dispose();
            self.revision = stamp();
        }
        self.sync_scopes(None);
    }

    pub fn lane_older(&mut self, scope: &str) {
        if let Some(lane) = self.lanes.get_mut(scope) {
            lane.older(&mut self.requests);
        }
    }

    pub fn lane_newer(&mut self, scope: &str) {
        if let Some(lane) = self.lanes.get_mut(scope) {
            lane.newer(&mut self.requests);
        }
    }

    /// Asks the core for the open lanes' events; false when there is nothing to ask with.
    fn sync_scopes(&mut self, open: Option<Opening>) -> bool {
        let Some(client_id) = self.client_id.clone().filter(|_| !self.active.is_empty()) else { return false };
        let command = Command::Scopes { client_id, conversation: self.active.clone(), scopes: self.lanes.keys().cloned().collect() };
        self.requests.ask(command, Waiting::Scopes { open });
        true
    }

    fn open_lane(&mut self, open: Option<Opening>) {
        let Some(Opening { scope, serial, conversation }) = open else { return };
        match self.lanes.get_mut(&scope).filter(|lane| lane.serial == serial) {
            Some(lane) => lane.open(&mut self.requests),
            // The TypeScript opens the lane it made, kept or not: its page is read for nothing.
            None => {
                let command = Command::Page { conversation, scope, before: None, after: None };
                self.requests.ask(command, Waiting::Orphan);
            }
        }
    }

    /// A push from the event stream. The window's own are applied on the next `drain`.
    pub fn push(&mut self, push: Push) {
        match &push {
            Push::Reset => {
                // A new connection: what was pushed meanwhile is lost; read everything again.
                self.refresh();
                return;
            }
            Push::Executions(executions) => {
                if executions.conversation_id == self.active {
                    self.executions = executions.executions.clone();
                    self.revision = stamp();
                }
                return;
            }
            Push::WorkspaceChanged(_)
            | Push::Usage(_)
            | Push::Workspace(_)
            | Push::Sidebar(_)
            | Push::Appearance(_)
            | Push::Accounts { .. }
            | Push::PullRequests(_)
            | Push::BotPulse(_) => return,
            _ => {}
        }
        self.pending.push(push);
        if self.pending.len() > PENDING_PUSHES {
            self.pending.clear();
            self.refresh();
        }
    }

    /// What `bootstrap` answers is the chats' (`State`'s); the window reads it again after.
    fn refresh(&mut self) {
        self.invalidate_read();
        // One still waiting to be sent answers for this one too. The TypeScript's leave as they
        // are asked; here they wait for a frame, and with none (the window out of sight while a
        // turn streams) one more was asked at every 200 pushes, to leave by the hundred, all at
        // once, when the window came back.
        if self.requests.out.iter().any(|r| r.command == Command::Bootstrap) {
            return;
        }
        let serial = self.conversation_serial;
        self.requests.ask(Command::Bootstrap, Waiting::Bootstrap { serial });
    }

    /// The answer to a request, `now` being when it came.
    pub fn answer(&mut self, id: u64, answer: Result<Value, String>, now: f64) {
        let Some(waiting) = self.requests.waiting.remove(&id) else { return };
        let page = |answer: Result<Value, String>| answer.and_then(|value| serde_json::from_value::<Page>(value).map_err(|e| e.to_string()));
        match waiting {
            Waiting::SelectWatch { generation, id, same, origin } => match answer {
                Err(error) => {
                    if generation == self.generation {
                        self.failed_select(origin, error, now);
                    }
                }
                Ok(_) => {
                    if generation != self.generation || id.is_empty() {
                        return;
                    }
                    let command = Command::Page { conversation: id.clone(), scope: "root".into(), before: None, after: None };
                    self.requests.ask(command, Waiting::SelectPage { generation, id, same, origin });
                }
            },
            Waiting::SelectPage { generation, id, same, origin } => {
                if generation != self.generation {
                    return;
                }
                match page(answer) {
                    Err(error) => self.failed_select(origin, error, now),
                    Ok(page) => {
                        let marker = page.state.as_ref().map(|state| state.outcome);
                        self.merge_page(&page, Direction::Latest);
                        if let PageRead::Loading(streamed) = self.read {
                            self.read = match marker {
                                Some(page) => PageRead::Ready { page, through: page.max(streamed) },
                                None if streamed > 0 => PageRead::RetryAt(now + PAGE_RETRY_MS),
                                None => PageRead::Uncommitted,
                            };
                        }
                        self.remember_page(&id, page, now);
                        self.replay_loading();
                        self.requests.ask(Command::Executions { conversation: id }, Waiting::Executions { generation });
                        if same && !self.lanes.is_empty() {
                            self.sync_scopes(None);
                        }
                    }
                }
            }
            Waiting::Executions { generation } => {
                if generation != self.generation {
                    return;
                }
                match answer {
                    Ok(Value::Array(list)) => self.executions = list,
                    Ok(other) => self.executions = vec![other],
                    Err(error) => self.set_error(error),
                }
                self.revision = stamp();
            }
            Waiting::Older { generation } => {
                if generation == self.generation { self.paging = false; }
                match page(answer) {
                    Ok(page) if generation == self.generation => self.merge_page(&page, Direction::Older),
                    Ok(_) => {}
                    Err(error) => self.thrown.push(error),
                }
            }
            Waiting::Newer { generation } => {
                let current = generation == self.generation;
                if current { self.paging = false; }
                match page(answer) {
                    Ok(page) if current => {
                        self.merge_page(&page, Direction::Newer);
                        self.replay_loading();
                    }
                    Ok(_) => {}
                    Err(error) => {
                        if current {
                            self.replay_loading();
                        }
                        self.thrown.push(error);
                    }
                }
            }
            Waiting::Warm { id, rest } => {
                if let Ok(page) = page(answer) {
                    self.remember_page(&id, page, now);
                }
                self.warm_from(rest, now);
            }
            Waiting::Bootstrap { serial } => match answer {
                Err(error) => self.set_error(error),
                Ok(snapshot) => {
                    // A chat pushed while the snapshot was on its way keeps the pushed copy.
                    let pushed: HashSet<String> = self.conversation_pushes.iter().filter(|(_, s)| **s > serial).map(|(id, _)| id.clone()).collect();
                    let mut runs: IndexMap<String, Option<String>> = self.runs.iter().filter(|(id, _)| pushed.contains(*id)).map(|(k, v)| (k.clone(), v.clone())).collect();
                    for c in snapshot.get("conversations").and_then(Value::as_array).into_iter().flatten() {
                        let Some(id) = c.get("id").and_then(Value::as_str) else { continue };
                        if !pushed.contains(id) {
                            runs.insert(id.to_owned(), c.get("runId").and_then(Value::as_str).map(str::to_owned));
                        }
                    }
                    self.runs = runs;
                    if !self.active.is_empty() {
                        let active = self.active.clone();
                        self.select_from(&active, Origin::Error);
                    }
                }
            },
            Waiting::Scopes { open } => {
                if let Err(error) = answer {
                    self.set_error(error);
                }
                self.open_lane(open);
            }
            Waiting::Lane { scope, serial, generation, direction } => {
                let page = page(answer);
                if let Some(lane) = self.lanes.get_mut(&scope).filter(|lane| lane.serial == serial) {
                    lane.answered(generation, direction, page, &mut self.requests);
                    self.revision = stamp();
                }
            }
            Waiting::Orphan => {}
        }
    }

    /// This selection's read failed: its loading ends, as a failed newer page's does, so what
    /// was held back applies and live events come in until the next read brings the page.
    fn failed_select(&mut self, origin: Origin, error: String, now: f64) {
        if matches!(self.read, PageRead::Loading(_)) { self.read = PageRead::RetryAt(now + PAGE_RETRY_MS); }
        self.replay_loading();
        self.fail(origin, error);
    }

    fn fail(&mut self, origin: Origin, error: String) {
        match origin {
            Origin::Caller => self.thrown.push(error),
            Origin::Error => self.set_error(error),
        }
    }

    /// `error.set(String(error))`: an Error's text, as the web client keeps it.
    fn set_error(&mut self, message: String) {
        self.error = Some(cadrega_i18n::tf("shell.worklog.errorMessage", &[("message", &(message).to_string())]));
    }

    fn replay_loading(&mut self) {
        self.loading = false;
        // Held back while the page loaded, so older than anything still waiting for a frame:
        // first, or a newer event would be applied before it and it would then be dropped as stale.
        let events = std::mem::take(&mut self.loading_events);
        self.pending.insert(0, Push::Events(events));
        self.loading_bytes = 0;
        self.drain();
    }

    fn merge_page(&mut self, page: &Page, direction: Direction) {
        let older = direction == Direction::Older;
        if direction == Direction::Latest {
            // Records still in the new page keep their place (a warm page replaced by the
            // fresh one redraws only what changed); the others go.
            let present: HashSet<&str> = page.items.iter().map(|i| i.id.as_str()).collect();
            self.items.retain(|id, _| present.contains(id.as_str()));
        }
        for diff in page.diffs.iter().flatten() {
            self.set_diff(diff);
        }
        for turn in page.turns.iter().flatten() {
            match self.turns.get_mut(&turn.run_id) {
                None => {
                    self.turns.insert(turn.run_id.clone(), turn.clone());
                }
                Some(existing) if existing.end_seq.unwrap_or(0) <= turn.end_seq.unwrap_or(0) => {
                    let mut next = turn.clone();
                    if existing.phase_seq.unwrap_or(0) > turn.phase_seq.unwrap_or(0) {
                        next.phase = existing.phase;
                        next.phase_seq = existing.phase_seq;
                    }
                    *existing = next;
                }
                Some(_) => {}
            }
        }
        for item in &page.items {
            match self.items.get_mut(&item.id) {
                None => {
                    self.items.insert(item.id.clone(), item.clone());
                }
                Some(existing) if existing.seq < item.seq => *existing = item.clone(),
                Some(_) => {}
            }
        }
        let protect = self.active_run();
        let all = sorted(&self.items);
        let range = fit_window(&all, if older { Keep::Head } else { Keep::Tail }, self.window, protect.as_deref());
        let kept: Vec<Item> = all[range].iter().map(|i| (*i).clone()).collect();
        let trimmed = all.len() > kept.len();
        let kept_refs: Vec<&Item> = kept.iter().collect();
        let cut = cut_runs(&self.cut, page, direction, &kept_refs);
        let keep: HashSet<&str> = kept.iter().map(|i| i.id.as_str()).collect();
        self.items.retain(|id, _| keep.contains(id.as_str()));
        self.trim_turns(&kept_refs);
        // Bounds first: whoever observes the index reads a consistent window.
        if direction == Direction::Newer {
            if trimmed {
                self.before = kept.first().map(|i| i.order);
            }
            self.after = page.after;
        } else {
            self.before = page.before;
            if direction == Direction::Latest {
                self.after = None;
            } else if trimmed {
                self.after = kept.last().map(|i| i.order);
            }
        }
        self.live = self.after.is_none();
        self.cut = cut;
        self.ids = kept.iter().map(|i| i.id.clone()).collect();
        self.layout += 1;
        self.revision = stamp();
    }

    fn set_diff(&mut self, diff: &Value) {
        let Some(run) = diff.get("runId").and_then(Value::as_str) else { return };
        let revision = |d: &Value| d.get("revision").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let slot = self.diffs.entry(run.to_owned()).or_insert(None);
        // `!cell.get() || cell.get().revision < diff.revision`
        if slot.as_ref().is_none_or(|old| revision(old) < revision(diff)) {
            *slot = Some(diff.clone());
        }
    }

    fn trim_turns(&mut self, items: &[&Item]) {
        let mut runs: HashSet<String> = items.iter().map(|i| i.run_id.clone()).collect();
        // The composer observes the live run's turn even when the reader pages away from it.
        if let Some(run) = self.active_run().filter(|r| !r.is_empty()) {
            runs.insert(run);
        }
        self.diffs.retain(|id, _| runs.contains(id));
        self.turns.retain(|id, _| runs.contains(id));
    }

    fn turn_by_id(&mut self, turn_id: &str) -> Option<&mut Turn> {
        self.turns.values_mut().find(|t| t.id == turn_id)
    }

    /// The chat in front read again from inside `drain`, the records pushed so far set apart
    /// first (`detached`): the window `select_from` leaves does not take the place of the one
    /// `drain` goes on filling, as a copy of it taken at the drain's start would not.
    fn resync(&mut self, detached: &mut Option<Vec<String>>) {
        if detached.is_none() {
            *detached = Some(self.ids.clone());
        }
        let active = self.active.clone();
        self.select_from(&active, Origin::Error);
    }

    /// Applies what was pushed since the last frame. Called once a frame whatever came: with
    /// nothing pushed it returns at once, nothing allocated, nothing read (a long chat's frames
    /// used to copy its records' ids each time for nothing).
    pub fn drain(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        #[cfg(test)]
        DRAINS.with(|n| n.set(n.get() + 1));
        let pending = std::mem::take(&mut self.pending);
        let mut changed: IndexMap<String, Item> = IndexMap::new();
        let mut lane_events: IndexMap<String, Vec<SavedEvent>> = IndexMap::new();
        // New records go onto `self.ids` where they are, never copied at every frame of a stream:
        // nothing reads them before the end but `select_from`, which `resync` precedes by setting
        // them apart (`detached`), so they end as a copy of them taken here would.
        let mut detached: Option<Vec<String>> = None;
        // What the window shows changed (`revision`): an event of the chat in front, or of its lanes.
        let mut touched = false;
        let (mut ids_changed, mut layout_changed, mut media_changed) = (false, false, false);
        for push in pending {
            let events = match push {
                Push::Events(events) => events,
                // An events push that does not read: what it carried is not known; read again.
                Push::Unreadable { kind, .. } if kind == "events" && !self.active.is_empty() => {
                    self.resync(&mut detached);
                    continue;
                }
                _ => continue,
            };
            for e in events {
                if let Event::Conversation(conversation) = &e.event {
                    if conversation.id == self.active {
                        match &mut self.read {
                            PageRead::Loading(n) | PageRead::Ready { through: n, .. } => *n = (*n).max(conversation.outcome),
                            PageRead::Uncommitted => self.read = PageRead::RetryAt(0.),
                            PageRead::FreshRequired | PageRead::RetryAt(_) => {}
                        }
                    }
                    self.conversation_serial += 1;
                    self.conversation_pushes.insert(conversation.id.clone(), self.conversation_serial);
                    self.runs.insert(conversation.id.clone(), conversation.run_id.clone());
                    continue;
                }
                let kind = e.kind();
                let turn_event = matches!(e.event, Event::TurnStarted(_) | Event::TurnCompleted(_) | Event::TurnPhase(_));
                let context_event = matches!(kind, "context.updated" | "session.bound" | "turn.native");
                let unreadable = matches!(e.event, Event::Unreadable { .. }) && (kind.starts_with("item.") || kind.starts_with("turn.") || kind == "workspace.diff");
                if !turn_event && !context_event && !is_item_event(&e) && !matches!(e.event, Event::WorkspaceDiff(_)) && !unreadable {
                    continue;
                }
                if e.conversation_id() != Some(self.active.as_str()) {
                    continue;
                }
                touched = true;
                match &e.event {
                    Event::ItemStart(start) => {
                        let image = |a: &Value| a.get("type").and_then(Value::as_str).is_some_and(|t| t.starts_with("image/"));
                        if start.item.media.as_ref().is_some_and(|m| !m.is_empty()) || start.item.attachments.as_ref().is_some_and(|a| a.iter().any(image)) {
                            media_changed = true;
                        }
                    }
                    Event::ItemUpdate(update) if update.patch.get("media").and_then(Value::as_array).is_some_and(|m| !m.is_empty()) => {
                        media_changed = true;
                    }
                    _ => {}
                }
                // A child's events belong to its lane window, whether or not it is open.
                if is_item_event(&e) && e.scope() != "root" {
                    let scope = e.scope().to_owned();
                    if self.lanes.contains_key(&scope) {
                        lane_events.entry(scope).or_default().push(e);
                    }
                    continue;
                }
                if self.loading {
                    self.loading_bytes += e.json_len;
                    if self.loading_bytes > LOADING_BYTES {
                        self.resync(&mut detached);
                    } else {
                        self.loading_events.push(e);
                    }
                    continue;
                }
                // A timeline event that does not read: its record can no longer be trusted.
                if let Event::Unreadable { .. } = e.event {
                    self.resync(&mut detached);
                    continue;
                }
                match &e.event {
                    Event::WorkspaceDiff(diff) => {
                        let diff = diff.diff.clone();
                        self.set_diff(&diff);
                        continue;
                    }
                    Event::TurnNative(native) => {
                        if let Some(turn) = self.turn_by_id(&native.turn_id) {
                            let mut merged = serde_json::to_value(&turn.native).unwrap_or_default();
                            if let (Value::Object(base), Ok(Value::Object(over))) = (&mut merged, serde_json::to_value(&native.native)) {
                                base.extend(over);
                            }
                            if let Ok(value) = serde_json::from_value(merged) {
                                turn.native = value;
                            }
                            if native.checkpoint.is_some() {
                                turn.checkpoint = native.checkpoint.clone();
                            }
                        }
                    }
                    _ => {}
                }
                if context_event {
                    continue;
                }
                match &e.event {
                    Event::TurnStarted(started) => {
                        if self.live && !self.turns.contains_key(&started.turn.run_id) {
                            let mut turn = started.turn.clone();
                            turn.start_seq = e.seq;
                            turn.end_seq = None;
                            self.turns.insert(turn.run_id.clone(), turn);
                            layout_changed = true;
                        }
                        continue;
                    }
                    Event::TurnPhase(phase) => {
                        if let Some(turn) = self.turn_by_id(&phase.turn_id)
                            && turn.status == TurnStatus::Running
                            && turn.phase_seq.unwrap_or(0) < e.seq
                        {
                            turn.phase = Some(phase.phase);
                            turn.phase_seq = Some(e.seq);
                            layout_changed = true;
                        }
                        continue;
                    }
                    Event::TurnCompleted(completed) => {
                        if let Some(turn) = self.turn_by_id(&completed.turn_id)
                            && turn.end_seq.unwrap_or(0) < e.seq
                        {
                            turn.status = completed.status;
                            turn.ended_at = Some(completed.ended_at);
                            turn.end_seq = Some(e.seq);
                            layout_changed = true;
                        }
                        continue;
                    }
                    _ => {}
                }
                let id = e.item_id().unwrap_or_default().to_owned();
                let merged = match merge_item_event(changed.get(&id).or_else(|| self.items.get(&id)), &e) {
                    Merged::Stale | Merged::Missing => continue,
                    Merged::Resync => {
                        self.resync(&mut detached);
                        continue;
                    }
                    Merged::Item(item) => *item,
                };
                match &e.event {
                    Event::ItemStart(_) => {
                        if !self.live {
                            continue;
                        }
                        if !self.items.contains_key(&id) {
                            self.items.insert(id.clone(), merged.clone());
                            detached.as_mut().unwrap_or(&mut self.ids).push(id.clone());
                            ids_changed = true;
                        }
                    }
                    Event::ItemUpdate(_) | Event::ItemComplete(_) => layout_changed = true,
                    _ => {}
                }
                changed.insert(id, merged);
            }
        }
        for (scope, events) in lane_events {
            if let Some(lane) = self.lanes.get_mut(&scope) {
                lane.apply(events, &mut self.requests);
            }
        }
        for (id, item) in changed {
            if let Some(slot) = self.items.get_mut(&id) {
                *slot = item;
            }
        }
        if media_changed {
            self.media_revision += 1;
        }
        if touched {
            self.revision = stamp();
        }
        if ids_changed {
            let mut ids = detached.take().unwrap_or_else(|| std::mem::take(&mut self.ids));
            // Old runs leave only while the view follows the tail. A reader elsewhere keeps what
            // they read and the live turn keeps arriving: the window trims once they are back.
            if ids.len() > self.window && self.follow_tail {
                let protect = self.active_run();
                let all: Vec<&Item> = ids.iter().map(|id| &self.items[id]).collect();
                let range = fit_window(&all, Keep::Tail, self.window, protect.as_deref());
                if range.len() < all.len() {
                    let kept: Vec<Item> = all[range].iter().map(|i| (*i).clone()).collect();
                    let keep: HashSet<&str> = kept.iter().map(|i| i.id.as_str()).collect();
                    let gone: Vec<String> = ids.iter().filter(|id| !keep.contains(id.as_str())).cloned().collect();
                    for id in gone {
                        self.items.shift_remove(&id);
                    }
                    ids = kept.iter().map(|i| i.id.clone()).collect();
                    let refs: Vec<&Item> = kept.iter().collect();
                    self.trim_turns(&refs);
                    self.before = kept.first().map(|i| i.order);
                    let runs: HashSet<&str> = kept.iter().map(|i| i.run_id.as_str()).collect();
                    self.cut.retain(|run, _| runs.contains(run.as_str()));
                }
            }
            self.ids = ids;
        }
        if layout_changed {
            self.layout += 1;
        }
    }
}

#[cfg(test)]
mod read_outcomes {
    use super::*;

    fn select(t: &mut Timeline, chat: &str) -> u64 {
        t.select(chat);
        let watch = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
        t.answer(watch.id, Ok(Value::Null), 0.);
        t.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap().id
    }

    fn push(t: &mut Timeline, chat: &str, outcome: u64) {
        // Wire 4 emits the committed item and its observation in one journal push.
        t.push(Push::from_value(json!({"type":"events","events":[
            {"type":"item.start","seq":2*outcome, "item":{"id":format!("{chat}-{outcome}"),
                "conversationId":chat,"runId":"r","kind":"assistant","status":"completed","text":"A reply"}},
            {"type":"conversation","seq":2*outcome+1,"conversation":{"id":chat,"title":chat,"cwd":"/",
                "provider":"codex","state":"idle","updatedAt":1,"outcome":outcome,"seen":0}}
        ]})));
    }

    #[test]
    fn only_the_accepted_root_page_and_its_drained_stream_vouch_for_the_outcome() {
        let mut t = Timeline::default();
        let a = select(&mut t,"a");
        push(&mut t,"a",5);
        t.drain();
        assert_eq!(t.displayed_outcome(),None, "no page yet");
        t.answer(a,Ok(json!({"items":[],"state":{"outcome":4,"seen":0}})),0.);
        assert!(t.items.contains_key("a-5"), "content replayed before the caller reads its marker");
        assert_eq!(t.displayed_outcome(),Some(5), "stream advanced during the page; catalog cannot pull it ahead");
        push(&mut t,"b",8);
        push(&mut t,"a",6);
        assert_eq!(t.displayed_outcome(),Some(5), "stream still pending");
        t.drain();
        assert!(t.items.contains_key("a-6") && !t.items.contains_key("b-8"));
        assert_eq!(t.displayed_outcome(),Some(6));
        assert_eq!(t.page_outcome(), Some(4), "later events do not change what a walk landed on");
        let b = select(&mut t,"b");
        let back = select(&mut t,"a");
        t.answer(b,Ok(json!({"state":{"outcome":20,"seen":0}})),0.);
        assert_eq!(t.displayed_outcome(),None, "old selection");
        t.push(Push::Reset);
        t.answer(back,Ok(json!({"state":{"outcome":30,"seen":0}})),0.);
        assert_eq!(t.displayed_outcome(),None, "page requested before reset");
        let fresh = select(&mut t,"a");
        t.answer(fresh,Ok(json!({"items":[]})),0.);
        assert_eq!(t.displayed_outcome(),None, "an uncommitted page supplies no evidence");
    }
}

#[cfg(test)]
mod drain_work {
    use super::*;

    fn drains() -> usize {
        DRAINS.with(|n| n.get())
    }

    /// `chat` in front, its page read: one record, its window no longer loading.
    fn opened(chat: &str) -> Timeline {
        let mut t = Timeline::default();
        t.select(chat);
        let watch = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
        t.answer(watch.id, Ok(Value::Null), 0.);
        let page = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
        let item = json!({"id":format!("{chat}-1"),"conversationId":chat,"runId":"r","kind":"assistant","status":"completed","text":"A reply","seq":1,"order":1});
        t.answer(page.id, Ok(json!({"items":[item],"state":{"outcome":1,"seen":0}})), 0.);
        assert!(!t.loading() && t.ids.len() == 1);
        t
    }

    fn started(chat: &str, n: u64) -> Push {
        Push::from_value(json!({"type":"events","events":[
            {"type":"item.start","seq":10 + n,"item":{"id":format!("{chat}-{n}"),"conversationId":chat,"runId":"r",
                "kind":"assistant","status":"running","text":"","seq":10 + n,"order":n}}
        ]}))
    }

    #[test]
    fn an_empty_drain_does_no_work() {
        let mut t = opened("a");
        t.ids.reserve(16);
        let state = |t: &Timeline| (t.ids.as_ptr(), t.ids.capacity(), t.ids.clone(), t.revision, t.layout, t.media_revision, t.items.len());
        let (before, passes) = (state(&t), drains());
        for _ in 0..3 {
            t.drain();
        }
        assert_eq!(drains(), passes, "nothing pushed: past its first line not once");
        assert_eq!(state(&t), before, "nothing moved, nothing reallocated");
        // Something pushed: the next one works, once.
        t.push(started("a", 2));
        t.drain();
        t.drain();
        assert_eq!(drains(), passes + 1);
        assert_eq!(t.ids, ["a-1", "a-2"]);
    }

    #[test]
    fn records_pushed_go_onto_the_window_s_ids_where_they_are() {
        let mut t = opened("a");
        t.ids.reserve(16);
        let (ids, revision) = (t.ids.as_ptr(), t.revision);
        t.push(started("a", 2));
        t.push(started("a", 3));
        t.drain();
        assert_eq!(t.ids, ["a-1", "a-2", "a-3"]);
        assert_eq!(t.ids.as_ptr(), ids, "pushed in place, never copied");
        assert_ne!(t.revision, revision, "what the window shows changed");
        // Another chat's records: nothing the window shows moved.
        let revision = t.revision;
        t.push(started("b", 4));
        t.drain();
        assert_eq!((t.ids.len(), t.revision), (3, revision));
    }

    #[test]
    fn a_resync_inside_a_drain_keeps_the_records_pushed_before_it() {
        let mut t = opened("a");
        let revision = t.revision;
        t.push(started("a", 2));
        // Read again: the window loads, what comes meanwhile waits for its page.
        t.push(Push::Unreadable { kind: "events".into(), error: String::new(), value: Value::Null });
        t.push(started("a", 3));
        t.drain();
        assert!(t.loading());
        assert_eq!(t.ids, ["a-1", "a-2"], "as the copy taken at the drain's start would end");
        assert_ne!(t.revision, revision);
    }

    #[test]
    fn revisions_are_never_shared_by_two_windows() {
        let (a, b) = (Timeline::default(), Timeline::default());
        assert_ne!(a.revision, b.revision);
        let mut c = a.clone();
        assert_eq!(c.revision, a.revision, "a copy shows the same");
        c.select("x");
        assert!(c.revision != a.revision && c.revision != b.revision);
    }
}

#[cfg(test)]
mod bridge_receipt {
    use super::*;
    use crate::disclosure::notice_text;

    const SHORT: &str = "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 3 turni che non aveva visto";

    fn receipt(mode: &str, missed: u64) -> Value {
        json!({"mode":mode,"missed":missed,"fromOrdinal":1,"toOrdinal":missed,"afterSeq":0,"throughSeq":8,"providers":["codex"],"chars":700,"truncated":false,"masked":0})
    }

    fn modello(id: &str, seq: u64, bridge: Option<Value>) -> Value {
        let mut item = json!({"id":id,"conversationId":"a","runId":"r","kind":"notice","title":"Modello","text":"Claude · Fable 5.2","status":"completed","provider":"claude","seq":seq,"order":seq});
        if let Some(bridge) = bridge {
            item["bridge"] = bridge;
        }
        item
    }

    /// The chat in front with these records as its page.
    fn opened(items: Value) -> Timeline {
        let mut t = Timeline::default();
        t.select("a");
        let watch = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
        t.answer(watch.id, Ok(Value::Null), 0.);
        let page = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
        t.answer(page.id, Ok(json!({"items":items,"state":{"outcome":1,"seen":0}})), 0.);
        assert!(!t.loading());
        t
    }

    fn said(t: &Timeline, id: &str) -> String {
        notice_text(&t.items[id]).into_owned()
    }

    /// A chat opened after its turn: the receipt is on the notice the page gives.
    #[test]
    fn a_page_gives_the_notice_with_its_receipt() {
        let t = opened(json!([
            modello("n1", 1, Some(receipt("short_bridge", 3))),
            modello("n2", 2, Some(receipt("long_index", 64))),
            modello("n3", 3, Some(receipt("history_off", 1))),
            modello("n4", 4, None),
        ]));
        assert_eq!(said(&t, "n1"), SHORT);
        assert_eq!(said(&t, "n2"), "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 64 turni che non aveva visto e li legge dalla cronologia se servono");
        assert_eq!(said(&t, "n3"), "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede il turno precedente");
        assert_eq!(said(&t, "n4"), "Claude · Fable 5.2");
    }

    /// A chat in front while its turn starts: the notice, then its receipt as an `item.update`.
    #[test]
    fn a_pushed_update_gives_the_notice_in_front_its_receipt() {
        let mut t = opened(json!([{"id":"u","conversationId":"a","runId":"r0","kind":"user","status":"completed","text":"ciao","seq":1,"order":1}]));
        t.push(Push::from_value(json!({"type":"events","events":[{"type":"item.start","seq":10,"item":modello("n", 10, None)}]})));
        t.drain();
        assert_eq!((t.ids.as_slice(), said(&t, "n").as_str()), (&["u".to_owned(), "n".to_owned()][..], "Claude · Fable 5.2"));
        let (layout, revision) = (t.layout, t.revision);
        t.push(Push::from_value(json!({"type":"events","events":[{"type":"item.update","seq":12,"conversationId":"a","itemId":"n","patch":{"bridge":receipt("short_bridge", 3)}}]})));
        t.drain();
        assert!(!t.loading(), "no page read again for it");
        assert_eq!(said(&t, "n"), SHORT);
        assert_eq!((t.items["n"].text.as_str(), t.items["n"].seq), ("Claude · Fable 5.2", 12));
        assert!(t.layout != layout && t.revision != revision, "its row is laid out again");
        // Another chat's receipt is not this window's.
        t.push(Push::from_value(json!({"type":"events","events":[{"type":"item.update","seq":13,"conversationId":"b","itemId":"u","patch":{"bridge":receipt("history_off", 2)}}]})));
        t.drain();
        assert!(t.items["u"].bridge.is_none() && said(&t, "u") == "ciao");
    }
}
