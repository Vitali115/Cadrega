//! The notch (docs/notch.md): the window's island of notices, at the top centre of the window
//! over everything. The shell draws it itself: its engine reads what needs the person's eye from
//! what the window already knows (derive.rs, bind.rs, engine.rs: the web build's own, ported), a
//! capsule in the menus' material says it (view.rs), in a window of its own that is the shell's
//! window's child and exactly as large as the capsule (window.rs), so that everything beside it
//! stays clickable and the titlebar keeps dragging the window. It never has the keyboard: a press
//! on it acts and leaves typing where it was (keyboard.rs `no_keys`).
//!
//! No page is opened for it and no helper is asked: a notice shows with no Electron process at
//! all. The island's PAGE (`/?surface=notch`, NotchSurface.tsx) is opened only with
//! `CADREGA_WEB_NOTCH=1`: the island as it was, a page placed every frame.
//!
//! Voce & Chiamate 3.5: a call, ringing, starting, live or ending, is never the island's. Its
//! page and its one face, the Floating Call Pill, are the window's call layer's (call.rs).
//!
//! Named «notch», not «island»: that word is the native timeline's web islands' (`island:*`,
//! `Pages` in timeline/islands.rs, eight at most), and the notch is not one of them.
//!
//! Its cost: at rest nothing is queued, no window exists, no timer is armed and nothing is drawn.
pub mod bind;
pub mod derive;
pub mod engine;
pub mod machine;
pub mod model;
mod online;
pub mod queue;
pub mod view;
pub mod window;
pub mod words;

#[cfg(test)]
mod tests;

use crate::protocol::SurfaceQuery;
use crate::shell::Shell;
use cocoa::base::id;
use gpui::{Context, Window};
use model::{js_number, Act, Action};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

pub const NOTCH: &str = "notch";
/// The page: room for the card (340) and its shadow round it.
pub const W: f32 = 460.;
/// The card at its tallest (a consent with three lines and its buttons), and its shadow.
pub const H: f32 = 300.;
/// Over every other page, the window-wide layers included. Every `top` page is a sublayer of one
/// container (surfaces.rs `top`), ordered by its z: Settings and the overlay's page (the image
/// viewer, the Widget panel's viewer frame, the Usage panel, dialogs, ⌘K) are placed at z 0, the
/// notch's page at 60, so it stays on top whatever layer is open — as the web window's
/// `.notch-layer`. The native island is over all of them by being a window of its own.
pub const Z: f32 = 60.;
/// The island's distance from the top of its place (NotchIsland.tsx `top`).
pub const DROP: f32 = 6.;

/// `CADREGA_WEB_NOTCH=1`: the island is its page's, as before the shell drew it.
pub fn web() -> bool {
    crate::switches::web_notch() == Some("1")
}

/// Whether the island's PAGE is wanted now: only as the whole island, with its switch. Natively
/// nothing does: not a notice, a permission, a limit, a paired Computer's chat, nor a call (the
/// call layer's, call.rs).
pub fn wants_page(web: bool) -> bool {
    web
}

/// The notch as the window's input sees it.
#[derive(Default)]
pub struct Notch {
    /// Where it shows in the window and takes the pointer, as placed last frame: the native
    /// capsule's own window, or its page's outline (what its page said, kept on the page's layer,
    /// surfaces.rs `Said`: it goes with the page).
    shown: Option<crate::motion::Rect>,
    /// What shows is the page's (it takes the pointer through the shell's window), not the capsule's.
    page_shows: bool,
    columns: Vec<(crate::front::Front, crate::motion::Rect)>,
    active_column: Option<crate::front::Front>,
    last_composer: Option<crate::composer::ComposerTarget>,
    /// The paired Computers' chats waiting for the person it was told last (P1b, `elsewhere`), by
    /// their qualified keys: a press on one of them, and only on them, brings it in front.
    pub elsewhere: Vec<String>,
    /// The island the shell draws: its engine and its window. Made at the first frame.
    pub(crate) native: Option<Native>,
    /// The link to the core is down (the event stream said so).
    unlinked: bool,
}

/// The island the shell draws itself.
pub(crate) struct Native {
    pub engine: engine::Engine,
    pub stage: window::Stage,
    /// What the last pass read of the window that no push tells: the chat in front, the paired
    /// Computers' chats, the network.
    read: Option<(String, Vec<String>, bool, bool)>,
    /// `CADREGA_NOTCH_SCENE`: when it is to be played, once.
    scene: Option<Instant>,
    /// What its window is to show, as the last frame decided it; and whether its window is being
    /// brought to it (after the frame: GPUI cannot open or close a window while drawing one).
    want: Option<Want>,
    syncing: bool,
}

/// What the island's window is to show: the capsule, where it sits, in which material, and
/// whether it moves at once (reduced motion, «Non disturbare»).
struct Want {
    shown: Option<engine::Shown>,
    seat: window::Seat,
    inks: view::Inks,
    glass: Option<f32>,
    squircle: bool,
    calm: bool,
    /// Its page draws the island now: the capsule's place is not the island's.
    page_draws: bool,
}

/// The most of the paired Computers' waiting chats told to the island at once.
const ELSEWHERE_MAX: usize = 8;
/// The most characters of a waiting chat's title and of its Computer's name told to the island,
/// the rest cut with «…»: under the contract's bounds in UTF-16 units (400 and 200,
/// packages/contracts/src/shell.ts `elsewhere`), whatever a Computer sends, since one past them
/// drops the island's whole context, not that list alone (the door's reading of P1b, I1). The
/// broker bounds both today (200 and 64): this does not rest on it.
const TITLE_MOST: usize = 200;
const NAME_MOST: usize = 100;

