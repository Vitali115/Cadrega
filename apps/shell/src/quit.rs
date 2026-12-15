//! One bounded decision while the helper can still flush the pages the window holds.
use futures::channel::oneshot;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub const FIRST_REPLY: Duration = Duration::from_secs(2);
const TOTAL: Duration = Duration::from_secs(15);
const CORE_RESERVE: Duration = Duration::from_secs(4);
const HELPER_EXIT_RESERVE: Duration = Duration::from_millis(500);
const LOG_RESERVE: Duration = Duration::from_millis(100);

/// Every stage receives an endpoint calculated from the same monotonic instant.
#[derive(Clone, Copy)]
pub struct Deadline { pub end: Instant }

impl Deadline {
    pub fn new() -> Self { Self { end: Instant::now() + TOTAL } }
    pub fn helper_exit(self) -> Instant { self.end - CORE_RESERVE }
    pub fn decision(self) -> Instant { self.helper_exit() - HELPER_EXIT_RESERVE }
    pub fn core_notice(self) -> Instant { self.end - LOG_RESERVE }
}


#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    Ordinary,
    FlushOnly,
    ForceSeal,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[serde(skip)]
    Woke,
    Stalled,
    Pending,
    Allow,
    Cancel,
}

pub type Reply = (State, Vec<String>);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct SaveFile { pub cwd:String, pub path:String }

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum DraftDigest {
    Scoped { file:SaveFile, value:String },
    Unscoped(String),
}

#[cfg(test)]
impl From<&str> for DraftDigest {
    fn from(value:&str) -> Self { Self::Unscoped(value.into()) }
}

impl DraftDigest {
    fn file(&self) -> Option<&SaveFile> {
        match self { Self::Scoped {file,..} => Some(file), Self::Unscoped(_) => None }
    }
}

#[cfg(test)]
fn fixture_digest(path:&str, value:&str) -> DraftDigest {
    let path = std::path::Path::new(path);
    DraftDigest::Scoped {file:SaveFile {cwd:path.parent().unwrap().display().to_string(),path:path.file_name().unwrap().to_string_lossy().into_owned()},value:value.into()}
}

/// The page's document session, its incarnation, and its buffer revision travel
/// together. The socket generation is assigned by the shell on receipt.
#[derive(Clone, Deserialize, PartialEq, Eq)]
pub struct Entry {
    pub owner: String,
    pub generation: String,
    pub revision: u64,
    pub path: String,
    pub status: Status,
    #[serde(default)]
    pub closed: bool,
    pub digest: Option<DraftDigest>,
    #[serde(rename = "pageLabel")]
    pub page_label: Option<String>,
    /// Navigation only. Document identity and discard consent remain bound to the revision.
    #[serde(rename = "tabId", default)]
    pub tab_id: Option<String>,
    #[serde(skip)]
    pub connection: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Status { Dirty, Closed, Unconfirmed }

impl Entry {
    fn same_revision(&self, other: &Self) -> bool {
        self.connection == other.connection && self.owner == other.owner &&
            self.generation == other.generation && self.revision == other.revision
    }

    pub fn label(&self) -> String {
        match self.status {
            Status::Closed => cadrega_i18n::tf("shell.quit.tabClosed", &[("value", &(self.path).to_string())]),
            Status::Unconfirmed if self.closed => cadrega_i18n::tf("shell.quit.closedUnconfirmed", &[("value", &(self.path).to_string()), ("second", &(self.page_label.as_deref().unwrap_or(cadrega_i18n::t("shell.quit.tab"))).to_string())]),
            Status::Unconfirmed if self.owner == "page" && let Some(page) = &self.page_label => cadrega_i18n::tf("shell.quit.noResponse", &[("page", &(page).to_string())]),
            Status::Unconfirmed if let Some(page) = &self.page_label => cadrega_i18n::tf("shell.quit.unconfirmed", &[("value", &(self.path).to_string()), ("page", &(page).to_string())]),
            Status::Unconfirmed if self.owner != "page" => cadrega_i18n::tf("shell.quit.unconfirmedFile", &[("value", &(self.path).to_string())]),
            _ => self.path.clone(),
        }
    }
}

// Debug output may be captured by the shell logger. Content digests stay in memory.
impl std::fmt::Debug for Entry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { self.label().fmt(f) }
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Evidence {
    Saved { entry: Entry },
    Checked { #[serde(rename="attemptId")] attempt_id:u64, path:String, digest:DraftDigest, entries:Vec<Entry> },
    Retired { generation: String, revision: u64, clean: bool },
    Clean { generation: String, revision: u64, entries: Vec<Entry> },
    Discarded { entries: Vec<Entry> },
}
impl std::fmt::Debug for Evidence {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Saved { .. } => "owner disk acknowledgement",
            Self::Checked { .. } => "quit disk read",
            Self::Retired { .. } => "page retirement",
            Self::Clean { .. } => "editor clean receipt",
            Self::Discarded { .. } => "discard consent",
        })
    }
}

/// Darwin returns both Mach clocks sampled at the same instant. With a null
/// third argument it does not read the calendar. Their offset changes only
/// when the machine sleeps (XNU's mach_get_times, available since macOS 10.12).
#[cfg(target_os = "macos")]
fn sleep_offset() -> Option<u64> {
    unsafe extern "C" {
        fn mach_get_times(awake: *mut u64, continuous: *mut u64, calendar: *mut std::ffi::c_void) -> i32;
    }
    let (mut awake, mut continuous) = (0, 0);
    let status = unsafe { mach_get_times(&mut awake, &mut continuous, std::ptr::null_mut()) };
    (status == 0).then(|| continuous - awake)
}
#[cfg(not(target_os = "macos"))]
fn sleep_offset() -> Option<u64> { Some(0) }

#[derive(Clone)]
pub struct Reports(std::sync::Arc<std::sync::Mutex<CurrentReport>>, fn() -> Option<u64>);

impl Default for Reports {
    fn default() -> Self { Self(Default::default(), sleep_offset) }
}

#[derive(Default)]
struct CurrentReport {
    id: u64,
    mode: Option<Mode>,
    last: Option<Vec<Entry>>,
    inherited: Vec<Entry>,
    connection: Option<u64>,
    departed: Vec<Entry>,
    // Entries from explicit retirements on the current socket. Its helper
    // can still present them for discard, or provide matching disk evidence.
    retired_entries: Vec<Entry>,
    // Keep each live document's latest dirty buffer across inventory omissions.
    // Evidence for an identical buffer stays valid when a Pending repeats it.
    known_drafts: Vec<KnownDraft>,
    disk_check: Option<(u64, Instant, Vec<Entry>)>,
    sleep_offset: Option<u64>,
    released: bool,
    ordinary_proposal: Option<(u64, Instant)>,
    awaiting_first: bool,
    first_reply_missed: bool,
    acknowledged: bool,
    teardown_connection: Option<u64>,
    teardown_answers: Option<TeardownAnswers>,
    pages: Vec<Entry>,
    after_cutoff: Vec<Entry>,
    force_committed: bool,
    cutoff: Option<Instant>,
    unanswered_departed: Vec<Entry>,
    certificate: Option<Certificate>,
    page_receipts: Vec<PageReceipt>,
    // A ticket remembers owners and their last named files even if a later
    // ordinary inventory omits them. Only a receipt can answer for an owner.
    roster: Vec<Entry>,
    named: Vec<Entry>,
    // Only flush-only can complete when its collection budget is exhausted.
    flush_cutoff: Option<Instant>,
    automatic_consent: Option<Vec<Entry>>,
    displaced: bool,
    final_shown: bool,
    logged_late: usize,
    sealed: Option<Vec<Entry>>,
    #[cfg(test)]
    described: Vec<Entry>,
}

#[cfg(test)]
pub const NO_FILE_REPLY: &str = "Nessuna risposta sulle schede File aperte.";
pub fn no_file_reply() -> &'static str { cadrega_i18n::t("shell.quit.noResponseAboutOpenFile") }

// Diagnostic evidence from the final ticket's departing connection. It
// never participates in decisions, including a retry after EOF.
struct TeardownAnswers {
    complete: bool,
    entries: Vec<Entry>,
}

struct Certificate {
    connection: u64,
    pages: Vec<Entry>,
    entries: Vec<Entry>,
    current: bool,
}

struct KnownDraft { entry: Entry, page_revision: u64, proof: Option<DraftProof> }
enum DraftProof { Saved, Clean, Discarded }

impl KnownDraft {
    fn matches(&self, connection:u64, entry:&Entry) -> bool {
        self.entry.connection == connection && self.entry.generation == entry.generation &&
            self.entry.owner == entry.owner && self.entry.revision == entry.revision && self.entry.path == entry.path
    }
}

struct PageReceipt { page: Entry, entries: Vec<Entry> }

impl PageReceipt {
    fn covers(&self, page: &Entry, entries: &[Entry]) -> bool {
        if !same_page(&self.page,page) || self.page.revision != page.revision { return false; }
        same_entries(self.entries.iter(), entries.iter().filter(|e| same_page(e,page)))
    }
}

// Compare the complete inventory, including multiplicity. Repeating one
// owner cannot stand in for a different owner at the same pathname.
fn same_entries<'a>(shown: impl Iterator<Item=&'a Entry>, now: impl Iterator<Item=&'a Entry>) -> bool {
    fn key(e:&Entry) -> (u64,&str,&str,u64,&str,Status,bool) {
        (e.connection, &e.generation, &e.owner, e.revision, &e.path, e.status, e.closed)
    }
    let mut counts = std::collections::HashMap::new();
    for e in shown { *counts.entry(key(e)).or_insert(0usize) += 1; }
    for e in now {
        let k = key(e);
        let Some(count) = counts.get_mut(&k) else { return false };
        *count -= 1;
        if *count == 0 { counts.remove(&k); }
    }
    counts.is_empty()
}

fn same_page(a: &Entry, b: &Entry) -> bool {
    a.connection == b.connection && a.generation == b.generation
}

fn extend_missing(entries: &mut Vec<Entry>, additional: &[Entry]) {
    for entry in additional {
        if !entries.iter().any(|e| e.same_revision(entry)) { entries.push(entry.clone()); }
    }
}

fn labels(entries: &[Entry]) -> Vec<String> { entries.iter().map(Entry::label).collect() }

impl CurrentReport {
    #[cfg(test)]
    fn discard_departed(&mut self, shown: &[Entry]) {
        let discarded = |entry: &Entry| entry.status == Status::Closed &&
            shown.iter().any(|a| a.same_revision(entry) && a.status == Status::Closed && a.path == entry.path);
        self.departed.retain(|e| !discarded(e));
        self.inherited.retain(|e| !discarded(e));
        if let Some(last) = &mut self.last { last.retain(|e| !discarded(e)); }
    }

    #[cfg(test)]
    fn visible(&self) -> Option<Vec<Entry>> {
        let mut entries = self.last.clone()?;
        if self.awaiting_first {
            for page in &self.pages {
                let mut found = false;
                for entry in &mut entries {
                    if entry.connection == page.connection && entry.generation == page.generation {
                        found = true;
                        entry.status = Status::Unconfirmed;
                    }
                }
                if !found { entries.push(page.clone()); }
            }
            for lost in &self.unanswered_departed {
                entries.retain(|entry| !entry.same_revision(lost));
                entries.push(lost.clone());
            }
        }
        Some(entries)
    }

    fn freeze_if_expired(&mut self) {
        if !self.displaced && self.cutoff.is_some_and(|end| Instant::now() >= end) && self.sealed.is_none() { self.freeze(); }
    }

    fn collection(&self) -> Vec<Entry> {
        let mut entries = self.last.clone().unwrap_or_default();
        for page in &self.roster {
            if self.page_receipts.iter().any(|r| r.covers(page, self.last.as_deref().unwrap_or_default())) { continue; }
            let mut named = false;
            for entry in &mut entries {
                if same_page(entry, page) && entry.owner != "page" {
                    entry.status = Status::Unconfirmed;
                    named = true;
                }
            }
            for last in self.named.iter().filter(|e| same_page(e, page)) {
                if !entries.iter().any(|e| same_page(e, last) && e.owner == last.owner) {
                    entries.push(Entry { status:Status::Unconfirmed, ..last.clone() });
                    named = true;
                }
            }
            if named { entries.retain(|e| !same_page(e,page) || e.owner != "page"); }
            else if !entries.iter().any(|e| same_page(e,page)) { entries.push(page.clone()); }
        }
        let no_inventory = self.first_reply_missed && self.roster.is_empty();
        let no_force_receipt = self.cutoff.is_some() && entries.is_empty() && !self.certificate_covers();
        if self.unanswered_departed.is_empty() && (no_inventory || no_force_receipt) {
            entries.push(Entry {closed:false, owner:"page".into(), generation:"helper".into(), revision:self.id,
                path:no_file_reply().into(), status:Status::Unconfirmed, digest:None,
                tab_id:None, page_label:None, connection:self.connection.unwrap_or_default() });
        }
        for missing in &self.unanswered_departed {
            entries.retain(|e| !e.same_revision(missing));
            entries.push(missing.clone());
        }
        entries
    }

