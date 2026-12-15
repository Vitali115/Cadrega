//! The paired Computers as the broker says them (`.test-data/connect/guscio-centrale.md`, §4, §5):
//! their list, each one's status, and each one's chats. Fed ONLY by the broker's frames, applied on
//! the window's thread in the order they came, and pure: no process, file or clock here.
//!
//! The fence (§5, «Generations»; Astra's second reading, 9 and 10): every frame names its
//! attachment (the shell's own count of its connections to a broker), and a Computer's frames name
//! the pairing's incarnation and the generation they belong to.
//! - A frame of an older attachment is dropped whole.
//! - `computers` replaces the list. An entry whose key is gone, or whose incarnation changed, is
//!   retired: its rows, generation and liveness go with it.
//! - `catalog` replaces a Computer's rows whole, only for its current incarnation, and only with a
//!   generation not older than its current one. Within one attachment that is the same broker start
//!   with a count at least as high: a start that is not the one already seen in this attachment is
//!   no start of this broker, and is dropped. A generation set under an older attachment is replaced
//!   by whatever the newer attachment says: an «older broker start» is exactly one whose frames came
//!   on an older connection, which the shell never hears again.
//! - Rows stay still until the baseline: a `catalog` with `live: false` never replaces rows already
//!   live of the same generation.
//! - `rows` changes a Computer's rows only for its current incarnation AND generation, set on this
//!   attachment, and only once its rows are live (deltas are of the live stream, never laid over
//!   saved rows).
//! - Each frame touches its own Computer's entry alone.
//!
//! Every application says what changed (`Change`): which Computers, which incarnations retired, and
//! which (incarnation, generation) pairs stopped being current, so the shell retires whatever was
//! bound to them (a reader, a lease).
use super::protocol::{Catalog, FromBroker, Generation, Listed, ReachState, Row, Rows, Status, Machine, Pulse, PulseFrame};
use cadrega_core_client::{Conversation, Pin, RunActivity};
use std::collections::{BTreeMap, HashMap, HashSet};

/// A paired Computer as the broker said it last, with its chats.
#[derive(Clone, Debug, PartialEq)]
pub struct ComputerEntry {
    pub pin: Pin,
    pub name: String,
    pub incarnation: String,
    pub status: Status,
    /// The generation its rows belong to, once a catalog came.
    pub generation: Option<Generation>,
    /// Its rows are vouched for by a live stream now; false: the saved ones, or those of a
    /// connection that ended, shown still.
    pub live: bool,
    /// The last moment a healthy directory stream vouched for its rows, as the list or a catalog
    /// said it last (a frame without it says nothing new of it).
    pub seen_at: Option<f64>,
    /// How many chats it has; `rows` may hold fewer.
    pub total: u64,
    /// The owning Computer counts its Bots before cutting its catalog to fit the frame.
    pub bots_total: Option<u64>,
    /// Last visible Bot rows omitted by a cut. These are display-only. A reader, edit or
    /// profile admission always consults the current catalog in `rows`.
    pub(crate) unconfirmed_bots: BTreeMap<String, (Conversation, bool)>,
    /// Its chats, the most recent first, ties by id.
    pub rows: Vec<Conversation>,
    pub projects: Option<cadrega_core_client::Projects>,
    pub projects_revision: u64,
    pub activity: Option<super::protocol::Activity>,
    unknown_projects: HashSet<String>,
    /// The chats whose row says they wait for the person.
    pub waiting: HashSet<String>,
    /// What each chat's row says of its open approvals (`asked`): Richiede input's time and order.
    pub asked: HashMap<String, cadrega_sidebar::Asked>,
    /// The chats archived in its own sidebar (`archived: true`).
    pub archived: HashSet<String>,
    /// The chats whose project is hidden in its own sidebar (`hidden: true`).
    pub hidden: HashSet<String>,
    /// The chats pinned in its own sidebar (`pinned: true`): this Mac's «Fissate» shows them.
    pub pinned: HashSet<String>,
    /// What each of its working Bots is doing, while its catalog is live.
    pub pulses: std::collections::HashMap<String, Pulse>,
    /// The kind of Mac it is, as its last hello said (its drawing); none said, none known.
    pub machine: Option<Machine>,
    /// The attachment whose catalog set `generation`.
    fed: u64,
    /// The attachment whose list said its status last: what a connection that ended said of it is
    /// not said now (`reachable_on`).
    said_on: u64,
    /// An ambiguous frame fences off older baselines without rebinding any retained rows.
    refused: Option<(u64, Generation)>,
    waking: Option<(u64, Generation)>,
}

impl ComputerEntry {
    /// The catalog's `waiting` also lights the root of a tree when a different chat asks.
    pub(crate) fn run_activity(&self, chat: &str, run: &str) -> RunActivity {
        self.rows.iter().find(|c| c.id == chat && c.run_id.as_deref() == Some(run))
            .map_or(RunActivity::Active, Conversation::run_activity)
    }

    fn new(listed: Listed) -> ComputerEntry {
        ComputerEntry {
            pin: listed.computer,
            name: listed.name,
            incarnation: listed.incarnation,
            status: listed.status,
            generation: None,
            live: false,
            seen_at: listed.seen_at,
            total: 0,
            bots_total: None,
            unconfirmed_bots: BTreeMap::new(),
            rows: Vec::new(),
            projects: None,
            projects_revision: 0,
            activity: None,
            unknown_projects: HashSet::new(),
            waiting: HashSet::new(),
            asked: HashMap::new(),
            archived: HashSet::new(),
            hidden: HashSet::new(),
            pinned: HashSet::new(),
            pulses: std::collections::HashMap::new(),
            machine: listed.machine,
            fed: 0,
            said_on: 0,
            refused: None,
            waking: None,
        }
    }

    /// Whether the broker says it reachable on the connection up now (`attachment`), by a list of
    /// that connection: its status kept from a connection that ended (the rows stay, still, until
    /// the next attachment's frames: `detach`) is not «reachable» now, nor is any while none is up
    /// (the first reading of P5's shell: the window started a suspended helper again on it).
    pub fn reachable_on(&self, attachment: Option<u64>) -> bool {
        attachment == Some(self.said_on) && self.status.reach.state == ReachState::Reachable
    }

    /// What its rows are bound to, once a catalog came.
    pub fn identity(&self) -> Option<Identity> {
        Some(Identity { computer: self.pin.clone(), incarnation: self.incarnation.clone(), generation: self.generation.clone()? })
    }

    /// Whether a catalog of `generation` may replace its rows now (the module's rules).
    pub fn attachment(&self) -> u64 { self.fed }