/// `text`, cut to `most` characters with «…» when longer.
fn clipped(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.to_string();
    }
    let mut out: String = text.chars().take(most - 1).collect();
    out.push('…');
    out
}

/// The paired Computers' chats waiting for the person (`Shell::notch_elsewhere`): of the Computers
/// read now and not hidden, the chats waiting and not archived, by qualified key, title and
/// Computer's name; not the chat in `front` while it is `seen`.
pub fn waiting_elsewhere(entries: &[crate::broker::model::ComputerEntry], hidden: impl Fn(&crate::front::Pin) -> bool, front: &str, seen: bool) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for entry in entries {
        if crate::paired::readable(entry).is_none() || hidden(&entry.pin) {
            continue;
        }
        for row in &entry.rows {
            if !entry.waiting.contains(&row.id) || entry.archived.contains(&row.id) {
                continue;
            }
            let Some(key) = crate::computer_helpers::qualify(&entry.pin, &row.id).map(|k| crate::front::Front::Chat(k).text()) else { continue };
            if seen && key == front {
                continue;
            }
            out.push((key, clipped(&row.title, TITLE_MOST), clipped(&entry.name, NAME_MOST)));
            if out.len() == ELSEWHERE_MAX {
                return out;
            }
        }
    }
    out
}

/// Whether the person sees the chat in front, for the island's list: the window in sight, no layer
/// over it (Settings, the overlay: the image viewer, ⌘K, a dialog: `over`, the island's own measure,
/// not `covered`, which other readers keep as it is), and not the Panoramica (the seventh and eighth
/// readings of the shell: a chat waiting in front was told nowhere while the person looked elsewhere).
pub fn front_seen(away: bool, over: bool, pano: bool) -> bool {
    !away && !over && !pano
}

/// «Apri» on the island's notice: a key it was told AND still among the chats waiting now (between
/// a catalog's change and the next frame, the list told is the one before: the seventh reading).
pub fn still_elsewhere(told: &[String], now: &[(String, String, String)], key: &str) -> bool {
    told.iter().any(|k| k == key) && now.iter().any(|(k, ..)| k == key)
}

impl Notch {
    pub(crate) fn column_press(&mut self, x: f32, y: f32) -> bool {
        let pressed = self.columns.iter().rev().find(|(_, r)| {
            x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
        });
        let Some((front, _)) = pressed else { return false };
        if self.active_column.as_ref() == Some(front) {
            return false;
        }
        self.active_column = Some(front.clone());
        true
    }

    /// Its shape in the window, while something shows: the capsule's, or its page's outline.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn shown_rect(&self) -> Option<crate::motion::Rect> {
        self.shown
    }

    /// Its page's outline in the window, while its page shows: where the shell's window hands the
    /// pointer to that page. None while the shell draws the island (its own window has the pointer).
    pub fn page_rect(&self) -> Option<crate::motion::Rect> {
        self.shown.filter(|_| self.page_shows)
    }

    /// Whether a point of the window is the island's to take: inside what shows now, never while
    /// nothing shows or it makes way.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn takes(&self, x: f32, y: f32) -> bool {
        self.shown.is_some_and(|r| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
    }

    /// Its page or the helper gone: nothing of the page shows, nothing is taken for it. The
    /// island the shell draws is not the helper's and stays as it is.
    pub fn reset(&mut self) {
        if self.page_shows || self.native.is_none() {
            self.shown = None;
        }
        self.page_shows = false;
        if self.native.is_none() {
            self.columns.clear();
            self.active_column = None;
            self.last_composer = None;
            self.elsewhere.clear();
        }
    }
}

/// Whether the notch makes way: a layer over the window is open, or a page shown says a menu or
/// a dialog of its own is open (its `occluded`, kept on its layer and gone with it).
pub fn makes_way(layer_open: bool, surfaces: &crate::surfaces::Surfaces) -> bool {
    layer_open || surfaces.occluding()
}

/// An outline the page could measure: finite, not empty. Anything else takes no pointer.
pub fn valid_shape(shape: Option<[f32; 4]>) -> Option<[f32; 4]> {
    shape.filter(|[x, y, w, h]| [*x, *y, *w, *h].iter().all(|v| v.is_finite()) && *w > 0. && *h > 0.)
}

/// Keep the entire expanded notice clear of the main chat's summary, whichever
/// child window opened first. Leave the usual centre alone when it already fits.
/// Under the card only while its tallest notice still fits above the column's bottom: a tall
/// floating card (a narrow column, a tab at full view) reaches the window's bottom margin, and a
/// notice under it would be out of the window. Then it goes beside the card while a notice's card
/// fits there, and otherwise stays at the column's top, over the card, never off screen.
fn clear_summary(column: crate::motion::Rect, card: crate::motion::Rect) -> crate::motion::Rect {
    use crate::poses::SUMMARY_GAP;
    let beside = card.x - column.x - SUMMARY_GAP;
    let y = card.y + card.h + SUMMARY_GAP;
    let under = column.y + column.h - y;
    if beside >= (column.w + W) / 2. {
        column
    } else if beside >= crate::layout::CHAT_MIN {
        crate::motion::Rect { w: beside, ..column }
    } else if under >= DROP + H {
        crate::motion::Rect { y, h: under, ..column }
    } else if beside >= view::CARD_LEAST + 2. * view::MARGIN {
        crate::motion::Rect { w: beside, ..column }
    } else {
        column
    }
}

