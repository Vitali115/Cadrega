//! The clients of the single window's helpers, one per paired Computer (P1a,
//! connect-finestra-unica-gruppo2-p1a.md, «Il core dell'altro Computer che cambia»): what the shell
//! keeps of each, and what it does when one ends. State only, no process: the spawner and the
//! helper's composer for that Computer read it (the composer waits for the form-«b» trial).
//!
//! - Each Computer's client is started with `--helper` (its door admits only the helper's table,
//!   packages/connect/src/helper-table.ts), the door's secret on its stdin's first line (one per
//!   Computer, made once and kept in memory for the app's life, never on disk) and the port it had
//!   before (`--port`): the page keeps its origin, so its drafts in localStorage, across a restart.
//! - The client ends with code 3 when the other Computer's core is another one (its process, its
//!   start or its origin: client.ts `coreChanged`): that Computer's client is started again, and its
//!   helper given the new ready line, at most `RESTARTS` a minute; never the app closed, as the
//!   mirror window's client closes it (app.rs `core_stopped`).
//! - Code 4 (the Computer's key changed) and code 5 (another wire): no restart; the Computer is
//!   said so, as group 1 says it, and its chats have no composer. Code 2 (not reached at its
//!   start): started again once the broker says it is reachable. Code 0 (asked): ended.
//! - Every id a Computer's helper names is that Computer's (`qualify`): the shell knows it by the
//!   channel it came on, never by what the helper says.

use crate::front::{ChatKey, Computer, Pin};
use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::Path;
use std::time::{Duration, Instant};

/// Restarts of one Computer's client within `RESTART_WINDOW`; past them it stays ended, said.
pub const RESTARTS: usize = 3;
pub const RESTART_WINDOW: Duration = Duration::from_secs(60);

/// Why a Computer's client is not running.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ended {
    /// Asked to end (code 0, or the shell closing it).
    Asked,
    /// Not reached at its start (code 2): started again when the broker says it is reachable.
    Unreachable,
    /// The Computer's key is not the pairing's (code 4).
    Key,
    /// The two Macs speak another wire (code 5).
    Version,
    /// Its core changed more than `RESTARTS` times in a minute.
    TooOften,
    /// Any other end (another code, a signal): said, not started again.
    Failed(Option<i32>),
}

/// What the shell does next for a Computer's client.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Next {
    /// Start that Computer's client: these arguments after the client's module, the secret as
    /// stdin's first line.
    Start { pin: Pin, port: Option<u16> },
    /// Give that Computer's helper the client's ready line: its composer page loads again.
    GiveHelper { pin: Pin, url: String },
    /// Nothing runs for that Computer now, for this reason.
    Stay { pin: Pin, why: Ended },
}

struct Kept {
    /// The door's secret, 64 hex characters: a new one at every start of that Computer's client
    /// (R1 of the door's reading: a page still alive asked the OLD port with the old secret, and
    /// whoever took that port received it, valid at the new door when it was kept).
    secret: String,
    /// The key the page's drafts are kept under for the app's life (apps/renderer/src/surfaces/
    /// memory.ts `run`): random, the same at every start of that Computer's helper, never a
    /// credential: it opens nothing.
    drafts: String,
    /// The door's port, as the last ready line said it.
    port: Option<u16>,
    /// When it was started again after a core change, within the last `RESTART_WINDOW`.
    restarts: VecDeque<Instant>,
    running: bool,
    ended: Option<Ended>,
}

// By hand: what holds a secret never writes it in a log.
impl std::fmt::Debug for Kept {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Kept").field("secret", &"<secret>").field("drafts", &"<drafts key>").field("port", &self.port).field("restarts", &self.restarts.len()).field("running", &self.running).field("ended", &self.ended).finish()
    }
}

#[derive(Debug, Default)]
pub struct HelperClients {
    // All Connect clients of one shell window present the same id, including restarts.
    window: OnceLock<String>,
    kept: HashMap<Pin, Kept>,
    // Survives forgetting and pairing the same pin again while its old Electron exits.
    profiles: HashMap<Pin, std::sync::Weak<Mutex<()>>>,
}

/// What a Computer's client for the single window's helper is started with (core.rs
/// `Core::start_for`): its door's secret, as stdin's first line, and the port it had before; where
/// its door says what it has in flight; and the key its page keeps its drafts under (helper.rs,
/// `CADREGA_DRAFTS_KEY`).
#[derive(Clone)]
pub struct ClientStart {
    pub window: String,
    pub secret_line: String,
    pub port: Option<u16>,
    pub door: std::sync::Arc<DoorWatch>,
    pub drafts: String,
    pub(crate) profile: Arc<Mutex<()>>,
}

impl PartialEq for ClientStart {
    fn eq(&self, other: &Self) -> bool {
        self.window == other.window && self.secret_line == other.secret_line && self.port == other.port && self.drafts == other.drafts
    }
}

// By hand: what holds a secret never writes it in a log.
impl std::fmt::Debug for ClientStart {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClientStart").field("secret_line", &"<secret>").field("port", &self.port).field("door", &self.door).field("drafts", &"<drafts key>").finish()
    }
}

/// The helper's door of a Computer as the shell watches it (P1a). IN FLIGHT, as its client says it
/// (packages/connect/src/helper-table.ts `counted`, the one definition): a request the helper's
/// table admitted that the Computer has not answered yet; never the page's event stream. The
/// shell reopens that Computer's composer page only when its door has had nothing in flight for
/// a while: a page waiting on the network (a relay, a slow Computer) is not a page that stopped.
#[derive(Debug)]
pub struct DoorWatch {
    inflight: std::sync::atomic::AtomicU64,
    quiet: std::sync::Mutex<Instant>,
}

impl Default for DoorWatch {
    fn default() -> Self {
        DoorWatch { inflight: Default::default(), quiet: std::sync::Mutex::new(Instant::now()) }
    }
}

/// What a client of the single window's helper prints when its door's count changes.
pub const DOOR_LINE: &str = "connect-door ";

impl DoorWatch {
    /// A line of the client's output: its door's count, if it is one (`connect-door {"inflight":n}`).
    pub fn heard(&self, line: &str) -> bool {
        let Some(json) = line.strip_prefix(DOOR_LINE) else { return false };
        let Some(n) = serde_json::from_str::<serde_json::Value>(json).ok().and_then(|v| v.get("inflight")?.as_u64()) else { return true };
        let was = self.inflight.swap(n, std::sync::atomic::Ordering::SeqCst);
        if n == 0 && was != 0 {
            *self.quiet.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
        }
        true
    }

    /// How long the door has had nothing in flight: none while something is.
    pub fn quiet_for(&self) -> Option<Duration> {
        (self.inflight.load(std::sync::atomic::Ordering::SeqCst) == 0).then(|| self.quiet.lock().unwrap_or_else(|e| e.into_inner()).elapsed())
    }
}

/// The arguments of a Computer's client for the single window's helper, after its module.
pub fn client_args(pairing: &Path, fd: i32, port: Option<u16>, window: &str) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["client".into(), "--computer".into(), pairing.into(), "--computer-fd".into(), fd.to_string().into(), "--helper".into(), "--secret-from-stdin".into(), "--window-id".into(), window.into()];
    if let Some(port) = port {
        args.extend(["--port".into(), port.to_string().into()]);
    }
    args
}

/// 32 random bytes as hex.
fn new_secret() -> String {
    use std::io::Read;
    let mut random = [0u8; 32];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut random)).expect("/dev/urandom");
    random.iter().map(|b| format!("{b:02x}")).collect()
}

impl HelperClients {
    /// That Computer's client is to start (its chat came in front with a composer): its drafts'
    /// key made the first time, its port the one before. Its secret is made when it actually
    /// starts (`next_start`), whatever the road.
    pub fn start(&mut self, pin: &Pin) -> Next {
        let kept = self.kept.entry(pin.clone()).or_insert_with(|| Kept { secret: String::new(), drafts: new_secret(), port: None, restarts: VecDeque::new(), running: false, ended: None });
        kept.running = true;
        kept.ended = None;
        Next::Start { pin: pin.clone(), port: kept.port }
    }

    /// The secret given on that Computer's client's stdin (the first line, with its newline).
    pub fn secret_line(&self, pin: &Pin) -> Option<String> {
        self.kept.get(pin).map(|k| format!("{}\n", k.secret))
    }

    /// What that Computer's client starts with NOW (`computer_start`, the one place a client
    /// starts): a NEW secret, made here at every start whatever the road (the first, the return
    /// after «unreachable», the restart after its core changed: R1 of the door's reading, whose
    /// second reading found the code-3 restart reusing the old one), its port before, its drafts' key.
    pub fn next_start(&mut self, pin: &Pin) -> Option<ClientStart> {
        let kept = self.kept.get_mut(pin)?;
        kept.secret = new_secret();
        self.profiles.retain(|_, profile| profile.strong_count() != 0);
        let owner = self.profiles.entry(pin.clone()).or_default();
        let profile = owner.upgrade().unwrap_or_else(|| {
            let profile = Arc::default();
            *owner = Arc::downgrade(&profile);
            profile
        });
        let window = self.window.get_or_init(|| uuid::Uuid::new_v4().to_string()).clone();
        Some(ClientStart { window, secret_line: format!("{}\n", kept.secret), port: kept.port, door: Default::default(), drafts: kept.drafts.clone(), profile })
    }

    /// That Computer's client said it is ready: its port kept for the next start, and its helper
    /// given the line.
    pub fn ready(&mut self, pin: &Pin, url: &str) -> Option<Next> {
        let kept = self.kept.get_mut(pin).filter(|k| k.running)?;
        kept.port = url.strip_prefix("http://127.0.0.1:").and_then(|p| p.parse().ok());
        Some(Next::GiveHelper { pin: pin.clone(), url: url.to_string() })
    }

    /// That Computer's client ended with `code` (None: a signal). Only that Computer is touched,
    /// and nothing here closes the app.
    pub fn ended(&mut self, pin: &Pin, code: Option<i32>, now: Instant) -> Option<Next> {
        let kept = self.kept.get_mut(pin)?;
        kept.running = false;
        let why = match code {
            // Its core is another one: started again, at most RESTARTS a minute.
            Some(3) => {
                while kept.restarts.front().is_some_and(|at| now.duration_since(*at) >= RESTART_WINDOW) {
                    kept.restarts.pop_front();
                }
                if kept.restarts.len() < RESTARTS {
                    kept.restarts.push_back(now);
                    kept.running = true;
                    return Some(Next::Start { pin: pin.clone(), port: kept.port });
                }
                Ended::TooOften
            }
            Some(0) => Ended::Asked,
            Some(2) => Ended::Unreachable,
            Some(4) => Ended::Key,
            Some(5) => Ended::Version,
            other => Ended::Failed(other),
        };
        kept.ended = Some(why.clone());
        Some(Next::Stay { pin: pin.clone(), why })
    }

    /// The broker says that Computer is reachable: a client that was not reached at its start is
    /// started again; any other stays as it is.
    pub fn reachable(&mut self, pin: &Pin) -> Option<Next> {
        let kept = self.kept.get(pin)?;
        (kept.ended == Some(Ended::Unreachable)).then(|| self.start(pin))
    }

    /// The shell closes that Computer's client (its pairing gone, the app quitting): nothing restarts it.
    pub fn close(&mut self, pin: &Pin) {
        if let Some(kept) = self.kept.get_mut(pin) {
            kept.running = false;
            kept.ended = Some(Ended::Asked);
        }
    }

    /// The broker went (P5, R6): that Computer's client closes with the window's helper, its port and
    /// its drafts' key kept, and starts again once the broker says that Computer is reachable.
    pub fn suspend(&mut self, pin: &Pin) {
        if let Some(kept) = self.kept.get_mut(pin) {
            kept.running = false;
            kept.ended = Some(Ended::Unreachable);
        }
    }

    /// The pairing forgotten: its secret and port go too.
    pub fn forget(&mut self, pin: &Pin) {
        self.kept.remove(pin);
    }

    /// Whether that Computer's client ended for a reason a new start does not cure: its key, its
    /// wire, too many changes of core in a minute. Its chats keep the native line.
    pub fn stopped_for_good(&self, pin: &Pin) -> bool {
        self.kept.get(pin).is_some_and(|k| matches!(k.ended, Some(Ended::Key | Ended::Version | Ended::TooOften)))
    }

    pub fn running(&self, pin: &Pin) -> bool {
        self.kept.get(pin).is_some_and(|k| k.running)
    }
}

/// The chat an id from `pin`'s helper names: that Computer's, by the channel it came on. A text
/// that names a Computer itself (`<pin>/chat/<id>`, another's or its own) or no chat at all is
/// refused: a helper names its Computer's chats by their ids alone.
pub fn qualify(pin: &Pin, id: &str) -> Option<ChatKey> {
    ChatKey::new(Computer::Paired(pin.clone()), id)
}

// ── The live part: each Computer's helper running in this window ───────────────────────────────

use crate::helper::{Event, Helper, Pieces};
use crate::protocol::{FromHelper, Request, ToHelper};
use crate::shell::Shell;
use gpui::{Context, Window};
use std::sync::{Arc, Mutex, OnceLock};

/// What the shell starts another Computer's helper with, given with the broker (the switch on).
pub struct Starter {
    pub pieces: Pieces,
    pub switches: Vec<String>,
    pub environment: crate::env::Environment,
}

/// A Computer's helper running in this window: the page it serves, and which start it is.
pub struct Live {
    pub helper: Arc<Helper>,
    pub page: String,
    /// Only the Media pages actually prepared on this helper, with any refusal it returned.
    tabs: HashMap<String, Option<String>>,
    tabs_offline: bool,
    pub(crate) browsers: crate::remote_tab::browser::Watch,
    /// Its door's requests in flight, as its client says them.
    pub door: Arc<DoorWatch>,
    pub(crate) start: u64,
    /// Its Electron said `ready`: the window's accessibility token is to be told it.
    token_due: bool,
}

/// The window's other Computers' helpers: the clients' state, those running, how to start one.
#[derive(Default)]
pub struct Computers {
    pub clients: HelperClients,
    pub live: HashMap<Pin, Live>,
    pub starter: Option<Starter>,
    starts: u64,
    pub(crate) browser: crate::remote_tab::browser::WindowState,
    pub(crate) jobs: crate::remote_tab::jobs::Watch,
    pub(crate) panel_exposure: u64,
    /// A subagent's tab's title, by the tab's name: its subagent's name as its chat's timeline
    /// last listed it (remote_tab/panel.rs `note_agent_names`).
    pub(crate) agent_names: HashMap<String, String>,
    pub(crate) panel_visibility: crate::remote_tab::PanelVisibility,
    pub(crate) remote_frame: Vec<crate::remote_tab::Drawn>,
    /// What the first sample of the current trackpad gesture was over, before the
    /// Moveset decides whether to give its samples to a page.
    pub(crate) remote_gesture: Option<crate::remote_tab::Contact>,
    /// The Computers being forgotten here («Dimentica», from `computer.release` to its end): for
    /// them nothing starts, neither helper nor client nor window held (the tenth reading: a broker
    /// event between the release and the removal started K again and took its lock back).
    leaving: HashMap<Pin, Instant>,
}

/// How long a Computer stays «being forgotten» at most, if Settings never says that «Dimentica»
/// ended. Only the safety net for an end never said (its own `computer.release.end` is the normal
/// road, which never waits for this): no timer starts anything when it runs out; the pin is let go
/// at the next ask (`may_start`), so the Computer starts again at the next event that asks for it
/// (its chat brought in front, a broker's change), not at the thirtieth second.
pub const LEAVING_FOR: Duration = Duration::from_secs(30);

impl Computers {
    /// «Dimentica» of `pin` begins here: nothing of it starts until it ends (`ended_forgetting`).
    pub fn forgetting(&mut self, pin: &Pin, now: Instant) {
        self.leaving.insert(pin.clone(), now);
    }

    /// Settings says that Computer's «Dimentica» has ended, done or not (`computer.release.end`):
    /// its mark goes, and its alone (a pairing still there may start again; one gone is retired by
    /// the broker). Another Computer's «Dimentica» still open keeps its own (the eleventh reading).
    pub fn ended_forgetting(&mut self, pin: &Pin) {
        self.leaving.remove(pin);
    }

    /// Whether `pin` is being forgotten now («Dimentica» under way, `LEAVING_FOR` at most), without
    /// letting an expired mark go (that is `may_start`'s): what «Lavora in» offers asks it.
    pub fn is_leaving(&self, pin: &Pin, now: Instant) -> bool {
        self.leaving.get(pin).is_some_and(|since| now.duration_since(*since) < LEAVING_FOR)
    }

    /// Whether anything of `pin` may start now: not while it is being forgotten (`LEAVING_FOR` at
    /// most, checked here and only here: the cap frees the pin at this ask, it restarts nothing).
    pub fn may_start(&mut self, pin: &Pin, now: Instant) -> bool {
        match self.leaving.get(pin) {
            Some(since) if now.duration_since(*since) < LEAVING_FOR => false,
            Some(_) => {
                self.leaving.remove(pin);
                true
            }
            None => true,
        }
    }
}

/// The composer page another Computer's helper serves in this window: an id no page of this
/// Mac's helper has (`composer`, `composer:side#<n>`), named by its Computer's whole pin, which is
/// also the key its helper is held under (helper.rs `hold_page`): two Computers whose pins begin
/// alike are two pages (the shell reading of 728b8d0c: the first 12 characters could coincide).
pub fn page_of(pin: &Pin) -> String {
    format!("composer@{}", pin.as_str())
}

/// The window folder of a Computer, by the product's own door (computer_hold.rs `open_window`:
/// the pairing checked, the folder made and held under its use lock), held for the app's life: the
/// helper keeps its profile there, so its pages' drafts across a restart. Shared, never leaked:
/// a window replaced or released closes its descriptors once its last holder (a helper's watch,
/// its core, its drafts) lets it go.
static HELD: OnceLock<Mutex<HashMap<String, Arc<crate::computer_hold::Window>>>> = OnceLock::new();