    fn takes(&self, attachment: u64, generation: &Generation, live: bool) -> bool {
        if let Some((on, previous)) = &self.waking && *on == attachment && previous.start == generation.start && previous.n >= generation.n {
            return false;
        }
        if let Some((on, refused)) = &self.refused && *on == attachment {
            return refused.start == generation.start && generation.n >= refused.n;
        }
        let Some(now) = &self.generation else { return true };
        let still = now == generation && self.live && !live;
        if self.fed < attachment {
            return !still;
        }
        now.start == generation.start && generation.n >= now.n && !still
    }

    /// One row in, by its id, replacing the one there; true when it is a chat not there before.
    fn put(&mut self, row: Row) -> bool {
        let id = row.chat.id.clone();
        self.unconfirmed_bots.remove(&id);
        mark(&mut self.waiting, &id, row.waiting);
        match row.asked {
            Some(asked) => _ = self.asked.insert(id.clone(), asked),
            None => _ = self.asked.remove(&id),
        }
        mark(&mut self.unknown_projects, &id, row.unknown_project);
        mark(&mut self.archived, &id, row.archived);
        mark(&mut self.hidden, &id, row.hidden);
        mark(&mut self.pinned, &id, row.pinned);
        match self.rows.iter_mut().find(|chat| chat.id == id) {
            Some(chat) => {
                *chat = row.chat;
                false
            }
            None => {
                self.rows.push(row.chat);
                true
            }
        }
    }

    pub fn chat_project(&self, id: &str) -> Option<&cadrega_core_client::Project> {
        if self.unknown_projects.contains(id) { return None; }
        let chat = self.rows.iter().find(|c| c.id == id && !c.projectless)?;
        self.projects.as_ref()?.find(&chat.cwd)
    }

    pub fn catalog_refused(&self) -> bool {
        self.refused.is_some()
    }

    /// The envelope is current, but the rows are ambiguous. Keep every row and its flags.
    /// Remember the generation fence so an older baseline cannot make the catalog live again.
    fn refuse(&mut self, attachment: u64, generation: Generation) -> Change {
        let ended = self.identity().filter(|_| self.live).into_iter().collect();
        self.live = false;
        self.refused = Some((attachment, generation));
        Change { changed: vec![self.pin.clone()], ended, ..Default::default() }
    }

    fn sort(&mut self) {
        self.rows.sort_by(|a, b| b.updated_at.partial_cmp(&a.updated_at).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.id.cmp(&b.id)));
    }

    fn bots_complete(&self) -> bool {
        self.live && self.bots_total.is_some_and(|n| n == self.rows.iter().filter(|c| c.bot.is_some()).count() as u64)
    }

    pub(crate) fn bot_withdrawn(&self, id: &str) -> bool {
        self.live && match self.rows.iter().find(|c| c.id == id) {
            Some(chat) => chat.bot.is_none() || chat.group.is_some(),
            None => self.bots_complete(),
        }
    }

    pub(crate) fn remembers_chat(&self, id: &str) -> bool {
        self.rows.iter().any(|chat| chat.id == id) || self.unconfirmed_bots.contains_key(id)
    }

    fn remember_bot(&mut self, chat: Conversation) {
        if chat.bot.is_some() {
            let pinned = self.pinned.contains(&chat.id);
            self.unconfirmed_bots.insert(chat.id.clone(), (chat, pinned));
        }
    }

    fn settle_bots(&mut self) {
        if self.bots_complete() {
            self.unconfirmed_bots.clear();
        } else if self.unconfirmed_bots.len() > 2000 {
            let mut recent: Vec<_> = self.unconfirmed_bots.values().map(|(c,_)| (c.updated_at, c.id.clone())).collect();
            recent.sort_by(|(at,a),(bt,b)| bt.total_cmp(at).then_with(|| a.cmp(b)));
            for (_, id) in recent.into_iter().skip(2000) { self.unconfirmed_bots.remove(&id); }
        }
    }
}

/// A row named with this window's word for a new chat (`new`: `<pin>/new` is that Computer's
/// launcher): never taken in, so never shown nor brought in front, where `<pin>/chat/new` and the
/// launcher would be one page (its composer page told `new` for both). A core's own ids are UUIDs:
/// the gate is for a Computer that says otherwise, and it is said.
fn sentinel(row: &Row) -> bool {
    row.chat.id == cadrega_core_client::NEW_CHAT
}
fn say_sentinel(name: &str) {
    eprintln!("paired: «{name}» lists a chat named «{}», this window's word for a new chat: not shown", cadrega_core_client::NEW_CHAT);
}

/// A chat has one operation per frame, including a baseline's insertion of its rows.
fn distinct_ids(upsert: &[Row], remove: &[String]) -> bool {
    let mut seen = HashSet::with_capacity(upsert.len() + remove.len());
    upsert.iter().map(|row| &row.chat.id).chain(remove).all(|id| seen.insert(id))
}

fn mark(set: &mut HashSet<String>, id: &str, on: bool) {
    if on {
        set.insert(id.to_owned());
    } else {
        set.remove(id);
    }
}

/// A Computer's rows' identity: what a reader and its lease are bound to.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Identity {
    pub computer: Pin,
    pub incarnation: String,
    pub generation: Generation,
}

/// What one application changed.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Change {
    /// The Computers whose entry changed (added, removed, renamed, its status, its rows, its order).
    pub changed: Vec<Pin>,
    /// A live activity pulse updates the painted badge without changing the sidebar order or its active rows.
    pub pulse_only: bool,
    /// The incarnations retired: their rows, generation and liveness are gone.
    pub retired: Vec<(Pin, String)>,
    /// The identities no longer current: whatever was bound to them is stale.
    pub ended: Vec<Identity>,
}

impl Change {
    pub fn affects_order(&self) -> bool { !self.pulse_only && !self.changed.is_empty() }

    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.retired.is_empty() && self.ended.is_empty()
    }

    fn retire(&mut self, entry: &ComputerEntry) {
        self.retired.push((entry.pin.clone(), entry.incarnation.clone()));
        self.ended.extend(entry.identity());
    }
}

/// Every paired Computer, in the order of the broker's latest list.
#[derive(Clone, Debug, Default)]
pub struct Computers {
    entries: Vec<ComputerEntry>,
    /// At least one directory has listed the pairings, including an empty list.
    pub listed: bool,
    /// The latest attachment heard: frames of an older one are dropped.
    attachment: u64,
}

impl Computers {
    pub fn entries(&self) -> &[ComputerEntry] {
        &self.entries
    }

    pub fn get(&self, pin: &Pin) -> Option<&ComputerEntry> {
        self.entries.iter().find(|entry| entry.pin == *pin)
    }

    /// Whether a lease can use this identity: its Computer listed and its current catalog live.
    pub fn is_current(&self, identity: &Identity) -> bool {
        self.get(&identity.computer).filter(|e| e.live).and_then(ComputerEntry::identity).as_ref() == Some(identity)
    }