/// NotificationAnchor: the current layout owns the horizontal center and the reserved top.
fn anchor(width: f32, column: Option<crate::motion::Rect>) -> ((f32, f32), f32) {
    let (left, span, top) = column.map_or((0., width, TOP), |r| (r.x, r.w, r.y.max(TOP)));
    let page = (span - 12.).clamp(1., W);
    ((left + (span - page) / 2., top), page)
}
/// The page's top: under the band (`HEADER`); 0 would put the island in it.
pub const TOP: f32 = crate::layout::HEADER;

/// Where the capsule sits for a place and a width of the island's page: centred on it, `DROP`
/// under its top, its line no wider than the column less its margins, its card never wider than
/// 340 nor narrower than a card reads while the column allows (anchor.ts `columnAnchor`,
/// Island.tsx `--sgi-max`, `--sgi-card`).
pub fn seat(at: (f32, f32), page: f32) -> window::Seat {
    let room = (page - 2. * view::MARGIN).max(view::MARK + 2.);
    let card = view::CARD_MOST.min((page - 2. * view::MARGIN).max(1.));
    window::Seat { centre: at.0 + page / 2., top: at.1 + DROP, room, card: view::CARD_LEAST.min(card).min(room) }
}

/// `CADREGA_NOTCH_SCENE`, read once.
fn scene() -> Option<&'static str> {
    static SCENE: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    SCENE.get_or_init(|| std::env::var("CADREGA_NOTCH_SCENE").ok().filter(|s| !s.is_empty())).as_deref()
}

/// A scene's name and how much later it plays (`name@ms`: an alert arriving over a menu or a dialog).
pub fn scene_parts(scene: &str) -> (&str, Duration) {
    let (name, at) = scene.split_once('@').unwrap_or((scene, ""));
    (name, at.parse::<f64>().ok().filter(|ms| ms.is_finite() && *ms > 0.).map_or(Duration::ZERO, |ms| Duration::from_secs_f64(ms / 1000.)))
}

/// Scenes for pictures and checks only (notch/scenes.ts): what the island shows in a state the
/// test core cannot reach by itself, played into the window's real queue.
pub fn play_scene(queue: &mut queue::Queue, name: &str, now: f64) {
    let ask = |queue: &mut queue::Queue| {
        let approval: Option<cadrega_core_client::Approval> = serde_json::from_value(json!({
            "id": "scene-ask", "conversationId": "scene-chat", "runId": "scene-run", "title": "Vuole eseguire un comando", "detail": "pnpm test --filter core",
            "options": [{ "id": "once", "label": "Consenti", "allow": true, "scope": "once" }],
        }))
        .ok();
        if let Some(approval) = approval {
            queue.push(bind::ask_activity(bind::ask_from_approval(&approval, "Refactor del core", Some("Claude".into()), false), Some("once".into())), now);
        }
    };
    let later = |queue: &mut queue::Queue, two: bool| {
        if two {
            queue.push(bind::later_activity(&derive::Reminder { chat: "scene-later-2".into(), title: "Rivedi il testo della pagina dei prezzi".into(), until: now - 3_600_000., note: None }), now);
        }
        queue.push(bind::later_activity(&derive::Reminder { chat: "scene-later".into(), title: "Migrazione dello schema v16".into(), until: now - 60_000., note: Some("Riprendere dagli indici mancanti".into()) }), now);
    };
    match name {
        "notice" => {
            let data = model::NoticeData {
                topic: "limit-reached".into(),
                provider: Some("Claude".into()),
                title: "Limite d'uso raggiunto".into(),
                short: Some("Claude fermo fino alle 18:40".into()),
                body: Some("Si azzera alle 18:40. Le chat su Claude aspettano fino ad allora.".into()),
                badge: Some("18:40".into()),
                ..model::NoticeData::default()
            };
            queue.push(bind::notice_activity(data, None, None, vec![Action::new("providers", "Provider", Act::OpenProviders(None)).primary()]), now);
        }
        "ask" => ask(queue),
        "call" => {
            let data = model::CallData { phase: model::CallPhase::Live, title: "Isola dinamica".into(), started_at: Some(now - 74_000.), ended_at: None };
            queue.push(bind::call_activity("scene-call", data.clone(), true, Some(&model::CallData { phase: model::CallPhase::Connecting, ..data })), now);
        }
        "two" => {
            ask(queue);
            queue.push(bind::update_activity(&derive::ProviderUpdate { provider: "codex".into(), label: "Codex".into(), installed: "0.169.1".into(), latest: "0.170.0".into(), via: "cli".into() }), now);
        }
        "later" => later(queue, false),
        "later-two" => later(queue, true),
        _ => {}
    }
}