/// «Dimentica» of a Computer the single window opened (Settings › Computer, `computer.release`): the
/// window held for it lets go of its use lock and is held no more, after its helper and client have
/// closed (`Shell::computer_release`); a later start opens it anew.
pub fn release_window(pin: &Pin) {
    if let Some(held) = HELD.get() {
        release_in(&mut held.lock().unwrap(), pin);
    }
}

/// The window held for `pin` lets go of its use lock and is held no more: its descriptors close
/// once whatever else still holds it (a helper still closing) lets it go too.
fn release_in(held: &mut HashMap<String, Arc<crate::computer_hold::Window>>, pin: &Pin) {
    if let Some(window) = held.remove(pin.as_str()) {
        window.let_go();
    }
}

fn window_of(pin: &Pin) -> Result<Arc<crate::computer_hold::Window>, String> {
    let mut held = HELD.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    window_in(&mut held, &crate::core::app_data_dir(), pin)
}

/// The window held for `pin`, opened again when its pairing or its folder is no longer the one it
/// held (the door reading of d906018f: «Rinomina» and a new pairing write the pairing anew, a new
/// file in its place, and every later start of that Computer's helper was refused, «this window's
/// folder or pairing changed since it opened», until the app restarted). A window opened before
/// stays alive for whatever still holds it, and closes when the last of them lets it go.
fn window_in(held: &mut HashMap<String, Arc<crate::computer_hold::Window>>, data: &Path, pin: &Pin) -> Result<Arc<crate::computer_hold::Window>, String> {
    if let Some(window) = held.get(pin.as_str()).filter(|window| window.pairing_unchanged() && window.folder_unchanged()) {
        return Ok(Arc::clone(window));
    }
    let window = Arc::new(crate::computer_hold::open_window(data, pin.as_str()).map_err(|refusal| refusal.why)?);
    held.insert(pin.as_str().to_string(), Arc::clone(&window));
    Ok(window)
}

/// The page a helper's message is of: the surface it names (`id`, a request's `from`, a closed
/// surface), or none for what is not a page's (the helper's own words: its quit, its saves, a
/// check's result, the Computers it lists). A message added later names none until it is listed
/// here, and from another Computer's helper is dropped (`computer_event`).
fn page_named(message: &FromHelper) -> Option<&str> {
    use FromHelper as M;
    match message {
        M::Layers { id, .. }
        | M::SurfaceReady { id }
        | M::Drawn { id, .. }
        | M::Held { id, .. }
        | M::Anomaly { id, .. }
        | M::Dropped { id, .. }
        | M::Gone { id, .. }
        | M::Kept { id }
        | M::Cursor { id, .. }
        | M::Caret { id, .. }
        | M::Field { id, .. }
        | M::DropEffect { id, .. }
        | M::DragStart { id, .. }
        | M::Captured { id, .. }
        | M::Accessibility { id, .. }
        | M::Page { id, .. }
        | M::Suggestions { id, .. }
        | M::Overlay { id, .. } => Some(id),
        M::Closed { surface } => Some(surface),
        M::Request { from, .. } => Some(from),
        _ => None,
    }
}

/// Each numbered document can describe its drawing. Commands are admitted by page role,
/// and editable fields must hold the window keyboard.
fn remote_page_event(pin: &Pin, page: &str, wired: &crate::helper::Wired, message: &FromHelper, has_keyboard: bool) -> bool {
    use FromHelper as M;
    let (owner, kind, activity) = if let Some((tab, None)) = crate::remote_tab::parse(page) {
        // Only a page's own name: a child chat has none, a subagent's tab is its chat's Subagenti page's.
        if !crate::remote_tab::is_page(page) { return false; }
        (tab.owner, Some(tab.kind), false)
    } else if let Some(owner) = crate::remote_tab::activity_owner(page) { (owner, None, true) } else { return false };
    use crate::remote_tab::Kind;
    let browser = matches!(kind, Some(Kind::Browser(_)));
    let bot = kind == Some(Kind::Bot);
    let chat = kind == Some(Kind::BotChat);
    let opens = activity || kind == Some(Kind::Agents(None));
    owner.computer().pin() == Some(pin)
        && page_named(message) == Some(page) && wired.0.len() == 1 && wired.0[0].0 == page
        && (matches!(message, M::Layers { .. } | M::SurfaceReady { .. } | M::Drawn { .. }
            | M::Held { .. } | M::Anomaly { .. } | M::Gone { .. } | M::Kept { .. } | M::Cursor { .. }
            | M::Accessibility { .. } | M::Request { request: Request::Scrollers { .. } | Request::Occluded { .. }, .. })
            || (browser && matches!(message, M::Request { request: Request::BrowserPresented { .. }, .. } | M::Dropped { .. } | M::Field { .. } | M::Caret { .. }))
            || (bot && matches!(message, M::Request { request: Request::BotPanel { .. } | Request::RemotePanel { op:crate::protocol::RemoteOpen::Job { .. }, .. }, .. }))
            || ((bot || chat) && matches!(message, M::Request { request: Request::Select { .. }, .. }))
            || (chat && matches!(message, M::Request { request: Request::ChatPresented { conversation_id, outcome }, .. }
                if conversation_id == owner.id() && *outcome <= 9_007_199_254_740_991))
            || (chat && matches!(message, M::Request { request: Request::Obstacles { .. }
                | Request::OpenChatReference { .. } | Request::EmptyClick, .. }))
            || (bot && has_keyboard && matches!(message, M::Dropped { .. } | M::Field { .. } | M::Caret { .. }))
            || (opens && matches!(message, M::Request {request: Request::RemotePanel { .. }, ..}))
            || (activity && matches!(message, M::Request {request: Request::Activity { .. }, ..}))
            || (!browser && !chat && has_keyboard && matches!(message, M::Request {request:Request::Shortcut { .. }, ..})))
}

/// A request's name, as the wire says it, for the log.
fn request_kind(request: &Request) -> String {
    // Its variant, as the shell names it (the wire's own name stays the helper's).
    format!("{request:?}").split([' ', '{', '(']).next().unwrap_or("a request").to_string()
}

/// The words the log says a Computer by: the name the person gave it.
fn shown(shell: &Shell, pin: &Pin) -> String {
    shell.paired_entry(pin).map_or_else(|| cadrega_i18n::t("shell.header.anotherComputer").to_string(), |e| e.name.clone())
}

impl Shell {
    fn select_paired_chat(&mut self, pin: &Pin, id: &str, cx: &mut Context<Self>) {
        match qualify(pin, id) {
            Some(key) if self.paired_row(&key).is_some() => self.go_to(crate::front::Front::Chat(key), 1., 0., cx),
            _ => eprintln!("computer helper: «{}»'s page asked for a chat its catalog does not list", shown(self, pin)),
        }
    }

    pub(crate) fn remote_listed(&self, key: &crate::front::ChatKey) -> bool {
        self.paired_row(key).is_some_and(|row| row.bot.is_none())
    }

    pub(crate) fn paired_row(&self, key: &crate::front::ChatKey) -> Option<&cadrega_core_client::Conversation> {
        self.paired_entry(key.computer().pin()?)?.rows.iter().find(|row| row.id == key.id())
    }

    pub(crate) fn unconfirmed_bot(&self, front: &crate::front::Front) -> bool {
        front.chat().is_some_and(|key| key.computer().pin().and_then(|pin| self.paired_entry(pin))
            .is_some_and(|entry| entry.unconfirmed_bots.contains_key(key.id())))
    }

    pub(crate) fn remote_bot_profile(&self, key: &crate::front::ChatKey) -> bool {
        key.computer().pin().and_then(|p| self.paired_entry(p)).is_some_and(|entry| {
            self.computer_reachable_now(&entry.pin) && crate::paired::readable(entry).is_some()
                && entry.rows.iter().any(|row| row.id == key.id() && row.bot.is_some())
        })
    }

    fn permits_remote_page(&self, key: &crate::front::ChatKey, page: &str) -> bool {
        let Some(row) = self.paired_row(key) else { return false };
        match crate::remote_tab::parse(page).map(|(t,_)| t.kind) {
            Some(crate::remote_tab::Kind::Bot) => self.remote_bot_profile(key) && self.needs_paired_bot_panel(key),
            Some(crate::remote_tab::Kind::BotChat) => self.remote_bot_profile(key) && row.bot.as_ref().is_some_and(|bot| bot.display != "full"),
            _ => row.bot.is_none(),
        }
    }

    /// Register the qualified page on its own helper before opening it. Looking at the
    /// catalog or constructing a panel never opens a page and never asks for a workspace.
    /// The page that draws the tab: one for every Subagenti tab of a chat, so a second of them
    /// finds it open (and ready) and opens nothing.
    pub(crate) fn ensure_remote_tab(&mut self, tab: &crate::remote_tab::RemoteTab, size: (f32, f32)) {
        if let Some(page) = tab.surface_name() { self.ensure_remote_page(&page, size); }
    }

    pub(crate) fn ensure_remote_page(&mut self, page: &str, size: (f32, f32)) {
        let Some((key, query)) = crate::remote_tab::page_query(page) else { return };
        let Some(pin) = key.computer().pin() else { return };
        if !self.permits_remote_page(&key, page) { return; }
        let Some(live) = self.computers.live.get_mut(pin) else { return };
        if !live.helper.is_up() { return; }
        if live.tabs.get(page).is_some_and(Option::is_some) { return; }
        if !live.tabs.contains_key(page) {
            self.helper.hold_page(page, live.helper.clone());
            live.tabs.insert(page.into(), None);
        }
        self.surfaces.open(&self.helper, page, query, size);
    }

    pub(crate) fn remote_refusal(&self, key: &crate::front::ChatKey, page: &str) -> Option<&str> {
        let live = self.computers.live.get(key.computer().pin()?)?;
        live.tabs.get(page)?.as_deref()
    }

    pub(crate) fn retry_remote_tab(&mut self, key: &crate::front::ChatKey,page:&str) {
        if let Some(live) = key.computer().pin().and_then(|pin| self.computers.live.get_mut(pin))
            && let Some(slot) = live.tabs.get_mut(page) {
            *slot = None;
        }
    }

    pub(crate) fn keep_remote_tabs(&mut self) {
        let mut gone = Vec::new();
        let mut reach = Vec::new();
        for (pin, live) in &self.computers.live {
            if live.tabs.is_empty() { continue; }
            let offline = !self.computer_reachable_now(pin);
            if live.tabs_offline != offline { reach.push((pin.clone(), offline)); }
            for page in live.tabs.keys() {
                let (key, kept) = if let Some((tab, _)) = crate::remote_tab::parse(page) {
                    // Kept while any tab it draws is in the strip: the Subagenti page until the last of its tabs closes.
                    let kept = tab.kind.bot_page() || self.window_panel(&tab.owner).draws(&tab.owner, page);
                    (tab.owner, kept)
                } else if let Some(key) = crate::remote_tab::activity_owner(page) {
                    let kept = self.current.is(&key) && self.panel.summary.keeps_page();
                    (key, kept)
                } else { continue };
                let shown = self.current.is(&key) || self.pano_cross_from().is_some_and(|f| f.is(&key))
                    || self.crossing_chats().iter().any(|f| f.is(&key));
                let parked = crate::remote_tab::is_bot_transcript(page) && self.parked_bot(&key);
                if !(shown || parked) || !self.permits_remote_page(&key, page) || !kept {
                    gone.push((pin.clone(),page.clone()));
                }
            }
        }
        for (pin, offline) in reach {
            if let Some(live) = self.computers.live.get_mut(&pin) {
                live.tabs_offline = offline;
                if !offline {
                    for state in live.tabs.values_mut().filter(|s| matches!(s.as_deref(),Some("media-view:unreachable" | "remote-tab:unreachable"))) { *state = None; }
                }
            }
        }
        for (pin,page) in gone {
            if self.pointer_surface.as_ref().is_some_and(|(held,_)| held == &page) { self.leave_remote_target(); }
            self.surfaces.close(&self.helper,&page);
            // Keep the qualified route while settle is pending or the editor refused to leave.
            if self.surfaces.pending_close(&page).is_none() && !self.surfaces.has(&page) {
                self.helper.release_page(&page);
                self.computers.live.get_mut(&pin).unwrap().tabs.remove(&page);
            }
        }
    }

    /// A chat of that Computer comes in front with the switch on: its helper starts, unless it
    /// runs, or ended for a reason a new start does not cure (its key, its wire, too often).
    pub(crate) fn computer_wanted(&mut self, pin: &Pin, cx: &mut Context<Self>) {
        // A Collaudo in the background starts no other Computer's helper (collaudo.rs): no chat of
        // a Computer comes in front there, and one that did would keep its helper in the background
        // after the take-over (only this window's own helper is told `Foreground`).
        if crate::collaudo::background() {
            return;
        }
        if self.broker.is_none() || self.computers.starter.is_none() || self.computers.live.contains_key(pin) || self.computers.clients.running(pin) {
            return;
        }
        // Being forgotten here: nothing of it starts until «Dimentica» ends.
        if !self.computers.may_start(pin, Instant::now()) {
            return;
        }
        if self.computers.clients.stopped_for_good(pin) {
            return;
        }
        // Only for a page that is coming: its Computer reachable now, said on the broker's
        // connection up now (`computer_reachable_now`); a helper suspended when the broker went
        // waits for that, never for what the broker said before.
        if !self.computer_page_coming(pin) {
            return;
        }
        let next = self.computers.clients.start(pin);
        self.computer_next(next, cx);
    }

    /// What the registry says next, done.
    fn computer_next(&mut self, next: Next, cx: &mut Context<Self>) {
        match next {
            Next::Start { pin, .. } => self.computer_start(&pin, cx),
            Next::GiveHelper { .. } => {}
            Next::Stay { pin, why } => {
                eprintln!("computer helper: «{}» ends ({why:?}); its chats keep their native line", shown(self, &pin));
                self.computer_close(&pin);
            }
        }
    }

    /// That Computer's client and helper started: its window folder held, its secret given.
    fn computer_start(&mut self, pin: &Pin, cx: &mut Context<Self>) {
        let window = match window_of(pin) {
            Ok(window) => window,
            Err(why) => {
                eprintln!("computer helper: «{}» does not start: its window's door is closed ({why})", shown(self, pin));
                self.computers.clients.close(pin);
                return;
            }
        };
        let (Some(starter), Some(client)) = (self.computers.starter.as_ref(), self.computers.clients.next_start(pin)) else { return };
        let port = client.port;
        let door = client.door.clone();
        let (helper, mut events) = Helper::start_for(&starter.pieces, &starter.switches, &starter.environment, Some(window), Some(client));
        let helper = Arc::new(helper);
        let page = page_of(pin);
        self.helper.hold_page(&page, helper.clone());
        self.computers.starts += 1;
        let start = self.computers.starts;
        self.computers.live.insert(pin.clone(), Live { helper, page, tabs: HashMap::new(), browsers: Default::default(), tabs_offline: false, door, start, token_due: false });
        eprintln!("computer helper: «{}» starts (its client --helper, port {})", shown(self, pin), port.map_or("new".to_string(), |p| p.to_string()));
        let pin = pin.clone();
        // Taken through the window: its pages' messages are the window's (`receive`).
        cx.spawn(async move |_, cx| {
            use futures::StreamExt;
            while let Some(event) = events.next().await {
                let Ok(Some(window)) = cx.update(|cx| crate::app::shell_window(cx)) else { return };
                if window.update(cx, |shell, window, cx| shell.computer_event(&pin, start, event, window, cx)).is_err() {
                    return;
                }
            }
        })
        .detach();
    }