    fn observe(&mut self, pages: &[Entry], entries: &[Entry]) {
        for page in pages {
            if self.roster.iter().any(|p| same_page(p,page) && p.revision > page.revision) { continue; }
            self.roster.retain(|p| !same_page(p, page));
            self.roster.push(page.clone());
        }
        for entry in entries.iter().filter(|e| !e.closed && e.generation != "chooser") {
            let page_revision = if let Some(page) = self.roster.iter().find(|p| same_page(p, entry)) {
                page.revision
            } else {
                let revision = if entry.owner == "page" { entry.revision } else { 0 };
                self.roster.push(Entry {owner:"page".into(), path:cadrega_i18n::t("shell.quit.unconfirmedFileTab").into(),
                    revision, status:Status::Unconfirmed, ..entry.clone()});
                revision
            };
            if entry.owner != "page" {
                self.observe_draft(entry, page_revision);
                self.named.retain(|e| !(same_page(e,entry) && e.owner == entry.owner));
                self.named.push(entry.clone());
            }
        }
    }

    fn observe_draft(&mut self, entry:&Entry, page_revision:u64) {
        let current = self.known_drafts.iter_mut().find(|d| same_page(&d.entry,entry) && d.entry.owner == entry.owner);
        if let Some(draft) = current {
            if entry.revision < draft.entry.revision { return; }
            if entry.revision == draft.entry.revision && draft.entry.path == entry.path {
                if page_revision < draft.page_revision { return; }
                draft.page_revision = page_revision;
                if matches!(draft.proof, Some(DraftProof::Clean)) { draft.proof = None; }
                if entry.digest.is_some() && entry.digest != draft.entry.digest {
                    draft.entry.digest = entry.digest.clone();
                    draft.proof = None;
                }
                return;
            }
            *draft = KnownDraft { entry:entry.clone(), page_revision, proof:None };
        } else {
            self.known_drafts.push(KnownDraft { entry:entry.clone(), page_revision, proof:None });
        }
    }

    fn set_certificate(&mut self, connection:u64, mut pages:Vec<Entry>, mut entries:Vec<Entry>) {
        for e in entries.iter_mut().chain(&mut pages) { e.connection = connection; }
        self.named.retain(|e| !pages.iter().any(|p| same_page(e,p)));
        self.observe(&pages, &entries);
        // This is the issuer's final roster. An earlier single-page receipt
        // cannot explain why a live owner is absent from that roster.
        self.page_receipts.clear();
        for page in &pages {
            self.remember_seal(page.clone(), entries.iter().filter(|e| same_page(e,page)).cloned().collect());
        }
        self.certificate = Some(Certificate { connection, pages, entries, current:true});
    }

    fn remember_seal(&mut self, page:Entry, entries:Vec<Entry>) {
        for draft in &mut self.known_drafts {
            if same_page(&draft.entry,&page) && page.revision > draft.page_revision &&
                !entries.iter().any(|e| e.owner == draft.entry.owner) {
                draft.page_revision = page.revision;
                draft.proof.get_or_insert(DraftProof::Clean);
            }
        }
        self.page_receipts.retain(|r| !same_page(&r.page,&page));
        self.page_receipts.push(PageReceipt {page, entries});
    }

    fn certificate_covers(&self) -> bool {
        self.certificate.as_ref().is_some_and(|c|
            c.current && Some(c.connection) == self.connection && self.unanswered_departed.is_empty() &&
            self.roster.iter().all(|p| c.pages.iter().any(|answered| same_page(p,answered) && p.revision == answered.revision)) &&
            Reports::covers(&c.entries, self.last.as_deref().unwrap_or_default()))
    }

    fn freeze(&mut self) -> Vec<Entry> {
        if let Some(sealed) = &self.sealed { return sealed.clone(); }
        let entries = self.collection();
        self.sealed = Some(entries.clone());
        entries
    }

    // A replacement can certify a fresh collection on the same ticket. The
    // decision must be justified entirely by its own receipt and the entries
    // originally shown, including at the last check before replying to AppKit.
    fn force_certifies(&self, shown: &[Entry]) -> bool {
        self.certificate_covers() && !self.final_shown &&
            self.sealed.as_deref().is_some_and(|sealed|
                sealed.iter().all(|e| e.status != Status::Unconfirmed) &&
                Reports::covers(sealed, &self.collection()) &&
                (sealed.is_empty() || Reports::covers(shown, sealed)))
    }

    fn present_final(&mut self) -> Vec<Entry> {
        if !self.final_shown && !self.force_committed && (self.displaced || self.certificate.is_some()) {
            self.sealed = None;
        }
        self.final_shown = true;
        self.freeze()
    }

    fn log_abandoned(&mut self) {
        if self.force_committed {
            for entry in self.after_cutoff.iter().skip(self.logged_late) { log_after_consent(entry); }
            self.logged_late = self.after_cutoff.len();
        }
    }

    fn lost_owner(&mut self) {
        self.freeze_if_expired();
        self.displaced = true;
        if self.cutoff.is_some() && !self.final_shown && !self.force_committed {
            self.sealed = None;
            self.after_cutoff.clear();
        }
        // After the final affirmative decision, shutdown closes this socket.
        // Keep the report honest about clean pages whose receipt still covers
        // their latest revision. All receipts still lose their authority at EOF.
        if self.teardown_connection.take().is_some_and(|connection| self.connection == Some(connection)) {
            let entries = self.last.as_deref().unwrap_or_default();
            let receipts = &self.page_receipts;
            let answered: Vec<_> = receipts.iter().filter(|receipt|
                self.roster.iter().any(|page| receipt.covers(page, entries))).collect();
            self.teardown_answers = Some(TeardownAnswers {
                complete: self.certificate_covers(),
                entries: answered.iter().flat_map(|receipt| receipt.entries.iter().cloned()).collect(),
            });
            let pages = &mut self.pages;
            self.roster.retain(|page| {
                let clean = receipts.iter().any(|r| r.entries.is_empty() && r.covers(page, entries));
                if clean { pages.retain(|known| !same_page(known, page)); }
                !clean
            });
        }
        self.certificate = None;
        self.disk_check = None;
        self.page_receipts.clear();
        if self.connection.is_some() && !self.roster.is_empty() {
            let unanswered: Vec<_> = self.collection().into_iter().filter(|e| e.status == Status::Unconfirmed).collect();
            extend_missing(&mut self.unanswered_departed, &unanswered);
        }
        for draft in self.known_drafts.drain(..).filter(|d| d.proof.is_none()) {
            let entry = Entry {closed:true, status:Status::Closed, ..draft.entry};
            extend_missing(&mut self.departed, &[entry]);
        }
        self.roster.clear();
        self.named.clear();
        self.acknowledged = false;
        for mut entry in self.last.take().unwrap_or_default() {
            entry.closed = true;
            entry.status = Status::Closed;
            extend_missing(&mut self.departed, &[entry]);
        }
        for page in &self.pages {
            if !self.departed.iter().any(|e| e.connection == page.connection && e.generation == page.generation) {
                self.departed.push(Entry {status:Status::Closed, closed:true, ..page.clone()});
            }
        }
        self.last = Some(self.departed.clone());
        self.inherited.clear();
        self.retired_entries.clear();
        self.connection = None;
        self.pages.clear();
    }

    fn connect(&mut self, connection: u64) {
        if self.connection.is_some_and(|prior| prior != connection) { self.lost_owner(); }
        if self.connection != Some(connection) { self.teardown_answers = None; }
        self.connection = Some(connection);
    }

    fn record_late(&mut self, entries:&[Entry]) {
        if let Some(sealed) = &self.sealed {
            for entry in entries {
                let shown = sealed.iter().find(|e| e.same_revision(entry) && e.path == entry.path);
                let late = self.force_committed || shown.is_none_or(|e| e.status == Status::Unconfirmed);
                if late && !self.after_cutoff.iter().any(|e| e.same_revision(entry) && e.path == entry.path) {
                    self.after_cutoff.push(entry.clone());
                }
            }
        }
        self.log_abandoned();
    }

    fn update(&mut self, connection: u64, mut entries: Vec<Entry>, confirmed: bool) {
        self.connect(connection);
        for entry in &mut entries { entry.connection = connection; }
        self.observe(&[], &entries);
        self.record_late(&entries);
        if confirmed { self.inherited.clear(); }
        else { extend_missing(&mut entries, &self.inherited); }
        extend_missing(&mut entries, &self.retired_entries);
        extend_missing(&mut entries, &self.departed);
        self.replace_inventory(entries);
    }

    fn replace_inventory(&mut self, entries: Vec<Entry>) {
        self.page_receipts.retain(|r| self.roster.iter().any(|p| r.covers(p,&entries)));
        self.last = Some(entries);
        // A return to the same inventory after a change cannot revive a receipt.
        if !self.certificate_covers() && let Some(c) = &mut self.certificate { c.current = false; }
    }
}

pub struct Reporter {
    id: u64,
    reports: Reports,
    mode: Mode,
    decision: Instant,
    reply: mpsc::Sender<Reply>,
}
impl Reporter {
    #[cfg(test)]
    pub fn send(&self, report: Reply, confirmed: bool) { self.receive(0, report, confirmed); }

    // Older waiter fixtures supply filenames. Give each simulated revision a distinct id.
    #[cfg(test)]
    pub fn receive(&self, connection: u64, report: Reply, confirmed: bool) {
        static REVISION: AtomicU64 = AtomicU64::new(1);
        let entries = report.1.into_iter().map(|path| Entry {
            closed:false,
            owner: path.clone(), path, revision: REVISION.fetch_add(1, Ordering::Relaxed),
            generation: "fixture".into(), status: Status::Dirty, digest: None, tab_id:None, page_label: None, connection,
        }).collect();
        if confirmed && matches!(report.0, State::Allow) && self.mode != Mode::Ordinary {
            let pages = self.reports.0.lock().unwrap().roster.clone();
            self.receive_roster(connection, report.0, entries, true, pages);
        } else { self.receive_entries(connection, report.0, entries, confirmed); }
    }

    #[cfg(test)]
    pub fn ordinary_proposal(&self, connection: u64, entries: Vec<Entry>) -> bool {
        let pages = self.fixture_pages(&entries);
        self.propose(connection, entries, pages)
    }
    /// The wire proposes ordinary allow. Only its commit receipt can finish the waiter.
    pub fn propose(&self, connection:u64, entries:Vec<Entry>, pages:Vec<Entry>) -> bool {
        self.receive_roster(connection, State::Pending, entries.clone(), true, vec![]);

        let mut active = self.reports.0.lock().unwrap();
        if active.id != self.id || active.connection != Some(connection) { return false; }
        active.ordinary_proposal = Some((connection, self.decision));
        active.acknowledged = false;
        if active.released || !self.reports.awake(&active) || !active.departed.is_empty() || Instant::now() >= self.decision { return false; }
        active.set_certificate(connection, pages, entries);
        active.certificate_covers()
    }

    pub fn ordinary(&self) -> bool { self.mode == Mode::Ordinary }

    pub fn acknowledge(&self, connection: u64, accepted: bool, entries: Vec<Entry>) {
        let mut active = self.reports.0.lock().unwrap();
        if active.id != self.id { return; }
        active.update(connection, entries, true);
        let valid = accepted && !active.released && self.reports.awake(&active) && active.ordinary_proposal.is_some_and(|(offered, end)|
            offered == connection && Instant::now() < end) &&
            active.certificate_covers();
        active.acknowledged = valid;
        if valid { active.displaced = false; }
        else { active.certificate = None; active.page_receipts.clear(); }
        let state = if !self.reports.awake(&active) { State::Woke } else if valid { State::Allow } else { State::Pending };
        let _ = self.reply.send((state, labels(active.last.as_deref().unwrap_or_default())));
    }

    #[cfg(test)]
    fn fixture_pages(&self, entries:&[Entry]) -> Vec<Entry> {
        entries.iter().filter(|e| !e.closed && e.generation != "chooser").map(|e|
            Entry {owner:"page".into(), status:Status::Unconfirmed, ..e.clone()}).collect()
    }

    #[cfg(test)]
    pub fn receive_entries(&self, connection:u64, state:State, entries:Vec<Entry>, confirmed:bool) {
        let pages = self.fixture_pages(&entries);
        if self.mode == Mode::Ordinary && matches!(state, State::Allow) && confirmed {
            if self.propose(connection, entries.clone(), pages) { self.acknowledge(connection,true,entries); }
            return;
        }
        self.receive_roster(connection, state, entries, confirmed, pages);
    }

    /// A page can seal while a sibling is silent. This receipt describes
    /// only that page; it never completes the quit waiter.
    pub fn sealed_page(&self, connection:u64, mut page:Entry, mut entries:Vec<Entry>) {
        let mut active = self.reports.0.lock().unwrap();
        if active.id != self.id || active.released || !self.reports.awake(&active) || Instant::now() >= self.decision { return; }
        active.connect(connection);
        page.connection = connection;
        for entry in &mut entries { entry.connection = connection; }
        if entries.iter().any(|e| !same_page(e,&page)) ||
            active.roster.iter().any(|p| same_page(p,&page) && p.revision > page.revision) { return; }
        active.record_late(&entries);
        active.named.retain(|e| !same_page(e,&page));
        active.observe(std::slice::from_ref(&page), &entries);
        let mut inventory = active.last.clone().unwrap_or_default();
        inventory.retain(|e| !same_page(e,&page));
        inventory.extend(entries.iter().cloned());
        active.remember_seal(page, entries);
        active.replace_inventory(inventory);
    }