/// How much «Concedi» gives a tree, as its Orchestra rows offer it (orchestraSpend.tsx
/// `moreBudget`, orchestraChats.tsx `moreChats`): the budget's own size again, at least $5, in
/// whole dollars; or what the setting gives a tree in chats, at least 8. None for chats with no
/// tree to read.
pub fn more_amount(tree: Option<&Value>, budget: bool, root_budget: Option<f64>, root_more: Option<f64>) -> Option<f64> {
    let number = |of: &str, key: &str| tree.and_then(|t| t.get(of)).and_then(|o| o.get(key)).and_then(Value::as_f64);
    if budget {
        let limit = number("budget", "limit").unwrap_or(root_budget.unwrap_or(0.) + root_more.unwrap_or(0.));
        let more = number("budget", "more").or(root_more).unwrap_or(0.);
        return Some((limit - more).round().clamp(5., 100000.));
    }
    Some((number("chats", "limit")? - number("chats", "more").unwrap_or(0.)).clamp(8., 500.))
}

/// The clock the island counts by: the wall's, in milliseconds, as the core's dates are.
fn wall() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.)
}

/// What both islands read of the window each frame: where they sit, the chat in front, whether
/// the window is out of sight, whether they make way.
struct Sitting {
    at: (f32, f32),
    page: f32,
    front: String,
    away: bool,
    quiet: bool,
}

impl Shell {
    /// The page's outline. Only the notch's own page says it (`from`, unwired of its generation:
    /// a page of an earlier generation is dropped by the wire, helper.rs `unwire`).
    pub(crate) fn notch_request(&mut self, from: &str, shape: Option<[f32; 4]>, revision: Option<u64>, cx: &mut Context<Self>) {
        if from != NOTCH {
            return;
        }
        if self.surfaces.say(NOTCH, |said| {
            if revision.is_none_or(|r| r >= said.outline_revision) {
                said.shape = valid_shape(shape);
                said.outline_revision = revision.unwrap_or_default();
            }
        }) {
            cx.notify();
        }
    }

    /// The paired Computers' chats waiting for the person (the broker's `waiting`: an approval, a
    /// question, an Orchestra ask), by qualified key, title and Computer's name: only Computers this
    /// window reads now (`readable`), not hidden from the sidebar, their chats not archived; and not
    /// the chat in front while the person sees it (`front_seen`). With the single-window switch off
    /// there is no broker, and none.
    pub(crate) fn notch_elsewhere(&self, away: bool) -> Vec<(String, String, String)> {
        waiting_elsewhere(self.paired_entries(), |pin| self.sidebar.computers.is_hidden(pin), &self.current.text(), front_seen(away, self.modal(), self.pano_is_open()))
    }

    /// «Apri» on a paired Computer's chat waiting for the person (P1b): only a chat the island was
    /// told (`notch_elsewhere`), by its qualified key, and still waiting now (`still_elsewhere`:
    /// the list told may be a frame old). Said, for a check to tell the press from what follows
    /// (passo1 `p1b-island`).
    pub(crate) fn notch_open_elsewhere(&mut self, key: &str, cx: &mut Context<Self>) {
        let now = self.notch_elsewhere(self.sight == Some(false));
        match crate::front::Front::parse(key).filter(|f| f.paired().is_some() && still_elsewhere(&self.notch.elsewhere, &now, key)) {
            Some(front) => {
                eprintln!("notch: «Apri» for {key}: brought in front");
                self.go_to(front, 1., 0., cx)
            }
            None => eprintln!("notch: «Apri» for a chat it was not told: nothing comes in front"),
        }
    }

    /// The core's stream said something: the island reads again at the next frame, and keeps what
    /// only the stream tells (the usage, the accounts' needs, the providers' versions, a change of
    /// Settings › Notifiche, the link itself).
    pub(crate) fn notch_heard(&mut self, event: &cadrega_core_client::StreamEvent) {
        use cadrega_core_client::{Push, StreamEvent};
        match event {
            StreamEvent::Opened { .. } => self.notch.unlinked = false,
            StreamEvent::Lost(_) => self.notch.unlinked = true,
            StreamEvent::Push(_) => {}
        }
        if web() {
            return;
        }
        let native = self.notch_native();
        match event {
            StreamEvent::Push(Push::Usage(value)) => native.engine.pushed("usage", value),
            // The accounts changed: what they need comes with it, and only then (the core tells
            // it again only when it changes after), so an account turned off takes its notice away.
            StreamEvent::Push(Push::Accounts { needs }) => native.engine.pushed("accounts", &needs.as_ref().map_or(Value::Null, |needs| json!({ "needs": needs }))),
            StreamEvent::Push(Push::Reset) => native.engine.pushed("reset", &Value::Null),
            StreamEvent::Push(Push::Other { kind, value }) => native.engine.pushed(kind, value),
            _ => native.engine.dirty = true,
        }
    }

    /// A bootstrap read: the usage it carries is the island's from the start (the web build's
    /// client sets it from the bootstrap too), so a limit is said with its account's name and its
    /// window before the first push of the usage. None in the bootstrap: what it had is kept.
    pub(crate) fn notch_bootstrapped(&mut self, usage: Option<Value>) {
        let Some(usage) = usage.filter(|usage| !usage.is_null()) else { return };
        if web() {
            return;
        }
        self.notch_native().engine.pushed("usage", &usage);
    }