    /// A frame of the broker, heard on `attachment`.
    pub fn apply(&mut self, attachment: u64, frame: FromBroker) -> Change {
        if attachment < self.attachment {
            return Change::default();
        }
        self.attachment = attachment;
        match frame {
            FromBroker::Computers { list } => self.list(attachment, list),
            FromBroker::Catalog(catalog) => self.catalog(attachment, catalog),
            FromBroker::Rows(rows) => self.rows(attachment, rows),
            FromBroker::Pulse(pulse) => self.pulse(attachment, pulse),
            FromBroker::Written { .. } | FromBroker::Welcome { .. } | FromBroker::Lease(_) | FromBroker::LeaseRefused { .. } | FromBroker::LeaseEnded { .. } => Change::default(),
        }
    }

    /// The connection `attachment` ended: no row is live any longer; they stay, still, until the
    /// next attachment's frames replace them.
    pub fn detach(&mut self, attachment: u64) -> Change {
        let mut change = Change::default();
        if attachment < self.attachment {
            return change;
        }
        self.attachment = attachment;
        for entry in self.entries.iter_mut().filter(|entry| entry.live) {
            entry.live = false;
            change.changed.push(entry.pin.clone());
        }
        change
    }

    /// Fence the old stream immediately, including baseline frames already in the socket.
    pub fn awaiting_base(&mut self, attachment: u64) -> Change {
        let mut change = Change::default();
        for entry in &mut self.entries {
            if entry.live && let Some(old) = entry.identity() {
                entry.waking = Some((attachment, old.generation.clone()));
                entry.live = false;
                change.changed.push(entry.pin.clone());
                change.ended.push(old);
            }
        }
        change
    }

    /// Nothing is paired any longer, and no broker runs: every Computer retired.
    pub fn clear(&mut self) -> Change {
        self.listed = true;
        let mut change = Change::default();
        for entry in self.entries.drain(..) {
            change.changed.push(entry.pin.clone());
            change.retire(&entry);
        }
        change
    }

    fn list(&mut self, attachment: u64, list: Vec<Listed>) -> Change {
        self.listed = true;
        let mut change = Change::default();
        let mut before = std::mem::take(&mut self.entries);
        let order: Vec<Pin> = before.iter().map(|entry| entry.pin.clone()).collect();
        for listed in list {
            // One entry per Computer: the first the list names.
            if self.entries.iter().any(|entry| entry.pin == listed.computer) {
                continue;
            }
            let at = self.entries.len();
            let entry = match before.iter().position(|entry| entry.pin == listed.computer) {
                Some(found) if before[found].incarnation == listed.incarnation => {
                    let mut entry = before.remove(found);
                    let seen_at = listed.seen_at.or(entry.seen_at);
                    if entry.name != listed.name || entry.status != listed.status || entry.seen_at != seen_at || entry.machine != listed.machine || order.get(at) != Some(&entry.pin) {
                        change.changed.push(entry.pin.clone());
                    }
                    entry.machine = listed.machine;
                    entry.name = listed.name;
                    entry.status = listed.status;
                    entry.seen_at = seen_at;
                    entry
                }
                Some(found) => {
                    change.retire(&before.remove(found));
                    change.changed.push(listed.computer.clone());
                    ComputerEntry::new(listed)
                }
                None => {
                    change.changed.push(listed.computer.clone());
                    ComputerEntry::new(listed)
                }
            };
            let mut entry = entry;
            entry.said_on = attachment;
            self.entries.push(entry);
        }
        for gone in before {
            change.changed.push(gone.pin.clone());
            change.retire(&gone);
        }
        change
    }

    fn catalog(&mut self, attachment: u64, catalog: Catalog) -> Change {
        let mut change = Change::default();
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.pin == catalog.computer) else { return change };
        if entry.incarnation != catalog.incarnation || !entry.takes(attachment, &catalog.generation, catalog.live) {
            return change;
        }
        if !distinct_ids(&catalog.rows, &[]) {
            return entry.refuse(attachment, catalog.generation);
        }
        if let Some(old) = entry.identity().filter(|old| old.generation != catalog.generation) {
            change.ended.push(old);
        }
        entry.waking = None;
        entry.refused = None;
        entry.generation = Some(catalog.generation);
        entry.fed = attachment;
        entry.live = catalog.live;
        entry.seen_at = catalog.seen_at.or(entry.seen_at);
        if entry.projects != catalog.projects {entry.projects = catalog.projects; entry.projects_revision += 1;}
        entry.activity = catalog.activity;
        entry.bots_total = catalog.bots_total.filter(|_| catalog.live);
        entry.unknown_projects.clear();
        for chat in std::mem::take(&mut entry.rows) { entry.remember_bot(chat); }
        entry.waiting.clear();
        entry.asked.clear();
        entry.archived.clear();
        entry.hidden.clear();
        entry.pinned.clear();
        // Pulses only of a live catalog: saved rows say nothing of what a Bot does now.
        entry.pulses = catalog.pulses.filter(|_| catalog.live).unwrap_or_default();
        if catalog.rows.iter().any(sentinel) {
            say_sentinel(&entry.name);
        }
        for row in catalog.rows.into_iter().filter(|row| !sentinel(row)) {
            entry.put(row);
        }
        entry.settle_bots();
        entry.total = catalog.total.max(entry.rows.len() as u64);
        entry.sort();
        change.changed.push(entry.pin.clone());
        change
    }

    /// A working Bot's pulse: only for the current incarnation and generation, fed on this
    /// attachment, while live.
    fn pulse(&mut self, attachment: u64, frame: PulseFrame) -> Change {
        let mut change = Change::default();
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.pin == frame.computer) else { return change };
        if entry.incarnation != frame.incarnation || entry.generation.as_ref() != Some(&frame.generation) || entry.fed != attachment || !entry.live {
            return change;
        }
        match frame.pulse {
            Some(pulse) => {
                entry.pulses.insert(frame.chat, pulse);
            }
            None => {
                entry.pulses.remove(&frame.chat);
            }
        }
        change.pulse_only = true;
        change.changed.push(entry.pin.clone());
        change
    }

    fn rows(&mut self, attachment: u64, rows: Rows) -> Change {
        let mut change = Change::default();
        let Some(entry) = self.entries.iter_mut().find(|entry| entry.pin == rows.computer) else { return change };
        if entry.incarnation != rows.incarnation || entry.generation.as_ref() != Some(&rows.generation) || entry.fed != attachment || !entry.live {
            return change;
        }
        if !distinct_ids(&rows.upsert, &rows.remove) {
            return entry.refuse(attachment, rows.generation);
        }
        if rows.upsert.iter().any(sentinel) {
            say_sentinel(&entry.name);
        }
        if rows.projects.is_some() && entry.projects != rows.projects { entry.projects = rows.projects; entry.projects_revision += 1; }
        if rows.activity.is_some() { entry.activity = rows.activity; }
        if rows.bots_total.is_some() { entry.bots_total = rows.bots_total; }
        for row in rows.upsert.into_iter().filter(|row| !sentinel(row)) {
            if entry.put(row) {
                entry.total += 1;
            }
        }
        for id in rows.remove {
            if let Some(at) = entry.rows.iter().position(|chat| chat.id == id) {
                let chat = entry.rows.remove(at);
                entry.remember_bot(chat);
                entry.total = entry.total.saturating_sub(1);
            }
            entry.waiting.remove(&id);
            entry.asked.remove(&id);
            entry.archived.remove(&id);
            entry.hidden.remove(&id);
            entry.unknown_projects.remove(&id);
            entry.pinned.remove(&id);
            entry.pulses.remove(&id);
        }
        // How many chats it has now, as it says it (never fewer than its rows).
        entry.total = rows.total.max(entry.rows.len() as u64);
        entry.settle_bots();
        entry.sort();
        change.changed.push(entry.pin.clone());
        change
    }
}