    /// Each start describes its own composer and the live Media pages registered on its pin.
    /// A Media page has only its drawing events and its focused window shortcuts.
    pub(crate) fn computer_event(&mut self, pin: &Pin, start: u64, event: Event, window: &mut Window, cx: &mut Context<Self>) {
        let panel_request = matches!(&event, Event::Message(FromHelper::Request {request:Request::RemotePanel {..},..},_));
        let Some(live) = self.computers.live.get(pin).filter(|live| live.start == start) else {
            if panel_request { self.stale_panel_request(cx); }
            return;
        };
        // The page may have been reopened after the wire decoded this message. At the window
        // use the same generation check as for the local helper before applying its answer.
        let Some(event) = event.current(&live.helper) else { if panel_request { self.stale_panel_request(cx); } return; };
        // A close ACK names the full wire generation, unlike page events decoded by unwire.
        // Accept only this live helper's own registered page and its pending generation.
        if let Event::Message(FromHelper::Closed { surface }, _) = &event {
            if let Some((id, _)) = surface.rsplit_once('#')
                && (live.tabs.contains_key(id) || id == live.page) {
                let settled = self.surfaces.closed(surface);
                live.helper.forget_closed(surface);
                if settled {
                    self.rearm_close_guard(cx);
                    if self.in_sight() { cx.notify(); }
                }
            }
            return;
        }
        match event {
            Event::Message(FromHelper::DelegationRows { owner, watch, revision, rows }, _) => {
                if let Some(key) = qualify(pin, &owner) { self.delegation_rows(key, watch, revision, &rows, cx); }
                return;
            }
            Event::Message(FromHelper::BrowserTabs { owner, watch, revision, access, rows }, _) => {
                if let Some(key) = qualify(pin, &owner) { self.browser_tabs(key, watch, revision, access, rows, cx); }
                return;
            }
            Event::Message(FromHelper::BrowserState { owner, watch, revision, id, state }, _) => {
                if let Some(key) = qualify(pin, &owner) { self.browser_state(key, watch, revision, id, state, window, cx); }
                return;
            }
            Event::Message(FromHelper::BrowserRefused { owner, watch, id, op, reason }, _) => {
                self.browser_refused(pin,&owner,watch,&id,op,&reason,cx);
                return;
            }
            _ => {}
        }
        if let Event::Message(message, wired) = &event && let Some(page) = page_named(message).filter(|id| id.starts_with("bot-create@")) {
            if !self.bot_form_event(pin, page, wired, message) { return; }
            if matches!(message, FromHelper::Caret { .. } | FromHelper::Field { .. } | FromHelper::Dropped { .. }
                | FromHelper::Request { request: crate::protocol::Request::Shortcut { .. }, .. })
                && !self.surface_focus.is_focused(window) { return; }
            if matches!(message, FromHelper::Gone { .. }) { self.bot_form_lost(pin); cx.notify(); }
            else if let Event::Message(message, _) = event { self.receive(message, window, cx); }
            return;
        }
        if let Event::Message(message, wired) = &event
            && let Some(page) = page_named(message).filter(|s| crate::remote_tab::routed(s))
        {
            if !live.tabs.contains_key(page) { return; }
            let bot = crate::remote_tab::parse(page).and_then(|(tab, _)| tab.kind.bot_page().then_some(tab));
            let current_bot = bot.as_ref().is_some_and(|tab| self.current.is(&tab.owner) && self.permits_remote_page(&tab.owner, page));
            let has_keyboard = self.surfaces.focused.as_deref() == Some(page) && self.surface_focus.is_focused(window)
                && self.typing_front() == self.current
                && (current_bot || self.keyboard.remote_pressed().is_some_and(|(id,life)| id == page && self.remote_shown().is_some_and(|target| target.is_page(id,life)))
                    || (self.panel.summary.is_open() && self.summary_page() == page));
            if !remote_page_event(pin, page, wired, message, has_keyboard) || (bot.is_some() && !current_bot && matches!(message, FromHelper::Request { .. })) {
                match message {
                    FromHelper::Request { request, .. } => eprintln!("computer helper: a request of {page} is not served: {}", request_kind(request)),
                    FromHelper::Field { .. } | FromHelper::Caret { .. } | FromHelper::Dropped { .. } if bot.is_some() =>
                        eprintln!("computer helper: keyboard report from a Bot page without the keyboard: dropped"),
                    _ => {}
                }
                return;
            }
            if matches!(message, FromHelper::Request { request: Request::BotPanel { saved:false, .. }, .. }) && !self.bot_open() {
                eprintln!("computer helper: a panel change from a closed Bot panel was dropped");
                return;
            }
            if let FromHelper::Request { request: Request::ChatPresented { outcome, .. }, .. } = message {
                if self.bot_transcript_shown(page) {
                    if self.surfaces.say(page, |said| said.presented_outcome = Some(*outcome)) {
                        self.hold_walk_page(false, cx);
                        cx.notify();
                    }
                } else {
                    eprintln!("computer helper: chat.presented from a hidden Bot transcript was dropped");
                }
                return;
            }
            if let FromHelper::Request { request: Request::Select { conversation_id, .. }, .. } = message {
                if !self.modal() && !self.pano_showing() && self.surfaces.placed(page).is_some_and(|p| p.opacity > 0.)
                    && bot.as_ref().is_some_and(|tab| tab.kind != crate::remote_tab::Kind::Bot || self.bot_open()) {
                    self.select_paired_chat(pin, conversation_id, cx);
                } else {
                    eprintln!("computer helper: a selection from a hidden or covered Bot page was dropped");
                }
                return;
            }
            if let FromHelper::Gone { reason, .. } = message {
                if let Some(slot) = self.computers.live.get_mut(pin).and_then(|l| l.tabs.get_mut(page)) {
                    *slot = (reason.starts_with("media-view:") || reason.starts_with("remote-tab:")).then(|| reason.clone());
                }
            }
            if let Event::Message(message, _) = event { self.receive(message, window, cx); }
            return;
        }
        if let Event::Message(message, _) = &event
            && !matches!(message, FromHelper::Ready { .. } | FromHelper::Openers { .. } | FromHelper::Agent { .. } | FromHelper::QuitRequest)
            && page_named(message) != Some(page_of(pin).as_str())
        {
            eprintln!("computer helper: «{}»'s helper said something not of its page ({}): dropped", shown(self, pin), page_named(message).unwrap_or("no page"));
            return;
        }
        match event {
            Event::CoreReady { .. } => {} // A paired client keeps its admission handshake.
            Event::Message(FromHelper::Ready { .. }, _) => {
                eprintln!("computer helper: «{}» is ready", shown(self, pin));
                // It hears where the window is, whether it is seen and its theme, as a helper
                // started again does, and the window's accessibility token at the next frame.
                self.told = None;
                self.sight_told = None;
                self.told_theme = false;
                if let Some(live) = self.computers.live.get_mut(pin) {
                    live.token_due = true;
                }
                cx.notify();
            }
            // This Mac's alone: the applications «Apri con» offers, the agent's pages, the quit.
            Event::Message(FromHelper::Openers { .. } | FromHelper::Agent { .. } | FromHelper::QuitRequest, _) => {}
            // What its composer page may ask of this window: its footers by generation (column.rs
            // `column_footer`, by the page's surface), the rects of what scrolls or stands over the
            // timeline, a click on nothing, a shortcut. What needs a layer or a document of this
            // Mac's helper or core is dropped and said (P1a: the table of the page's gestures).
            Event::Message(FromHelper::Request { from, request }, generation) => match request {
                Request::OpenChatReference { .. } | Request::RemotePanel { .. } | Request::FieldChosen { .. } | Request::Footer { .. } | Request::Scrollers { .. } | Request::Obstacles { .. } | Request::Occluded { .. } | Request::EmptyClick | Request::Shortcut { .. } | Request::Composer { .. } => {
                    self.receive(FromHelper::Request { from, request }, window, cx)
                }
                // «Porta davanti» on its page (an Orchestra row, a question's «Apri»): that
                // Computer's chat, by the channel it came on (`qualify`), never one of this Mac's;
                // one its catalog does not list is left, and said.
                Request::Select { conversation_id, .. } => self.select_paired_chat(pin, &conversation_id, cx),
                // A chat its new chat's page (the launcher) started, once `run.start` answered, as
                // this Mac's `created`: brought in front by the rule of this moment
                // (`launcher::lands`): the window's destination (a switch under way, else the
                // front) still that launcher, and that Computer's catalog listing the chat already
                // (`may_come`); else nothing moves, and its page says where the chat is. No memory
                // of a chat to open later (the conductor's (B)). The chat's id is said only in a
                // check (the scenes measure it), never in the app's log.
                Request::Created { conversation_id, visit, .. } => match qualify(pin, &conversation_id) {
                    Some(key) if self.launch_created(&crate::front::Computer::Paired(pin.clone()), visit) => {
                        let destination = crate::launcher::destination(&self.current, self.pending_chat());
                        let listed = self.may_come_in(&crate::front::Front::Chat(key.clone()));
                        let lands = crate::launcher::lands(&destination, pin, listed);
                        if crate::shield::enabled() {
                            let why = if lands { "listed at the Created, brought in front" } else if destination.draft_on() != Some(pin) { "the launcher no longer the destination at the Created, nothing moves" } else { "not listed yet at the Created, it stays on the launcher" };
                            eprintln!("computer helper: «{}»'s new chat {} at {:.0}: {why}", shown(self, pin), key.id(), crate::paired::epoch_ms());
                        }
                        if lands {
                            self.go_to(crate::front::Front::Chat(key), 1., 0., cx);
                        }
                    }
                    Some(_) => {},
                    None => eprintln!("computer helper: «{}»'s page said a new chat that names none", shown(self, pin)),
                },
                // «Lavora in» on its page: served only while that page shows its launcher
                // (`Shell::chat_new`, `launcher::may_ask`).
                Request::ChatNew {computer,draft,visit} => self.chat_new(Some(pin),computer,draft.as_deref(),visit,cx),
                Request::LauncherFolder {draft,visit,folder} if self.launch_visit(Some(pin),Some(&draft),Some(visit)) => {
                    self.choose_launch(crate::front::Computer::Paired(pin.clone()),crate::launcher::Intent::Folder(folder),cx);
                }
                other => {
                    let _ = generation;
                    eprintln!("computer helper: a request of {from} (another Computer's page) is not served: {}", request_kind(&other));
                }
            },
            // Its pages' own messages (ready, layers, what they drew, their caret and field): the
            // window's as any page's, by the surface's id.
            Event::Message(message, _) => self.receive(message, window, cx),
            // Its Electron went: its pages with it, and only its; its watch starts it again.
            Event::Lost => {
                if self.current.paired() == Some(pin) { self.leave_remote_target(); }
                if let Some(live) = self.computers.live.get_mut(pin) {
                    live.browsers.change(None);
                    self.surfaces.gone(&live.page);
                    for (page, _) in live.tabs.drain() {
                        self.helper.release_page(&page);
                        self.surfaces.gone(&page);
                    }
                }
                cx.notify();
            }
            Event::AdmissionFailed => {
                eprintln!("computer helper: «{}» was refused admission", shown(self, pin));
                let next = self.computers.clients.ended(pin, None, Instant::now());
                if let Some(next) = next {
                    self.computer_next(next, cx);
                }
            }
            // Its client ended: code 3, its core is another one (started again, at most three a
            // minute); 4 and 5, its key or its wire (not started again); 2, not reached.
            Event::CoreStopped(code) => {
                let origin = self.computers.live.get(pin).and_then(|l| l.helper.core_origin());
                if let Some(origin) = origin {
                    self.computers.clients.ready(pin, &origin);
                }
                eprintln!("computer helper: «{}»'s client ended ({code:?})", shown(self, pin));
                self.computer_close(pin);
                if let Some(next) = self.computers.clients.ended(pin, code, Instant::now()) {
                    if matches!(next, Next::Start { .. }) {
                        eprintln!("computer helper: «{}»'s core is another one: its client and helper start again; the app goes on", shown(self, pin));
                    }
                    self.computer_next(next, cx);
                }
                cx.notify();
            }
        }
    }

    /// The window's accessibility token, told to each Computer's helper that said `ready` since.
    pub(crate) fn computers_frame(&mut self, view: cocoa::base::id) {
        let mut due: Vec<Arc<Helper>> = Vec::new();
        for live in self.computers.live.values_mut() {
            if std::mem::take(&mut live.token_due) {
                due.push(live.helper.clone());
            }
        }
        if due.is_empty() {
            return;
        }
        if let Some(token) = crate::accessibility::window_token(view) {
            for helper in due {
                helper.send(&ToHelper::Accessibility { pid: std::process::id() as i32, window: token.clone() });
            }
        }
    }

    /// The broker says that Computer is reachable: a client not reached at its start starts.
    pub(crate) fn computer_reachable(&mut self, pin: &Pin, cx: &mut Context<Self>) {
        if self.computers.live.contains_key(pin) || !self.computers.may_start(pin, Instant::now()) {
            return;
        }
        if let Some(next) = self.computers.clients.reachable(pin) {
            self.computer_next(next, cx);
        }
    }

    /// That Computer's helper and client go (it ended, or its pairing is gone): its page no other
    /// helper's, the helper let go apart from the window's thread (its end waits for its processes).
    pub(crate) fn computer_close(&mut self, pin: &Pin) {
        let Some(live) = self.computers.live.remove(pin) else { return };
        self.bot_form_lost(pin);
        // A queued Electron loses its turn now. Waiting for the process to exit stays on the worker.
        self.retire_native_writer(pin);
        live.helper.cancel_launches();
        if self.current.paired() == Some(pin) { self.leave_remote_target(); }
        for page in live.tabs.keys() {
            self.surfaces.gone(page);
            self.helper.release_page(page);
        }
        self.helper.release_page(&live.page);
        self.surfaces.gone(&live.page);
        // Its composer page's state goes with it: a new helper's page is told anew.
        self.column.computers.remove(pin);
        std::thread::spawn(move || {
            live.helper.retire_computer();
            drop(live);
        });
    }

    /// «Dimentica» of that Computer is about to begin (Settings › Computer, `computer.release`): its
    /// helper and client close, and the window held for it lets go of its use lock, so that
    /// «Dimentica» is not refused while this window lives (the door's reading of the merge).
    pub(crate) fn computer_release(&mut self, pin: &Pin) {
        eprintln!("computer helper: «{}» is being forgotten: its helper and client close, its window lets go", shown(self, pin));
        // Nothing of it starts again until «Dimentica» ends (`Computers::may_start`).
        self.computers.forgetting(pin, Instant::now());
        self.computer_forget(pin);
    }

    /// The broker went (P5, R6): every Computer's helper and client here close, nothing of them asked
    /// any more; each starts again when the broker, back, says its Computer is reachable.
    pub(crate) fn computers_suspend(&mut self) {
        let pins: Vec<Pin> = self.computers.live.keys().cloned().collect();
        for pin in pins {
            self.computers.clients.suspend(&pin);
            self.computer_close(&pin);
        }
    }

    /// The pairing is gone: its helper closes, its secret and port go with it, and the window held
    /// for it lets go of its use lock (`release_window`).
    pub(crate) fn computer_forget(&mut self, pin: &Pin) {
        self.computers.clients.close(pin);
        self.computer_close(pin);
        self.computers.clients.forget(pin);
        release_window(pin);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement { gpui::div() }
    }