    /// Where the island sits now, and what it is told of the window: the column in front (the
    /// chat's, or a side chat's when its composer was used last), the chat there, the window's
    /// sight, a layer or a menu under it.
    fn notch_sitting(&mut self) -> Sitting {
        let away = self.sight == Some(false);
        // A menu or a modal confirmation under it (a layer over the window, or a page's own that
        // it reports): it makes way, and takes no click (review, 18 November).
        let menu = self.sidebar.menu.open_key().is_some() || self.panel.tabs_menu.is_open() || self.panel.menu.is_some()
            || self.sidebar.cards.anchor().is_some();
        let quiet = makes_way(self.overlay.is_some() || menu, &self.surfaces);
        // A page of this Mac's: the chat in front by its local id, none for a paired Computer's (S1).
        let (frame, panel) = self.frame_for(&self.current);
        let regions = frame.regions();
        self.notch.columns.clear();
        if !self.pano_showing() && self.settings.is_none() {
            if let Some(rect) = regions.chat.or_else(|| (panel.active.as_deref() == Some(crate::model::CHAT_TAB)).then_some(regions.workspace)) {
                self.notch.columns.push((self.current.clone(), rect));
            }
            if let Some(side) = &self.side.place && let Some(chat) = crate::front::Front::here(&side.chat) {
                self.notch.columns.push((chat, side.body));
            } else if let Some(binding) = self.side_binding(&self.current) && let Some(rect) = regions.body {
                self.notch.columns.push((crate::front::Front::Chat(binding.target), rect));
            }
        }
        if self.keyboard_follow.composer != self.notch.last_composer {
            self.notch.last_composer = self.keyboard_follow.composer.clone();
            if let Some((focused, _)) = self.notch.columns.iter().find(|(front, _)| self.notch.last_composer.as_ref() == Some(&crate::composer::host::target(front))) {
                self.notch.active_column = Some(focused.clone());
            }
        }
        let active = self.notch.columns.iter().find(|(front, _)| Some(front) == self.notch.active_column.as_ref())
            .or_else(|| self.notch.columns.iter().find(|(front, _)| self.keyboard_follow.composer.as_ref() == Some(&crate::composer::host::target(front))))
            .or_else(|| self.notch.columns.first());
        self.notch.active_column = active.map(|(front, _)| front.clone());
        let column = active.map(|(front, rect)| if front == &self.current {
            self.panel.summary.shown_rect().map_or(*rect, |card| clear_summary(*rect, card))
        } else {
            crate::motion::Rect { y: rect.y + front.here_chat().map_or(0., |id| self.side_header_height(id)), ..*rect }
        });
        let (at, page) = anchor(self.frame.width, column);
        let front = active.and_then(|(front, _)| front.local()).unwrap_or_default().to_string();
        Sitting { at, page, front, away, quiet }
    }

    /// Each frame: the island where it sits. The shell draws it; its page is placed only as the
    /// whole island with `CADREGA_WEB_NOTCH=1` (a call is the call layer's, call.rs).
    pub(crate) fn place_notch(&mut self, view: id, window: &mut Window, cx: &mut Context<Self>) {
        let web = web();
        let held = self.surfaces.has(NOTCH);
        let page = wants_page(web);
        if web && self.core.is_some() && !self.helper.was_started() {
            // The island's page is the island: the helper is asked for as soon as it has something to say.
            let away = !self.in_sight();
            let seen = front_seen(away, self.modal(), self.pano_is_open());
            let front = self.current.local().filter(|_| seen);
            let notice = self.model.as_ref().is_some_and(|model| model.state.approvals.iter().any(|a| Some(a.conversation_id.as_str()) != front));
            if notice || !self.notch_elsewhere(away).is_empty() {
                self.helper.demand();
            }
        }
        let sitting = self.notch_sitting();
        if page {
            self.place_notch_page(view, &sitting, web);
        } else {
            if held {
                self.surfaces.close(&self.helper, NOTCH);
            }
            if self.notch.page_shows {
                self.notch.page_shows = false;
                self.notch.shown = None;
            }
        }
        if web {
            return;
        }
        // While its page draws the island, the capsule keeps still, out of sight.
        let page_draws = page && self.surfaces.is_ready(NOTCH);
        self.place_notch_native(&sitting, page_draws, window, cx);
    }