#[cfg(test)]
mod tests {
    use super::super::protocol::{Access, AccessState, Reach, ReachState, Version, VersionState};
    use super::*;

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    fn status(reach: ReachState) -> Status {
        Status {
            reach: Reach { state: reach, road: None, since: None, last_contact: None, checked_at: None, why: None },
            access: Access { state: AccessState::Ok, since: None },
            version: Version { state: VersionState::Same, here: "1".into(), there: None, older: None },
        }
    }

    fn listed(c: char, incarnation: &str) -> Listed {
        Listed { computer: pin(c), name: format!("Mac {c}"), incarnation: incarnation.into(), status: status(ReachState::Reachable), seen_at: None, machine: None }
    }

    fn list(items: Vec<Listed>) -> FromBroker {
        FromBroker::Computers { list: items }
    }

    fn generation(start: &str, n: u64) -> Generation {
        Generation::new(&start.repeat(16 / start.len()), n).unwrap()
    }

    #[test]
    fn a_descendants_question_does_not_pause_the_running_conductors_reader() {
        use cadrega_core_client::RunState;
        let mut model = Computers::default();
        model.apply(1, list(vec![listed('A', "1:2:3")]));
        let mut parent = row("conductor", 1., true);
        parent.chat.run_id = Some("parent-turn".into());
        parent.chat.state = RunState::Running;
        let mut child = row("child", 2., true);
        child.chat.run_id = Some("child-turn".into());
        child.chat.state = RunState::Approval;
        model.apply(1, catalog('A', "1:2:3", generation("11", 1), true, vec![parent, child]));
        let entry = model.get(&pin('A')).unwrap();
        assert!(entry.waiting.contains("conductor")); // The tree still needs attention in the sidebar.
        assert!(entry.run_activity("conductor", "parent-turn") != RunActivity::WaitingForInput);
        assert!(entry.run_activity("child", "child-turn") == RunActivity::WaitingForInput);
        assert!(entry.run_activity("child", "old-turn") != RunActivity::WaitingForInput);
    }

    #[test]
    fn a_paired_silent_run_only_rests_its_own_reader_and_dot() {
        let mut model = Computers::default();
        let pin = pin('A');
        model.apply(1, list(vec![listed('A', "1:2:3")]));
        let mut parent = row("parent", 1., false);
        parent.chat.run_id = Some("parent-run".into());
        parent.chat.silent = true;
        let mut child = row("child", 2., false);
        child.chat.run_id = Some("child-run".into());
        let g = generation("11", 1);
        model.apply(1, catalog('A', "1:2:3", g.clone(), true, vec![parent.clone(),child]));
        let entry = model.get(&pin).unwrap();
        assert_eq!(entry.run_activity("parent","parent-run"), RunActivity::Silent);
        assert_eq!(entry.run_activity("child","child-run"), RunActivity::Active);
        assert_eq!(entry.run_activity("parent","old-run"), RunActivity::Active);
        let dot_rests = |e: &ComputerEntry| cadrega_sidebar::row_status(e.rows.iter().find(|c|c.id=="parent").unwrap(),
            cadrega_sidebar::SidebarStatus::Running).unwrap().resting;
        assert!(dot_rests(entry));
        parent.chat.silent = false;
        model.apply(1, catalog('A', "1:2:3", g, true, vec![parent]));
        assert!(!dot_rests(model.get(&pin).unwrap()));
        assert_eq!(model.get(&pin).unwrap().run_activity("parent","parent-run"), RunActivity::Active);
    }