    pub fn receive_roster(&self, connection:u64, mut state:State, entries:Vec<Entry>, confirmed:bool, pages:Vec<Entry>) {
        let mut active = self.reports.0.lock().unwrap();
        if active.id != self.id { return; }
        active.awaiting_first = false;
        active.first_reply_missed = false;
        active.freeze_if_expired();
        active.connect(connection);
        let terminal = matches!(state, State::Allow) && confirmed && Instant::now() < self.decision;
        if terminal {
            active.set_certificate(connection, pages, entries.clone());
            active.displaced = false;
        }
        active.update(connection, entries, confirmed || !matches!(state, State::Pending));
        if self.mode == Mode::ForceSeal && terminal && active.certificate_covers() && !active.final_shown && !active.force_committed {
            active.sealed = None;
            active.freeze();
        }
        if matches!(state, State::Allow) && (!terminal || !active.certificate_covers()) {
            state = State::Pending;
        }
        if !self.reports.awake(&active) { state = State::Woke; }
        let _ = self.reply.send((state, labels(active.last.as_deref().unwrap_or_default())));
    }
}
impl Drop for Reporter {
    fn drop(&mut self) {
        let mut active = self.reports.0.lock().unwrap();
        if active.id == self.id && active.last.is_some() { active.lost_owner(); }
    }
}
impl Reports {
    pub fn peer_connected(&self,connection:u64) { self.0.lock().unwrap().connect(connection); }
    pub fn check_departures(&self, id:u64, connection:u64, end:Instant) -> Vec<SaveFile> {
        let mut state = self.0.lock().unwrap();
        if state.id != id || state.released { return vec![]; }
        let mut candidates = state.retired_entries.clone();
        extend_missing(&mut candidates,&state.departed);
        candidates.retain(|e| e.digest.is_some());
        let mut paths:Vec<_> = candidates.iter().filter_map(|e| e.digest.as_ref()?.file().cloned()).collect();
        paths.sort();
        paths.dedup();
        state.disk_check = Some((connection,end,candidates));
        paths
    }

    #[cfg(test)]
    pub fn inventory(&self, connection: u64, entries: Vec<Entry>, evidence: Option<Evidence>) {
        self.inventory_with_pages(connection, entries, evidence, Vec::new());
    }

    pub fn inventory_with_pages(&self, connection: u64, entries: Vec<Entry>, evidence: Option<Evidence>, mut pages: Vec<Entry>) {
        let mut active = self.0.lock().unwrap();
        active.freeze_if_expired();
        active.connect(connection);
        for page in &mut pages { page.connection = connection; }
        if active.id == 0 || active.released {
            active.named.retain(|e| !pages.iter().any(|p| same_page(p,e)));
        }
        active.observe(&pages, &[]);
        active.pages = pages;
        let mut owner_save = None;
        match evidence {
            Some(Evidence::Saved { entry }) => { owner_save = Some(entry); }
            Some(Evidence::Checked {attempt_id,path,digest,entries:matched}) => {
                if digest.file().is_some() && let Some((issuer,end,requested)) = &active.disk_check && *issuer == connection &&
                    active.id == attempt_id && !active.released && self.awake(&active) && Instant::now() < *end {
                    let mut checked:Vec<_> = requested.iter().filter(|e| e.path == path && e.digest.as_ref() == Some(&digest)).cloned().collect();
                    checked.extend(matched.into_iter().filter(|e| e.closed).map(|e| Entry {connection,..e}));
                    let keep = |e:&Entry| !(e.path == path && e.digest.as_ref() == Some(&digest) &&
                        checked.iter().any(|c| c.same_revision(e) && c.path == path && c.digest == e.digest));
                    active.inherited.retain(keep);
                    active.retired_entries.retain(keep);
                    active.departed.retain(keep);
                    active.unanswered_departed.retain(keep);
                }
            }
            Some(Evidence::Clean { generation, revision, entries: resolved }) => {
                for draft in &mut active.known_drafts {
                    if draft.entry.connection == connection && draft.entry.generation == generation &&
                        revision > draft.page_revision && resolved.iter().any(|e| draft.matches(connection,e)) {
                        draft.page_revision = revision;
                        draft.proof.get_or_insert(DraftProof::Clean);
                    }
                }
            }
            Some(Evidence::Discarded { entries: discarded }) => {
                for draft in &mut active.known_drafts {
                    if discarded.iter().any(|e| draft.matches(connection,e)) { draft.proof = Some(DraftProof::Discarded); }
                }
            }
            Some(Evidence::Retired { generation, revision, clean }) => {
                let closed = entries.iter().filter(|e| e.closed && e.generation == generation);
                let belongs = |e:&Entry| e.connection == connection && e.generation == generation;
                // A notice for an older registration cannot retire a new one.
                // Attached closed revisions remain dirty even if the notice calls
                // the retirement clean. A dirty notice without any names is incomplete.
                let complete = clean || closed.clone().next().is_some();
                if complete && !active.pages.iter().any(belongs) &&
                    !active.roster.iter().any(|p| belongs(p) && p.revision > revision) {
                    let known = std::mem::take(&mut active.known_drafts);
                    for draft in known {
                        if !belongs(&draft.entry) { active.known_drafts.push(draft); }
                        else if draft.proof.is_none() && !closed.clone().any(|e| draft.matches(connection,e)) {
                            let entry = Entry {closed:true, status:Status::Closed, ..draft.entry};
                            extend_missing(&mut active.retired_entries, &[entry]);
                        }
                    }
                    active.roster.retain(|p| !belongs(p));
                    active.named.retain(|e| !belongs(e));
                    active.page_receipts.retain(|r| !belongs(&r.page));
                    // The wire carries no socket number. Stamp the closed
                    // entries here, just as update stamps the rest below.
                    for entry in closed {
                        let closed = Entry { connection, ..entry.clone() };
                        extend_missing(&mut active.retired_entries, &[closed]);
                    }
                }
            }
            None => {}
        }
        active.update(connection, entries, true);
        if let Some(entry) = owner_save {
            for draft in &mut active.known_drafts {
                if draft.matches(connection,&entry) && entry.digest.is_some() && draft.entry.digest == entry.digest {
                    draft.proof = Some(DraftProof::Saved);
                }
            }
        }
    }

    pub fn disconnect(&self, connection: u64) {
        let mut active = self.0.lock().unwrap();
        if active.connection == Some(connection) { active.lost_owner(); }
    }

    #[cfg(test)]
    pub fn snapshot(&self) -> Vec<Entry> { self.0.lock().unwrap().visible().unwrap_or_default() }

    pub fn decision_snapshot(&self) -> Vec<Entry> { self.0.lock().unwrap().collection() }

    /// Freeze the final prompt while later inventory still updates the teardown log.
    pub fn sealed_snapshot(&self) -> Vec<Entry> {
        let mut active = self.0.lock().unwrap();
        active.present_final()
    }

    pub fn commit_sealed(&self, id: u64, shown: &[Entry]) -> bool {
        let mut active = self.0.lock().unwrap();
        if active.id != id || !active.sealed.as_ref().is_some_and(|sealed| Self::covers(shown, sealed)) {
            return false;
        }
        if !active.force_committed {
            active.force_committed = true;
            active.teardown_connection = active.connection;
            active.log_abandoned();
        }
        true
    }

    /// Final consent has priority over every window-dependent route, including
    /// the windowless flush-only fallback. Looking up a window can itself fail.
    pub fn window_for_preflight<W>(&self, consent: Option<(u64, &[Entry])>, lookup: impl FnOnce() -> W) -> Result<W, bool> {
        if let Some((id, shown)) = consent {
            return Err(self.commit_sealed(id, shown));
        }
        Ok(lookup())
    }

    pub fn finish_collection(&self, id: u64, shown: &[Entry]) -> Result<(), Vec<Entry>> {
        let mut active = self.0.lock().unwrap();
        active.freeze();
        if id == active.id && active.force_certifies(shown) {
            active.automatic_consent = Some(shown.to_vec());
            Ok(())
        } else {
            Err(active.present_final())
        }
    }

    pub fn expire_receipts(&self, id:u64) {
        let mut active = self.0.lock().unwrap();
        if active.id == id {
            active.released = true;
            active.teardown_connection = None;
        }
    }

    pub fn release(&self, id: u64) {
        let mut active = self.0.lock().unwrap();
        if active.id == id {
            active.released = true;
            active.teardown_connection = None;
            active.cutoff = None;
            active.sealed = None;
            active.after_cutoff.clear();
        }
    }

    pub fn covers(shown: &[Entry], now: &[Entry]) -> bool {
        shown.len() == now.len() && same_entries(shown.iter(),now.iter())
    }
    fn awake(&self, active: &CurrentReport) -> bool {
        active.sleep_offset.is_some() && active.sleep_offset == (self.1)()
    }

    pub fn is_awake(&self, id:u64) -> bool {
        let active = self.0.lock().unwrap();
        active.id == id && !active.released && self.awake(&active)
    }

    pub fn displaced(&self, id:u64) -> bool {
        let active = self.0.lock().unwrap();
        active.id == id && active.displaced
    }

    pub fn slept_since(&self, id:u64) -> bool {
        let active = self.0.lock().unwrap();
        active.id == id && !self.awake(&active)
    }

    pub fn can_reply(&self, id:u64, mode:Mode, deadline:Deadline) -> bool {
        let mut active = self.0.lock().unwrap();
        let until = if mode == Mode::Ordinary { deadline.decision() } else { deadline.end };
        // Comparing a large inventory may take time. Sample both clocks after
        // that work, on the same turn that will send the affirmative reply.
        let authorized = match mode {
            Mode::ForceSeal => active.automatic_consent.as_deref().is_some_and(|shown| active.force_certifies(shown)),
            Mode::Ordinary => Self::allowed_at(&active, Instant::now()),
            Mode::FlushOnly => active.certificate_covers() || active.flush_cutoff.is_some_and(|end| Instant::now() >= end),
        };
        let valid = authorized && active.mode == Some(mode) && active.id == id && !active.released &&
            self.awake(&active) && Instant::now() < until;
        if valid {
            active.teardown_connection = active.connection;
            if mode == Mode::ForceSeal { active.force_committed = true; }
        }
        valid
    }

    pub fn may_allow(&self) -> bool { self.may_allow_at(Instant::now()) }

    fn may_allow_at(&self, now: Instant) -> bool {
        let active = self.0.lock().unwrap();
        active.mode == Some(Mode::Ordinary) && !active.released && self.awake(&active) && Self::allowed_at(&active, now)
    }

    fn allowed_at(active:&CurrentReport, now:Instant) -> bool {
        active.certificate_covers() && active.ordinary_proposal.is_some_and(|(connection, end)|
            active.acknowledged && active.connection == Some(connection) && now < end)
    }

    #[cfg(test)]
    pub fn force(&self, shown: &[Entry], _second_consent: bool) -> Result<(), Vec<Entry>> {
        let mut active = self.0.lock().unwrap();
        let now = active.last.as_deref().unwrap_or_default();
        if !Self::covers(shown, now) {
            // Keep the first consent for exactly the departed revisions it covered.
            // Log these here: they no longer appear in the follow-up question.
            for entry in now.iter().filter(|e| e.status == Status::Closed &&
                shown.iter().any(|a| a.same_revision(e) && a.status == Status::Closed && a.path == e.path)) {
                eprintln!("quit: discarded {}", entry.label());
            }
            active.discard_departed(shown);
            return Err(active.last.clone().unwrap_or_default());
        }
        eprintln!("quit: explicit forced exit");
        log_unsaved("forced exit", &labels(now));
        Ok(())
    }

    #[cfg(test)]
    pub fn describe(&self, files: &mut Vec<String>) {
        let mut active = self.0.lock().unwrap();
        active.described = active.last.clone().unwrap_or_default();
        *files = labels(&active.described);
    }

    #[cfg(test)]
    pub fn discard_gone(&self, _labels: &[String]) {
        let mut active = self.0.lock().unwrap();
        let shown = std::mem::take(&mut active.described);
        drop(active);
        let _ = self.force(&shown, false);
    }

    pub fn log_current(&self) {
        self.report_current(|files| log_unsaved("shell report", files));
    }

    pub fn log_teardown(&self) {
        self.report_current(|files| log_unsaved("final teardown", files));
    }

    fn report_current(&self, emit: impl FnMut(&[String])) {
        let mut emit = emit;
        let mut active = self.0.lock().unwrap();
        active.log_abandoned();
        let mut current = active.collection();
        if let Some(answers) = &active.teardown_answers {
            current.retain(|entry| !(answers.complete && entry.owner == "page" && entry.generation == "helper"));
            for entry in &mut current {
                if let Some(answer) = answers.entries.iter().find(|answer|
                    answer.same_revision(entry) && answer.path == entry.path && answer.digest == entry.digest) {
                    *entry = answer.clone();
                }
            }
        }
        if active.force_committed {
            let sealed = active.sealed.as_deref().unwrap_or_default();
            emit(&labels(sealed));
            current.retain(|entry| !sealed.iter().any(|prior|
                prior.same_revision(entry) && prior.path == entry.path && prior.status == entry.status &&
                    prior.closed == entry.closed && prior.digest == entry.digest));
        }
        emit(&labels(&current));
    }

    pub fn log_late_dispatch(&self, deadline: Deadline) {
        if Instant::now() >= deadline.decision() { self.log_current(); }
    }
}

pub fn descriptions(entries: &[Entry]) -> String { labels(entries).join("\n") }

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Allow,
    Cancel,
    Recollect,
    Stalled(Vec<String>),
}