    /// The island's page at the top centre, told the chat in front and the window's sight
    /// (`/?surface=notch`): the whole island with `CADREGA_WEB_NOTCH=1`.
    fn place_notch_page(&mut self, view: id, sitting: &Sitting, web: bool) {
        if self.core.is_none() || (web && !self.helper.is_up()) {
            self.notch.reset();
            return;
        }
        self.surfaces.open(&self.helper, NOTCH, SurfaceQuery::Notch, (W, H));
        // Its outline as its page said it: none from a page made again until it says it.
        let said = self.surfaces.said(NOTCH).shape;
        let (away, quiet) = (sitting.away, sitting.quiet);
        let mut notch = json!({ "front": if away { "" } else { sitting.front.as_str() }, "away": away, "quiet": quiet,
            "outlineRevision": self.surfaces.said(NOTCH).outline_revision });
        // P1b: the paired Computers' chats that wait for the person (an approval, a question), by
        // title and Computer, which a press brings in front here; none for one in front and seen.
        let elsewhere = self.notch_elsewhere(away);
        let keys: Vec<String> = elsewhere.iter().map(|(key, ..)| key.clone()).collect();
        // Said when it changes, for a check to read from the log (passo1 `p1b-island`).
        if keys != self.notch.elsewhere {
            eprintln!("notch: tells the island {} paired chat(s) waiting: {}", keys.len(), keys.join(" "));
        }
        self.notch.elsewhere = keys;
        notch["elsewhere"] = Value::Array(elsewhere.into_iter().map(|(key, title, computer)| json!({ "key": key, "title": title, "computer": computer })).collect());
        // For pictures and checks only: a scene the page plays into its island (notch/scenes.ts).
        if let Some(scene) = scene().filter(|_| web) {
            notch["scene"] = json!(scene);
        }
        // `context` sends only what changed: the chat in front and the sight change seldom.
        // The mode, as the activity popover is told it: the page reads its appearance again when it
        // changes, and the island takes the theme's colours in it.
        let theme = if self.theme.mode == crate::kit::css::Mode::Light { "light" } else { "dark" };
        self.surfaces.context(&self.helper, NOTCH, json!({ "notch": notch, "visible": true, "theme": theme }));
        if view.is_null() {
            return;
        }
        let ready = self.surfaces.is_ready(NOTCH);
        // Drawn only while its island shows: at rest the page is placed clear, so nothing of it
        // is composited and the repaint net does not watch a page that draws nothing.
        let showing = ready && !quiet && said.is_some();
        let (at, page_width) = (sitting.at, sitting.page);
        let place = crate::surfaces::Place {
            size: (page_width, H),
            at,
            scale: 1.,
            opacity: if showing { 1. } else { 0. },
            radius: 0.,
            top: true,
            z: Z,
            cut: 0.,
            hole: None,
            window: None,
        };
        self.surfaces.place(view, &self.helper, NOTCH, place);
        let shape = said.filter(|_| ready && !quiet);
        // An empty list takes nothing: a page with nothing shown, or making way, is clicked through everywhere.
        self.surfaces.set_takes(NOTCH, Some(shape.into_iter().collect()));
        self.notch.shown = shape.map(|[x, y, w, h]| crate::motion::Rect { x: at.0 + x, y: at.1 + y, w, h });
        self.notch.page_shows = self.notch.shown.is_some();
    }

    /// The island the shell draws: read again when something changed, moved to now, and its
    /// capsule placed in its own window. No page, no helper: it shows with none at all.
    fn place_notch_native(&mut self, sitting: &Sitting, page_draws: bool, window: &mut Window, cx: &mut Context<Self>) {
        let now = wall();
        online::watch(cx);
        self.notch_native();
        // Its requests leave once there is a core to send them to (the window's own link to it).
        let can_send = self.model.is_some() || self.core.is_none();
        // The paired Computers' chats waiting, said to the log when the list changes (passo1 `p1b-island`).
        let elsewhere = self.notch_elsewhere(sitting.away);
        let keys: Vec<String> = elsewhere.iter().map(|(key, ..)| key.clone()).collect();
        if keys != self.notch.elsewhere {
            eprintln!("notch: tells the island {} paired chat(s) waiting: {}", keys.len(), keys.join(" "));
            self.notch.elsewhere = keys.clone();
        }
        let front = if sitting.away { String::new() } else { sitting.front.clone() };
        let (online, linked) = (online::up(), !self.notch.unlinked);
        let read = (front.clone(), keys, online, linked);
        let reminders_now = self.now();
        let remote = crate::core::window().is_some();
        let reduced = crate::motion::reduced_cached();
        let (glass, squircle) = (self.theme.glass.menus.map(|g| g.blur), self.theme.corners == crate::kit::style::Corners::Squircle);
        let inks = view::Inks::of(&self.theme);
        let Some(native) = self.notch.native.as_mut() else { return };
        native.engine.take_closed();
        if native.scene.is_some_and(|at| at <= Instant::now()) {
            native.scene = None;
            play_scene(&mut native.engine.queue, scene_parts(scene().unwrap_or_default()).0, now);
        }
        if native.engine.feed_due(now) || native.read.as_ref() != Some(&read) {
            native.read = Some(read);
            let none: (Vec<cadrega_core_client::Conversation>, Vec<cadrega_core_client::Approval>) = Default::default();
            let (conversations, approvals) = self.model.as_ref().map_or((none.0.as_slice(), none.1.as_slice()), |m| (m.state.conversations.as_slice(), m.state.approvals.as_slice()));
            // «Ricordamelo» reads the sidebar's document; a window on another Computer says none.
            let (reminders, reminder_next) = match self.model.as_ref().and_then(|m| m.sidebar.as_ref()).filter(|_| !remote && crate::sidebar::later::offered()) {
                Some(state) => derive::reminders(conversations, state, reminders_now),
                None => (Vec::new(), None),
            };
            // The next one to come, on the island's own clock (a scene's sidebar has its own).
            let reminder_next = reminder_next.map(|next| next - reminders_now + now);
            let elsewhere: Vec<derive::ElsewhereChat> = elsewhere.into_iter().map(|(key, title, computer)| derive::ElsewhereChat { key, title, computer }).collect();
            native.engine.feed(&engine::Feed { now, front: &front, conversations, approvals, online, linked, elsewhere: &elsewhere, reminders: &reminders, reminder_next }, !page_draws);
        }
        native.engine.step(now, sitting.away || page_draws, sitting.quiet);
        let place = seat(sitting.at, sitting.page);
        let shown = if page_draws { None } else { native.engine.shown(now, Some(place.room)) };
        let live = shown.as_ref().map(|s| (s.mark.ring.as_ref().is_some_and(|r| r.running), s.kind == model::Kind::Call));
        let calm = reduced || native.engine.calm(now);
        // Its window follows after this frame, and only while there is one or something to show.
        let staged = shown.is_some() || native.stage.is_open();
        native.want = Some(Want { shown, seat: place, inks, glass, squircle, calm, page_draws });
        if staged && !std::mem::replace(&mut native.syncing, true) {
            cx.defer_in(window, |shell, window, cx| shell.notch_stage(window, cx));
        }
        let effects = if can_send { native.engine.take_effects() } else { Vec::new() };
        // What only time moves: an alert's turn, a notice's life, a reminder to come; the ring's
        // steps and a call's seconds while they show. Nothing is armed with nothing to wait for.
        let mut wake = native.engine.wake_at(now);
        if let Some((ring, call)) = live {
            let beat = if ring { Some(now + 100.) } else if call { Some(now + 1000. - now % 1000.) } else { None };
            wake = [wake, beat].into_iter().flatten().min_by(f64::total_cmp);
        }
        let again = native.engine.dirty;
        if !page_draws && !staged {
            self.notch.shown = None;
            self.notch.page_shows = false;
        }
        for effect in effects {
            self.notch_send(effect, cx);
        }
        if again {
            window.request_animation_frame();
        } else if let Some(wait) = wake.filter(|at| *at > now).and_then(|at| crate::refresh::wait_ms(at - now)) {
            crate::refresh::ambient_in(window, cx, "notch", Instant::now() + wait, |_: &mut Shell, cx| cx.notify());
        }
    }