    fn row(id: &str, updated: f64, waiting: bool) -> Row {
        let chat = serde_json::from_value(serde_json::json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": updated })).unwrap();
        Row { chat, unknown_project: false, waiting, archived: false, hidden: false, pinned: false, asked: None }
    }

    fn catalog(c: char, incarnation: &str, generation: Generation, live: bool, rows: Vec<Row>) -> FromBroker {
        FromBroker::Catalog(Catalog { projects: None, bots_total: None, activity: None, computer: pin(c), incarnation: incarnation.into(), generation, live, seen_at: Some(1.), total: rows.len() as u64, rows, pulses: None })
    }

    fn rows(c: char, incarnation: &str, generation: Generation, upsert: Vec<Row>, remove: &[&str]) -> FromBroker {
        let total = upsert.len() as u64;
        FromBroker::Rows(Rows { projects: None, bots_total: None, activity: None, computer: pin(c), incarnation: incarnation.into(), generation, upsert, remove: remove.iter().map(|s| (*s).to_owned()).collect(), total })
    }

    fn ids(computers: &Computers, c: char) -> Vec<String> {
        computers.get(&pin(c)).unwrap().rows.iter().map(|chat| chat.id.clone()).collect()
    }

    #[test]
    fn a_bot_missing_from_a_cut_is_only_withdrawn_when_its_computer_accounts_for_every_bot() {
        let mut model = Computers::default();
        model.apply(1, list(vec![listed('A', "1:2:3")]));
        let mut bot = row("same", 4., false);
        bot.chat.bot = Some(serde_json::from_value(serde_json::json!({"name":"Idle Bot"})).unwrap());
        bot.pinned = true;
        let g = generation("ab", 1);
        model.apply(1, catalog('A', "1:2:3", g.clone(), true, vec![bot.clone()]));
        let FromBroker::Rows(mut lost) = rows('A', "1:2:3", g.clone(), vec![], &["same"]) else { unreachable!() };
        lost.bots_total = Some(3);
        model.apply(1, FromBroker::Rows(lost));
        model.apply(1, rows('A', "1:2:3", g, vec![row("other", 2., false)], &[]));
        let entry = model.get(&pin('A')).unwrap();
        assert_eq!(entry.bots_total, Some(3));
        assert!(entry.remembers_chat("same") && !entry.bot_withdrawn("same"));
        assert!(entry.unconfirmed_bots["same"].1);
        assert!(entry.rows.iter().all(|c| c.id != "same"));
        let g = generation("ab", 2);
        model.apply(1, catalog('A', "1:2:3", g.clone(), true, vec![]));
        let entry = model.get(&pin('A')).unwrap();
        assert_eq!(entry.bots_total, None);
        assert!(entry.remembers_chat("same") && !entry.bot_withdrawn("same"));
        let FromBroker::Rows(mut empty) = rows('A', "1:2:3", g, vec![], &[]) else { unreachable!() };
        empty.bots_total = Some(0);
        model.apply(1, FromBroker::Rows(empty));
        let entry = model.get(&pin('A')).unwrap();
        assert!(!entry.remembers_chat("same") && entry.bot_withdrawn("same"));
        model.detach(1);
        assert!(!model.get(&pin('A')).unwrap().bot_withdrawn("same"));
    }

    #[test]
    fn both_project_catalogs_and_their_order_only_delta_match_the_shared_fixture() {
        use serde_json::{Value, json};
        let file: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/projects.json")).unwrap();
        let mut model = Computers::default();
        model.apply(1,list(vec![listed('A',"1:2:3")]));
        for name in ["old","new","orderOnly","keeps","cut","samePrefix"] {
            let mut f = file["frames"][name].clone();
            f["computer"] = json!(pin('A').as_str());
            f["incarnation"] = json!("1:2:3");
            f["generation"] = json!({"start":"1111111111111111","n":1});
            if f["type"] == "catalog.rows" { f["type"] = json!("rows"); } else { f["live"] = json!(true); }
            model.apply(1,FromBroker::parse(&f.to_string()).unwrap());
            let entry = model.get(&pin('A')).unwrap();
            match name {
                "old" => assert!(entry.projects.is_none()),
                "new" => { let p = entry.projects.as_ref().unwrap(); assert_eq!(p.visible().count(),2); assert!(p.items[0].pinned); }
                "orderOnly" | "keeps" => assert_eq!(entry.projects.as_ref().unwrap().items[0].cwd, file["frames"]["orderOnly"]["projects"]["items"][0]["cwd"].as_str().unwrap()),
                "cut" => assert_eq!(entry.projects.as_ref().unwrap().total,2001),
                _ => { assert_eq!(entry.unknown_projects.len(),1); assert!(entry.rows.iter().any(|c| c.cwd.ends_with("/due"))); }
            }
        }
    }

    #[test]
    fn projects_follow_the_current_baseline_and_order_only_deltas() {
        use serde_json::json;
        let prefix = format!("/{}", "a".repeat(1023));
        let long = format!("{prefix}b");
        let project = |cwd: &str| json!({"cwd":cwd,"pinned":false,"hidden":false,"chats":1,"origin":null,"upstream":null,"branch":null});
        let block = |first: &str, second: &str| json!({"items":[project(first),project(second)],"total":2,"defaultCwd":first,"folders":1});
        let mut frame = json!({"type":"catalog","computer":pin('A').as_str(),"incarnation":"1:2:3","generation":{"start":"1111111111111111","n":1},
            "live":true,"total":2,"rows":[],"projects":block(&prefix,&long),"activity":{"working":1,"waiting":2}});
        let row = |id: &str, full: serde_json::Value| json!({"id":id,"title":id,"provider":"codex","updatedAt":1,"state":"idle","waiting":false,"cwd":prefix,"projectCwd":full});
        frame["rows"] = json!([row("known", json!(long)),row("unknown", serde_json::Value::Null)]);
        let mut model = Computers::default();
        model.apply(1, list(vec![listed('A', "1:2:3")]));
        let apply = |model: &mut Computers, f: &serde_json::Value| model.apply(1, FromBroker::parse(&f.to_string()).unwrap());
        apply(&mut model, &frame);
        let entry = model.get(&pin('A')).unwrap();
        assert_eq!(entry.chat_project("known").unwrap().cwd, long);
        assert!(entry.chat_project("unknown").is_none());
        let mut delta = frame.clone();
        delta["type"] = json!("rows"); delta["upsert"] = json!([]); delta["projects"] = block(&long,&prefix);
        delta.as_object_mut().unwrap().remove("activity");
        assert!(apply(&mut model, &delta).affects_order());
        let entry = model.get(&pin('A')).unwrap();
        assert_eq!(entry.projects.as_ref().unwrap().items[0].cwd, long);
        assert_eq!(entry.activity.unwrap().waiting, 2);
        delta.as_object_mut().unwrap().remove("projects");
        apply(&mut model, &delta);
        assert_eq!(model.get(&pin('A')).unwrap().projects.as_ref().unwrap().items[0].cwd, long);
        frame.as_object_mut().unwrap().remove("projects");
        frame.as_object_mut().unwrap().remove("activity");
        apply(&mut model, &frame);
        assert!(model.get(&pin('A')).unwrap().projects.is_none());
        assert!(model.get(&pin('A')).unwrap().activity.is_none());
    }

    #[test]
    fn shared_catalog_delta_verdicts() {
        use serde::Deserialize;
        #[derive(Deserialize)]
        struct Case {
            name: String,
            frames: Vec<String>,
            verdict: String,
            rows: Option<Vec<serde_json::Value>>,
        }
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/catalog-deltas.json")).unwrap();
        let a = pin('A');
        for case in cases {
            let mut model = Computers::default();
            model.apply(1, list(vec![listed('A', "1:2:3")]));
            let baseline = &case.frames[0];
            for (i, line) in case.frames.iter().enumerate() {
                let before = model.get(&a).unwrap().clone();
                let frame = FromBroker::parse(line).unwrap_or_else(|| panic!("{}", case.name));
                let change = model.apply(1, frame);
                let entry = model.get(&a).unwrap();
                if i + 1 == case.frames.len() && case.verdict == "refuse" {
                    assert_eq!(change.ended, before.identity().into_iter().collect::<Vec<_>>(), "{}", case.name);
                    let refused = Some((1, before.generation.clone().unwrap()));
                    assert_eq!(entry, &ComputerEntry { live: false, refused, ..before }, "{}", case.name);
                    let generation = entry.generation.clone().unwrap();
                    assert!(model.apply(1, rows('A', "1:2:3", generation, vec![row("late", 2., false)], &[])).is_empty());
                    model.apply(1, FromBroker::parse(baseline).unwrap());
                    assert!(model.get(&a).unwrap().live);
                } else {
                    assert!(entry.live, "{}", case.name);
                }
            }
            if case.verdict == "apply" {
                let actual: Vec<_> = model.get(&a).unwrap().rows.iter().map(|r| serde_json::json!({"id":r.id,"title":r.title})).collect();
                assert_eq!(Some(actual), case.rows, "{}", case.name);
            } else {
                assert_eq!(case.verdict, "refuse");
            }
        }
    }

    #[test]
    fn a_refused_baseline_fences_off_older_generations_on_only_its_computer() {
        let mut model = two();
        let other = model.get(&pin('B')).unwrap().clone();
        let ambiguous = |n| catalog('A', "1:1:1", generation("a", n), true, vec![row("z", 1., false), row("z", 2., true)]);
        assert!(model.apply(1, ambiguous(2)).is_empty());
        assert!(model.get(&pin('A')).unwrap().live);
        let old = model.get(&pin('A')).unwrap().identity().unwrap();
        assert_eq!(model.apply(1, ambiguous(4)).ended, [old.clone()]);
        assert!(!model.is_current(&old));
        assert!(model.apply(1, catalog('A', "1:1:1", generation("a", 3), true, vec![])).is_empty());
        let entry = model.get(&pin('A')).unwrap();
        assert!(!model.is_current(&entry.identity().unwrap()));
        assert_eq!(ids(&model, 'A'), ["a2", "a1"]);
        assert!(entry.waiting.contains("a2"));
        model.apply(1, catalog('A', "1:1:1", generation("a", 4), true, vec![row("z", 5., false)]));
        assert_eq!(ids(&model, 'A'), ["z"]);
        assert!(model.get(&pin('A')).unwrap().live);
        assert_eq!(model.get(&pin('B')), Some(&other));
    }

    /// Two Computers, A with a live catalog of generation `a`/3, B with a live one too.
    fn two() -> Computers {
        let mut computers = Computers::default();
        computers.apply(1, list(vec![listed('A', "1:1:1"), listed('B', "2:2:2")]));
        computers.apply(1, catalog('A', "1:1:1", generation("a", 3), true, vec![row("a1", 10., false), row("a2", 20., true)]));
        computers.apply(1, catalog('B', "2:2:2", generation("a", 1), true, vec![row("b1", 5., false)]));
        computers
    }

    /// The reviewer's probe (guscio-launch-name.test.ts, a catalog row named `new`): the contract
    /// admits it, this window never takes it in (neither from a catalog nor from its rows), so it is
    /// never shown nor brought in front; the other rows as ever.
    #[test]
    fn a_row_named_with_the_new_chats_word_is_never_taken_in() {
        let mut computers = Computers::default();
        computers.apply(1, list(vec![listed('A', "1:1:1")]));
        computers.apply(1, catalog('A', "1:1:1", generation("a", 3), true, vec![row("new", 3., true), row("a1", 2., false)]));
        assert_eq!(ids(&computers, 'A'), ["a1"]);
        assert!(computers.get(&pin('A')).unwrap().waiting.is_empty(), "nothing of it kept");
        computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![row("new", 4., false), row("a2", 5., false)], &[]));
        assert_eq!(ids(&computers, 'A'), ["a2", "a1"]);
    }

    #[test]
    fn a_still_overview_tracks_every_batch_of_the_same_sidebar_rows() {
        use crate::front::Front;
        use crate::sidebar::merged::{Source, active_keys, spaces};
        use cadrega_core_client::SidebarState;
        let p = pin('A');
        let local = Front::here("here").unwrap();
        let state = SidebarState::default();
        let presentation = crate::computers_view::ComputersView::default();

        // Replacements, deltas, disappearance, identical ids, archived/hidden rows, pulses
        // and obsolete generations. A burst can contain several deltas, with no local gesture.
        for seed in 0..64u64 {
            let mut computers = Computers::default();
            let mut chips = vec![local.clone()];
            let mut n = seed + 1;
            for round in 0..12 {
                let mut changed = false;
                for _ in 0..1 + (round % 3) {
                    n = n.wrapping_mul(6364136223846793005).wrapping_add(1);
                    let id = ["same","working","other"][(n as usize >> 7) % 3];
                    let mut r = row(id, round as f64, n & 16 != 0);
                    r.archived = n & 32 != 0;
                    r.hidden = n & 64 != 0;
                    let g = generation("a",3);
                    let frame = match (n >> 18) % 8 {
                        0 => list(vec![]),
                        1 => list(vec![listed('A',"1:1:1")]),
                        2 => catalog('A',"1:1:1",g,true,vec![r]),
                        3 => rows('A',"1:1:1",g,vec![],&[id]),
                        4 => FromBroker::Pulse(PulseFrame {computer:p.clone(),incarnation:"1:1:1".into(),generation:g,chat:id.into(),pulse:None}),
                        5 => rows('A',"1:1:1",generation("a",2),vec![r],&[]),
                        _ => rows('A',"1:1:1",g,vec![r],&[]),
                    };
                    let pulse = matches!(&frame, FromBroker::Pulse(_));
                    let delta = computers.apply(1,frame);
                    if pulse { assert!(!delta.affects_order()); }
                    changed |= delta.affects_order();
                }
                let sources:Vec<_> = computers.entries().iter().map(|entry| Source::there(entry,&state,&presentation,&[],"")).collect();
                if changed { chips = spaces(&active_keys(&sources,&state.view),Some(&local),std::iter::empty()); }
                let mut actual:Vec<_> = chips.iter().filter(|c| *c != &local).map(Front::text).collect();
                actual.sort();
                // These synthetic idle chats are active solely while attention is set.
                let mut expected:Vec<_> = computers.entries().iter().flat_map(|e| e.rows.iter()
                    .filter(|r| e.waiting.contains(&r.id) && !e.archived.contains(&r.id) && !r.is_hidden_started())
                    .map(|r| format!("{}/chat/{}",e.pin.as_str(),r.id))).collect();
                expected.sort();
                assert_eq!(actual,expected,"seed {seed}, batch {round}");
            }
        }
    }

    #[test]
    fn a_catalog_then_its_rows() {
        let mut computers = two();
        assert_eq!(ids(&computers, 'A'), ["a2", "a1"], "the most recent first");
        assert_eq!(computers.get(&pin('A')).unwrap().waiting, HashSet::from(["a2".to_owned()]));
        let change = computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![row("a1", 30., true), row("a3", 1., false)], &["a2"]));
        assert_eq!(change, Change { changed: vec![pin('A')], ..Default::default() });
        let a = computers.get(&pin('A')).unwrap();
        assert_eq!(ids(&computers, 'A'), ["a1", "a3"]);
        assert_eq!(a.waiting, HashSet::from(["a1".to_owned()]));
        assert_eq!(a.total, 2);
        // The filter's sets follow the rows as `waiting` does.
        let mut archived = row("a3", 2., false);
        archived.archived = true;
        let mut hidden = row("a1", 30., false);
        hidden.hidden = true;
        computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![archived, hidden], &[]));
        let a = computers.get(&pin('A')).unwrap();
        assert_eq!((&a.archived, &a.hidden), (&HashSet::from(["a3".to_owned()]), &HashSet::from(["a1".to_owned()])));
        computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![row("a1", 31., false)], &["a3"]));
        let a = computers.get(&pin('A')).unwrap();
        assert!(a.archived.is_empty() && a.hidden.is_empty() && a.waiting.is_empty());
        // A new catalog says them all again.
        let mut both = row("z", 1., true);
        (both.archived, both.hidden) = (true, true);
        computers.apply(1, catalog('A', "1:1:1", generation("a", 3), true, vec![both]));
        let a = computers.get(&pin('A')).unwrap();
        assert!(a.archived.contains("z") && a.hidden.contains("z") && a.waiting.contains("z"));
    }

    #[test]
    fn rows_of_another_generation_are_dropped() {
        let mut computers = two();
        let before = computers.get(&pin('A')).cloned();
        for g in [generation("a", 2), generation("a", 4), generation("b", 3)] {
            assert!(computers.apply(1, rows('A', "1:1:1", g, vec![row("x", 1., false)], &["a1"])).is_empty());
        }
        assert!(computers.apply(1, rows('A', "9:9:9", generation("a", 3), vec![row("x", 1., false)], &[])).is_empty());
        assert_eq!(computers.get(&pin('A')).cloned(), before);
        // A newer generation's catalog moves the fence: the old one's rows no longer apply, and the
        // old identity is said ended.
        let change = computers.apply(1, catalog('A', "1:1:1", generation("a", 4), true, vec![row("n", 1., false)]));
        assert_eq!(change.ended, vec![Identity { computer: pin('A'), incarnation: "1:1:1".into(), generation: generation("a", 3) }]);
        assert!(computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![row("late", 1., false)], &[])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["n"]);
    }

    #[test]
    fn a_catalog_of_an_older_generation_or_another_start_is_dropped() {
        let mut computers = two();
        assert!(computers.apply(1, catalog('A', "1:1:1", generation("a", 2), true, vec![])).is_empty());
        // Another start on the same attachment is no start of this broker.
        assert!(computers.apply(1, catalog('A', "1:1:1", generation("b", 9), true, vec![])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["a2", "a1"]);
        // The same generation again, live: a new baseline, taken.
        assert!(!computers.apply(1, catalog('A', "1:1:1", generation("a", 3), true, vec![row("z", 1., false)])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["z"]);
    }

    #[test]
    fn a_catalog_for_a_retired_incarnation_is_dropped() {
        let mut computers = two();
        // A's pairing file replaced: a new incarnation; the old one retires whole.
        let change = computers.apply(1, list(vec![listed('A', "1:1:2"), listed('B', "2:2:2")]));
        assert_eq!(change.retired, vec![(pin('A'), "1:1:1".to_owned())]);
        assert_eq!(change.ended, vec![Identity { computer: pin('A'), incarnation: "1:1:1".into(), generation: generation("a", 3) }]);
        assert_eq!(change.changed, vec![pin('A')]);
        let a = computers.get(&pin('A')).unwrap();
        assert!(a.rows.is_empty() && a.generation.is_none() && !a.live && a.waiting.is_empty());
        assert!(computers.apply(1, catalog('A', "1:1:1", generation("a", 4), true, vec![row("old", 1., false)])).is_empty());
        assert!(computers.apply(1, rows('A', "1:1:1", generation("a", 3), vec![row("old", 1., false)], &[])).is_empty());
        assert!(computers.get(&pin('A')).unwrap().rows.is_empty());
        // The new incarnation's catalog is taken, whatever generation it names (its row not named
        // `new`: this window's word for a new chat, never taken in).
        assert!(!computers.apply(1, catalog('A', "1:1:2", generation("a", 0), true, vec![row("fresh", 1., false)])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["fresh"]);
        // A Computer no longer listed is retired, and nothing of it is taken.
        let change = computers.apply(1, list(vec![listed('B', "2:2:2")]));
        assert_eq!(change.retired, vec![(pin('A'), "1:1:2".to_owned())]);
        assert!(computers.get(&pin('A')).is_none());
        assert!(computers.apply(1, catalog('A', "1:1:2", generation("a", 1), true, vec![row("fresh", 1., false)])).is_empty());
    }

    #[test]
    fn a_frame_of_one_computer_touches_no_other() {
        let mut computers = two();
        let b = computers.get(&pin('B')).cloned();
        for frame in [
            catalog('A', "1:1:1", generation("a", 5), true, vec![row("b1", 99., true)]),
            rows('A', "1:1:1", generation("a", 5), vec![row("b1", 100., true)], &["b1"]),
            catalog('A', "1:1:1", generation("a", 6), false, vec![]),
        ] {
            let change = computers.apply(1, frame);
            assert_eq!(change.changed, vec![pin('A')]);
            assert_eq!(computers.get(&pin('B')).cloned(), b);
        }
        // A list that renames A changes A alone.
        let mut renamed = listed('A', "1:1:1");
        renamed.name = "Studio".into();
        let change = computers.apply(1, list(vec![renamed, listed('B', "2:2:2")]));
        assert_eq!(change, Change { changed: vec![pin('A')], ..Default::default() });
        assert_eq!(computers.get(&pin('B')).cloned(), b);
        assert_eq!(computers.get(&pin('A')).unwrap().name, "Studio");
    }

    #[test]
    fn saved_rows_never_replace_live_rows_of_the_same_generation() {
        let mut computers = two();
        let before = computers.get(&pin('A')).cloned();
        assert!(computers.apply(1, catalog('A', "1:1:1", generation("a", 3), false, vec![row("saved", 1., false)])).is_empty());
        assert_eq!(computers.get(&pin('A')).cloned(), before);
        // Saved rows before the baseline: shown still, then replaced in one frame by the live ones;
        // deltas wait for the baseline.
        let mut fresh = Computers::default();
        fresh.apply(1, list(vec![listed('A', "1:1:1")]));
        fresh.apply(1, catalog('A', "1:1:1", generation("a", 0), false, vec![row("saved", 1., false)]));
        assert!(!fresh.get(&pin('A')).unwrap().live);
        assert!(fresh.apply(1, rows('A', "1:1:1", generation("a", 0), vec![row("delta", 2., false)], &[])).is_empty());
        assert_eq!(ids(&fresh, 'A'), ["saved"]);
        fresh.apply(1, catalog('A', "1:1:1", generation("a", 0), true, vec![row("live", 2., false)]));
        assert!(fresh.get(&pin('A')).unwrap().live);
        assert_eq!(ids(&fresh, 'A'), ["live"]);
        // A newer generation's saved rows are taken: the fence moves, and the rows are no longer live.
        fresh.apply(1, catalog('A', "1:1:1", generation("a", 1), false, vec![row("live", 2., false)]));
        assert!(!fresh.get(&pin('A')).unwrap().live);
    }

    #[test]
    fn an_older_attachment_is_never_heard_and_a_newer_one_starts_afresh() {
        let mut computers = two();
        let change = computers.detach(1);
        assert_eq!(change.changed.len(), 2);
        assert!(computers.entries().iter().all(|entry| !entry.live && !entry.rows.is_empty()), "rows still, not live");
        // The broker started again: its generations have another start, taken on the new attachment;
        // the saved rows (live: false) come first, the live baseline after.
        assert!(computers.apply(2, list(vec![listed('A', "1:1:1"), listed('B', "2:2:2")])).is_empty(), "the same list: nothing to say");
        assert!(computers.apply(2, rows('A', "1:1:1", generation("a", 3), vec![row("x", 1., false)], &[])).is_empty(), "the old generation's rows, on the new attachment");
        assert!(!computers.apply(2, catalog('A', "1:1:1", generation("c", 0), false, vec![row("saved", 1., false)])).is_empty());
        assert!(!computers.apply(2, catalog('A', "1:1:1", generation("c", 0), true, vec![row("live", 1., false)])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["live"]);
        // Anything of attachment 1 arriving late is dropped, whatever it says.
        assert!(computers.apply(1, list(vec![])).is_empty());
        assert!(computers.apply(1, catalog('A', "1:1:1", generation("a", 9), true, vec![])).is_empty());
        assert!(computers.detach(1).is_empty());
        assert_eq!(computers.entries().len(), 2);
        // Re-attached to the same broker: the same start, taken again at its count.
        computers.detach(2);
        assert!(!computers.apply(3, catalog('A', "1:1:1", generation("c", 0), true, vec![row("again", 1., false)])).is_empty());
        assert_eq!(ids(&computers, 'A'), ["again"]);
    }

    #[test]
    fn the_list_keeps_what_it_can_and_says_what_it_moved() {
        let mut computers = two();
        // Order alone: both moved.
        let change = computers.apply(1, list(vec![listed('B', "2:2:2"), listed('A', "1:1:1")]));
        assert_eq!(change.changed, vec![pin('B'), pin('A')]);
        assert!(change.retired.is_empty());
        assert_eq!(computers.entries().iter().map(|e| e.pin.clone()).collect::<Vec<_>>(), vec![pin('B'), pin('A')]);
        // A status change keeps the rows; a key named twice is one entry, the first.
        let mut down = listed('A', "1:1:1");
        down.status = status(ReachState::Unreachable);
        let change = computers.apply(1, list(vec![listed('B', "2:2:2"), down, listed('A', "7:7:7")]));
        assert_eq!(change, Change { changed: vec![pin('A')], ..Default::default() });
        assert_eq!(computers.entries().len(), 2);
        assert_eq!(ids(&computers, 'A'), ["a2", "a1"]);
        // Nothing paired, no broker: everything retired.
        let change = computers.clear();
        assert_eq!(change.retired.len(), 2);
        assert_eq!(change.ended.len(), 2);
        assert!(computers.entries().is_empty());
    }

    #[test]
    fn identities_say_which_rows_are_current() {
        let mut computers = two();
        let a = computers.get(&pin('A')).unwrap().identity().unwrap();
        assert!(computers.is_current(&a));
        computers.apply(1, catalog('A', "1:1:1", generation("a", 4), true, vec![]));
        assert!(!computers.is_current(&a));
        assert!(computers.is_current(&computers.get(&pin('A')).unwrap().identity().unwrap()));
    }

    #[test]
    fn pins_pulses_kinds_and_totals_follow_the_rows_identity() {
        let mut m = Computers::default();
        let g1 = generation("ab", 1);
        let mut kind = listed('A', "1:2:3");
        kind.machine = Some(Machine::Desktop);
        m.apply(1, list(vec![kind, listed('B', "4:5:6")]));
        let mut pinned = row("p", 2., false);
        pinned.pinned = true;
        m.apply(1, catalog('A', "1:2:3", g1.clone(), true, vec![pinned, row("q", 1., false)]));
        let a = m.get(&pin('A')).unwrap();
        assert_eq!(a.machine, Some(Machine::Desktop));
        assert!(m.get(&pin('B')).unwrap().machine.is_none());
        assert!(a.pinned.contains("p") && !a.pinned.contains("q"));
        // A pulse of the current identity is kept; of an older generation, or another
        // Computer's incarnation, dropped; null lets it go.
        let pulse = |inc: &str, g: Generation, p: Option<Pulse>| FromBroker::Pulse(PulseFrame { computer: pin('A'), incarnation: inc.into(), generation: g, chat: "p".into(), pulse: p });
        let doing = Pulse { doing: "tool".into(), tool: Some("Bash".into()), event: None, at: 3. };
        assert!(m.apply(1, pulse("1:2:3", g1.clone(), Some(doing.clone()))).changed.contains(&pin('A')));
        assert_eq!(m.get(&pin('A')).unwrap().pulses.get("p"), Some(&doing));
        assert!(m.apply(1, pulse("1:2:3", generation("ab", 0), None)).is_empty());
        assert!(m.apply(1, pulse("9:9:9", g1.clone(), None)).is_empty());
        assert!(m.get(&pin('A')).unwrap().pulses.contains_key("p"));
        m.apply(1, pulse("1:2:3", g1.clone(), None));
        assert!(m.get(&pin('A')).unwrap().pulses.is_empty());
        // `rows` says the total now; removing a pinned chat unpins it here.
        let FromBroker::Rows(mut r) = rows('A', "1:2:3", g1.clone(), vec![], &["p"]) else { panic!() };
        r.total = 40;
        m.apply(1, FromBroker::Rows(r));
        let a = m.get(&pin('A')).unwrap();
        assert_eq!(a.total, 40);
        assert!(!a.pinned.contains("p"));
        // A saved catalog says nothing of what a Bot does now.
        let FromBroker::Catalog(mut saved) = catalog('A', "1:2:3", generation("cd", 0), false, vec![row("q", 1., false)]) else { panic!() };
        saved.pulses = Some([("q".to_string(), doing)].into_iter().collect());
        let mut fresh = Computers::default();
        fresh.apply(1, list(vec![listed('A', "1:2:3")]));
        fresh.apply(1, FromBroker::Catalog(saved));
        assert!(fresh.get(&pin('A')).unwrap().pulses.is_empty());
    }
}