#[cfg(test)]
pub const FORCE_ACTION: &str = "Esci senza salvare";
pub fn force_action() -> &'static str { cadrega_i18n::t("shell.quit.quitWithoutSaving") }

impl Outcome { pub fn offers_force(&self) -> bool { matches!(self, Self::Stalled(_)) } }

pub fn begin(mode: Mode, deadline: Deadline, reports: &Reports, dispatch: impl FnOnce(u64, Deadline, Reporter) + Send + 'static) -> (u64, oneshot::Receiver<Outcome>) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (say, hear) = mpsc::channel();
    let inherited = {
        let mut active = reports.0.lock().unwrap();
        active.id = id;
        active.disk_check = None;
        active.teardown_connection = None;
        active.teardown_answers = None;
        // The force collection follows the ordinary prompt. Its missing
        // inventory remains relevant until this helper actually answers.
        active.first_reply_missed &= mode == Mode::ForceSeal;
        active.mode = Some(mode);
        active.sleep_offset = (reports.1)();
        active.released = false;
        active.awaiting_first = mode != Mode::ForceSeal;
        active.inherited = active.last.clone().unwrap_or_default();
        active.ordinary_proposal = None;
        active.acknowledged = false;
        // A post-wake flush after the person's final force consent still logs
        // late revisions against exactly the snapshot they abandoned.
        if !(mode == Mode::FlushOnly && active.force_committed) {
            active.sealed = None;
            active.after_cutoff.clear();
            active.force_committed = false;
        }
        active.cutoff = (mode == Mode::ForceSeal).then_some(deadline.decision());
        active.certificate = None;
        active.page_receipts.clear();
        active.flush_cutoff = None;
        active.final_shown = false;
        active.displaced = false;
        active.automatic_consent = None;
        if !active.force_committed { active.logged_late = 0; }
        active.last.as_deref().map(labels)
    };
    let ledger = reports.clone();
    let say = Reporter { id, mode, decision: deadline.decision(), reports: reports.clone(), reply: say };
    let (finish, done) = oneshot::channel();
    // A helper blocked in a socket write must not block the decision or the native UI.
    let start = Instant::now();
    let remaining = deadline.decision().saturating_duration_since(start);
    std::thread::spawn(move || dispatch(id, deadline, say));
    std::thread::spawn(move || {
        let outcome = wait_with_inventory(mode, hear, start, FIRST_REPLY.min(remaining), remaining, inherited, || {
            let mut active = ledger.0.lock().unwrap();
            if active.id != id || active.released { return None; }
            active.first_reply_missed = active.awaiting_first;
            Some(labels(&active.collection()))
        }, |end| {
            let mut active = ledger.0.lock().unwrap();
            if active.id == id { active.flush_cutoff = Some(end); }
        });
        let _ = finish.send(outcome);
    });
    (id, done)
}

#[cfg(test)]
fn wait(mode: Mode, hear: mpsc::Receiver<Reply>, start: Instant, first: Duration, whole: Duration, inherited: Option<Vec<String>>) -> Outcome {
    wait_with_inventory(mode, hear, start, first, whole, inherited, || None, |_| {})
}

fn wait_with_inventory(mode: Mode, hear: mpsc::Receiver<Reply>, start: Instant, first: Duration, whole: Duration, inherited: Option<Vec<String>>, latest: impl Fn() -> Option<Vec<String>>, flush_expired: impl Fn(Instant)) -> Outcome {
    let mut files = inherited;
    let mut heard = false;
    loop {
        let waiting_for_first = !heard && (mode != Mode::ForceSeal || files.is_none());
        let end = start + if waiting_for_first { first.min(whole) } else { whole };
        let remaining = end.saturating_duration_since(Instant::now());
        let reply = if remaining.is_zero() { None } else { hear.recv_timeout(remaining).ok() };
        if !heard && mode != Mode::ForceSeal && reply.is_none() {
            // An already disconnected sender returns immediately. A replacement
            // or an unsolicited inventory can still arrive in the first window.
            std::thread::sleep(end.saturating_duration_since(Instant::now()));
            let mut names = latest().or(files.take()).unwrap_or_default();
            if names.is_empty() { names.push(no_file_reply().into()); }
            if mode == Mode::Ordinary { return Outcome::Stalled(names); }
            log_unsaved("flush decision", &names);
            files = None; // A later Pending supplies the names to log at the cutoff.
            heard = true;
            if Instant::now() < start + whole { continue; }
        }
        match reply {
            Some((State::Woke, _)) => return Outcome::Recollect,
            Some((State::Stalled, names)) => return Outcome::Stalled(names),
            Some((State::Pending, names)) => { heard = true; files = Some(names); }
            Some((State::Allow, names)) => {
                if mode == Mode::FlushOnly { log_unsaved("flush decision", &names); }
                return Outcome::Allow;
            }
            Some((State::Cancel, _)) if mode == Mode::Ordinary => return Outcome::Cancel,
            Some((State::Cancel, names)) => { log_unsaved("flush decision", &names); return Outcome::Allow; }
            None if mode == Mode::FlushOnly => {
                let end = start + whole;
                std::thread::sleep(end.saturating_duration_since(Instant::now()));
                flush_expired(end);
                log_unsaved("flush decision", files.as_deref().unwrap_or_default());
                return Outcome::Allow;
            }
            None => return Outcome::Stalled(files.unwrap_or_default()),
        }
    }
}

fn log_after_consent(e: &Entry) {
    eprintln!("quit: abandoned after consent: {} (owner {}, generation {}, connection {}, revision {})",
        e.path, e.owner, e.generation, e.connection, e.revision);
}

fn log_unsaved(stage: &str, files: &[String]) {
    if !files.is_empty() { eprintln!("quit: files without a save acknowledgement: {files:?} [{stage}]"); }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(mode: Mode, words: &[State]) -> Outcome {
        let (tx,rx) = mpsc::channel();
        for word in words { tx.send((*word,vec!["a.txt".into()])).unwrap(); }
        drop(tx);
        wait(mode,rx,Instant::now(),Duration::from_secs(1),Duration::from_secs(2), None)
    }
    #[test]
    fn the_decision_and_helper_exit_leave_the_core_its_floor() {
        let deadline = Deadline::new();
        assert_eq!(deadline.end - deadline.helper_exit(), CORE_RESERVE);
        assert_eq!(deadline.helper_exit() - deadline.decision(), HELPER_EXIT_RESERVE);
        assert!(deadline.core_notice() > deadline.helper_exit());
    }

    #[test]
    fn only_an_ordinary_personal_decision_cancels() {
        assert_eq!(run(Mode::Ordinary,&[State::Cancel]),Outcome::Cancel);
        assert_eq!(run(Mode::Ordinary,&[State::Pending,State::Cancel]),Outcome::Cancel);
        assert_eq!(run(Mode::FlushOnly,&[State::Pending,State::Cancel]),Outcome::Allow);
        assert_eq!(run(Mode::Ordinary,&[State::Allow,State::Pending]),Outcome::Allow);
        assert_eq!(run(Mode::Ordinary,&[State::Pending,State::Allow]),Outcome::Allow);
    }
    #[test]
    fn death_after_a_reply_keeps_an_ordinary_window_and_lets_a_signal_finish() {
        assert_eq!(run(Mode::Ordinary,&[State::Pending]),Outcome::Stalled(vec!["a.txt".into()]));
        assert_eq!(run(Mode::FlushOnly,&[State::Pending]),Outcome::Allow);
    }
    #[test]
    fn the_first_reply_has_two_seconds_before_the_ordinary_prompt() {
        assert_eq!(FIRST_REPLY,Duration::from_secs(2));
        let (_tx,rx)=mpsc::channel();
        let start=Instant::now();
        assert_eq!(wait(Mode::Ordinary,rx,start,Duration::from_millis(20),TOTAL,None),Outcome::Stalled(vec![NO_FILE_REPLY.into()]));
        assert!(start.elapsed() >= Duration::from_millis(20));
    }
    #[test]
    fn flush_keeps_collecting_after_logging_the_first_missed_reply() {
        let (tx, rx) = mpsc::channel();
        let (missed, observed) = mpsc::channel();
        let (expired, cutoff) = mpsc::channel();
        let waiter = std::thread::spawn(move || wait_with_inventory(Mode::FlushOnly, rx, Instant::now(),
            Duration::from_millis(10), Duration::from_secs(1), None,
            || { missed.send(()).unwrap(); Some(vec![NO_FILE_REPLY.into()]) },
            |end| expired.send(end).unwrap()));
        observed.recv_timeout(Duration::from_secs(1)).unwrap();
        tx.send((State::Allow, vec![])).unwrap();
        assert_eq!(waiter.join().unwrap(), Outcome::Allow);
        assert!(cutoff.try_recv().is_err(), "receipt finished the flush before the cutoff");
    }

    #[test]
    fn a_signal_logs_names_already_received_from_the_ordinary_attempt() {
        const NAME: &str = "/fixture/known-before-signal.txt";
        const MARK: &str = "CADREGA_TEST_QUIT_UPGRADE";
        if std::env::var_os(MARK).is_none() {
            let run = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "quit::tests::a_signal_logs_names_already_received_from_the_ordinary_attempt", "--nocapture"])
                .env(MARK, "1").output().unwrap();
            assert!(run.status.success());
            assert!(String::from_utf8_lossy(&run.stderr).contains(NAME));
            return;
        }
        let reports = Reports::default();
        let deadline = Deadline { end: Instant::now() + CORE_RESERVE + HELPER_EXIT_RESERVE + Duration::from_millis(200) };
        let (sent, known) = mpsc::channel();
        let (_, old) = begin(Mode::Ordinary, deadline, &reports, move |_, _, report| {
            report.send((State::Pending, vec![NAME.into()]), true);
            sent.send(report).unwrap();
        });
        let _ordinary_link = known.recv().unwrap();
        let (_, new) = begin(Mode::FlushOnly, deadline, &reports, |_, _, _silent| {});
        assert_eq!(futures::executor::block_on(new).unwrap(), Outcome::Allow);
        assert!(Instant::now() >= deadline.decision());
        assert_eq!(futures::executor::block_on(old).unwrap(), Outcome::Stalled(vec![NAME.into()]));
    }

    #[test]
    fn only_an_authoritative_snapshot_replaces_names_inherited_at_upgrade() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let reporter = |mode| {
            let (tx, rx) = mpsc::channel();
            let (_, done) = begin(mode, deadline, &reports, move |_, _, report| tx.send(report).unwrap());
            (rx.recv().unwrap(), done)
        };
        let (ordinary, old) = reporter(Mode::Ordinary);
        ordinary.send((State::Pending, vec!["before.txt".into()]), false);
        let (signal, new) = reporter(Mode::FlushOnly);
        signal.send((State::Pending, vec!["another.txt".into()]), false);
        assert_eq!(labels(&reports.snapshot()), &["another.txt", "before.txt"]);
        signal.send((State::Pending, vec!["still-dirty.txt".into()]), true);
        ordinary.send((State::Pending, vec!["stale.txt".into()]), true);
        assert_eq!(labels(&reports.snapshot()), &["still-dirty.txt"]);
        signal.send((State::Allow, vec![]), true);
        drop(ordinary);
        assert_eq!(futures::executor::block_on(new).unwrap(), Outcome::Allow);
        assert_eq!(futures::executor::block_on(old).unwrap(), Outcome::Stalled(vec!["before.txt".into()]));
    }

    #[test]