    /// The island's window brought to what the last frame decided: opened where the capsule sits,
    /// moved and sized towards what it shows, told what to draw; or closed. Its outline's motion
    /// asks for the next frame while it lasts, and for none once it rests.
    fn notch_stage(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let shell = cx.entity().downgrade();
        let Some(native) = self.notch.native.as_mut() else { return };
        native.syncing = false;
        let Some(want) = native.want.take() else { return };
        let (rect, moving) = native.stage.place(want.shown, want.seat, &want.inks, want.glass, want.squircle, want.calm, shell.clone(), window, cx);
        if rect.is_some() {
            native.engine.drawn();
        }
        // Its window gone from under the pointer: time runs again.
        if !native.stage.is_open() {
            native.engine.pointer(false, wall());
        }
        let again = moving || native.engine.dirty;
        if !want.page_draws && (self.notch.shown != rect || self.notch.page_shows) {
            self.notch.shown = rect;
            self.notch.page_shows = false;
        }
        if again {
            window.on_next_frame(move |_, cx| {
                let _ = shell.update(cx, |_, cx| cx.notify());
            });
        }
    }

    /// The island the shell draws, made at its first use: with the core's ledger when there is a
    /// core to ask (each occurrence said once on the Mac), without for a staged scene.
    ///
    /// The window draws before the core is known (`CoreReady` comes after the first frames): an
    /// engine made then has no ledger, and would keep none all session (no settings read, no
    /// «Non disturbare», no limits, no updates, no claims). Once there is a core it is made again
    /// with one, its window kept; a scene keeps the engine it plays into.
    fn notch_native(&mut self) -> &mut Native {
        let receipts = self.core.is_some();
        if receipts && scene().is_none() && let Some(native) = self.notch.native.as_mut().filter(|n| !n.engine.receipts()) {
            native.engine = engine::Engine::new(true, uuid::Uuid::new_v4().to_string());
            native.read = None;
        }
        self.notch.native.get_or_insert_with(|| Native { engine: engine::Engine::new(receipts, uuid::Uuid::new_v4().to_string()), stage: window::Stage::default(), read: None, scene: scene().map(|s| Instant::now() + scene_parts(s).1), want: None, syncing: false })
    }

    /// A request of the island's engine, sent to the core; its answer goes back to the engine.
    fn notch_send(&mut self, effect: engine::Effect, cx: &mut Context<Self>) {
        let Some(client) = self.model.as_ref().filter(|_| self.core.is_some()).map(|m| m.client.clone()) else {
            self.notch_reply(effect.id, Err("no core".into()), cx);
            return;
        };
        let id = effect.id;
        match effect.what {
            engine::Wanted::Call { method, params } => {
                let call = client.call(method, params);
                cx.spawn(async move |this, cx| {
                    let result = call.await.map_err(|e| e.to_string());
                    let _ = this.update(cx, |shell, cx| shell.notch_reply(id, result, cx));
                })
                .detach();
            }
            engine::Wanted::More { root, budget } => {
                let (own, more) = self.model.as_ref().and_then(|m| m.state.conversations.iter().find(|c| c.id == root)).map_or((None, None), |c| (c.orchestra_budget, c.orchestra_budget_more));
                let call = client.call("orchestra.chats", json!({ "conversationId": root }));
                cx.spawn(async move |this, cx| {
                    let tree = call.await.ok().and_then(|answer| answer.get("tree").cloned()).filter(|tree| !tree.is_null());
                    let amount = more_amount(tree.as_ref(), budget, own, more);
                    let _ = this.update(cx, |shell, cx| shell.notch_reply(id, Ok(json!({ "amount": amount })), cx));
                })
                .detach();
            }
        }
    }