    #[test]
    fn a_remote_tab_waits_for_its_ack_and_a_stuck_composer_reopens_immediately() {
        use crate::helper::Wired;
        use gpui::AppContext;
        use std::io::Read;
        let mut cx = gpui::TestAppContext::single();
        let window = cx.add_window(|_, _| Blank);
        let (local, mut local_wire) = Helper::piped();
        let (remote, mut remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let shell = cx.new(|cx| Shell::new(local, cx));
        let computer = pin('K');
        let composer = page_of(&computer);
        let tab = format!("tab@{computer}/a/media");
        let remote_tab = crate::remote_tab::page_query(&tab).unwrap().1;
        window.update(&mut cx, |_, window, cx| shell.update(cx, |s, cx| {
            s.computers.live.insert(computer.clone(), Live { helper: remote.clone(), page: composer.clone(),
                tabs: [(tab.clone(), None)].into(), browsers: Default::default(), tabs_offline:false,
                door: Default::default(), start:4, token_due:false });
            for (id, query) in [(&tab, remote_tab), (&composer, crate::protocol::SurfaceQuery::Composer)] {
                s.helper.hold_page(id, remote.clone());
                let open = |s: &mut Shell| s.surfaces.open(&s.helper, id, query.clone(), (500., 400.));
                open(s);
                let first = remote.generation(id).unwrap();
                let wire = format!("{id}#{first}");
                s.surfaces.close(&s.helper, id);
                let ack = || FromHelper::Closed { surface: wire.clone() };
                open(s);
                if id == &composer {
                    let next = remote.generation(id).unwrap();
                    assert!(next > first && s.surfaces.pending_close(id).is_none());
                    s.computer_event(&computer, 4, Event::Message(ack(), Wired::default()), window, cx);
                    assert_eq!(remote.generation(id), Some(next));
                    assert!(s.surfaces.has(id));
                    s.surfaces.close(&s.helper, id);
                    s.computer_event(&computer, 4, Event::Message(FromHelper::Closed {
                        surface: format!("{id}#{next}")
                    }, Wired::default()), window, cx);
                    assert_eq!(remote.generation(id), None);
                    continue;
                }
                assert_eq!(s.surfaces.pending_close(id), Some(first));
                // A word on the local wire or from a previous client process cannot retire it.
                s.receive(ack(), window, cx);
                s.computer_event(&computer, 3, Event::Message(ack(), Wired::default()), window, cx);
                assert_eq!(s.surfaces.pending_close(id), Some(first));
                assert_eq!(remote.generation(id), Some(first));
                s.computer_event(&computer, 4, Event::Message(ack(), Wired::default()), window, cx);
                assert!(!s.surfaces.has(id));
                assert_eq!(remote.generation(id), None);
                open(s);
                let next = remote.generation(id).unwrap();
                assert!(next > first);
                s.computer_event(&computer, 4, Event::Message(ack(), Wired::default()), window, cx);
                assert!(s.surfaces.has(id));
                assert_eq!(remote.generation(id), Some(next));
                // A refused close on the owning helper keeps precisely that generation, too.
                s.surfaces.close(&s.helper, id);
                s.computer_event(&computer, 4, Event::Message(FromHelper::Kept { id: id.clone() },
                    Wired(vec![(id.clone(), next)])), window, cx);
                assert!(s.surfaces.has(id) && s.surfaces.pending_close(id).is_none());
                open(s);
                assert_eq!(remote.generation(id), Some(next));
            }
        })).unwrap();
        let sent = |wire: &mut std::os::unix::net::UnixStream| {
            let mut data = String::new();
            wire.set_nonblocking(true).unwrap();
            if let Err(e) = wire.read_to_string(&mut data) { assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock); }
            data.lines().map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap()).collect::<Vec<_>>()
        };
        assert!(sent(&mut local_wire).is_empty());
        let messages = sent(&mut remote_wire);
        for id in [tab, composer] {
            for kind in ["surface.open","surface.close"] {
                assert_eq!(messages.iter().filter(|m| m["type"] == kind && m["id"].as_str()
                    .and_then(|s| s.rsplit_once('#')).is_some_and(|(name, _)| name == id)).count(), 2, "{id} {kind}");
            }
        }
        cx.quit();
    }

    /// Three Subagenti tabs of one paired chat, in the window itself: one page opened on its
    /// Computer's helper for them all, each tab its own target and its own lane in the page's
    /// context, its title its subagent's name, and the page kept until the last of them closes.
    #[test]
    fn the_subagents_tabs_of_a_chat_are_one_page_each_told_its_own_lane() {
        use crate::computers_view::Present;
        use crate::remote_tab::{Kind, RemotePanel, RemoteTab};
        use gpui::AppContext;
        use std::io::Read;
        let mut cx = gpui::TestAppContext::single();
        let (local, mut local_wire) = Helper::piped();
        let (remote, mut remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let shell = cx.new(|cx| Shell::new(local, cx));
        let computer = pin('K');
        let key = crate::front::ChatKey::new(crate::front::Computer::Paired(computer.clone()), "mother").unwrap();
        let front = crate::front::Front::Chat(key.clone());
        let page = format!("tab@{computer}/mother/agents");
        let media = format!("tab@{computer}/mother/media");
        let name = |kind: &Kind| kind.name(&key).unwrap();
        let (list, one, two, nested) = (Kind::Agents(None), Kind::agent("e1").unwrap(), Kind::agent("e2").unwrap(), Kind::agent("child@e9").unwrap());
        let layout = |tabs: &[&Kind], active: &Kind| RemotePanel { open: true, tabs: tabs.iter().map(|k| (*k).clone()).collect(), active: Some(active.clone()), follow_browser: false, ..RemotePanel::default() };
        shell.update(&mut cx, |s, cx| {
            let row = |id: &str, more: &str| format!(r#"{{"id":"{id}","title":"{id}","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false{more}}}"#);
            let rows = [row("mother", ""), row("child", r#","orchestra":{"parent":"mother","root":"mother","depth":1}"#), row("stranger", "")].join(",");
            for line in [
                format!(r#"{{"type":"computers","list":[{{"computer":"{computer}","name":"Mac-mini","incarnation":"1:2:3","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"ok"}},"version":{{"state":"same","here":"1"}}}}}}]}}"#),
                format!(r#"{{"type":"catalog","computer":"{computer}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":1}},"live":true,"total":3,"rows":[{rows}]}}"#),
            ] {
                s.staged_computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
            }
            s.computers.live.insert(computer.clone(), Live { helper: remote.clone(), page: page_of(&computer), tabs: Default::default(),
                browsers: Default::default(), tabs_offline: false, door: Default::default(), start: 4, token_due: false });
            // Its timeline in this window lists two subagents and a chat it started.
            let timeline = cx.new(crate::timeline::native::NativeTimeline::new);
            timeline.update(cx, |t, _| t.test_list("mother", &[
                serde_json::json!({"id":"e1","kind":"agent","name":"Ricerca fonti","status":"running"}),
                serde_json::json!({"id":"e2","kind":"agent","name":"","status":"completed"}),
                serde_json::json!({"id":"started","kind":"agent","name":"Figlia","status":"running","chat":{"id":"child","title":"Figlia"}}),
                serde_json::json!({"id":"shell","kind":"background-command","name":"pnpm test","status":"running"}),
                serde_json::json!({"id":"workflow","kind":"agent","name":"Flusso","status":"running","taskType":"local_workflow","items":2}),
                serde_json::json!({"id":"empty-workflow","kind":"agent","name":"Flusso","status":"running","taskType":"local_workflow","items":0}),
            ]));
            let identity = s.paired_entry(&computer).and_then(|e| e.identity()).unwrap();
            s.paired.readers.insert(computer.clone(), crate::paired::Reader { identity, lease: crate::paired::ReaderLease::Ended, entity: Some(timeline) });
            s.current = front.clone();
            assert_eq!(s.remote_owner(&front), Some(&key));

            // With no tab the target is the chat's panel itself: the header's controls have one,
            // no page is named, opened or shown, and no Media is made up.
            assert!(s.window_panel(&key).tabs.is_empty());
            let bare = s.remote_target(&front).unwrap();
            assert_eq!((bare.tab.as_str(), bare.page.as_str()), (format!("panel@{computer}/mother").as_str(), format!("panel@{computer}/mother").as_str()));
            assert_eq!(bare.control_id("panel-add"), format!("panel-add:panel@{computer}/mother#0:{}", s.computers.panel_exposure));
            assert!(s.remote_shown().is_none() && s.front_tab().is_none());
            for page in [&page, &media] { assert!(s.remote_panel_context(page).is_null()); }
            assert!({ let panel = s.panel_of(&front); crate::panel::controls::controls(&panel, s.panel_caps(&front, &panel)).iter().any(|c| c.id == "panel-add" && c.glyph == "tabsBox") });

            // What a press asks to open: the list, a lane this chat lists, a lane of a chat it started.
            assert_eq!(s.remote_agents_tab(None, None, cx), Some(list.clone()));
            assert_eq!(s.remote_agents_tab(Some("mother"), Some("e1".into()), cx), Some(one.clone()));
            assert_eq!(s.remote_agents_tab(None, Some("child@e9".into()), cx), Some(nested.clone()));
            assert_eq!(s.remote_agents_tab(Some("child"), Some("e9".into()), cx), Some(nested.clone()), "a row of the child's band is the child's lane");
            // A background command is listed there and read on its Computer: its press is the
            // list's, and no tab is named after it. A workflow that ran agents may have a lane.
            assert_eq!(s.remote_agents_tab(None, Some("shell".into()), cx), Some(list.clone()));
            // A workflow keeps its lane only once agents ran inside it, as the page reads it
            // (`the_window_and_the_page_agree_on_what_opens_as_a_process`).
            assert_eq!(s.remote_agents_tab(None, Some("workflow".into()), cx), Kind::agent("workflow"));
            assert_eq!(s.remote_agents_tab(None, Some("empty-workflow".into()), cx), Some(list.clone()));
            for (source, lane) in [
                (None, "unlisted"), (None, "started"), (None, ""), (None, "e1/x"), (None, "e1#2"), (None, "e 1"),
                (None, "stranger@e9"), (None, "mother@e1"), (None, "child@"), (None, "child@e9@x"), (Some("stranger"), "e9"),
            ] {
                assert_eq!(s.remote_agents_tab(source, Some(lane.into()), cx), None, "{source:?} {lane:?}");
            }
            assert_eq!(s.remote_agents_tab(None, Some("x".repeat(513)), cx), None);

            // Three tabs beside the list: each asks for its page, and it is the same page.
            assert!(s.sidebar.computers.apply(&Present::Panel(key.clone(), layout(&[&list, &one, &two, &nested], &one))));
            for kind in [&list, &one, &two, &nested, &one] {
                s.ensure_remote_tab(&RemoteTab { owner: key.clone(), kind: kind.clone() }, (500., 400.));
            }
            assert!(s.surfaces.has(&page));
            for kind in [&one, &two, &nested] { assert!(!s.surfaces.has(&name(kind)), "no page has a tab's name"); }
            assert_eq!(s.computers.live[&computer].tabs.keys().collect::<Vec<_>>(), [&page]);
            let life = remote.generation(&page).unwrap();

            // The tab in front and each tab of the strip: its own name, the one page and its life.
            let target = s.remote_target(&front).unwrap();
            assert_eq!((target.tab.as_str(), target.page.as_str()), (name(&one).as_str(), page.as_str()));
            let per_tab = [&list, &one, &two, &nested].map(|kind| s.tab_target(&front, &name(kind)).unwrap());
            for (drawn, kind) in per_tab.iter().zip([&list, &one, &two, &nested]) {
                assert_eq!((drawn.tab.as_str(), drawn.page.as_str()), (name(kind).as_str(), page.as_str()));
                assert!(drawn.control_id("panel-tab").starts_with(&format!("panel-tab:{}#", name(kind))));
            }
            let controls: std::collections::HashSet<_> = per_tab.iter().map(|t| t.control_id("panel-tab")).collect();
            assert_eq!(controls.len(), 4);
            assert!(s.tab_target(&front, &media).is_none() && s.tab_target(&front, &name(&Kind::agent("e3").unwrap())).is_none());
            assert_eq!(s.front_tab(), Some(name(&one)));

            // The page is told the lane of the tab in front, whichever tab that is; a tab's own
            // name is no page, and the page of a tab not in front is told nothing.
            for (active, lane) in [(&one, Some("e1")), (&two, Some("e2")), (&nested, Some("child@e9")), (&list, None), (&one, Some("e1"))] {
                s.leave_remote_target();
                s.sidebar.computers.apply(&Present::Panel(key.clone(), layout(&[&list, &one, &two, &nested], active)));
                let context = s.remote_panel_context(&page);
                assert_eq!(context, serde_json::json!({"owner":"mother","exposure":s.computers.panel_exposure + 1,"executionId":lane}), "{active:?}");
                assert!(s.remote_panel_context(&name(active)).is_null() || active == &list);
                assert!(s.remote_panel_context(&media).is_null());
                assert_eq!(s.remote_target(&front).map(|t| (t.tab, t.page)), Some((name(active), page.clone())));
                // The same document throughout: nothing was opened or closed to change tab.
                assert_eq!(remote.generation(&page), Some(life));
            }
            // Folded, or Media in front: the Subagenti page is shown for no panel.
            let mut folded = layout(&[&list, &one], &one);
            folded.open = false;
            s.sidebar.computers.apply(&Present::Panel(key.clone(), folded));
            assert!(s.remote_panel_context(&page).is_null());
            s.sidebar.computers.apply(&Present::Panel(key.clone(), layout(&[&Kind::Media, &one], &Kind::Media)));
            assert!(s.remote_panel_context(&page).is_null());

            // A subagent's tab is titled with its name; the list, one with no name, one this
            // window does not list: «Subagenti».
            let title = |s: &Shell, kind: &Kind| s.remote_tab_title(&RemoteTab { owner: key.clone(), kind: kind.clone() });
            let unlisted = Kind::agent("unlisted").unwrap();
            s.sidebar.computers.apply(&Present::Panel(key.clone(), layout(&[&Kind::Media, &list, &one, &two, &nested, &unlisted], &one)));
            assert_eq!(title(s, &one), "Subagenti", "not read yet");
            s.note_agent_names(cx);
            assert_eq!(title(s, &one), "Ricerca fonti");
            for kind in [&list, &two, &nested, &unlisted] { assert_eq!(title(s, kind), "Subagenti", "{kind:?}"); }
            assert_eq!(title(s, &Kind::Media), "Media");
            assert_eq!(s.remote_agent_name(&key, "started", cx), None, "a chat it started is no subagent's lane");
            // The strip, the Panoramica and a screen reader read the same titles: the panel's own.
            assert_eq!(s.panel_of(&front).tabs.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(),
                ["Media", "Subagenti", "Ricerca fonti", "Subagenti", "Subagenti", "Subagenti"]);
            // Its name settles after the tab opened, and is kept while its chat is not read here.
            let timeline = s.paired.readers[&computer].entity.clone().unwrap();
            timeline.update(cx, |t, _| t.test_list("mother", &[serde_json::json!({"id":"e1","kind":"agent","name":"Ricerca delle fonti","status":"running"}), serde_json::json!({"id":"e2","kind":"agent","name":"Verifica","status":"completed"})]));
            s.note_agent_names(cx);
            assert_eq!((title(s, &one), title(s, &two)), ("Ricerca delle fonti".to_string(), "Verifica".to_string()));
            s.paired.readers.remove(&computer);
            s.note_agent_names(cx);
            assert_eq!((title(s, &one), title(s, &two)), ("Ricerca delle fonti".to_string(), "Verifica".to_string()));

            // The page stays while any of its tabs is in the strip, and closes with the last.
            for (tabs, kept) in [(vec![&list, &two], true), (vec![&two], true), (vec![&Kind::Media, &nested], true), (vec![&Kind::Media], false)] {
                s.sidebar.computers.apply(&Present::Panel(key.clone(), layout(&tabs, tabs[0])));
                s.keep_remote_tabs();
                assert_eq!(s.surfaces.has(&page) && s.surfaces.pending_close(&page).is_none(), kept, "{tabs:?}");
            }
        });
        let sent = |wire: &mut std::os::unix::net::UnixStream| {
            let mut data = String::new();
            wire.set_nonblocking(true).unwrap();
            if let Err(e) = wire.read_to_string(&mut data) { assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock); }
            data.lines().map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap()).collect::<Vec<_>>()
        };
        assert!(sent(&mut local_wire).is_empty(), "nothing of that Computer's is asked of this Mac's helper");
        let messages = sent(&mut remote_wire);
        let opens: Vec<_> = messages.iter().filter(|m| m["type"] == "surface.open").collect();
        assert_eq!(opens.len(), 1, "{messages:?}");
        assert_eq!((opens[0]["id"].as_str(), &opens[0]["query"]), (Some(format!("{page}#1").as_str()), &serde_json::json!({"surface":"tab","tab":"agents","conversation":"mother"})));
        assert_eq!(messages.iter().filter(|m| m["type"] == "surface.close").count(), 1);
        assert!(messages.iter().all(|m| !m["id"].as_str().is_some_and(|id| id.contains("/agents/"))), "a tab's name never reaches the wire");
        cx.quit();
    }

    /// A window with one paired Computer K, its helper up, whose catalog (its `n`th) lists `rows`.
    fn stage(s: &mut Shell, computer: &Pin, n: u64, rows: &[String]) {
        let list = format!(r#"{{"type":"computers","list":[{{"computer":"{computer}","name":"Mac-mini","incarnation":"1:2:3","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"ok"}},"version":{{"state":"same","here":"1"}}}}}}]}}"#);
        let catalog = format!(r#"{{"type":"catalog","computer":"{computer}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":{n}}},"live":true,"total":{},"rows":[{}]}}"#, rows.len(), rows.join(","));
        for line in [list, catalog].into_iter().skip(usize::from(n > 1)) {
            s.staged_computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
        }
    }
    /// A catalog row: a chat, started by `parent` if any.
    fn chat_row(id: &str, parent: Option<&str>) -> String {
        let link = parent.map(|p| format!(r#","orchestra":{{"parent":"{p}","root":"mother","depth":1}}"#)).unwrap_or_default();
        format!(r#"{{"id":"{id}","title":"{id}","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false{link}}}"#)
    }
    pub(crate) fn live(computer: &Pin, remote: &Arc<Helper>) -> Live {
        Live { helper: remote.clone(), page: page_of(computer), tabs: Default::default(), browsers: Default::default(),
            tabs_offline: false, door: Default::default(), start: 4, token_due: false }
    }

    fn messages(socket: &mut std::os::unix::net::UnixStream) -> Vec<serde_json::Value> {
        use std::io::Read;
        socket.set_nonblocking(true).unwrap();
        let mut data = String::new();
        if let Err(err) = socket.read_to_string(&mut data) { assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock); }
        data.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn paired_bot_pages_follow_the_catalog_the_window_panel_and_the_crossing_chat() {
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::computers_view::Present;
        use crate::front::Front;
        use crate::remote_tab::{Kind, RemotePanel};
        use gpui::AppContext;
        use serde_json::json;
        let mini = pin('K');
        let key = qualify(&mini, "same").unwrap();
        let front = Front::Chat(key.clone());
        let (local, mut local_wire) = Helper::piped();
        let (other, mut remote_wire) = Helper::piped();
        let other = Arc::new(other);
        let mut app = gpui::TestAppContext::single();
        let window = app.add_window(|_, _| Blank);
        let shell = app.new(|cx| Shell::new(local, cx));
        window.update(&mut app, |_, window, cx| shell.update(cx, |s, cx| {
            let (launch, _) = fake::launch(&std::env::temp_dir(), String::new(), None);
            let (mut broker, _mail) = Broker::new(launch);
            broker.hear(Said::Attached {attachment:1});
            let hear = |broker: &mut Broker, value: serde_json::Value| {
                broker.hear(Said::Frame {attachment:1, frame: FromBroker::parse(&value.to_string()).unwrap()});
            };
            hear(&mut broker, json!({"type":"computers","list":[{"computer":mini.as_str(),"name":"Mini","incarnation":"1:2:3",
                "status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}));
            let mut row: serde_json::Value = serde_json::from_str(&chat_row("same", None)).unwrap();
            let member: serde_json::Value = serde_json::from_str(&chat_row("member", None)).unwrap();
            row["bot"] = json!({"name":"Mini Bot","label":"","shape":"hex","color":"blue"});
            row["group"] = json!({"members":["member"],"createdBy":"me","budget":2});
            let catalog = |n, row: &serde_json::Value| json!({"type":"catalog","computer":mini.as_str(),"incarnation":"1:2:3",
                "generation":{"start":"00112233aabbccdd","n":n},"live":true,"total":2,"rows":[row,member],"bots":{"total":1}});
            hear(&mut broker, catalog(1, &row));
            s.broker = Some(broker);
            s.column.on = true;
            s.frame.width = 1440.;
            s.frame.height = 900.;
            s.current = front.clone();
            s.computers.live.insert(mini.clone(), live(&mini, &other));
            s.surfaces.test_ack_clean_closes();
            let panel = Kind::Bot.name(&key).unwrap();
            let chat = Kind::BotChat.name(&key).unwrap();
            s.sidebar.computers.apply(&Present::Panel(key.clone(), RemotePanel { open:true, full:true, tabs:vec![Kind::Media],
                active:Some(Kind::Media), follow_browser:false, ..Default::default() }));
            assert!(s.is_bot(&front) && !s.is_bot(&Front::here("same").unwrap()));
            assert_eq!(s.conversation_row(&front).unwrap().bot.as_ref().unwrap().name, "Mini Bot");
            assert!(s.conversation_row(&front).unwrap().group.is_some());
            assert_eq!(s.conversation_rows(&front).len(), 2);
            assert!(s.paired_header(&front, Default::default(), [0.,0.], 1., false, None).is_none());
            assert!(s.remote_target(&front).is_none() && s.panel_of(&front).tabs.is_empty() && !s.panel_of(&front).open);
            assert!(!s.native_transcript(&front) && s.column_native(&front));
            let composer = page_of(&mini);
            s.computers.starter = Some(Starter { pieces: Pieces { app: Default::default(), electron: Default::default(), packaged:false }, switches:vec![], environment:Default::default() });
            s.helper.hold_page(&composer, other.clone());
            s.paired_reconcile_readers(cx);
            assert!(s.paired.readers.is_empty());
            s.keep_column();
            assert!(s.surfaces.has(&composer));
            s.surfaces.test_open(&s.helper, &composer, crate::protocol::SurfaceQuery::Composer);
            assert_eq!(s.column_surface(&front), composer);
            assert_eq!(s.keyboard_surface(&front), composer);
            s.keep_bots((800.,800.));
            assert!(s.surfaces.has(&chat) && s.surfaces.has(&panel));
            assert!(!s.bot_open() && s.surfaces.placed(&panel).is_none());
            let panel_state = |open, saved| Event::Message(FromHelper::Request {from:panel.clone(),
                request:Request::BotPanel {open, width:410., saved}}, crate::helper::Wired(vec![(panel.clone(), other.generation(&panel).unwrap())]));
            s.computer_event(&mini, 4, panel_state(true, false), window, cx);
            assert!(!s.bot_open(), "a parked panel may only restore its saved state");
            s.computer_event(&mini, 4, panel_state(true, true), window, cx);
            s.keep_bots((800.,800.));
            assert!(s.surfaces.has(&panel) && s.bot_pill().open);
            assert_eq!(s.bot_aside(&front), 410.);
            s.frame.width = 1000.;
            assert_eq!(s.bot_aside(&front), 0.);
            let narrow = s.frame_for(&front).0.regions();
            let clip = s.waiting_bot_clip(&front, &narrow, 0.).unwrap();
            assert!(clip.w < narrow.chat.unwrap().w, "the cold panel covers the narrow column");
            assert!(s.remote_words(&front, &panel).contains("Apertura"));
            s.computers.live.get_mut(&mini).unwrap().tabs.insert(panel.clone(), Some("remote-tab:gone".into()));
            assert!(s.remote_words(&front, &panel).contains("non c’è più"));
            s.retry_remote_tab(&key, &panel);
            s.frame.width = 1440.;
            let tab = crate::remote_tab::parse(&panel).unwrap().0;
            let context = s.paired_bot_context(&tab, true);
            assert_eq!(context, json!({"botPanel":{"open":true,"width":410.0},"remotePanel":null,"visible":true,"theme":s.window_theme(),"appearance":s.window_appearance(),"style":s.window_style()}));
            let tab = crate::remote_tab::parse(&chat).unwrap().0;
            // A question appears above the composer, then is answered. Both change the
            // measured footer without changing the composer visit or the chat with the keys.
            s.surfaces.test_open(&s.helper, &chat, crate::remote_tab::page_query(&chat).unwrap().1);
            let _layers = s.surfaces.test_layer_tree();
            s.place_home(std::ptr::null_mut(), &front, 0., 1., window, cx);
            let cold = s.surfaces.placed(&chat).unwrap();
            assert_eq!(cold.shown().3, cold.size.1 - crate::column::PAIRED_LINE);
            assert_eq!(s.bot_transcript_inset(&front), crate::column::PAIRED_LINE);
            let composer_wire = other.generation(&composer).unwrap();
            for height in [86., 246., 86.] {
                let band = serde_json::from_value(json!({"conversation":"same","box":[0,0,800,850],"footer":height,"bleed":0,"top":0,"afloat":false,"open":false})).unwrap();
                let footer = FromHelper::Request { from:composer.clone(), request:Request::Footer { generation:1, chats:vec![band] } };
                s.computer_event(&mini, 4, Event::Message(footer, crate::helper::Wired(vec![(composer.clone(), composer_wire)])), window, cx);
                assert_eq!(s.paired_bot_context(&tab, true), json!({"inset":{"bottom":height},"visible":true,"theme":s.window_theme(),"appearance":s.window_appearance(),"style":s.window_style()}));
            }
            assert!(messages(&mut local_wire).iter().all(|m| !m["id"].as_str().is_some_and(|id| id.starts_with("tab@"))));
            let opened = messages(&mut remote_wire);
            for (page, kind) in [(&panel, "bot"), (&chat, "bot-chat")] {
                assert!(opened.iter().any(|m| m["type"] == "surface.open" && m["id"].as_str().is_some_and(|id| id.starts_with(&format!("{page}#")))
                    && m["query"] == json!({"surface":"tab","conversation":"same","tab":kind})), "{opened:?}");
                s.surfaces.test_open(&s.helper, page, crate::remote_tab::page_query(page).unwrap().1);
            }
            let (regions, _) = s.place_home(std::ptr::null_mut(), &front, 12., 0.8,window,cx);
            let column = s.surfaces.placed(&chat).unwrap();
            assert_eq!(column.size.1, cold.size.1, "the composer's arrival must not resize the transcript");
            assert_eq!(column.shown().3, column.size.1);
            let aside = s.surfaces.placed(&panel).unwrap();
            assert_eq!((column.at.0, column.at.1, column.opacity), (regions.chat.unwrap().x + 12., 0., 0.8));
            assert_eq!((aside.at.0, aside.at.1, aside.size.0, aside.opacity), (regions.workspace.x + regions.workspace.w - 410. + 12., 0., 410., 0.8));
            assert!(s.surfaces.placed(&composer).unwrap().z > column.z);
            assert_eq!(s.surface_at(column.at.0 + 10., column.at.1 + 100.).as_deref(), Some(chat.as_str()));
            assert_eq!(s.surface_at(column.at.0 + 10., column.at.1 + column.size.1 - 5.).as_deref(), Some(composer.as_str()));
            s.settle_keyboard();
            s.press_keyboard(Some(&chat));
            assert_eq!(s.surfaces.focused.as_deref(), Some(composer.as_str()));
            // W1 edited the form before opening settings. The shell's edit sequence
            // already advanced on another document when the panel first reports its field.
            use gpui::EntityInputHandler;
            window.focus(&s.surface_focus);
            s.replace_text_in_range(None, "prima", window, cx);
            s.press_keyboard(Some(&panel));
            assert_eq!(s.surfaces.focused.as_deref(), Some(panel.as_str()));
            let generation = other.generation(&panel).unwrap();
            let panel_field = |seq: u64, start: usize, end: usize, text: &str| Event::Message(
                serde_json::from_value(json!({"type":"surface.field","id":panel,"seq":seq,
                    "field":{"element":1,"text":text,"offset":0,"start":start,"end":end,"backward":false}})).unwrap(),
                crate::helper::Wired(vec![(panel.clone(), generation)]));
            let instructions = "Istruzioni dalla finestra";
            let end = instructions.len();
            s.computer_event(&mini, 4, panel_field(0, end, end, instructions), window, cx);
            assert_eq!(s.surfaces.text.selection(), Some((end..end, false)), "the panel's first field after typing elsewhere");
            crate::app::edit(s, window, "selectAll");
            s.computer_event(&mini, 4, panel_field(0, 0, end, instructions), window, cx);
            assert_eq!(s.surfaces.text.selection(), Some((0..end, false)));
            s.replace_text_in_range(None, "modifica", window, cx);
            let sent = messages(&mut remote_wire);
            let doc = format!("{panel}#{generation}");
            assert!(sent.iter().any(|m| m["type"] == "surface.edit" && m["action"] == "selectAll" && m["id"] == doc));
            let edit = sent.iter().find(|m| m["type"] == "surface.commit" && m["text"] == "modifica").unwrap();
            assert_eq!(edit["id"], doc);
            let seq = edit["seq"].as_u64().unwrap();
            assert!(seq > 1, "edits keep their window-wide sequence across documents");
            s.computer_event(&mini, 4, panel_field(0, 0, end, instructions), window, cx);
            assert_eq!(s.surfaces.text.selection(), Some((8..8, false)), "an older report cannot undo the edit");
            s.computer_event(&mini, 4, panel_field(seq, 0, 8, "modifica"), window, cx);
            assert_eq!(s.surfaces.text.selection(), Some((0..8, false)), "the panel acknowledged the edit");
            let request = |from: &str, request| Event::Message(FromHelper::Request {from:from.into(), request},
                crate::helper::Wired(vec![(from.into(), other.generation(from).unwrap())]));
            let presented = |id: &str| serde_json::from_value(json!({"action":"chat.presented","conversationId":id,"outcome":8})).unwrap();
            s.computer_event(&mini, 4, request(&panel, presented("same")), window, cx);
            s.computer_event(&mini, 4, request(&chat, presented("member")), window, cx);
            assert_eq!(s.surfaces.said(&chat).presented_outcome, None, "another chat cannot certify this transcript");
            let previous = other.generation(&chat).unwrap();
            let queued = request(&chat, presented("same"));
            s.surfaces.gone(&chat);
            s.surfaces.test_open(&s.helper, &chat, crate::remote_tab::page_query(&chat).unwrap().1);
            assert!(other.generation(&chat).unwrap() > previous);
            s.computer_event(&mini, 4, queued, window, cx);
            s.surfaces.test_place(&chat, false);
            assert_eq!(s.paired_bot_context(&tab, true)["visible"], false);
            s.computer_event(&mini, 4, request(&chat, presented("same")), window, cx);
            assert_eq!(s.surfaces.said(&chat).presented_outcome, None);
            assert_eq!(s.surfaces.said(&panel).presented_outcome, None);
            s.surfaces.test_place(&chat, true);
            assert_eq!(s.paired_bot_context(&tab, true)["visible"], true);
            s.computer_event(&mini, 4, request(&chat, presented("same")), window, cx);
            assert_eq!(s.surfaces.said(&chat).presented_outcome, Some(8));
            // Membri names an id on the panel's own Computer.
            for id in ["not-in-catalog", "member"] {
                s.computer_event(&mini, 4, request(&panel, Request::Select {conversation_id:id.into(), item:None}), window, cx);
                assert_eq!(s.pending_chat(), (id == "member").then(|| Front::Chat(qualify(&mini, id).unwrap())));
            }
            s.pending = None;
            s.computer_event(&mini, 4, request(&panel, Request::BotPanel { open:false, width:410., saved:false }), window, cx);
            assert!(!s.bot_open());
            s.computer_event(&mini, 4, request(&chat, Request::Select { conversation_id:"member".into(), item:None }), window, cx);
            assert_eq!(s.pending_chat(), Some(Front::Chat(qualify(&mini, "member").unwrap())));
            s.pending = None;
            s.keep_remote_tabs();
            assert!(s.surfaces.has(&panel), "the closing slide still owns the panel page");
            s.current = Front::new_chat();
            s.switch = Some(crate::switch::Switch::new(front.clone(), 1., 0., 0., Instant::now()));
            s.keep_remote_tabs();
            assert!(s.surfaces.has(&panel) && s.surfaces.has(&chat));
            s.switch = None;
            // Move between two Bots of the same Computer. Only the transcript
            // survives the crossing, without the previous exposure's read word.
            let mut pair = catalog(2, &row);
            pair["rows"][1]["bot"] = json!({"name":"Member","display":"messages","label":""});
            pair["bots"]["total"] = json!(2);
            hear(s.broker.as_mut().unwrap(), pair);
            s.current = Front::Chat(qualify(&mini, "member").unwrap());
            let life = s.surfaces.generation(&chat).unwrap();
            s.surfaces.say(&chat, |said| said.presented_outcome = Some(8));
            s.left_bot(&front);
            s.keep_remote_tabs();
            assert!(!s.surfaces.has(&panel));
            assert_eq!(s.surfaces.generation(&chat), Some(life));
            assert_eq!(s.surfaces.said(&chat).presented_outcome, None);
            s.computer_event(&mini, 4, request(&chat, presented("same")), window, cx);
            assert_eq!(s.surfaces.said(&chat).presented_outcome, None);
            s.current = Front::new_chat();
            s.keep_remote_tabs();
            assert!(!s.surfaces.has(&panel) && !s.surfaces.has(&chat));
            for (i, display) in ["future","final","messages","full"].into_iter().enumerate() {
                row["bot"]["display"] = json!(display);
                hear(s.broker.as_mut().unwrap(), catalog(i + 3, &row));
                assert_eq!(s.native_transcript(&front), display == "full", "{display}");
                assert_eq!(s.permits_remote_page(&key, &chat), display != "full");
            }
        })).unwrap();
        app.quit();
    }

    #[test]
    fn paired_bot_pages_admit_only_their_own_requests_and_keyboard_reports() {
        use crate::helper::Wired;
        use crate::remote_tab::Kind;
        let mini = pin('K');
        let key = qualify(&mini, "same").unwrap();
        for kind in [Kind::Bot, Kind::BotChat] {
            let page = kind.name(&key).unwrap();
            let wired = Wired(vec![(page.clone(), 1)]);
            let admit = |message, keys| remote_page_event(&mini, &page, &wired, &message, keys);
            let asks = |request| FromHelper::Request {from:page.clone(),request};
            assert_eq!(admit(asks(Request::BotPanel {open:false,width:360.,saved:false}), false), kind == Kind::Bot);
            assert!(admit(asks(Request::Select {conversation_id:"other".into(),item:None}), false));
            for request in [Request::EmptyClick, Request::Obstacles {rects:vec![]},
                Request::OpenChatReference { reference:serde_json::Value::Null, source:"same".into(), exposure:1,request_id:1 }] {
                assert_eq!(admit(asks(request), true), kind == Kind::BotChat);
            }
            for keys in [false, true] {
                assert!(admit(asks(Request::Scrollers {rects:vec![]}), keys) && admit(asks(Request::Occluded {occluded:false}), keys));
                for msg in [FromHelper::Dropped {id:page.clone(),gesture:"paste".into(),band:Default::default()},
                    FromHelper::Field {id:page.clone(),seq:1,field:None,band:Default::default(),browser_target:None},
                    FromHelper::Caret {id:page.clone(),rect:None,chars:vec![],band:Default::default(),browser_target:None},
                    asks(Request::Shortcut {key:",".into(),meta:true,shift:false,alt:false,ctrl:false})] {
                    assert_eq!(admit(msg, keys), keys && kind == Kind::Bot);
                }
                for request in [Request::OverlayOpen {kind:"image".into(),args:None}, Request::SettingsClose,
                    Request::FileOpen {cwd:"/".into(),path:"x".into()}, Request::BrowserGo {url:"x".into()}, Request::Unknown] {
                    assert!(!admit(asks(request), keys));
                }
            }
        }
    }

    #[test]
    fn a_bot_visit_carries_only_to_its_new_home_and_only_the_exposed_visit_can_land() {
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::helper::Wired;
        use crate::protocol::{Request, SurfaceQuery};
        use crate::shell::OVERLAY;
        use gpui::AppContext;
        use serde_json::{Value, json};

        let fixture: Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/bot-pages/shell-contract.json")).unwrap();
        let pin = Pin::new(fixture["pins"]["mini"].as_str().unwrap()).unwrap();
        let draft = fixture["botHomes"]["valid"][1]["value"]["draft"].clone();
        let create_id = "00112233-4455-4677-8899-aabbccddeeff";
        let bot = json!({"id":"same","title":"Ada","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false,"bot":{"name":"Ada","label":"Research","shape":"hex","color":"blue"}});
        let catalog = |n, rows: Vec<Value>| json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":n},
            "live":true,"total":rows.len(),"rows":rows,"bots":{"total":rows.len()}});
        let (local, mut local_wire) = Helper::piped();
        let (remote, mut remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(local, cx));
        shell.update(&mut app, |s, cx| {
            let (launch, _) = fake::launch(&std::env::temp_dir(), String::new(), None);
            let (mut broker, _mail) = Broker::new(launch);
            broker.hear(Said::Attached { attachment: 1 });
            let hear = |broker: &mut Broker, value: Value| {
                broker.hear(Said::Frame { attachment: 1, frame: FromBroker::parse(&value.to_string()).unwrap() });
            };
            hear(&mut broker, json!({"type":"computers","list":[{"computer":pin.as_str(),"name":"Mac mini","incarnation":"1:2:3",
                "status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}));
            hear(&mut broker, catalog(1, vec![]));
            s.broker = Some(broker);
            s.frame.width = 1000.;
            s.frame.height = 700.;
            s.column.on = true;
            s.computers.starter = Some(Starter { pieces: Pieces { app: Default::default(), electron: Default::default(), packaged:false }, switches:vec![], environment:Default::default() });
            s.computers.live.insert(pin.clone(), live(&pin, &remote));
            let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
            model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[bot.clone()],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
            s.surfaces.test_open(&s.helper, OVERLAY, SurfaceQuery::Overlay);
            s.start_bot_form(Computer::Here, None);
            s.bot_form_frame(std::ptr::null_mut(), cx);
            let first = s.overlay_layer;
            let local_context = messages(&mut local_wire);
            assert!(local_context.iter().any(|m| m.pointer("/context/botHomes/visit") == Some(&json!(first))));
            assert!(messages(&mut remote_wire).is_empty());

            let mut carry = draft.clone();
            carry["selection"] = json!({"model":"previous model"});
            s.bot_form_request(OVERLAY, Request::BotHomeSelect { visit:first, computer:pin.as_str().into(), draft:Some(carry) }, cx);
            let second = s.overlay_layer;
            assert!(second > first);
            let page = format!("bot-create@{pin}/{second}");
            s.bot_form_frame(std::ptr::null_mut(), cx);
            s.surfaces.test_ready(&page, true);
            s.surfaces.layers(&page, 4);
            s.surfaces.test_place(&page, true);
            s.bot_form_frame(std::ptr::null_mut(), cx);
            let local_messages = messages(&mut local_wire);
            assert!(local_messages.iter().any(|m| m.pointer("/context/botHomes") == Some(&Value::Null)));
            assert!(local_messages.iter().all(|m| m.pointer("/context/botHomes/draft").is_none()));
            let remote_messages = messages(&mut remote_wire);
            assert!(remote_messages.iter().any(|m| m.pointer("/context/botHomes/draft") == Some(&draft)));
            assert!(remote_messages.iter().any(|m| m.pointer("/context/style").is_some()));
            let closed = || Request::BotHomeClose { visit: second };
            let req = serde_json::from_value::<FromHelper>(json!({"type":"shell.request","from":page,"request":{"action":"bot.home.close","visit":second}})).unwrap();
            let life = remote.generation(&page).unwrap();
            assert!(s.bot_form_event(&pin, &page, &Wired(vec![(page.clone(),life)]), &req));
            assert!(!s.bot_form_event(&pin, &page, &Wired(vec![(page.clone(),life + 1)]), &req));
            s.bot_form_request(OVERLAY, closed(), cx);
            s.bot_form_request(&page, Request::BotHomeClose { visit:first }, cx);
            assert_eq!(s.bot_overlay_page(), page);
            s.bot_form_request(&page, Request::BotCreated { visit:second, create_id:create_id.into(), chat_id:"same".into() }, cx);
            assert_eq!(s.bot_overlay_page(), page, "the local Bot with the same id cannot confirm a remote creation");
            hear(s.broker.as_mut().unwrap(), catalog(2, vec![bot.clone()]));
            let listed = crate::rail::listed(&s.model.as_ref().unwrap().state.conversations, &[], s.paired_entries(), &s.sidebar.computers);
            assert_eq!(listed.iter().map(|b| b.key.text()).collect::<Vec<_>>(), ["same".into(), format!("{pin}/chat/same")]);
            s.bot_form_frame(std::ptr::null_mut(), cx);
            assert!(s.bot.form.is_none() && s.helper.other_for(&page).is_none());
            assert_eq!(s.pending_chat().map(|f| f.text()).as_deref(), Some(format!("{pin}/chat/same").as_str()));
        });
        app.quit();
    }

    #[test]
    fn the_job_band_has_one_recipient_on_its_own_socket_in_both_directions() {
        if crate::composer::host::ran_with_web_composer() { return; }
        job_window_in_both_directions(JobRoute::Composer);
    }

    #[test]
    fn only_a_shown_bot_panel_can_bring_its_attested_job_in_front() {
        job_window_in_both_directions(JobRoute::Bot);
    }

    #[test]
    fn only_a_planned_job_opens_from_orchestra_beside_the_list() {
        job_window_in_both_directions(JobRoute::Orchestra);
    }

    enum JobRoute { Composer, Bot, Orchestra }

    fn job_window_in_both_directions(route: JobRoute) {
        let bot = matches!(route, JobRoute::Bot);
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::column::COMPOSER;
        use crate::front::Front;
        use crate::protocol::SurfaceQuery;
        use crate::side::SIDE_COMPOSER;
        use gpui::AppContext;
        use serde_json::{json, Value};
        let fixture: Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/computer-jobs/window.json")).unwrap();
        let local_pin = fixture["localPin"].as_str().unwrap();
        let paired = Pin::new(fixture["pairedPin"].as_str().unwrap()).unwrap();
        for direction in fixture["directions"].as_array().unwrap() {
            let remote_owner = direction["asker"]["computerPin"] != local_pin;
            let owner = ChatKey::new(if remote_owner { Computer::Paired(paired.clone()) } else { Computer::Here }, "same").unwrap();
            let delegation = direction["delegationId"].as_str().unwrap();
            let origin = json!({"askingPin":direction["asker"]["computerPin"],"askingChatId":"same","delegationId":delegation,"askingName":"Asker","askingTitle":"Old title"});
            let row = json!({"id":"same","title":"Current title","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false});
            let (mut local_row, mut remote_row) = (row.clone(),row);
            if remote_owner {
                local_row["jobOrigin"] = origin;
                local_row["jobOrigin"]["at"] = 1.into();
            } else { remote_row["jobOrigin"] = origin; }
            if bot {
                let asker = if remote_owner { &mut remote_row } else { &mut local_row };
                asker["bot"] = json!({"name":"Studio","label":""});
            }
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (here, mut here_wire) = Helper::piped();
            let (there, mut there_wire) = Helper::piped();
            let there = Arc::new(there);
            let shell = cx.new(|cx| Shell::new(here, cx));
            window.update(&mut cx, |_, window, cx| shell.update(cx, |s, cx| {
                let (launch, _) = fake::launch(&std::env::temp_dir(), String::new(), None);
                let (mut broker, _mail) = Broker::new(launch);
                broker.hear(Said::Attached { attachment: 1 });
                for value in [
                    json!({"type":"welcome","selfPin":local_pin}),
                    json!({"type":"computers","list":[{"computer":paired.as_str(),"name":"Mini","incarnation":"1:2:3","status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}),
                    json!({"type":"catalog","computer":paired.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":1},"live":true,"total":1,"rows":[remote_row]}),
                ] { broker.hear(Said::Frame { attachment: 1, frame: FromBroker::parse(&value.to_string()).unwrap() }); }
                s.broker = Some(broker);
                let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
                model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[local_row],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
                s.model = Some(model);
                s.current = Front::Chat(owner.clone());
                s.column.on = true;
                s.computers.starter = Some(Starter { pieces: Pieces { app: Default::default(), electron: Default::default(), packaged: false }, switches: vec![], environment: Default::default() });
                let right = direction["jobComposer"].as_str().unwrap();
                let left = direction["askerComposer"].as_str().unwrap();
                let remote = page_of(&paired);
                s.computers.live.insert(paired.clone(), live(&paired, &there));
                s.column.computers.insert(paired.clone(), Default::default());
                s.helper.hold_page(&remote, there.clone());
                for page in [COMPOSER, SIDE_COMPOSER, &remote] { s.surfaces.test_open(&s.helper, page, SurfaceQuery::Composer); }
                s.observe_delegations();
                let local_wire = messages(&mut here_wire);
                let remote_wire = messages(&mut there_wire);
                let register = |m: &Value| m["type"] == "delegation.observe";
                let (asking, other) = if remote_owner { (remote_wire,local_wire) } else { (local_wire,remote_wire) };
                assert!(!other.iter().any(register));
                let watch = asking.iter().find(|m| register(m)).unwrap()["watch"].as_u64().unwrap();
                let job_row = json!({"delegationId":delegation,"targetPin":direction["job"]["computerPin"],"targetName":"Other","jobChatId":"same"});
                s.delegation_rows(owner.clone(), watch, 1, std::slice::from_ref(&job_row), cx);
                if matches!(route, JobRoute::Orchestra) {
                    use crate::remote_tab::{Change, Kind};
                    let front = s.current.clone();
                    let (page, query) = if remote_owner {
                        s.apply_panel_op(&front, Change::Select(Kind::Agents(None)), cx);
                        let page = Kind::Agents(None).surface_name(&owner).unwrap();
                        s.helper.hold_page(&page, there.clone());
                        let query = crate::remote_tab::page_query(&page).unwrap().1;
                        (page, query)
                    } else {
                        s.model.as_mut().unwrap().workspace = Some(serde_json::from_value(json!({
                            "tabs":[{"id":"list","type":"agents","owner":"same","title":"Subagenti"}],
                            "layouts":{"same":{"open":true,"view":"side","active":"list"}}
                        })).unwrap());
                        assert_eq!(s.summary_card("same").unwrap().jobs.independent.len(), 1);
                        ("tab:list".to_string(), SurfaceQuery::Tab { tab: "list".into(), conversation: "same".into() })
                    };
                    s.surfaces.test_open(&s.helper, &page, query);
                    let exposure = s.remote_panel_context(&page)["exposure"].as_u64().unwrap();
                    let job = || crate::protocol::RemoteOpen::Job { delegation_id: delegation.into() };
                    s.remote_panel_request(&page, "same", exposure, None, job(), cx);
                    assert!(s.exposed_job().is_none(), "standalone jobs are not in the list");
                    let mut planned = job_row.clone();
                    planned["orchestraKey"] = "Review".into();
                    s.delegation_rows(owner.clone(), watch, 2, &[planned], cx);
                    if !remote_owner {
                        let jobs = s.summary_card("same").unwrap().jobs;
                        assert!(jobs.independent.is_empty() && jobs.planned == 1);
                        s.open_assignment("same", delegation, cx);
                        assert!(s.pending_chat().is_none() && s.current.is(&owner));
                    }
                    s.remote_panel_request(&page, "same", exposure, None, job(), cx);
                    let binding = s.exposed_job().expect("orchestrated job beside its asker");
                    let panel = s.panel_of(&front);
                    assert_eq!(panel.tabs.len(), 2);
                    assert_eq!(panel.active, binding.relation.name(&owner));
                    assert_eq!(panel.tabs[1].title, "Review · Other");
                    if remote_owner { assert_eq!(s.side_header_height("same"), 0.); }
                    s.remote_panel_request(&page, "same", exposure, None, job(), cx);
                    assert_eq!(s.exposed_job(), Some(binding), "the covered list cannot reopen the panel");
                    assert!(s.remote_panel_context(&page).is_null());
                    return;
                }
                if bot {
                    let panel = crate::bot::panel_page(&s.current);
                    let target = ChatKey::new(if remote_owner { Computer::Here } else { Computer::Paired(paired.clone()) }, "same").unwrap();
                    s.toggle_bot_panel(cx);
                    s.keep_bots((800.,800.));
                    assert!(s.remote_panel_context(&panel).is_null());
                    let query = if remote_owner { crate::remote_tab::page_query(&panel).unwrap().1 }
                        else { SurfaceQuery::Bot { conversation:"same".into() } };
                    s.surfaces.test_open(&s.helper, &panel, query);
                    let exposed = |s: &Shell| s.remote_panel_context(&panel)["exposure"].as_u64().unwrap();
                    let old = exposed(s);
                    assert_eq!(s.remote_panel_context(&panel), json!({"owner":"same","exposure":old,"executionId":null}));
                    s.surfaces.test_place(&panel,false);
                    assert!(s.remote_panel_context(&panel).is_null());
                    s.surfaces.test_place(&panel,true);
                    s.settings = Some("appearance".into());
                    assert!(s.remote_panel_context(&panel).is_null());
                    s.settings = None;
                    s.toggle_bot_panel(cx);
                    assert!(s.remote_panel_context(&panel).is_null());
                    s.toggle_bot_panel(cx);
                    let now = exposed(s);
                    assert!(now > old);
                    let click = |s: &mut Shell, stamp, source: Option<&str>, op, window: &mut Window, cx: &mut Context<Shell>| {
                        let message = FromHelper::Request { from:panel.clone(), request:Request::RemotePanel {
                            owner:"same".into(), exposure:stamp, source:source.map(str::to_owned), op,
                        }};
                        if remote_owner {
                            let wired = crate::helper::Wired(vec![(panel.clone(), there.generation(&panel).unwrap())]);
                            s.computer_event(&paired,4,Event::Message(message,wired),window,cx);
                        } else { s.receive(message,window,cx); }
                    };
                    let job = || crate::protocol::RemoteOpen::Job { delegation_id:delegation.into() };
                    click(s,old,None,job(),window,cx);
                    click(s,now,Some("elsewhere"),job(),window,cx);
                    click(s,now,None,crate::protocol::RemoteOpen::Child {child:"same".into()},window,cx);
                    assert!(s.pending_chat().is_none() && s.current.is(&owner));
                    let mut absent = job_row.clone();
                    absent["jobChatId"] = "absent".into();
                    s.delegation_rows(owner.clone(), watch, 2, &[absent], cx);
                    assert!(s.observed_job_targets(&owner).get(delegation).is_none());
                    click(s,exposed(s),None,job(),window,cx);
                    assert!(s.pending_chat().is_none() && s.current.is(&owner));
                    assert_eq!(s.sidebar.notice.as_ref().unwrap().1, "In attesa di conferma");
                    s.frame.sidebar_open = false;
                    assert_eq!(s.bot_pill().notice, Some("In attesa di conferma"));
                    s.frame.sidebar_open = true;
                    assert!(s.bot_pill().notice.is_none());
                    s.delegation_rows(owner.clone(), watch, 3, &[job_row], cx);
                    assert_eq!(s.observed_job_targets(&owner)[delegation], target.text());
                    click(s,exposed(s),remote_owner.then_some("same"),job(),window,cx);
                    assert!(s.current.is(&target) || s.pending_chat().is_some_and(|f| f.is(&target)));
                    assert!(s.sidebar.computers.panel(&owner).is_none() && s.paired.side.is_none());
                    return;
                }
                let exposure = s.remote_panel_context(left)["exposure"].as_u64().unwrap();
                s.remote_panel_request(left, "same", exposure, Some("same"), crate::protocol::RemoteOpen::Job { delegation_id: delegation.into() }, cx);
                let binding = s.exposed_job().expect("the two sides attest the same job");
                let tab = binding.relation.name(&owner).unwrap();
                let drawn = s.tab_target(&s.current, &tab).unwrap();
                assert_eq!(s.panel_of(&s.current).tabs.iter().find(|t| t.id == tab).unwrap().title, "Affidato a Other");
                assert_eq!(binding.target_surface(), right);
                assert_eq!(s.column.pending_job.as_ref(), Some(&binding));
                s.frame.width = 1440.;
                s.frame.height = 900.;
                let front = s.current.clone();
                let (regions, _) = s.place_home(std::ptr::null_mut(), &front, 0., 1.,window,cx);
                assert!(regions.body.is_some());
                if remote_owner {
                    assert_eq!(s.side.place.as_ref().map(|p| p.chat.as_str()), Some(binding.target.id()));
                } else {
                    assert!(s.column.areas.iter().any(|area| area.conversation.is(&binding.target)),
                        "the layout must actually place the job's column before its helper can paint a band");
                }
                s.tell_column(1.);
                if remote_owner { s.side_tell("same", crate::motion::Rect { x:0.,y:0.,w:300.,h:400. }, 1.); }
                s.surfaces.mark_host_band(right, binding.target.clone(), binding.exposure);
                s.settle_keyboard();
                assert!(s.keyboard.at_root(&s.current.text()), "no painted band");
                s.surfaces.test_paint(right);
                s.settle_keyboard();
                assert_eq!(s.surfaces.focused.as_deref(), Some(right));
                let band = s.band_number(&binding.target).expect("the executable band's own generation");
                let local_wire = messages(&mut here_wire);
                let remote_wire = messages(&mut there_wire);
                for (surface, socket, is_side) in [(left, if remote_owner { &remote_wire } else { &local_wire }, false),
                                                   (right, if remote_owner { &local_wire } else { &remote_wire }, true)] {
                    let composer = socket.iter().rev().filter(|m| m["id"].as_str().and_then(|id| id.rsplit_once('#')).is_some_and(|(id,_)| id == surface))
                        .find_map(|m| m.pointer("/context/composer")).unwrap();
                    assert_eq!(composer["front"], "same");
                    assert_eq!(composer["chats"][0]["side"].as_bool().unwrap_or(false), is_side);
                    assert_eq!(composer["keyboard"], if is_side { json!("same") } else { Value::Null });
                }
                let report = |n: u64| serde_json::from_value::<FromHelper>(json!({"type":"surface.caret","id":right,"rect":null,"chat":"same","bandGeneration":n})).unwrap();
                assert!(s.accepts_composer_reply(&report(band)));
                assert!(!s.accepts_composer_reply(&report(band + 1)));
                let replies = |stamp: Option<u64>| [
                    json!({"type":"surface.dropped","id":right,"gesture":"key"}),
                    json!({"type":"surface.field","id":right,"seq":5,"field":null}),
                    json!({"type":"surface.caret","id":right,"rect":null}),
                ].map(|mut value| {
                    if let Some(number) = stamp {
                        value["chat"] = "same".into();
                        value["bandGeneration"] = number.into();
                    }
                    serde_json::from_value::<FromHelper>(value).unwrap()
                });
                let opening = s.helper.generation(right);
                let held = replies(Some(band));
                assert!(held.iter().all(|answer| s.accepts_composer_reply(answer)));
                s.surfaces.text.compose(None, "e", None);
                s.surfaces.mark_host_band(left, owner.clone(), binding.exposure);
                s.surfaces.test_paint(left);
                s.press_keyboard(Some(left));
                s.choose_composer_band(Some(owner.clone()));
                s.settle_keyboard();
                assert_eq!(s.job_keyboard(&binding), Some(&owner));
                assert!(held.iter().all(|answer| !s.accepts_composer_reply(answer)));
                let field = |page: &str, number: u64| serde_json::from_value::<FromHelper>(json!({
                    "type":"surface.field","id":page,"chat":"same","bandGeneration":number,"seq":0,
                    "field":{"element":1,"text":"A","offset":0,"start":1,"end":1,"backward":false}
                })).unwrap();
                let left_number = s.band_number(&owner).unwrap();
                s.receive(field(left, left_number), window, cx);
                assert_eq!(s.surfaces.text.selection(), Some((1..1, false)), "the new keyboard document starts at its own sequence zero");
                s.surfaces.text.commit(None, "B");
                s.receive(field(left, left_number), window, cx);
                assert_eq!(s.surfaces.text.selection(), Some((2..2, false)), "an old report cannot precede the first edit on this band");
                s.press_keyboard(Some(right));
                s.choose_composer_band(Some(binding.target.clone()));
                s.settle_keyboard();
                let fresh = s.band_number(&binding.target).expect("the job has the keys again");
                assert!(fresh > band);
                assert_eq!(s.helper.generation(right), opening, "the physical document stayed open throughout");
                for answer in held.iter().chain(&replies(None)) {
                    assert!(!s.accepts_composer_reply(answer), "old or unstamped reply after returning to the same chat and page: {answer:?}");
                }
                assert!(replies(Some(fresh)).iter().all(|answer| s.accepts_composer_reply(answer)));
                s.receive(field(right, band), window, cx);
                assert!(s.surfaces.text.selection().is_none(), "the previous visit cannot restore its field");
                s.receive(field(right, fresh), window, cx);
                assert_eq!(s.surfaces.text.selection(), Some((1..1, false)));
                if !remote_owner {
                    // With no workspace tab left, reopening must recover the same
                    // native job and its proof, never manufacture a virgin tab.
                    use crate::remote_tab::Change;
                    s.apply_panel_op(&front, Change::Fold, cx);
                    assert!(!s.panel_of(&front).open && s.exposed_job().is_none());
                    s.apply_panel_op(&front, Change::Open, cx);
                    assert_eq!(s.panel_of(&front).active.as_ref(), Some(&tab));
                    assert_eq!(s.exposed_job().unwrap().target, binding.target);
                }
                s.delegation_rows(owner.clone(), watch, 2, &[], cx);
                s.settle_keyboard();
                assert!(s.exposed_job().is_none());
                assert!(!s.accepts_composer_reply(&report(band)), "the other side lost its proof");
                s.bring_job_front(&drawn, cx);
                assert!(s.current.is(&owner) && s.pending_chat().is_none());
                s.delegation_rows(owner.clone(), watch, 3, &[job_row], cx);
                let exposure = s.remote_panel_context(left)["exposure"].as_u64().unwrap();
                s.remote_panel_request(left, "same", exposure, Some("same"), crate::protocol::RemoteOpen::Job { delegation_id: delegation.into() }, cx);
                let fresh = s.tab_target(&s.current, &tab).unwrap();
                s.bring_job_front(&fresh, cx);
                assert!(s.current.is(&binding.target) || s.pending_chat().is_some_and(|f| f.is(&binding.target)));
            })).unwrap();
            cx.quit();
        }
    }
    /// A panel as the window's file holds it, read back as a restart reads it.
    fn kept(key: &crate::front::ChatKey, layout: serde_json::Value) -> crate::computers_view::ComputersView {
        crate::computers_view::ComputersView::read(&serde_json::json!({"panels":[[key.text(), layout]]}))
    }

    /// A subagent's tab of a chat the mother started (`agents/<child>@<execution>`) is asked
    /// whether that chat is hers only when it is opened. Read back from the file after the child
    /// was let go («Scollega»), or let go while the tab is open: it is no tab of the panel as
    /// shown, its lane is never told to the page, and the page closes with the last tab it drew.
    #[test]
    fn a_nested_lane_kept_or_open_is_not_shown_once_its_chat_is_no_longer_the_mothers() {
        use crate::remote_tab::{Kind, RemoteTab};
        use gpui::AppContext;
        let mut cx = gpui::TestAppContext::single();
        let (local, _local_wire) = Helper::piped();
        let (remote, _remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let computer = pin('K');
        let key = crate::front::ChatKey::new(crate::front::Computer::Paired(computer.clone()), "mother").unwrap();
        let front = crate::front::Front::Chat(key.clone());
        let page = format!("tab@{computer}/mother/agents");
        let name = |kind: &Kind| kind.name(&key).unwrap();
        let (list, of_child, of_grand) = (Kind::Agents(None), Kind::agent("child@e9").unwrap(), Kind::agent("grand@e2").unwrap());
        let attached = [chat_row("mother", None), chat_row("child", Some("mother")), chat_row("grand", Some("child"))];
        // «Scollega» on the child: its link is gone, and what it started is no longer the mother's.
        let detached = [chat_row("mother", None), chat_row("child", None), chat_row("grand", Some("child"))];
        let saved = serde_json::json!({"open":true,"full":false,"tabs":["agents","agents/child@e9","agents/grand@e2"],"active":"agents/child@e9","summaryPinned":false});
        let tabs = |s: &Shell| s.window_panel(&key).tabs;
        let told = |s: &Shell| s.remote_panel_context(&page)["executionId"].clone();

        // A restart: the file still holds the tabs, the catalog says the child was let go.
        let shell = cx.new(|cx| Shell::new(local, cx));
        shell.update(&mut cx, |s, cx| {
            stage(s, &computer, 1, &detached);
            s.computers.live.insert(computer.clone(), live(&computer, &remote));
            s.current = front.clone();
            s.sidebar.computers = kept(&key, saved.clone());
            assert_eq!(s.sidebar.computers.panel(&key).unwrap().active, Some(of_child.clone()), "what the file says");
            assert_eq!(tabs(s), [list.clone()]);
            assert_eq!(s.window_panel(&key).active, Some(list.clone()));
            // The page is told the list, never the lane of a chat that is not the mother's.
            assert_eq!(s.remote_panel_context(&page), serde_json::json!({"owner":"mother","exposure":s.computers.panel_exposure + 1,"executionId":null}));
            for gone in [&of_child, &of_grand] {
                assert!(s.tab_target(&front, &name(gone)).is_none());
                assert!(s.remote_panel_context(&name(gone)).is_null());
            }
            assert_eq!(s.remote_target(&front).map(|t| t.tab), Some(name(&list)));
            assert_eq!(s.panel_of(&front).tabs.iter().map(|t| t.id.clone()).collect::<Vec<_>>(), [name(&list)]);
            // Nothing can ask for it again either.
            assert_eq!(s.remote_agents_tab(None, Some("child@e9".into()), cx), None);
        });

        // Let go while its tab is open and in front, the page drawing it.
        let (local, _local_wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(local, cx));
        shell.update(&mut cx, |s, _| {
            stage(s, &computer, 1, &attached);
            s.computers.live.insert(computer.clone(), live(&computer, &remote));
            s.current = front.clone();
            s.sidebar.computers = kept(&key, saved.clone());
            assert_eq!(tabs(s), [list.clone(), of_child.clone(), of_grand.clone()]);
            assert_eq!(told(s), serde_json::json!("child@e9"));
            s.ensure_remote_tab(&RemoteTab { owner: key.clone(), kind: of_child.clone() }, (500., 400.));
            assert!(s.surfaces.has(&page));
            stage(s, &computer, 2, &detached);
            assert_eq!(tabs(s), [list.clone()], "the child's lane and its own child's go with it");
            assert_eq!(told(s), serde_json::Value::Null);
            assert!(!s.remote_panel_context(&page).is_null(), "the list's tab is still shown by the page");
            s.keep_remote_tabs();
            assert!(s.surfaces.has(&page) && s.surfaces.pending_close(&page).is_none());
            // Only the grandchild's own start is let go: the child's lane stays, the grandchild's goes.
            stage(s, &computer, 3, &[chat_row("mother", None), chat_row("child", Some("mother")), chat_row("grand", None)]);
            assert_eq!(tabs(s), [list.clone(), of_child.clone()]);
            assert_eq!(told(s), serde_json::json!("child@e9"));
        });

        // The nested lane was the panel's only tab, at full window: nothing is left, the panel is
        // closed and the page it drew is let go.
        let (local, _local_wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(local, cx));
        shell.update(&mut cx, |s, _| {
            stage(s, &computer, 1, &attached);
            s.computers.live.insert(computer.clone(), live(&computer, &remote));
            s.current = front.clone();
            s.sidebar.computers = kept(&key, serde_json::json!({"open":true,"full":true,"tabs":["agents/child@e9"],"active":"agents/child@e9","summaryPinned":false}));
            s.ensure_remote_tab(&RemoteTab { owner: key.clone(), kind: of_child.clone() }, (500., 400.));
            assert_eq!(told(s), serde_json::json!("child@e9"));
            stage(s, &computer, 2, &detached);
            let panel = s.panel_of(&front);
            assert!(!panel.open && !panel.full && panel.tabs.is_empty() && panel.active.is_none());
            assert!(s.remote_panel_context(&page).is_null());
            assert!(crate::panel::controls::controls(&panel, s.panel_caps(&front, &panel)).iter().any(|c| c.id == "panel-add" && c.glyph == "tabsBox"));
            s.keep_remote_tabs();
            assert!(!s.surfaces.has(&page) || s.surfaces.pending_close(&page).is_some());
        });
        cx.quit();
    }

    /// A panel whose only tabs are its Computer's browser pages, in the window itself: the chat
    /// in front at full window leaves it open on them; the last page gone, it is closed.
    #[test]
    fn a_panel_of_browser_pages_alone_is_open_while_its_computer_lists_one() {
        use crate::remote_tab::browser::{Access, Row};
        use gpui::AppContext;
        let mut cx = gpui::TestAppContext::single();
        let (local, _local_wire) = Helper::piped();
        let (remote, _remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let computer = pin('K');
        let key = crate::front::ChatKey::new(crate::front::Computer::Paired(computer.clone()), "mother").unwrap();
        let front = crate::front::Front::Chat(key.clone());
        let id = "04000000-0000-4000-8000-000000000001".to_string();
        let row = Row { id: id.clone(), tab_owner: Some("mother".into()), page_chat: Some("mother".into()), page_id: Some(id.clone()), pinned: false, title: "Pagina".into(), url: None };
        let shell = cx.new(|cx| Shell::new(local, cx));
        shell.update(&mut cx, |s, _| {
            stage(s, &computer, 1, &[chat_row("mother", None)]);
            s.computers.live.insert(computer.clone(), live(&computer, &remote));
            s.current = front.clone();
            // As kept after «Chat» over a full panel of pages alone: no tab of its own, none in front.
            s.sidebar.computers = kept(&key, serde_json::json!({"open":true,"full":true,"tabs":[],"active":"chat","summaryPinned":false}));
            let kept = s.sidebar.computers.panel(&key).unwrap();
            assert!(kept.open && kept.full && kept.tabs.is_empty(), "the file's layout is not closed for holding no page");
            // Before its Computer's list: nothing to show.
            assert!(!s.panel_of(&front).open && s.panel_of(&front).tabs.is_empty());
            let watch = &mut s.computers.live.get_mut(&computer).unwrap().browsers;
            watch.change(Some("mother"));
            let visit = watch.visit;
            assert!(watch.replace("mother", visit, 1, Access::On, vec![row.clone()]));
            let panel = s.panel_of(&front);
            assert!(panel.open && panel.full);
            assert_eq!(panel.active.as_deref(), Some(crate::model::CHAT_TAB));
            assert_eq!(panel.tabs.iter().map(|t| t.id.clone()).collect::<Vec<_>>(), [format!("tab@{computer}/mother/browser/{id}")]);
            assert_eq!(s.front_tab(), None, "the chat is in front, no tab");
            assert!(s.window_panel(&key).open && s.window_panel(&key).full && s.remote_panel_context(&panel.tabs[0].id).is_null());
            // The last page gone: closed, beside the chat, "+" in the header.
            assert!(s.computers.live.get_mut(&computer).unwrap().browsers.replace("mother", visit, 2, Access::On, vec![]));
            let panel = s.panel_of(&front);
            assert!(!panel.open && !panel.full && panel.tabs.is_empty() && panel.active.is_none());
            assert!(crate::panel::controls::controls(&panel, s.panel_caps(&front, &panel)).iter().any(|c| c.id == "panel-add" && c.glyph == "tabsBox"));
        });
        cx.quit();
    }

    /// The window decides which tab a press opens, the page what that tab draws: for background
    /// work that opens on its command they must say the same, or a tab named after a workflow
    /// shows the whole list. One list of cases for both (the page's half: agentsWindow.test.ts).
    #[test]
    fn the_window_and_the_page_agree_on_what_opens_as_a_process() {
        use crate::remote_tab::Kind;
        use gpui::AppContext;
        let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/contracts/src/fixtures/computer-agents/lanes.json"))).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        assert!(cases.len() >= 12);
        for wanted in [true, false] { assert!(cases.iter().any(|c| c["process"] == wanted)); }
        // The case of the reading: a workflow as an agent's record, with nothing inside it and with something.
        for (items, process) in [(0, true), (2, false)] {
            assert!(cases.iter().any(|c| c["execution"]["kind"] == "agent" && c["execution"]["taskType"] == "local_workflow" && c["execution"]["items"] == items && c["process"] == process));
        }
        let mut cx = gpui::TestAppContext::single();
        let (local, _local_wire) = Helper::piped();
        let (remote, _remote_wire) = Helper::piped();
        let remote = Arc::new(remote);
        let computer = pin('K');
        let key = crate::front::ChatKey::new(crate::front::Computer::Paired(computer.clone()), "mother").unwrap();
        let shell = cx.new(|cx| Shell::new(local, cx));
        shell.update(&mut cx, |s, cx| {
            stage(s, &computer, 1, &[chat_row("mother", None)]);
            s.computers.live.insert(computer.clone(), live(&computer, &remote));
            s.current = crate::front::Front::Chat(key.clone());
            let executions: Vec<serde_json::Value> = cases.iter().map(|c| c["execution"].clone()).collect();
            let timeline = cx.new(crate::timeline::native::NativeTimeline::new);
            timeline.update(cx, |t, _| t.test_list("mother", &executions));
            let identity = s.paired_entry(&computer).and_then(|e| e.identity()).unwrap();
            s.paired.readers.insert(computer.clone(), crate::paired::Reader { identity, lease: crate::paired::ReaderLease::Ended, entity: Some(timeline.clone()) });
            for case in cases {
                let (id, process, about) = (case["execution"]["id"].as_str().unwrap(), case["process"].as_bool().unwrap(), &case["about"]);
                assert!(timeline.read(cx).lists_agent("mother", id), "{about}");
                assert_eq!(timeline.read(cx).lists_process("mother", id), process, "{about}");
                // A process: the list comes forward and no tab is named after it. Else: its own tab.
                let opened = s.remote_agents_tab(None, Some(id.into()), cx);
                assert_eq!(opened, if process { Some(Kind::Agents(None)) } else { Kind::agent(id) }, "{about}");
            }
            assert!(!timeline.read(cx).lists_process("mother", "unlisted") && !timeline.read(cx).lists_process("other", "w0"));
        });
        cx.quit();
    }

    #[test]
    fn a_media_document_can_only_describe_its_own_generation_on_its_computer() {
        let computer = pin('K');
        let name = format!("tab@{computer}/a/media");
        let current = crate::helper::Wired(vec![(name.clone(), 3)]);
        let drew = FromHelper::SurfaceReady { id: name.clone() };
        assert!(remote_page_event(&computer, &name, &current, &drew, false));
        assert!(!remote_page_event(&pin('J'), &name, &current, &drew, true));
        assert!(!remote_page_event(&computer, &name, &Default::default(), &drew, true));
        assert!(!remote_page_event(&computer, &name.replace("/a/","/b/"), &current, &drew, true));
        let request = FromHelper::Request { from: name.clone(), request: Request::EmptyClick };
        assert!(!remote_page_event(&computer, &name, &current, &request, true));
        let shortcut = FromHelper::Request {from:name.clone(),request:Request::Shortcut {key:",".into(),meta:true,shift:false,alt:false,ctrl:false}};
        assert!(!remote_page_event(&computer, &name, &current, &shortcut, false));
        assert!(remote_page_event(&computer, &name, &current, &shortcut, true));
        // The Subagenti page asks the window for a lane or a child; a subagent's tab's name is
        // no page, so no document can speak under it even with a wire that names it.
        let agents = format!("tab@{computer}/a/agents");
        let ask = |from: &str| FromHelper::Request { from: from.into(), request: Request::RemotePanel { owner: "a".into(), exposure: 1, source: None, op: crate::protocol::RemoteOpen::Agents { execution_id: Some("e1".into()) } } };
        assert!(remote_page_event(&computer, &agents, &crate::helper::Wired(vec![(agents.clone(), 2)]), &ask(&agents), false));
        assert!(!remote_page_event(&computer, &name, &current, &ask(&name), false), "Media opens nothing");
        let lane = format!("{agents}/e1");
        for message in [ask(&lane), FromHelper::SurfaceReady { id: lane.clone() }] {
            assert!(!remote_page_event(&computer, &lane, &crate::helper::Wired(vec![(lane.clone(), 2)]), &message, true));
        }
        let (helper, _peer) = Helper::piped();
        let open = crate::protocol::ToHelper::Open { id:name.clone(), query:crate::protocol::SurfaceQuery::Tab {tab:"media".into(),conversation:"a".into()},width:20.,height:20. };
        let (hub, _home) = Helper::piped();
        let helper = Arc::new(helper);
        hub.hold_page(&name, helper.clone());
        hub.send(&open);
        let first = crate::helper::Wired(vec![(name.clone(), 1)]);
        assert!(first.holds(&helper));
        hub.send(&open);
        assert!(!first.holds(&helper), "an event queued before the second opening cannot be applied");
    }

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    /// The tenth reading (guscio-p1b10-release.rs): with K's chat in front, `computer.release` let
    /// go of K's lock, then a broker event reconciled the chat still in front and started K again,
    /// taking the lock back before «Dimentica» removed it. From the release to «Dimentica»'s end
    /// nothing of K starts; another Computer is untouched; the end (Settings' word), or at most
    /// `LEAVING_FOR`, lets it start again.
    #[test]
    fn nothing_of_a_computer_being_forgotten_starts_until_dimentica_ends() {
        let (k, l) = (pin('K'), pin('L'));
        let mut computers = Computers::default();
        let t0 = Instant::now();
        assert!(computers.may_start(&k, t0));
        computers.forgetting(&k, t0);
        // The broker's event in the middle: K's chat still in front asks K to start.
        assert!(!computers.may_start(&k, t0 + Duration::from_millis(50)), "K started again while being forgotten");
        assert!(computers.may_start(&l, t0), "another Computer");
        // The eleventh reading: K and L both being forgotten, L's ends: K stays held (it started
        // again at 80 ms when any end cleared every mark).
        computers.forgetting(&l, t0);
        computers.ended_forgetting(&l);
        assert!(computers.may_start(&l, t0 + Duration::from_millis(80)));
        assert!(!computers.may_start(&k, t0 + Duration::from_millis(80)), "L's end freed K");
        // K's own end (done or failed): K may start at once, not 30 s later.
        computers.ended_forgetting(&k);
        assert!(computers.may_start(&k, t0 + Duration::from_millis(100)));
        // Never ended: at most `LEAVING_FOR`, at the next ask after it (no timer restarts K).
        computers.forgetting(&k, t0);
        assert!(!computers.may_start(&k, t0 + LEAVING_FOR - Duration::from_millis(1)));
        assert!(computers.may_start(&k, t0 + LEAVING_FOR));
        // What «Lavora in» offers asks `is_leaving`: the same span, and it lets no mark go.
        computers.forgetting(&k, t0);
        assert!(computers.is_leaving(&k, t0 + Duration::from_millis(10)));
        assert!(!computers.is_leaving(&k, t0 + LEAVING_FOR), "past the cap it is no longer leaving");
        assert!(computers.is_leaving(&k, t0 + Duration::from_millis(20)), "asking let the mark go");
        assert!(!computers.is_leaving(&l, t0));
    }

    /// P5, R6: the broker gone, a Computer's client is suspended, not forgotten: started again on
    /// its port once the broker says that Computer is reachable; one the shell closed (its pairing
    /// gone, the app quitting) never is.
    #[test]
    fn the_broker_gone_suspends_a_client_that_starts_again_on_its_port_when_reachable() {
        let k = pin('K');
        let mut clients = HelperClients::default();
        clients.start(&k);
        clients.ready(&k, "http://127.0.0.1:50123");
        clients.suspend(&k);
        assert!(!clients.running(&k) && !clients.stopped_for_good(&k));
        assert_eq!(clients.reachable(&k), Some(Next::Start { pin: k.clone(), port: Some(50123) }));
        clients.close(&k);
        assert_eq!(clients.reachable(&k), None, "closed by the shell: not started by reachability");
    }

    #[test]
    fn computer_start_keeps_the_same_profile_owner_across_repairing_only_for_that_pin() {
        let (k, l) = (pin('K'), pin('L'));
        let mut clients = HelperClients::default();
        clients.start(&k);
        let old = clients.next_start(&k).unwrap();
        clients.forget(&k);
        clients.start(&l);
        clients.start(&k);
        let other = clients.next_start(&l).unwrap();
        let again = clients.next_start(&k).unwrap();
        assert!(Arc::ptr_eq(&old.profile, &again.profile));
        assert!(!Arc::ptr_eq(&old.profile, &other.profile));
        assert_ne!(old.drafts, again.drafts);
    }

    #[test]
    fn a_changed_core_restarts_that_computers_client_alone_at_most_three_a_minute() {
        let (k, l) = (pin('K'), pin('L'));
        let mut clients = HelperClients::default();
        assert_eq!(clients.start(&k), Next::Start { pin: k.clone(), port: None });
        clients.start(&l);
        assert_eq!(clients.ready(&k, "http://127.0.0.1:50123"), Some(Next::GiveHelper { pin: k.clone(), url: "http://127.0.0.1:50123".into() }));
        let t0 = Instant::now();
        // K's core restarts: K's client again, on the same port; L untouched.
        for n in 0..RESTARTS {
            assert_eq!(clients.ended(&k, Some(3), t0 + Duration::from_secs(n as u64)), Some(Next::Start { pin: k.clone(), port: Some(50123) }), "restart {n}");
            assert!(clients.running(&k) && clients.running(&l));
        }
        // A fourth within the minute: ended, said; L still runs.
        assert_eq!(clients.ended(&k, Some(3), t0 + Duration::from_secs(10)), Some(Next::Stay { pin: k.clone(), why: Ended::TooOften }));
        assert!(!clients.running(&k) && clients.running(&l));
        // A minute after the first: restarts count from then.
        clients.start(&k);
        assert_eq!(clients.ended(&k, Some(3), t0 + Duration::from_secs(61)), Some(Next::Start { pin: k.clone(), port: Some(50123) }));
    }

    #[test]
    fn a_changed_key_or_wire_restarts_nothing_and_an_unreached_computer_waits_for_the_broker() {
        let k = pin('K');
        let mut clients = HelperClients::default();
        let now = Instant::now();
        for (code, why) in [(Some(4), Ended::Key), (Some(5), Ended::Version), (Some(0), Ended::Asked), (Some(1), Ended::Failed(Some(1))), (None, Ended::Failed(None))] {
            clients.start(&k);
            assert_eq!(clients.ended(&k, code, now), Some(Next::Stay { pin: k.clone(), why: why.clone() }), "{code:?}");
            assert_eq!(clients.reachable(&k), None, "{why:?} is not started again by reachability");
        }
        clients.start(&k);
        assert_eq!(clients.ended(&k, Some(2), now), Some(Next::Stay { pin: k.clone(), why: Ended::Unreachable }));
        assert_eq!(clients.reachable(&k), Some(Next::Start { pin: k.clone(), port: None }));
        // A Computer this window never started a client for: nothing.
        assert_eq!(clients.ended(&pin('Z'), Some(3), now), None);
    }

    #[test]
    /// R1 of the door's reading of P1a (review-tests/p1a-porta.test.ts «2 ·»): the secret was kept
    /// for the app's life and given again at every start; a page still alive asked the old port with
    /// it, and whoever took that port could use it at the new door. A new secret at every start,
    /// made where the client starts; the drafts' key, which opens nothing, stays the Computer's.
    fn a_new_secret_at_every_start_and_one_drafts_key_per_computer_for_the_apps_life() {
        let (k, l) = (pin('K'), pin('L'));
        let mut clients = HelperClients::default();
        clients.start(&k);
        clients.start(&l);
        let first = clients.next_start(&k).unwrap();
        assert!(first.secret_line.ends_with('\n') && first.secret_line.trim_end().len() == 64 && first.secret_line.trim_end().bytes().all(|b| b.is_ascii_hexdigit()));
        let other = clients.next_start(&l).unwrap();
        assert_ne!(first.secret_line, other.secret_line);
        assert_ne!(first.drafts, other.drafts, "each Computer its own drafts");
        assert_ne!(first.drafts, first.secret_line.trim_end(), "the drafts' key is not the secret");
        clients.forget(&k);
        assert_eq!(clients.next_start(&k), None);
        clients.start(&k);
        assert_ne!(clients.next_start(&k).unwrap().drafts, first.drafts, "forgotten: its drafts go with it");
        // Closed by the shell: a later end restarts nothing.
        clients.close(&l);
        assert!(!clients.running(&l));
    }

    /// The second reading of the door (b7a846c6): the restart after its core changed (the client
    /// ends with 3) answered `Next::Start` without passing through `start`, and the client started
    /// again with the OLD secret. On the real road, from the end with 3 to the next start, with no
    /// help: a new secret, the same port and drafts' key.
    #[test]
    fn the_restart_after_its_core_changed_starts_its_client_with_a_new_secret() {
        let k = pin('K');
        let mut clients = HelperClients::default();
        assert_eq!(clients.start(&k), Next::Start { pin: k.clone(), port: None });
        let first = clients.next_start(&k).unwrap();
        clients.ready(&k, "http://127.0.0.1:50999");
        assert_eq!(clients.ended(&k, Some(3), Instant::now()), Some(Next::Start { pin: k.clone(), port: Some(50999) }));
        let again = clients.next_start(&k).unwrap();
        assert_ne!(again.secret_line, first.secret_line, "a new secret on the code-3 restart");
        assert_eq!((again.port, &again.drafts), (Some(50999), &first.drafts));
        // And the return after «unreachable».
        clients.ended(&k, Some(2), Instant::now());
        assert!(matches!(clients.reachable(&k), Some(Next::Start { .. })));
        assert_ne!(clients.next_start(&k).unwrap().secret_line, again.secret_line);
    }

    #[test]
    fn a_door_is_quiet_only_with_nothing_in_flight_since_it_last_was() {
        let door = DoorWatch::default();
        assert!(door.quiet_for().is_some());
        assert!(door.heard(r#"connect-door {"inflight":2}"#));
        assert_eq!(door.quiet_for(), None, "requests in flight");
        assert!(!door.heard("connect: something else"));
        assert!(door.heard(r#"connect-door {"inflight":0}"#));
        assert!(door.quiet_for().is_some_and(|d| d < Duration::from_secs(1)), "quiet from its last answer");
    }

    #[test]
    fn a_client_starts_with_its_computers_secret_and_the_port_it_had() {
        let k = pin('K');
        let mut clients = HelperClients::default();
        assert_eq!(clients.next_start(&k), None);
        clients.start(&k);
        let first = clients.next_start(&k).unwrap();
        assert_eq!((first.secret_line.clone(), first.port), (clients.secret_line(&k).unwrap(), None), "the secret given is the one kept for it");
        clients.ready(&k, "http://127.0.0.1:50999");
        let again = clients.next_start(&k).unwrap();
        assert_eq!((again.port, &again.drafts), (Some(50999), &first.drafts));
    }

    /// R4 of the door's reading of P1a: the messages of another Computer's helper that were not
    /// requests went to `receive` unfiltered, and an admitted request's `from` was not compared with
    /// that Computer's page. Only its composer page's are taken: the page each message names.
    #[test]
    fn a_message_is_taken_only_as_its_computers_page_says_it() {
        let parse = |json: &str| serde_json::from_str::<FromHelper>(json).unwrap();
        let page = page_of(&pin('K'));
        let own = format!(r#"{{"type":"surface.ready","id":"{page}"}}"#);
        assert_eq!(page_named(&parse(&own)), Some(page.as_str()));
        assert_eq!(page_named(&parse(r#"{"type":"surface.ready","id":"composer"}"#)), Some("composer"), "this Mac's composer: not K's page");
        assert_eq!(page_named(&parse(r#"{"type":"shell.request","from":"overlay","request":{"action":"conversation.select","conversationId":"b"}}"#)), Some("overlay"));
        assert_eq!(page_named(&parse(r#"{"type":"surface.closed","surface":"settings"}"#)), Some("settings"));
        assert_eq!(page_named(&parse(r#"{"type":"computers.changed"}"#)), None, "not a page's");
        assert_ne!(page_named(&parse(r#"{"type":"surface.ready","id":"composer@KKKKKKKKKKKL"}"#)), Some(page.as_str()), "another Computer's page");
    }

    /// The door reading of d906018f: the window was opened once and held for the app's life,
    /// its pairing's file with it; «Rinomina» writes the pairing anew (a new file renamed in its
    /// place), and every later start of that Computer's helper was refused. Opened again then.
    #[test]
    fn a_pairing_written_anew_opens_its_window_again_for_the_next_start() {
        let root = std::env::temp_dir().join(format!("cadrega-window-in-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
        let pairings = root.join("connect").join("computers");
        std::fs::create_dir_all(&pairings).unwrap();
        std::fs::set_permissions(root.join("connect"), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        let pairing = pairings.join(format!("{key}.json"));
        std::fs::write(&pairing, format!("{{\"name\":\"Studio\",\"pin\":\"{key}\"}}")).unwrap();
        let pin = Pin::new(key).unwrap();
        let mut held = HashMap::new();
        let first = window_in(&mut held, &root, &pin).unwrap();
        assert!(Arc::ptr_eq(&first, &window_in(&mut held, &root, &pin).unwrap()), "unchanged: the same window");
        // «Rinomina»: a copy written beside it and renamed in its place.
        let copy = pairings.join(".rename.tmp");
        std::fs::write(&copy, format!("{{\"name\":\"Studio nuovo\",\"pin\":\"{key}\"}}")).unwrap();
        std::fs::rename(&copy, &pairing).unwrap();
        assert!(!first.pairing_unchanged(), "the window held sees its pairing changed");
        let again = window_in(&mut held, &root, &pin).unwrap();
        assert!(!Arc::ptr_eq(&first, &again) && again.pairing_unchanged(), "opened again: the next start is not refused");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The window held was leaked for the process's life (`Box::leak`): each one replaced or
    /// released kept its seven descriptors open. Now the last holder closes them.
    #[test]
    fn a_window_replaced_or_released_closes_its_descriptors_with_its_last_holder() {
        use std::os::unix::fs::MetadataExt;
        use std::os::unix::io::AsRawFd;
        let root = std::env::temp_dir().join(format!("cadrega-window-drop-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
        let pairings = root.join("connect").join("computers");
        std::fs::create_dir_all(&pairings).unwrap();
        std::fs::set_permissions(root.join("connect"), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
        let pairing = pairings.join(format!("{key}.json"));
        std::fs::write(&pairing, format!("{{\"name\":\"Studio\",\"pin\":\"{key}\"}}")).unwrap();
        let pin = Pin::new(key).unwrap();
        // Whether `fd` still names the folder `identity` (device, inode): a closed one does not.
        let names = |fd: i32, identity: (u64, u64)| {
            let mut stat: libc::stat = unsafe { std::mem::zeroed() };
            let found = unsafe { libc::fstat(fd, &mut stat) };
            found == 0 && (stat.st_dev as u64, stat.st_ino as u64) == identity
        };
        let mut held = HashMap::new();
        let first = window_in(&mut held, &root, &pin).unwrap();
        let identity = { let meta = first.dir().metadata().unwrap(); (meta.dev(), meta.ino()) };
        let (first_fd, first_weak) = (first.dir().as_raw_fd(), Arc::downgrade(&first));
        // Replaced (the pairing written anew): a helper still closing holds the old one alive.
        std::fs::write(pairings.join(".rename.tmp"), format!("{{\"name\":\"Studio nuovo\",\"pin\":\"{key}\"}}")).unwrap();
        std::fs::rename(pairings.join(".rename.tmp"), &pairing).unwrap();
        let again = window_in(&mut held, &root, &pin).unwrap();
        assert!(!Arc::ptr_eq(&first, &again));
        assert!(first_weak.upgrade().is_some() && names(first_fd, identity), "still held by its helper");
        drop(first);
        assert!(first_weak.upgrade().is_none(), "the replaced window is gone with its last holder");
        assert!(!names(first_fd, identity), "its descriptors closed");
        // Released («Dimentica»): the map lets it go, then its last holder does.
        let (again_fd, again_weak) = (again.dir().as_raw_fd(), Arc::downgrade(&again));
        release_in(&mut held, &pin);
        assert!(held.is_empty() && again_weak.upgrade().is_some(), "still held by its helper");
        drop(again);
        assert!(again_weak.upgrade().is_none() && !names(again_fd, identity), "released and closed");
        // Repeated cycles leave nothing behind.
        for _ in 0..8 {
            let window = window_in(&mut held, &root, &pin).unwrap();
            let weak = Arc::downgrade(&window);
            release_in(&mut held, &pin);
            drop(window);
            assert!(weak.upgrade().is_none());
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_holds_a_secret_never_writes_it_in_a_log() {
        let k = pin('K');
        let mut clients = HelperClients::default();
        clients.start(&k);
        let start = clients.next_start(&k).unwrap();
        let secret = start.secret_line.trim_end().to_string();
        for said in [format!("{start:?}"), format!("{clients:?}")] {
            assert!(!said.contains(&secret), "{said}");
            assert!(!said.contains(&start.drafts), "{said}");
        }
    }

    #[test]
    fn the_window_id_outlives_its_clients_but_not_the_window() {
        let (a,b)=(pin('K'),pin('L'));
        let mut window=HelperClients::default();
        window.start(&a);window.start(&b);
        let id=window.next_start(&a).unwrap().window;
        assert_eq!(id,window.next_start(&b).unwrap().window);
        window.forget(&a);window.start(&a);
        assert_eq!(id,window.next_start(&a).unwrap().window);
        let mut other=HelperClients::default();other.start(&a);
        assert_ne!(id,other.next_start(&a).unwrap().window);
    }

    #[test]
    fn its_arguments_ask_the_helpers_table_and_take_the_secret_from_stdin() {
        let args = client_args(Path::new("/data/connect/computers/K.json"), 7, Some(50123), "the-window");
        let args: Vec<&str> = args.iter().map(|a| a.to_str().unwrap()).collect();
        assert_eq!(args, ["client", "--computer", "/data/connect/computers/K.json", "--computer-fd", "7", "--helper", "--secret-from-stdin", "--window-id", "the-window", "--port", "50123"]);
        assert!(!client_args(Path::new("/p"), 3, None,"the-window").iter().any(|a| a == "--port"));
    }

    /// Another Computer's composer page has an id no page of this Mac's helper has, nor one the
    /// helper reads as the side composer's (`composer:side#<n>`).
    #[test]
    fn another_computers_composer_page_is_named_apart() {
        let (k, l) = (pin('K'), pin('L'));
        assert_eq!(page_of(&k), format!("composer@{}", "K".repeat(43)));
        assert_ne!(page_of(&k), page_of(&l));
        // Pins alike for their first 12 characters (or 42): two pages.
        let alike = |last: char| Pin::new(&format!("{}{last}", "K".repeat(42))).unwrap();
        assert_ne!(page_of(&alike('A')), page_of(&alike('B')));
        for page in [page_of(&k), page_of(&l)] {
            assert_ne!(page, crate::column::COMPOSER);
            assert!(!page.starts_with("composer:") && !page.contains('#') && !page.contains('/'));
        }
    }

    /// D-c on the client's road: every id that comes from K's helper is K's, by the channel it
    /// came on, whatever it says; a text naming a Computer (L's, or K's own) is refused.
    #[test]
    fn every_id_from_a_computers_helper_is_that_computers() {
        let (k, l) = (pin('K'), pin('L'));
        let key = qualify(&k, "c-1").unwrap();
        assert_eq!(key.computer(), &Computer::Paired(k.clone()));
        assert_eq!(key.id(), "c-1");
        assert_eq!(qualify(&l, "c-1").unwrap().computer(), &Computer::Paired(l.clone()), "the same id from L's helper is L's");
        assert!(!qualify(&k, "c-1").unwrap().computer().is_here(), "never this Mac's");
        for text in [format!("{l}/chat/c-1"), format!("{k}/chat/c-1"), String::new(), "c 1".into(), "../c".into()] {
            assert_eq!(qualify(&k, &text), None, "{text}");
        }
    }
}