fn a_clean_replacement_helper_cannot_clear_a_dead_owners_name() {
    const MARK: &str = "CADREGA_TEST_DEPARTED_OWNER";
    if std::env::var_os(MARK).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact","quit::tests::a_clean_replacement_helper_cannot_clear_a_dead_owners_name","--nocapture"])
            .env(MARK,"1").output().unwrap();
        assert!(output.status.success());
        let logged = String::from_utf8_lossy(&output.stderr);
        assert!(logged.contains("/fixture/pre-restart.txt (scheda chiusa)"));
        assert!(logged.contains("/fixture/late-write.txt"));
        return;
    }
    let deadline = Deadline { end: Instant::now() + Duration::from_millis(4_800) };
    let name = "/fixture/pre-restart.txt";
    let reports = Reports::default();
    let (sent, received) = mpsc::channel();
    let (_, old) = begin(Mode::Ordinary, deadline, &reports, move |_, _, reply| {
        reply.send((State::Pending, vec![name.into()]), false);
        sent.send(reply).unwrap();
    });
    // A lost helper closed its report channel. A new helper can certify its own
    // pages but never owned or wrote the previous helper's buffer.
    drop(received.recv().unwrap());
    assert_eq!(futures::executor::block_on(old).unwrap(), Outcome::Stalled(vec![name.into()]));

    let (_, upgraded) = begin(Mode::FlushOnly, deadline, &reports, move |_, _, reply| {
        reply.send((State::Pending, vec!["Scheda File senza conferma".into()]), false);
        reply.send((State::Pending, vec![]), true);
        reply.send((State::Allow, vec![]), false);
    });
    assert_eq!(futures::executor::block_on(upgraded).unwrap(), Outcome::Allow);
    // The native callback may be scheduled after the entire reservation is gone.
    let (sent, received) = mpsc::channel();
    let (_id, decision) = begin(Mode::FlushOnly, deadline, &reports, move |_,_,reply| {
        reply.send((State::Pending,vec!["/fixture/late-write.txt".into()]),false);
        sent.send(reply).unwrap();
    });
    let _still_connected = received.recv().unwrap();
    let _ = futures::executor::block_on(decision);
    reports.log_late_dispatch(Deadline {end: Instant::now()});
}

    fn ordinary(reports: &Reports) -> (Reporter, oneshot::Receiver<Outcome>) {
        let deadline = Deadline { end: Instant::now() + CORE_RESERVE + HELPER_EXIT_RESERVE + Duration::from_millis(100) };
        let (sent, received) = mpsc::channel();
        let (_, done) = begin(Mode::Ordinary, deadline, reports, move |_, _, reply| sent.send(reply).unwrap());
        (received.recv().unwrap(), done)
    }

    #[test]
    fn ordinary_waiter_leaves_on_allow_respects_cancel_and_offers_force_on_every_stall() {
        let reports = Reports::default();
        let name = "/fixture/live-without-receipt.txt";
        let (reporter, decision) = ordinary(&reports);
        reporter.receive(1, (State::Pending, vec![name.into()]), false);
        let outcome = futures::executor::block_on(decision).unwrap();
        assert_eq!(outcome, Outcome::Stalled(vec![name.into()]));
        for outcome in [outcome, run(Mode::Ordinary, &[State::Allow]), run(Mode::Ordinary, &[State::Cancel])] {
            assert!(matches!(outcome, Outcome::Allow | Outcome::Cancel) || outcome.offers_force());
        }
        assert_eq!(FORCE_ACTION, "Esci senza salvare");
        assert!(reports.force(&reports.snapshot(), false).is_ok());
        drop(reporter);
    }

    #[test]
    fn consent_does_not_cover_a_second_departed_helper_at_the_same_path() {
        let reports = Reports::default();
        let name = "/fixture/reopened.txt";
        let (old, decision) = ordinary(&reports);
        old.receive(1, (State::Pending, vec![name.into()]), false);
        drop(old);
        assert!(matches!(futures::executor::block_on(decision).unwrap(), Outcome::Stalled(_)));
        let shown = reports.snapshot();
        assert_eq!(labels(&shown), [format!("{name} (scheda chiusa)")]);

        let (replacement, decision) = ordinary(&reports);
        replacement.receive(2, (State::Pending, vec![name.into()]), false);
        drop(replacement);
        assert!(matches!(futures::executor::block_on(decision).unwrap(), Outcome::Stalled(_)));
        let refreshed = reports.force(&shown, false).unwrap_err();
        assert_eq!(refreshed.len(), 1);
        assert_eq!(refreshed[0].connection, 2);

        let (third, decision) = ordinary(&reports);
        third.receive(3, (State::Pending, vec![]), true);
        third.receive(3, (State::Allow, vec![]), false);
        assert_eq!(futures::executor::block_on(decision).unwrap(), Outcome::Stalled(vec![format!("{name} (scheda chiusa)")]));
        third.receive(3, (State::Pending, vec!["another draft".into()]), false);
        assert!(reports.force(&refreshed, true).is_err());
    }

    #[test]
    fn a_late_revision_requires_a_fresh_read_on_the_new_connection() {
        let reports = Reports::default();
        let (reporter, _done) = ordinary(&reports);
        let mut entry = Entry {closed:false, owner:"document".into(), generation:"page".into(), revision:1, connection:1,
            path:"/fixture/old".into(), digest:Some(fixture_digest("/fixture/old","digest")), tab_id:None, page_label:None, status:Status::Dirty };
        reporter.receive_entries(1, State::Allow, vec![entry.clone()], true);
        assert!(reports.may_allow());
        entry.revision += 1;
        reports.inventory(1, vec![entry.clone()], None);
        assert!(!reports.may_allow());
        let id = reporter.id;
        drop(reporter);
        let checked = |digest:&str| Some(Evidence::Checked { attempt_id:id,path:entry.path.clone(),digest:fixture_digest(&entry.path,digest),entries:vec![] });
        reports.inventory(2, vec![], Some(Evidence::Saved {entry:entry.clone()}));
        assert_eq!(reports.check_departures(id,2,Deadline::new().decision()), [entry.digest.as_ref().unwrap().file().unwrap().clone()]);
        reports.inventory(2, vec![], checked("different"));
        assert_eq!(labels(&reports.snapshot()), ["/fixture/old (scheda chiusa)"]);
        reports.inventory(2, vec![], checked("digest"));
        assert!(reports.snapshot().is_empty());
    }

    #[test]
    fn a_changing_unanswered_owner_gets_one_collection_and_one_final_question() {
        let reports = Reports::default();
        let expired = Deadline { end: Instant::now() };
        let revision = |revision| Entry {closed:false, owner:"awake".into(), generation:"fixture".into(), revision,
            path:"/fixture/changes-before-commit.txt".into(), status:Status::Unconfirmed,
            digest:None, tab_id:None, page_label:Some("Scheda File #7".into()), connection:1 };
        reports.inventory(1, vec![revision(1)], None);
        let mut shown = reports.snapshot();
        let mut seal_id = None;
        let mut reporters = Vec::new();
        for number in 2..=5 {
            reports.inventory(1, vec![revision(number)], None);
            if let Err(exit) = reports.window_for_preflight(seal_id.map(|id| (id, shown.as_slice())), || ()) {
                assert!(exit);
                assert_eq!(number, 3);
                assert_eq!(reporters.len(), 1);
                reports.inventory(1, vec![], None);
                let ledger = reports.0.lock().unwrap();
                assert!(ledger.after_cutoff.iter().any(|entry| entry.path == revision(3).path &&
                    entry.owner == "awake" && entry.revision == 3));
                return;
            }
            let (sent, received) = mpsc::channel();
            let (id, done) = begin(Mode::ForceSeal, expired, &reports, move |_, _, reply| sent.send(reply).unwrap());
            let reporter = received.recv().unwrap();
            reporter.receive_entries(1, State::Pending, vec![revision(number)], false);
            reporters.push(reporter);
            assert!(matches!(futures::executor::block_on(done).unwrap(), Outcome::Stalled(_)));
            shown = reports.finish_collection(id, &shown).expect_err("unconfirmed owner needs final consent");
            assert!(shown.iter().any(|e| e.page_label.as_deref() == Some("Scheda File #7") && e.path == revision(2).path));
            seal_id = Some(id);
        }
        panic!("forced exit did not finish");
    }

    #[test]
    fn final_force_consent_survives_loss_of_the_prompt_window() {
        let reports = Reports::default();
        let revision = |revision| Entry {closed:false, owner:"awake".into(), generation:"fixture".into(), revision,
            path:"/fixture/changes-before-commit.txt".into(), status:Status::Unconfirmed,
            digest:None, tab_id:None, page_label:None, connection:1 };
        let (sent, received) = mpsc::channel();
        let (id, done) = begin(
            Mode::ForceSeal, Deadline { end: Instant::now() }, &reports,
            move |_, _, reply| sent.send(reply).unwrap(),
        );
        let reporter = received.recv().unwrap();
        reporter.receive_entries(1, State::Pending, vec![revision(1)], false);
        let _ = futures::executor::block_on(done);
        let shown = reports.finish_collection(id, &[]).expect_err("final question");
        reports.inventory(1, vec![revision(2)], None);

        let route = reports.window_for_preflight(Some((id, &shown)), || {
            panic!("a final consent must commit before looking up its vanished window")
        });
        assert_eq!(route, Err::<(), _>(true));
        assert!(reports.0.lock().unwrap().after_cutoff.iter().any(|entry| entry.revision == 2));
    }

    #[test]
    fn force_names_a_rostered_nonresponding_tab_even_if_its_helper_died_before_force_started() {
        let reports = Reports::default();
        let page = |id: &str| Entry {
            closed:false, owner: "page".into(), generation: id.into(), revision: 0,
            path: "Scheda File senza conferma".into(), tab_id:None, page_label: Some(format!("Scheda File #{id}")),
            status: Status::Unconfirmed, digest: None, connection: 1,
        };
        let known = Entry {
            owner: "editor".into(), path: "/fixture/before-disconnect.txt".into(),
            status: Status::Dirty, ..page("1")
        };
        reports.inventory_with_pages(1, vec![known], None, vec![page("1"), page("2")]);
        reports.disconnect(1);
        let (_, done) = begin(Mode::ForceSeal, Deadline { end: Instant::now() }, &reports, |_, _, _| {});
        let _ = futures::executor::block_on(done);
        let snapshot = reports.sealed_snapshot();
        assert!(snapshot.iter().any(|entry| entry.page_label.as_deref() == Some("Scheda File #2")),
            "the last-known tab was replaced by a generic helper warning: {snapshot:?}");
    }
    #[test]
    fn force_lists_the_last_files_and_each_tab_that_never_answered() {
        let reports = Reports::default();
        let page = |id: &str| Entry {closed:false, owner:"page".into(), generation:id.into(), revision:0, connection:1,
            path:"Scheda File senza conferma".into(), tab_id:None, page_label:Some(format!("Scheda File #{id}")),
            status:Status::Unconfirmed, digest:None};
        let named = Entry {owner:"editor".into(), path:"/fixture/known".into(), status:Status::Dirty, ..page("1")};
        reports.inventory_with_pages(1, vec![named], None, vec![page("1"), page("2")]);
        let (sent, received) = mpsc::channel();
        let (_, done) = begin(Mode::ForceSeal, Deadline::new(), &reports, move |_, _, reply| sent.send(reply).unwrap());
        let reporter = received.recv().unwrap();
        // The helper disappears before it can send even its first force-seal report.
        reports.disconnect(1);
        drop(reporter);
        assert!(matches!(futures::executor::block_on(done).unwrap(), Outcome::Stalled(_)));
        let entries = reports.sealed_snapshot();
        assert!(entries.iter().all(|e| e.status == Status::Unconfirmed));
        assert_eq!(labels(&entries), ["/fixture/known (Scheda File #1, senza conferma)", "Scheda File #2 (senza risposta)"]);
    }

    #[test]
    fn ordinary_commit_requires_an_unexpired_proposal_from_the_same_connection() {
        let reports = Reports::default();
        let (sent, received) = mpsc::channel();
        let (_, done) = begin(Mode::Ordinary, Deadline::new(), &reports, move |_, _, reply| sent.send(reply).unwrap());
        let reporter = received.recv().unwrap();
        assert!(reporter.ordinary_proposal(1, vec![]));
        reporter.acknowledge(1, true, vec![]);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert!(reports.may_allow());
        assert!(!reports.may_allow_at(Instant::now() + TOTAL));
        reports.inventory(2, vec![], None);
        assert!(!reports.may_allow());

        let (sent, received) = mpsc::channel();
        let expired = Deadline {end:Instant::now()};
        let (_, done) = begin(Mode::Ordinary, expired, &reports, move |_, _, reply| sent.send(reply).unwrap());
        let reporter = received.recv().unwrap();
        assert!(!reporter.ordinary_proposal(2, vec![]));
        reporter.acknowledge(2, true, vec![]);
        assert!(!reports.may_allow());
        drop(done);
    }

    #[test]
    fn only_a_confirmed_empty_force_collection_is_clean() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let (sent, received) = mpsc::channel();
        let (id, done) = begin(Mode::ForceSeal, deadline, &reports, move |_, _, reply| sent.send(reply).unwrap());
        let reply = received.recv().unwrap();
        reply.receive_entries(1, State::Allow, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert!(reports.sealed_snapshot().is_empty());
        assert!(reports.commit_sealed(id, &[]));

        let expired = Deadline {end:Instant::now()};
        let (new_id, done) = begin(Mode::ForceSeal, expired, &reports, |_, _, _| {});
        assert!(matches!(futures::executor::block_on(done).unwrap(), Outcome::Stalled(_)));
        let missing = reports.sealed_snapshot();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0].status, Status::Unconfirmed);
        assert!(!reports.commit_sealed(id, &[]));
        assert!(reports.commit_sealed(new_id, &missing));
    }

    #[test]
    fn repeated_pending_preserves_the_deadline_and_the_latest_names() {
        let (tx,rx)=mpsc::channel();
        for name in ["old","current"] { tx.send((State::Pending,vec![name.into()])).unwrap(); }
        assert_eq!(wait(Mode::Ordinary,rx,Instant::now(),FIRST_REPLY,Duration::from_millis(20),None),Outcome::Stalled(vec!["current".into()]));
    }
}

#[cfg(test)]
mod lease_tests {
    use super::*;
    #[test]
    fn a_silent_helper_with_a_known_owner_roster_needs_an_unconfirmed_prompt() {
        let reports = Reports::default();
        let page = Entry {
            closed: false, owner: "page".into(), generation: "registered-page".into(), revision: 0,
            path: "Scheda File senza conferma".into(), tab_id:None, page_label: Some("Scheda File #41".into()),
            status: Status::Unconfirmed, digest: None, connection: 1,
        };
        reports.inventory_with_pages(1, vec![], None, vec![page]);
        let (sent, received) = mpsc::channel();
        let deadline = Deadline { end: Instant::now() + Duration::from_millis(4_570) };
        let (_, done) = begin(Mode::Ordinary, deadline, &reports, move |_, _, reply| {
            sent.send(reply).unwrap();
        });
        let _live_but_silent = received.recv().unwrap();
        let outcome = futures::executor::block_on(done).unwrap();
        assert!(matches!(outcome, Outcome::Stalled(ref names) if names.iter().any(|name| name.contains("Scheda File #41"))),
            "known owner bypassed consent: {outcome:?}; shell would allow={}", reports.may_allow());
    }