    fn notch_reply(&mut self, effect: u64, result: Result<Value, String>, cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.engine.reply(effect, result, wall());
            cx.notify();
        }
    }

    /// The network changed, or something else the island reads outside the core's stream.
    pub(crate) fn notch_look_again(&mut self, cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.engine.dirty = true;
            cx.notify();
        }
    }

    /// Its view laid its content out: the outline moves towards it.
    pub(crate) fn notch_measured(&mut self, size: (f32, f32), cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.stage.measured(size);
            cx.notify();
        }
    }

    /// The pointer came onto the capsule, or left it: time stands still under it.
    pub(crate) fn notch_pointer(&mut self, on: bool, cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.engine.pointer(on, wall());
            cx.notify();
        }
    }

    /// A press on the capsule's body: its card opens, or closes.
    pub(crate) fn notch_toggle(&mut self, cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.engine.toggle(wall());
            cx.notify();
        }
    }

    /// «+N»: the next one waiting comes in front.
    pub(crate) fn notch_next(&mut self, cx: &mut Context<Self>) {
        if let Some(native) = self.notch.native.as_mut() {
            native.engine.next(wall());
            cx.notify();
        }
    }

    /// A press in the shell's window (beside the island, which is a window of its own): an open
    /// card goes back to its pill.
    pub(crate) fn notch_outside_press(&mut self, cx: &mut Context<Self>) {
        if self.notch.native.as_mut().is_some_and(|native| native.engine.outside(wall())) {
            cx.notify();
        }
    }

    /// A button of the capsule pressed, as it was drawn: the engine decides whether it still
    /// stands for what it showed (the same occurrence, the same face, armed where it answers),
    /// and what runs is done here, through the calls the rest of the window makes.
    pub(crate) fn notch_press(&mut self, id: &str, seq: u64, drawn: &Action, slot: engine::Slot, cx: &mut Context<Self>) {
        let Some(native) = self.notch.native.as_mut() else { return };
        let act = native.engine.press(id, seq, drawn, slot, wall());
        cx.notify();
        if let Some(act) = act {
            self.notch_act(act, cx);
        }
    }

    /// What a button of the island does in this window (notch/actions.ts): `approval.resolve` as
    /// the chat's card, «Concedi» as Orchestra's rows, `voice.stop` as the composer, a reminder
    /// taken or put off as the sidebar's menus; a chat brought in front, Settings opened.
    pub(crate) fn notch_act(&mut self, act: Act, cx: &mut Context<Self>) {
        use cadrega_sidebar::SidebarOp;
        let now = self.now();
        match act {
            Act::None => {}
            Act::Open(chat) => {
                if let Some(front) = crate::front::Front::here(&chat) {
                    self.later_brought(&front);
                    self.go_to(front, 1., 0., cx);
                }
            }
            Act::OpenElsewhere(key) => self.notch_open_elsewhere(&key, cx),
            Act::OpenLater(chat) => {
                if let Some(front) = crate::front::Front::here(&chat) {
                    self.go_to(front, 1., 0., cx);
                }
                self.sidebar_event(crate::sidebar::Event::Arrange(SidebarOp::TakeLater { id: chat, at: now }), cx);
            }
            Act::TakeLater(chat) => self.sidebar_event(crate::sidebar::Event::Arrange(SidebarOp::TakeLater { id: chat, at: now }), cx),
            Act::PutOff(chat) => self.sidebar_event(crate::sidebar::Event::Arrange(SidebarOp::RemindChat { id: chat, until: Some(now + bind::LATER_PUT_OFF), at: now }), cx),
            Act::Resolve { approval, allow, option } => {
                // The approval's own chat and run, as it stands now (`approvalSubject`).
                let open = self.model.as_ref().and_then(|m| m.state.approvals.iter().find(|a| a.id == approval));
                let mut params = json!({ "conversationId": open.map_or("", |a| a.conversation_id.as_str()), "runId": open.map_or("", |a| a.run_id.as_str()), "id": approval, "allow": allow });
                if let Some(option) = option {
                    params["optionId"] = json!(option);
                }
                self.orchestra_command("approval.resolve", params, cx);
            }
            Act::OpenProviders(account) => self.open_settings(Some(account.map_or_else(|| "providers".to_string(), |account| format!("providers/{account}"))), cx),
            Act::StopVoice(chat) => self.orchestra_command("voice.stop", json!({ "conversationId": chat }), cx),
            Act::Deliver { chat, resume, since } => {
                // Only the held answers it was said for: the same since, and still paused or not.
                let current = self.model.as_ref().and_then(|m| m.state.conversations.iter().find(|c| c.id == chat));
                let Some((held, turn)) = current.and_then(|c| Some((c.orchestra_held.as_ref()?, c.last_turn_id.clone()))) else { return };
                if Some(js_number(held.since)) != since || (held.reason == "paused") != resume {
                    return;
                }
                if resume {
                    self.orchestra_command("orchestra.resume", json!({ "conversationId": chat }), cx);
                } else {
                    // The turn it was held for, when the chat says one; none named otherwise, never `null`.
                    let mut params = json!({ "conversationId": chat });
                    if let Some(turn) = turn {
                        params["turnId"] = json!(turn);
                    }
                    self.orchestra_command("orchestra.deliver", params, cx);
                }
            }
            Act::AllowMore { root, budget, amount } => {
                let params = if budget { json!({ "conversationId": root, "budget": amount }) } else { json!({ "conversationId": root, "chats": amount }) };
                self.orchestra_command("orchestra.more", params, cx);
            }
            Act::Mute(cycle) => self.orchestra_command("notifications.settings.patch", json!({ "patch": { "mute": { "add": [cycle.json()], "remove": [] } } }), cx),
        }
    }
}