    #[test]
    fn roster_delivered_during_silence_reaches_the_prompt_or_flush_log() {
        for mode in [Mode::Ordinary, Mode::FlushOnly] {
            let reports = Reports::default();
            let (sent, received) = mpsc::channel();
            let deadline = Deadline {end:Instant::now()+CORE_RESERVE+HELPER_EXIT_RESERVE+Duration::from_millis(80)};
            let (_, done) = begin(mode, deadline, &reports, move |_, _, r| sent.send(r).unwrap());
            let _silent = received.recv().unwrap();
            let page = Entry {owner:"page".into(), generation:"page-41".into(), revision:0, closed:false,
                path:"Scheda File senza conferma".into(), tab_id:None, page_label:Some("Scheda File #41".into()),
                status:Status::Unconfirmed, digest:None, connection:1};
            reports.inventory_with_pages(1, vec![], None, vec![page.clone()]);
            let outcome = futures::executor::block_on(done).unwrap();
            let names = vec!["Scheda File #41 (senza risposta)".to_string()];
            assert_eq!(outcome, if mode == Mode::Ordinary { Outcome::Stalled(names.clone()) } else { Outcome::Allow });
            assert_eq!(reports.snapshot(), vec![page]);
            let mut log = Vec::new();
            reports.report_current(|lines| log.extend_from_slice(lines));
            assert_eq!(log, names);
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Message { Inventory, Pending, Stalled, Cancel, Proposal, Commit, Ack, Reject, Allow }

    #[test]
    fn dropped_and_late_messages_have_exact_waiter_outcomes_and_exit_records() {
        use Message::*;
        for (mode, terminal) in [
            (Mode::Ordinary, Ack), (Mode::Ordinary, Reject), (Mode::Ordinary, Cancel), (Mode::Ordinary, Stalled),
            (Mode::ForceSeal, Allow), (Mode::FlushOnly, Allow),
        ] {
            let mut messages = vec![Inventory, Pending];
            if matches!(terminal, Ack | Reject) { messages.extend([Proposal, Commit]); }
            messages.push(terminal);
            for &missing in &messages {
                for late in [false, true] {
                    let reports = Reports::default();
                    let entry = Entry { owner:"document".into(), generation:"page-2".into(), revision:7,
                        path:"/fixture/lease-matrix.txt".into(), status:Status::Dirty, closed:false,
                        connection:1, digest:None, tab_id:None, page_label:Some("Scheda File #41".into()) };
                    let names = vec![entry.path.clone()];
                    let (tx, rx) = mpsc::channel();
                    let deadline = Deadline {end:Instant::now()+CORE_RESERVE+HELPER_EXIT_RESERVE+Duration::from_millis(120)};
                    let (_, done) = begin(mode, deadline, &reports, move |_,_,report| tx.send(report).unwrap());
                    let reporter = rx.recv().unwrap();
                    let proposed = std::cell::Cell::new(false);
                    let committed = std::cell::Cell::new(false);
                    let deliver = |message| {
                        let entries = vec![entry.clone()];
                        match message {
                            Inventory => reports.inventory(1,entries,None),
                            Pending => reporter.receive_entries(1,State::Pending,entries,false),
                            Stalled => reporter.receive_entries(1,State::Stalled,entries,false),
                            Cancel => reporter.receive_entries(1,State::Cancel,entries,true),
                            Proposal => proposed.set(reporter.ordinary_proposal(1,entries)),
                            Commit => committed.set(proposed.get()),
                            Ack if committed.get() => reporter.acknowledge(1,true,entries),
                            Reject if committed.get() => reporter.acknowledge(1,false,entries),
                            Ack | Reject => {}
                            Allow => reporter.receive_entries(1,State::Allow,entries,true),
                        }
                    };
                    for &word in &messages { if word != missing { deliver(word); } }
                    let outcome = futures::executor::block_on(done).unwrap();
                    let expected = match terminal {
                        Ack if [Proposal, Commit, Ack].contains(&missing) => Outcome::Stalled(names.clone()),
                        Cancel if missing != Cancel => Outcome::Cancel,
                        Reject | Stalled | Cancel => Outcome::Stalled(names.clone()),
                        Allow if mode == Mode::ForceSeal && missing == Allow => Outcome::Stalled(names.clone()),
                        _ => Outcome::Allow,
                    };
                    assert_eq!(outcome, expected, "{mode:?} {missing:?} late={late}");
                    if late { deliver(missing); }
                    assert_eq!(reports.snapshot(), vec![entry.clone()]);
                    if mode == Mode::Ordinary {
                        assert_eq!(reports.may_allow(), expected == Outcome::Allow, "{mode:?} {terminal:?} {missing:?} late={late}");
                    }
                    let mut records = Vec::new();
                    reports.report_current(|lines| records.extend_from_slice(lines));
                    let certified = match terminal {
                        Ack => missing != Proposal && !(missing == Ack && late),
                        Reject => missing != Proposal && (missing == Commit || (missing == Reject && !late)),
                        Allow => missing != Allow,
                        _ => false,
                    };
                    let expected_log = if certified { names } else {
                        vec!["/fixture/lease-matrix.txt (Scheda File #41, senza conferma)".to_owned()]
                    };
                    assert_eq!(records, expected_log, "{mode:?} {terminal:?} {missing:?} late={late}");
                }
            }
        }
    }

    #[test]
    fn sleep_between_each_quit_message_voids_the_ticket_including_the_queued_reply() {
        static ASLEEP: AtomicU64 = AtomicU64::new(0);
        let reports = Reports(Default::default(), || {
            let awake = 500;
            let continuous = awake + ASLEEP.load(Ordering::SeqCst);
            Some(continuous - awake)
        });
        for mode in [Mode::Ordinary, Mode::FlushOnly, Mode::ForceSeal] {
            for gap in 0..3 {
                let sleep = || { ASLEEP.fetch_add(16_000, Ordering::SeqCst); };
                let deadline = Deadline::new();
                let ticket = || {
                    let (send, receive) = mpsc::channel();
                    let (id, done) = begin(mode, deadline, &reports, move |_,_,r| send.send(r).unwrap());
                    (id, done, receive.recv().unwrap())
                };
                let (old, old_waiter, reporter) = ticket();
                if gap == 0 { sleep(); }
                if mode == Mode::Ordinary {
                    assert_eq!(reporter.ordinary_proposal(1, vec![]), gap != 0);
                    if gap == 1 { sleep(); }
                    reporter.acknowledge(1, true, vec![]);
                    assert_eq!(reports.may_allow(), gap == 2);
                } else {
                    reporter.receive_entries(1, State::Allow, vec![], true);
                    if gap == 1 { sleep(); }
                }
                if gap == 2 {
                    assert_eq!(futures::executor::block_on(old_waiter).unwrap(), Outcome::Allow);
                    if mode == Mode::ForceSeal { reports.finish_collection(old,&[]).unwrap(); }
                    assert!(reports.can_reply(old, mode, deadline));
                    sleep(); // GPUI has enqueued YES but AppKit has not received a reply.
                } else { drop(old_waiter); }
                assert!(!reports.can_reply(old, mode, deadline));
                reports.release(old);
                let (new, waiter, fresh) = ticket();
                assert_ne!(old, new);
                reporter.acknowledge(1, true, vec![]); // late pre-sleep confirmation
                assert!(!reports.can_reply(old, mode, deadline));
                if mode == Mode::Ordinary {
                    assert!(fresh.ordinary_proposal(1, vec![]));
                    fresh.acknowledge(1, true, vec![]);
                } else { fresh.receive_entries(1, State::Allow, vec![], true); }
                assert_eq!(futures::executor::block_on(waiter).unwrap(), Outcome::Allow);
                if mode == Mode::ForceSeal { reports.finish_collection(new,&[]).unwrap(); }
                assert!(reports.can_reply(new, mode, deadline));
                assert!(!reports.can_reply(new, mode, Deadline { end: Instant::now() }));
            }
        }
    }

    #[test]
    fn a_reconnect_and_a_lost_inventory_change_the_waiters_actual_decision() {
        for mode in [Mode::Ordinary, Mode::FlushOnly] {
            for delivered in [false, true] {
                let reports = Reports::default();
                let (tx, rx) = mpsc::channel();
                let deadline = Deadline {end:Instant::now()+CORE_RESERVE+HELPER_EXIT_RESERVE+Duration::from_millis(40)};
                let (_, done) = begin(mode, deadline, &reports, move |_,_,report| tx.send(report).unwrap());
                let old = rx.recv().unwrap();
                if delivered {
                    let page = Entry {owner:"page".into(), generation:"departing".into(), revision:0,
                        path:"Scheda File senza conferma".into(), tab_id:None, page_label:Some("Scheda File #7".into()),
                        status:Status::Unconfirmed, closed:false, connection:1, digest:None};
                    reports.inventory_with_pages(1, vec![], None, vec![page]);
                }
                reports.disconnect(1);
                // The new connection does not certify the old page. Dropping the
                // old inventory leaves the shell able to name only the missing reply.
                if delivered { reports.inventory_with_pages(2, vec![], None, vec![]); }
                let names = reports.snapshot().iter().map(Entry::label).collect::<Vec<_>>();
                if delivered { assert_eq!(names, ["Scheda File #7 (senza risposta)"]); }
                else { assert!(names.is_empty()); }
                let result = futures::executor::block_on(done).unwrap();
                let names = if delivered { names } else { vec![NO_FILE_REPLY.into()] };
                assert_eq!(result, if mode == Mode::Ordinary {Outcome::Stalled(names.clone())} else {Outcome::Allow});
                let mut records = Vec::new();
                reports.report_current(|files| records.extend_from_slice(files));
                assert_eq!(records, names);
                drop(old);
            }
        }
    }

    #[test]
    fn force_collection_must_not_use_a_clean_receipt_from_the_replaced_connection() {

        let reports = Reports::default();
        let deadline = Deadline::new();
        let (sent, received) = mpsc::channel();
        let (id, done) = begin(Mode::ForceSeal, deadline, &reports, move |_, _, reply| {
            sent.send(reply).unwrap();
        });
        let old = received.recv().unwrap();
        old.receive_entries(1, State::Allow, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);

        // accept() disconnects the previous socket before wiring the new one.
        reports.disconnect(1);
        let draft = Entry {
            owner: "replacement-editor".into(), generation: "replacement-page".into(), revision: 1,
            path: "/fixture/replacement-draft.txt".into(), status: Status::Dirty, closed: false,
            tab_id:None, page_label: Some("Scheda File #32".into()), digest: None, connection: 2,
        };
        reports.inventory_with_pages(2, vec![draft.clone()], None, vec![]);
        assert_eq!(reports.snapshot(), vec![draft]);
        let collected = reports.finish_collection(id, &[]);
        assert!(
            collected.is_err() || !reports.can_reply(id, Mode::ForceSeal, deadline),
            "the empty receipt from socket 1 bypassed the final prompt after socket 2 reported a draft",
        );
    }

    #[test]
    fn the_same_quit_collects_from_the_replacement_when_close_has_been_superseded() {
        let reports = Reports::default();
        let old_page = Entry {
            closed: false, owner: "page".into(), generation: "local-close".into(), revision: 0,
            path: "Scheda File senza conferma".into(), tab_id:None, page_label: Some("Scheda File #42".into()),
            status: Status::Unconfirmed, digest: None, connection: 1,
        };
        reports.inventory_with_pages(1, vec![], None, vec![old_page]);
        let (sent, received) = mpsc::channel();
        let (_, done) = begin(Mode::Ordinary, Deadline::new(), &reports, move |_, _, reply| {
            sent.send(reply).unwrap();
        });
        let transport = std::sync::Arc::new(received.recv().unwrap());
        let old = transport.clone();
        old.receive_entries(1, State::Pending, vec![], false);
        reports.disconnect(1);
        drop(old); // the shell retains its ticket across the socket restart
        reports.inventory_with_pages(2, vec![], None, vec![]);
        transport.receive_entries(2, State::Cancel, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Cancel);
        assert!(reports.snapshot().iter().any(|entry| entry.connection == 1 && entry.closed));
    }
    #[test]
    fn only_the_replacements_own_clean_certificate_can_restore_the_automatic_reply() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let (tx, rx) = mpsc::channel();
        let (id, done) = begin(Mode::ForceSeal, deadline, &reports, move |_, _, reply| tx.send(reply).unwrap());
        let reporter = rx.recv().unwrap();
        reporter.receive_entries(1, State::Allow, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        reports.finish_collection(id, &[]).unwrap();

        reports.disconnect(1);
        reports.inventory(2, vec![], None);
        assert!(!reports.can_reply(id, Mode::ForceSeal, deadline));
        reporter.receive_entries(2, State::Allow, vec![], true);
        assert!(reports.can_reply(id, Mode::ForceSeal, deadline));
    }

    #[test]
    fn replacement_between_the_automatic_force_decision_and_appkit_gets_a_named_final_prompt() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let (tx,rx) = mpsc::channel();
        let (id,done) = begin(Mode::ForceSeal, deadline, &reports, move |_,_,reply| tx.send(reply).unwrap());
        let reporter = rx.recv().unwrap();
        reporter.receive_entries(1,State::Allow,vec![],true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert_eq!(reports.finish_collection(id, &[]), Ok(()));
        reports.disconnect(1);
        let draft = Entry {owner:"replacement".into(),generation:"page".into(),revision:1,
            path:"/fixture/queued-force.txt".into(),status:Status::Dirty,closed:false,digest:None,
            tab_id:None, page_label:Some("Scheda File #32".into()),connection:2};
        reports.inventory(2,vec![draft.clone()],None);
        assert!(!reports.can_reply(id,Mode::ForceSeal,deadline));
        assert!(!reports.0.lock().unwrap().force_committed);
        let final_report = reports.sealed_snapshot();
        assert!(final_report.contains(&Entry {status:Status::Unconfirmed, ..draft}));
        reports.disconnect(2);
        assert!(reports.commit_sealed(id, &final_report));
    }

    #[test]
    fn replacement_that_sent_only_pending_cannot_hide_unconfirmed_owners_in_final_force_report() {

        let reports = Reports::default();
        let (tx, rx) = mpsc::channel();
        let (id, done) = begin(Mode::ForceSeal, Deadline::new(), &reports, move |_,_,reply| tx.send(reply).unwrap());
        let reporter = rx.recv().unwrap();
        reporter.receive_entries(1, State::Allow, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert_eq!(reports.finish_collection(id, &[]), Ok(()));
        reports.disconnect(1);
        let rostered = |id| Entry {
            owner:"page".into(), generation:format!("fresh-{id}"), revision:0,
            path:"Scheda File senza conferma".into(), status:Status::Unconfirmed,
            closed:false, tab_id:None, page_label:Some(format!("Scheda File #{id}")), digest:None, connection:2,
        };
        let dirty = Entry {
            owner:"draft".into(), path:"/fixture/replacement-only-pending.txt".into(), revision:1,
            status:Status::Dirty, ..rostered(31)
        };
        reporter.receive_entries(2, State::Pending, vec![
            Entry {status:Status::Unconfirmed, ..dirty.clone()}, rostered(32)
        ], false);
        // Before the delayed shell callback opens the final prompt, the helper
        // has let its seal expire and publishes a normal dirty/clean inventory.
        reports.inventory_with_pages(2, vec![dirty.clone()], None, vec![rostered(31),rostered(32)]);
        assert_eq!(reports.sealed_snapshot(), vec![
            Entry {status:Status::Unconfirmed, ..dirty},
            rostered(32),
        ]);
    }

    #[test]
    fn teardown_eof_does_not_turn_a_certified_clean_page_into_a_missing_reply() {
        for mode in [Mode::Ordinary, Mode::FlushOnly] {
            for (authorized, late_edit) in [(true, false), (true, true), (false, false)] {
                let reports = Reports::default();
                let deadline = Deadline::new();
                let (tx, rx) = mpsc::channel();
                let (id, done) = begin(mode, deadline, &reports, move |_, _, reporter| tx.send(reporter).unwrap());
                let reporter = rx.recv().unwrap();
                let page = Entry { owner:"page".into(), path:"Scheda File senza conferma".into(),
                    generation:"file-page".into(), revision:1, tab_id:None, page_label:Some("Scheda File #2".into()),
                    status:Status::Unconfirmed, closed:false, connection:1, digest:None };
                let edit = Entry { owner:"editor".into(), path:"/fixture/file.txt".into(),
                    status:Status::Dirty, ..page.clone() };
                reports.inventory_with_pages(1, vec![edit.clone()], None, vec![page.clone()]);
                let clean = Entry {revision:2, ..page.clone()};
                if mode == Mode::Ordinary {
                    assert!(reporter.propose(1, vec![], vec![clean.clone()]));
                    reporter.acknowledge(1, true, vec![]);
                } else {
                    reporter.receive_roster(1, State::Allow, vec![], true, vec![clean.clone()]);
                }
                assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
                if authorized { assert!(reports.can_reply(id, mode, deadline)); }
                if late_edit {
                    let late = Entry {revision:3, ..clean};
                    reports.inventory_with_pages(1, vec![Entry {revision:3, ..edit}], None, vec![late]);
                }
                reports.disconnect(1);
                let mut log = Vec::new();
                reports.report_current(|lines| log.extend_from_slice(lines));
                if late_edit {
                    assert!(log.iter().any(|line| line.contains("/fixture/file.txt")), "{mode:?}: {log:?}");
                } else if authorized {
                    assert!(log.is_empty(), "{mode:?} reported its saved page as unanswered: {log:?}");
                } else {
                    assert!(log.iter().any(|line| line.contains("Scheda File #2")), "{mode:?}: {log:?}");
                }
                assert!(!reports.can_reply(id, mode, deadline), "EOF cannot authorize a new reply");
            }
        }
    }

    #[test]
    fn a_completed_flush_receipt_cannot_authorize_exit_after_its_helper_was_displaced() {

        let reports = Reports::default();
        let deadline = Deadline::new();
        let (tx,rx) = mpsc::channel();
        let (id,done) = begin(Mode::FlushOnly, deadline, &reports, move |_,_,reply| tx.send(reply).unwrap());
        let reporter = rx.recv().unwrap();
        reporter.receive_entries(1, State::Allow, vec![], true);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert!(reports.can_reply(id, Mode::FlushOnly, deadline));

        reports.disconnect(1);
        let replacement = Entry {
            owner:"editor".into(), generation:"replacement-page".into(), revision:1,
            path:"/fixture/replacement-flush.txt".into(), status:Status::Dirty, closed:false,
            tab_id:None, page_label:None, digest:None, connection:2,
        };
        reports.inventory_with_pages(2, vec![replacement], None, vec![]);
        assert!(!reports.can_reply(id, Mode::FlushOnly, deadline),
            "the shell would stop a replacement helper despite having time to flush its known draft");
    }
    #[test]
    fn every_receipt_gate_rechecks_connection_and_named_owners() {
        for mode in [Mode::Ordinary, Mode::ForceSeal, Mode::FlushOnly] {
            for gate in 0..=4 {
                let reports = Reports::default();
                let deadline = Deadline::new();
                let (tx, rx) = mpsc::channel();
                let (id, done) = begin(mode, deadline, &reports, move |_,_,report| tx.send(report).unwrap());
                let reporter = rx.recv().unwrap();
                let page = Entry { owner:"page".into(), generation:"old".into(), revision:0,
                    path:"Scheda File senza conferma".into(), status:Status::Unconfirmed, closed:false,
                    tab_id:None, page_label:Some("Scheda File #10".into()), digest:None, connection:1 };
                let draft = Entry { owner:"editor".into(), path:"/fixture/displacement.txt".into(),
                    status:Status::Dirty, digest:Some(fixture_digest("/fixture/displacement.txt","disk bytes")), ..page.clone() };
                let other = Entry {owner:"another editor".into(), ..draft.clone()};
                assert!(!Reports::covers(&[draft.clone(),other], &[draft.clone(),draft.clone()]));
                let entries = vec![draft.clone()];
                let owners = vec![page.clone()];
                reports.inventory_with_pages(1, entries.clone(), None, owners.clone());
                if gate >= 1 { reporter.receive_roster(1, State::Pending, entries.clone(), false, vec![]); }
                if gate >= 2 {
                    if mode == Mode::Ordinary {
                        assert!(reporter.propose(1, entries.clone(), owners.clone()));
                    } else { reporter.receive_roster(1, State::Allow, entries.clone(), true, owners.clone()); }
                }
                if gate >= 3 {
                    if mode == Mode::Ordinary { reporter.acknowledge(1, true, entries.clone()); }
                    if mode == Mode::ForceSeal { reports.finish_collection(id, &entries).unwrap(); }
                }
                if gate == 4 {
                    // AppKit has queued the affirmative callback but has not run it.
                    let ledger = reports.0.lock().unwrap();
                    assert!(ledger.certificate_covers());
                    if mode == Mode::ForceSeal { assert!(ledger.force_certifies(&entries)); }
                }

                reports.disconnect(1);
                reports.inventory(2, vec![], None);
                assert!(!reports.can_reply(id, mode, deadline), "{mode:?} at {gate}");
                let known = reports.decision_snapshot();
                assert!(known.iter().any(|e| e.status == Status::Unconfirmed && e.path == draft.path && e.page_label == page.page_label));
                assert!(!reports.may_allow());
                let fresh = Entry { generation:"replacement".into(), connection:2, ..page.clone() };
                reports.check_departures(id,2,deadline.decision());
                reports.inventory_with_pages(2, vec![], Some(Evidence::Checked {attempt_id:id,path:draft.path.clone(),digest:draft.digest.clone().unwrap(),entries:vec![]}), vec![fresh.clone()]);
                // Absence from an inventory and a receipt naming no owners
                // cannot confirm the newly registered page.
                reporter.receive_roster(2, State::Pending, vec![], false, vec![]);
                reports.inventory(2, vec![], None);
                if mode == Mode::Ordinary {
                    reporter.propose(2, vec![], vec![]);
                    reporter.acknowledge(2, true, vec![]);
                } else { reporter.receive_roster(2, State::Allow, vec![], true, vec![]); }
                assert!(!reports.can_reply(id, mode, deadline));
                assert!(reports.decision_snapshot().contains(&fresh));
                if mode == Mode::Ordinary {
                    assert!(reporter.propose(2, vec![], vec![fresh.clone()]));
                    reporter.acknowledge(2, true, vec![]);
                } else {
                    reporter.receive_roster(2, State::Allow, vec![], true, vec![fresh.clone()]);
                    if mode == Mode::ForceSeal { reports.finish_collection(id, &[]).unwrap(); }
                }
                assert!(reports.can_reply(id, mode, deadline), "{mode:?} replacement at {gate}");
                {
                    let ledger = reports.0.lock().unwrap();
                    assert!(ledger.flush_cutoff.is_none());
                    let certificate = ledger.certificate.as_ref().unwrap();
                    assert_eq!((ledger.id, certificate.connection), (id, 2));
                    assert_eq!(certificate.pages.as_slice(), std::slice::from_ref(&fresh));
                    assert!(certificate.current && certificate.entries.is_empty());
                }
                let late = Entry {generation:"another-registered-page".into(), ..fresh.clone()};
                reports.inventory_with_pages(2, vec![], None, vec![fresh, late.clone()]);
                assert!(!reports.can_reply(id,mode,deadline), "{mode:?} late registration at {gate}");
                assert!(reports.decision_snapshot().contains(&late));
                assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
            }
        }
    }

    #[test]
    fn a_page_receipt_only_confirms_its_owner_on_its_issuing_socket() {
        for delayed in [false,true] {
            let reports = Reports::default();
            let (tx,rx) = mpsc::channel();
            let deadline = Deadline::new();
            let (id,_done) = begin(Mode::ForceSeal, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
            let reporter = rx.recv().unwrap();
            let page = |number| Entry {owner:"page".into(), path:"Scheda File senza conferma".into(),
                generation:format!("p{number}"), revision:1, tab_id:None, page_label:Some(format!("Scheda File #{number}")),
                status:Status::Unconfirmed, closed:false, connection:1, digest:None};
            let one = page(1);
            let two = page(2);
            let file = Entry {owner:"file".into(), path:"/fixture/one.txt".into(), status:Status::Dirty, ..one.clone()};
            reports.inventory_with_pages(1, vec![file.clone()], None, vec![one.clone(),two.clone()]);
            reporter.receive_roster(1,State::Pending,vec![file.clone()],true,vec![]);
            let unnamed_receipt = Entry {status:Status::Unconfirmed,..file.clone()};
            assert_eq!(reports.decision_snapshot(),vec![unnamed_receipt.clone(),two.clone()]);
            if delayed { reports.inventory(1,vec![],None); }
            reporter.sealed_page(1,one,vec![file.clone()]);
            assert_eq!(reports.decision_snapshot(),vec![file.clone(),two.clone()]);
            assert!(!reports.can_reply(id,Mode::ForceSeal,deadline));
            reports.disconnect(1);
            reports.inventory(2,vec![],None);
            assert_eq!(reports.decision_snapshot(),vec![unnamed_receipt,two]);
            assert!(!reports.can_reply(id,Mode::ForceSeal,deadline));
        }
    }

    #[test]
    fn a_fresh_ordinary_receipt_can_finish_after_a_confirmed_clean_page_retires() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let (tx, rx) = mpsc::channel();
        let (id, done) = begin(Mode::Ordinary, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
        let reporter = rx.recv().unwrap();
        let page = |number| Entry {
            owner:"page".into(), generation:format!("file-page-{number}"), revision:0,
            path:"Scheda File senza conferma".into(), status:Status::Unconfirmed,
            closed:false, tab_id:None, page_label:Some(format!("Scheda File #{number}")), digest:None, connection:1,
        };
        let closing = page(7);
        let remaining = page(8);
        reports.inventory_with_pages(1, vec![], None, vec![closing.clone(),remaining.clone()]);
        reporter.receive_roster(1, State::Pending, vec![closing.clone(),remaining.clone()], false, vec![]);
        reporter.sealed_page(1, closing.clone(), vec![]);

        // The clean renderer closes while its sibling is still flushing. The
        // helper's next pass covers every owner left, and has no departed draft.
        reports.inventory_with_pages(1, vec![], Some(Evidence::Retired {generation:closing.generation, revision:closing.revision, clean:true}), vec![remaining.clone()]);
        reporter.sealed_page(1, remaining.clone(), vec![]);
        assert!(reporter.propose(1, vec![], vec![remaining]),
            "closed clean tab still blocks the live receipt: {:?}", reports.decision_snapshot());
        reporter.acknowledge(1, true, vec![]);
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
        assert!(reports.can_reply(id, Mode::Ordinary, deadline));
    }

    #[test]
    fn only_an_explicit_current_retirement_can_remove_a_live_page() {
        let page = Entry {owner:"page".into(), generation:"closing".into(), revision:3,
            path:"Scheda File senza conferma".into(), status:Status::Unconfirmed, closed:false,
            tab_id:None, page_label:Some("Scheda File #7".into()), digest:None, connection:1};
        for (notice, sealed) in [
            (None, true),
            (Some(("older generation",3,true)), true),
            (Some(("closing",2,true)), true),
            (Some(("closing",3,false)), true), // Missing the declared dirty revision.
            (Some(("closing",3,true)), true),
            (Some(("closing",3,true)), false),
        ] {
            let reports = Reports::default();
            reports.inventory_with_pages(1, vec![], None, vec![page.clone()]);
            let (tx,rx) = mpsc::channel();
            let deadline = Deadline::new();
            let (id, _) = begin(Mode::Ordinary, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
            let reporter = rx.recv().unwrap();
            if sealed { reporter.sealed_page(1, page.clone(), vec![]); }
            let evidence = notice.map(|(generation, revision, clean)| Evidence::Retired {generation:generation.into(), revision, clean});
            reports.inventory_with_pages(1, vec![], evidence, vec![]);
            let retired = notice == Some(("closing",3,true));
            assert_eq!(reporter.propose(1, vec![], vec![]), retired);
            assert_eq!(reports.decision_snapshot(), if retired { vec![] } else { vec![page.clone()] });
            reporter.acknowledge(1,true,vec![]);
            assert_eq!(reports.can_reply(id, Mode::Ordinary, deadline), retired);
        }
    }

    #[test]
    fn retiring_dirty_removes_the_live_owner_and_keeps_its_exact_departed_revision() {
        let reports = Reports::default();
        let page = Entry {owner:"page".into(), generation:"retired".into(), revision:4,
            path:"Scheda File senza conferma".into(), status:Status::Unconfirmed, closed:false,
            tab_id:None, page_label:Some("Scheda File #8".into()), digest:None, connection:1};
        let file = Entry {owner:"editor".into(), path:"/fixture/retired.txt".into(), revision:19,
            status:Status::Dirty, digest:Some(fixture_digest("/fixture/retired.txt","bytes")), ..page.clone()};
        let closed = Entry {status:Status::Closed, closed:true, ..file.clone()};
        let (tx,rx) = mpsc::channel();
        let deadline = Deadline::new();
        let (id,done) = begin(Mode::Ordinary, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
        let reporter = rx.recv().unwrap();
        reports.inventory_with_pages(1, vec![file], None, vec![page.clone()]);
        reports.inventory(1, vec![closed.clone()], Some(Evidence::Retired {generation:page.generation, revision:page.revision, clean:false}));
        reports.inventory(1, vec![], None);
        assert_eq!(reports.decision_snapshot(), [closed.clone()]);
        assert!(!reporter.propose(1, vec![], vec![]));
        assert!(reporter.propose(1, vec![closed.clone()], vec![]));
        // Release preserves the revision. Only a fresh read for the next
        // decision can resolve the departed entry on another owner’s behalf.
        reports.release(id);
        drop(done);
        let (tx,rx) = mpsc::channel();
        let (next,_) = begin(Mode::Ordinary, deadline, &reports,move |_,_,r| tx.send(r).unwrap());
        let _current = rx.recv().unwrap();
        reports.check_departures(next,1,deadline.decision());
        reports.inventory(1, vec![], Some(Evidence::Checked {attempt_id:next,path:closed.path,digest:closed.digest.unwrap(),entries:vec![]}));
        assert!(reports.decision_snapshot().is_empty());
    }

    #[test]
    fn a_clean_retirement_cannot_evict_a_draft_already_seen_at_that_page_revision() {
        let reports = Reports::default();
        let deadline = Deadline::new();
        let (tx,rx) = mpsc::channel();
        let (id, _done) = begin(Mode::Ordinary, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
        let reporter = rx.recv().unwrap();
        let page = Entry {owner:"page".into(), generation:"same-page".into(), revision:3,
            path:"Scheda File senza conferma".into(), status:Status::Unconfirmed, closed:false,
            tab_id:None, page_label:Some("Scheda File #8".into()), digest:None, connection:1};
        let dirty = Entry {owner:"file".into(), revision:11, path:"/fixture/contradictory-retirement.txt".into(),
            status:Status::Dirty, digest:Some("fixture bytes".into()), ..page.clone()};
        reports.inventory_with_pages(1, vec![dirty.clone()], None, vec![page.clone()]);
        reporter.sealed_page(1, page.clone(), vec![dirty.clone()]);
        assert_eq!(reports.decision_snapshot(), [dirty.clone()]);

        // Retire does not carry a disk acknowledgement or consent for this draft.
        // Its page revision is identical to the one whose receipt named the draft.
        reports.inventory_with_pages(1, vec![], Some(Evidence::Retired {
            generation:page.generation, revision:page.revision, clean:true,
        }), vec![]);
        let offered = reporter.propose(1, vec![], vec![]);
        if offered { reporter.acknowledge(1,true,vec![]); }
        assert!(!reports.can_reply(id, Mode::Ordinary, deadline),
            "the clean bit erased a draft known at the same page revision");
        assert!(reports.decision_snapshot().iter().any(|entry| entry.path == dirty.path && entry.revision == dirty.revision));
    }
    #[test]
    fn retirement_resolves_only_the_document_revision_covered_by_the_evidence() {
        for proof in ["disk", "early-disk", "different-bytes", "clean-seal", "same-seal",
            "clean-report", "stale-report", "exact-discard", "other-discard", "omission"] {
            let reports = Reports::default();
            let deadline = Deadline::new();
            let (tx,rx) = mpsc::channel();
            let (_, _done) = begin(Mode::Ordinary, deadline, &reports, move |_,_,r| tx.send(r).unwrap());
            let reporter = rx.recv().unwrap();
            let page = Entry {owner:"page".into(), generation:"live".into(), revision:3, path:"Scheda File".into(),
                tab_id:None, page_label:None, digest:None, status:Status::Unconfirmed, closed:false, connection:1};
            let file = Entry {owner:"first".into(), revision:11, path:"same.txt".into(), digest:Some("A".into()),
                status:Status::Dirty, ..page.clone()};
            let sibling = Entry {owner:"second".into(), digest:Some("B".into()), ..file.clone()};
            let both = vec![file.clone(), sibling.clone()];
            let saved = |digest:&str| Some(Evidence::Saved {entry:Entry {digest:Some(digest.into()),..file.clone()}});
            if proof == "early-disk" { reports.inventory(1, vec![], saved("A")); }
            reports.inventory_with_pages(1, both.clone(), None, vec![page.clone()]);
            reporter.sealed_page(1,page.clone(),both.clone());
            let mut latest = page.clone();
            latest.revision += 1;
            match proof {
                "disk" => reports.inventory(1, both.clone(), saved("A")),
                "different-bytes" => reports.inventory(1, both.clone(), saved("C")),
                "clean-seal" => reporter.sealed_page(1,latest.clone(),vec![sibling.clone()]),
                "same-seal" => reporter.sealed_page(1,page.clone(),vec![sibling.clone()]),
                "clean-report" | "stale-report" => reports.inventory(1, vec![sibling.clone()], Some(Evidence::Clean {
                    generation:page.generation.clone(), revision:if proof == "clean-report" {4} else {3}, entries:vec![file.clone()]
                })),
                "exact-discard" | "other-discard" => reports.inventory(1, both.clone(), Some(Evidence::Discarded {
                    entries:vec![Entry {revision:if proof == "exact-discard" {11} else {10}, ..file.clone()}]
                })),
                _ => {}
            }
            // An unsealed intermediate inventory or a Pending must not supply missing proof.
            reports.inventory(1, vec![], None);
            reporter.receive_roster(1,State::Pending,vec![],false,vec![]);
            reports.inventory(1, vec![], Some(Evidence::Retired {generation:page.generation, revision:4, clean:true}));
            let closed = |entry:Entry| Entry {status:Status::Closed, closed:true, ..entry};
            let mut expected = Vec::new();
            if !matches!(proof, "disk" | "clean-seal" | "clean-report" | "exact-discard") { expected.push(closed(file)); }
            expected.push(closed(sibling));
            assert_eq!(reports.decision_snapshot(), expected, "{proof}");
            assert!(!reporter.propose(1, vec![], vec![]), "{proof}");
        }
    }

    #[test]
    fn an_expired_or_replaced_disk_check_cannot_remove_a_departed_revision() {
        let reports = Reports::default();
        let entry = Entry {closed:true,owner:"file".into(),generation:"gone".into(),revision:7,
            connection:1,path:"draft".into(),digest:Some(fixture_digest("draft","bytes")),tab_id:None, page_label:None,status:Status::Closed};
        reports.inventory(1,vec![entry.clone()],Some(Evidence::Retired {generation:"gone".into(),revision:3,clean:false}));
        let deadline = Deadline::new();
        let (tx,rx) = mpsc::channel();
        let (id,_) = begin(Mode::Ordinary,deadline,&reports,move |_,_,r| tx.send(r).unwrap());
        let _reporter = rx.recv().unwrap();
        let result = |attempt_id| Some(Evidence::Checked {attempt_id,path:"draft".into(),digest:fixture_digest("draft","bytes"),entries:vec![]});
        assert_eq!(reports.check_departures(id,1,Instant::now()),[entry.digest.as_ref().unwrap().file().unwrap().clone()]);
        reports.inventory(1,vec![],result(id));
        assert_eq!(reports.decision_snapshot(),[entry.clone()]);
        reports.check_departures(id,1,deadline.decision());
        reports.inventory(1,vec![],result(id+1));
        assert_eq!(reports.decision_snapshot(),[entry.clone()]);
        reports.disconnect(1);
        reports.inventory(2,vec![],result(id));
        assert_eq!(reports.decision_snapshot(),[entry.clone()]);
        reports.check_departures(id,2,deadline.decision());
        let other_root = DraftDigest::Scoped {
            file:SaveFile {cwd:"/another-workspace".into(),path:"draft".into()}, value:"bytes".into()
        };
        reports.inventory(2,vec![],Some(Evidence::Checked {
            attempt_id:id, path:entry.path.clone(), digest:other_root, entries:vec![]
        }));
        assert_eq!(reports.decision_snapshot(),[entry]);
        reports.inventory(2,vec![],result(id));
        assert!(reports.decision_snapshot().is_empty());
    }

    #[test]
    fn a_named_write_does_not_hide_the_missing_inventory_in_either_prompt() {
        let reports = Reports::default();
        let write = Entry { owner:"export".into(), generation:"chooser".into(), revision:1,
            path:"/fixture/export.txt".into(), connection:1, status:Status::Dirty, closed:false,
            digest:None, tab_id:None, page_label:None };
        reports.inventory(1,vec![write],None);
        let deadline = Deadline {end:Instant::now()+CORE_RESERVE+HELPER_EXIT_RESERVE+Duration::from_millis(60)};
        let (tx,rx) = mpsc::channel();
        let (id,done) = begin(Mode::Ordinary,deadline,&reports,move |_,_,r| tx.send(r).unwrap());
        let _silent = rx.recv().unwrap();
        let names = vec!["/fixture/export.txt".to_owned(), NO_FILE_REPLY.to_owned()];
        assert_eq!(futures::executor::block_on(done).unwrap(),Outcome::Stalled(names.clone()));
        let shown = reports.decision_snapshot();
        assert_eq!(labels(&shown),names);
        reports.release(id);
        let (tx,rx) = mpsc::channel();
        let (force,done) = begin(Mode::ForceSeal,deadline,&reports,move |_,_,r| tx.send(r).unwrap());
        let _still_silent = rx.recv().unwrap();
        assert!(matches!(futures::executor::block_on(done).unwrap(),Outcome::Stalled(_)));
        let final_report = reports.finish_collection(force,&shown).unwrap_err();
        assert_eq!(labels(&final_report),names);
        assert!(reports.commit_sealed(force,&final_report));
    }

    #[test]
    fn navigation_after_cancel_with_no_delivered_registration_stalls_on_silence() {
        let reports = Reports::default();
        reports.peer_connected(1);
        let attempt = || {
            let deadline = Deadline {end: Instant::now()+CORE_RESERVE+HELPER_EXIT_RESERVE+Duration::from_millis(80)};
            let (tx,rx) = mpsc::channel();
            let (id,done) = begin(Mode::Ordinary,deadline,&reports,move |_,_,r| tx.send(r).unwrap());
            (id,done,rx.recv().unwrap(),deadline)
        };
        let (old,done,reporter,_) = attempt();
        reporter.receive_roster(1,State::Cancel,vec![],false,vec![]);
        assert_eq!(futures::executor::block_on(done).unwrap(),Outcome::Cancel);
        reports.release(old);

        // Navigation after cancel starts a document whose registration never
        // reaches the shell before the helper disconnects.
        reports.disconnect(1);
        let (id,done,_silent,deadline) = attempt();
        assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Stalled(vec![NO_FILE_REPLY.into()]));
        assert!(!reports.may_allow());
        assert!(!reports.can_reply(id,Mode::Ordinary,deadline));
        assert_eq!(labels(&reports.decision_snapshot()), [NO_FILE_REPLY]);
    }
}
