//! The sidebar, drawn natively (docs/shell.md, "The sidebar"): New Chat and Immagini, the
//! Bots when they live here, Pinned, the Projects/Activity switch and its tools, the groups
//! and their rows, the footer. What it shows and in what order is crates/sidebar's (the web
//! build's logic, checked against it); this module draws it as Sidebar.tsx, SidebarGroups.tsx
//! and sidebar.css do, with the kit, keeps what is the sidebar's own (pages shown, the view
//! switch's motion, a gesture in progress, hover cards and menus), and says the rest as an
//! `Event`, which `Shell::sidebar_event` carries out.
//!
//! The arrangement (pins, archive, folds, the view, width, put away) changes through
//! `arrange`: here at once, then at the core as `sidebar.apply`.
mod arrangement;
pub(crate) use arrangement::refusal_word;
pub mod bots;
pub mod folds;
pub mod computer_mark;
pub mod marks;
pub mod marquee;
pub mod merged;
mod memo;
pub mod project_drag;
pub mod run_patterns;
pub mod cards;
pub mod deck;
pub mod end;
pub mod flip;
pub(crate) mod later;
pub mod motion;
pub mod menu;
pub mod orchestra;
mod reading;
#[cfg(test)]
mod artifacts_test;
#[cfg(test)]
mod bot_frames_test;
pub mod rows;
pub mod style;
pub mod timing;

pub use arrangement::{arrange, receive};

use crate::kit::edges::{Edges, edged};
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::model::Model;
use crate::motion::Rect;
use crate::shell::Shell;
use cadrega_core_client::{Conversation, SidebarFilter, SidebarGroupBy, SidebarState};
use cadrega_sidebar::{Replica, SidebarOp, SidebarStop, Variant, ViewPatch, attention, filter_label};
use gpui::{
    AnyElement, App, Bounds, ClickEvent, Context, ElementId, Hsla, InteractiveElement, IntoElement, ParentElement, Pixels, ScrollHandle, ScrollWheelEvent,
    SharedString, StatefulInteractiveElement, Styled, Window, canvas, div, linear_color_stop, linear_gradient, prelude::FluentBuilder, px,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use style::{Marks, kind, metrics as m, text_width};
use crate::tips::{Tip, tipped};

/// The key that opens Artefatti (⌥⌘A, app.rs `Artifacts`), as the palette shows it.
pub const ARTIFACTS_KEYS: [&str; 3] = ["⌥", "⌘", "A"];

/// What the sidebar asks of the window.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    /// A chat or a Bot to the front.
    Select(String),
    NewBot(crate::front::Computer),
    /// The new chat's page, in a folder when one is given.
    NewChat(Option<String>),
    RevealProject {source:crate::launcher::MatchFrom, target:crate::launcher::MatchFrom},
    Launch {computer:crate::front::Computer, incarnation:Option<String>, intent:crate::launcher::Intent},
    /// A new chat without a project (Recents).
    NewRecent,
    /// The Immagini page, in the new chat's place.
    Imagine,
    /// The Artefatti page (Artefatti v3: every canvas, page, widget and media), in the new chat's
    /// place; never together with Immagini.
    Artifacts,
    /// A change to the arrangement: here, then at the core.
    Arrange(SidebarOp),
    /// ⌘B: the sidebar away, or back.
    ToggleSidebar,
    /// Settings, at a section ("" where it opens).
    Settings(&'static str),
    StartUpdate,
    CancelUpdate,
    RestartToUpdate,
    DismissUpdate(String),
    /// A window-wide layer of the overlay surface: search, a new Bot, a rename…
    Overlay(serde_json::Value),
    /// A folder to start a chat in, from the system's panel.
    AddProject,
    /// The usage's menu (UsageMenu.tsx), under the usage button in sight.
    Usage,
    /// A paired Computer's chat to the front: through `Shell::go_to` alone, never this Mac's
    /// `select_chat` (no read mark, no workspace write).
    SelectPaired(crate::front::ChatKey),
    /// A change to this window's own presentation of the Computers (computers_view.rs).
    Present(crate::computers_view::Present),
    /// A paired Computer's fork family shown open or folded here: this window's memory.
    OpenThere { pin: crate::front::Pin, root: String, open: bool },
    /// A paired Computer that cannot be read now looked at now (its group's header pressed).
    Try(crate::front::Pin),
}

/// A view change sliding the lists sideways (`switchView` in Sidebar.tsx).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Slide {
    /// What the list leaving shows.
    from: later::Shown,
    /// 1: the new list comes in from the right.
    dir: f32,
    /// How far it had come when it began (a switch back during a switch starts from where both
    /// lists are drawn), and when.
    from_p: f32,
    at: Instant,
}

impl Slide {
    /// How far the lists have come, 0 to 1, on the guideline's curve, in the part of 220 ms the
    /// rest of the way takes.
    fn progress(&self, now: Instant) -> f32 {
        let left = 1. - self.from_p;
        if left <= 0. {
            return 1.;
        }
        let t = now.saturating_duration_since(self.at).as_secs_f32() / (motion::times::SLIDE.as_secs_f32() * left);
        self.from_p + left * crate::motion::bezier(motion::EASE, t.min(1.))
    }

    /// The slide from the view shown (`shown`) to `to`, from where the lists are drawn when one
    /// is under way (`running`): back to the list leaving, both turn round where they are (the
    /// one coming back is where the leaving one is); on to a third view, the list most in sight
    /// leaves from where it is drawn and the new one comes in where the other was. Only going
    /// on the same way past halfway, or back the other way before it, the list in sight starts
    /// from its place (at most half a list away): two lists are drawn, never three.
    fn toward(running: Option<&Slide>, shown: later::Shown, to: later::Shown, now: Instant) -> Slide {
        let dir_of = |a: later::Shown, b: later::Shown| if b.rank() > a.rank() { 1. } else { -1. };
        let Some(s) = running.filter(|s| s.progress(now) < 1.) else {
            return Slide { from: shown, dir: dir_of(shown, to), from_p: 0., at: now };
        };
        let p = s.progress(now);
        if s.from == to {
            return Slide { from: shown, dir: -s.dir, from_p: 1. - p, at: now };
        }
        // Where the list most in sight is drawn, as a share of a list's width.
        let (from, offset) = if p < 0.5 { (s.from, -s.dir * p) } else { (shown, s.dir * (1. - p)) };
        let dir = dir_of(from, to);
        Slide { from, dir, from_p: (-offset / dir).clamp(0., 1.), at: now }
    }
}
/// How often the run dots move on while nothing else asks for frames: 30 a second.
const DOTS_EVERY: Duration = Duration::from_millis(33);

/// Two fingers sideways over the list: one stop toward «Per dopo» on the right, toward Projects
/// on the left (`cadrega_sidebar::sidebar_step`). The first few points decide; the rest of that
/// gesture and its momentum are spent.
const SWIPE_DISTANCE: f32 = 12.;

pub(crate) type Placed = Rc<RefCell<HashMap<String, Bounds<Pixels>>>>;

#[derive(Debug, PartialEq)]
pub enum UpdatePhase {
    Available,
    Downloading { progress: Option<u8>, downloaded: u64, total: Option<u64> },
    Verifying,
    Ready { staged_path: String },
    ReadyToRestart,
    Installing,
    Error(String),
}

impl UpdatePhase {
    fn dismissible(&self) -> bool {
        matches!(self, Self::Available | Self::ReadyToRestart | Self::Error(_))
    }
}

pub struct AppUpdateBanner {
    pub version: String,
    pub url: String,
    pub asset_url: Option<String>,
    pub sha256_url: Option<String>,
    pub phase: UpdatePhase,
    pub can_self_update: bool,
    pub verified: Option<crate::update::VerifiedUpdate>,
    /// A ready push and its RPC reply describe the same archive.
    pub verification: Option<(String, String)>,
    fill_from: Option<(Instant, f32)>,
}

impl AppUpdateBanner {
    pub fn read(status: &serde_json::Value) -> Option<Self> {
        let version = status["latestVersion"].as_str()?;
        let url = status["releaseUrl"].as_str()?;
        let releases = "https://github.com/Vitali115/Cadrega/releases/";
        if status["available"] != true || status["dismissedVersion"] == version || version.is_empty() || version.len() > 64
            || !url.starts_with(releases) || !url::Url::parse(url).ok()?.as_str().starts_with(releases) {
            return None;
        }
        let phase = match status["phase"].as_str() {
            Some("downloading") => UpdatePhase::Downloading {
                progress: status["progress"].as_u64().map(|n| n.min(100) as u8),
                downloaded: status["downloadedBytes"].as_u64().unwrap_or_default(),
                total: status["totalBytes"].as_u64(),
            },
            Some("verifying") => UpdatePhase::Verifying,
            Some("ready") => UpdatePhase::Ready { staged_path: status["stagedPath"].as_str()?.into() },
            Some("installing") => UpdatePhase::Installing,
            Some("error") => UpdatePhase::Error(status["error"].as_str().unwrap_or_else(|| cadrega_i18n::t("common.update.checkFailed")).into()),
            Some("available") | None => UpdatePhase::Available,
            _ => return None,
        };
        Some(Self {
            version: version.into(), url: url.into(), phase,
            asset_url: status["assetUrl"].as_str().filter(|s| !s.is_empty()).map(str::to_owned),
            sha256_url: status["sha256Url"].as_str().filter(|s| !s.is_empty()).map(str::to_owned),
            can_self_update: crate::update::can_self_update(crate::installation::layout()),
            verified: None, verification: None, fill_from: None,
        })
    }

    /// A manual check should never claim the current version is the latest
    /// merely because the newer one was dismissed. Core will not download a
    /// dismissed release, so offer its validated GitHub page for this check.
    pub fn dismissed_release(status: &serde_json::Value) -> Option<Self> {
        let version = status["latestVersion"].as_str()?;
        if status["dismissedVersion"] != version { return None; }
        let latest = semver::Version::parse(version).ok()?;
        let current = semver::Version::parse(status["currentVersion"].as_str()?).ok()?;
        if !latest.cmp_precedence(&current).is_gt() { return None; }
        let mut link = Self::read(&serde_json::json!({
            "available":true, "latestVersion":version, "releaseUrl":status["releaseUrl"]
        }))?;
        link.can_self_update = false;
        Some(link)
    }

    pub fn continue_fill(&mut self, previous: &Self, now: Instant) {
        if self.version == previous.version && let UpdatePhase::Downloading { progress: Some(to), .. } = self.phase
            && let Some(from) = previous.fill(now) && from < f32::from(to) {
            self.fill_from = Some((now, from));
        }
    }

    fn fill(&self, now: Instant) -> Option<f32> {
        let UpdatePhase::Downloading { progress: Some(percent), .. } = self.phase else { return None };
        let to = f32::from(percent);
        let Some((at, from)) = self.fill_from else { return Some(to) };
        let t = now.duration_since(at).as_secs_f32() / 0.12;
        Some(if t >= 1. { to } else { from + (to - from) * crate::motion::smooth(t) })
    }

    pub fn downloadable(&self) -> bool {
        self.can_self_update && self.asset_url.is_some() && self.sha256_url.is_some()
    }
}

pub struct Sidebar {
    pub app_update: Option<AppUpdateBanner>,
    pub(crate) relations:crate::launcher::Relations,
    pub(crate) pressed_project:Option<Event>,
    pub notice: Option<(Option<crate::front::ChatKey>, String)>,
    /// This Mac's chats whose title is being written again («Rigenera titolo», menu.rs `retitle`).
    pub(crate) retitling: std::collections::HashSet<String>,
    pub marks: Marks,
    /// The new chat's folder: shown as a project before it has chats.
    pub directory: String,
    /// The Immagini page is in front, in the new chat's place.
    pub imagine: bool,
    /// The Artefatti page is in front, in the new chat's place (never with `imagine`).
    pub artifacts: bool,
    /// The clock the rows' ages and the date groups read; fixed in a fixture.
    pub clock: Option<f64>,
    /// The fixture's clock runs from when it was loaded (`clockRuns`), for the checks of
    /// Activity's live phrases; still otherwise, so a picture taken later says the same.
    pub clock_runs: Option<Instant>,
    /// The chats held among Completate (`cadrega_sidebar::Held`, docs/shell.md «Activity, one
    /// row»): stepped with the chats as the core says them wherever the list or the walk is made
    /// (`step_held`), read by everything that asks a chat's state.
    pub(crate) held: cadrega_sidebar::Held,
    /// Each paired Computer's chats held among Completate, by its pin: stepped with its rows and
    /// its chat in front ("" when the chat in front is not its), dropped when it is no longer
    /// paired. Its rows are held as this Mac's are.
    pub(crate) held_there: HashMap<crate::front::Pin, cadrega_sidebar::Held>,
    /// The rows (`chat:<key>`) the held chats let go at a step, for the next build of the list
    /// (flip.rs `released`: they are lifted at once).
    pub(crate) released: Vec<String>,
    /// The held chats' clock: monotonic and running in every window, a fixture's too (whose own
    /// clock may stand still, and the rest would then never come).
    held_epoch: Instant,
    /// What the lists were last drawn showing: coming to Activity or «Per dopo» from another
    /// view, its rows did not move (flip.rs forgets where they were).
    flip_view: Option<later::Shown>,
    invite_fade: bots::InviteFade,
    /// What the pointer is on, as the rows' hovers said it last (`Ink::pointer`).
    pub(crate) pointer: Option<String>,
    /// "Show more" presses, by group, and the grouping and filter they were made in: in
    /// another the groups show their first rows again.
    pages: HashMap<String, usize>,
    paged: Option<(SidebarGroupBy, SidebarFilter)>,
    /// "Visualizza tutto", for the grouping and filter it was asked in.
    show_all: Option<(SidebarGroupBy, SidebarFilter)>,
    scroll: ScrollHandle,
    swipe: crate::pano::Wheel,
    slide: Option<Slide>,
    /// Where rows and buttons were drawn last frame, by key: cards and menus open beside them.
    pub(crate) placed: Placed,
    /// The list's edges, for its rows to fade by over glass.
    edges: Rc<Edges>,
    pub(crate) cards: cards::Cards,
    pub(crate) menu: menu::Menus,
    /// The Orchestra dropdown open, whose and what it shows (orchestra.rs).
    pub(crate) orchestra: Option<orchestra::Open>,
    /// The window's copy of the arrangement (arrangement.rs).
    pub(crate) replica: Replica,
    /// Without a core (a fixture), the revisions the window makes itself.
    pub(crate) revision: u64,
    /// The project folders in the list, in its order (every Computer's), and one held by its header.
    pub(crate) projects: Vec<merged::Folder>,
    pub(crate) drawn_sections:Vec<merged::Header>,
    pub(crate) project_drag: Option<project_drag::ProjectDrag>,
    /// A drag just ended on a folder's header: its click does not fold it.
    pub(crate) drag_ended: bool,
    /// The Bot section as last laid out in the sidebar layout.
    pub(crate) measure: Measure,
    /// The last frame's layout and the card's place in it, to read what it laid out.
    drawn: Option<(bool, f32)>,
    /// The row in front to bring into sight once it is laid out, and how many frames more to
    /// wait for it.
    reveal: Option<(String, u8)>,
    /// Where the list was scrolled to as it was last drawn, and each group's header's bottom
    /// then: the rows of a long list in sight now are found from them (`View`).
    drawn_scroll: f32,
    headers: HashMap<String, f32>,
    /// This window's presentation of the paired Computers (computers_view.rs), and where it is
    /// kept: only by the shell that holds the data folder.
    pub(crate) computers: crate::computers_view::ComputersView,
    pub(crate) keeper: Option<crate::computers_view::Keeper>,
    /// Which Computers the helper was last told are hidden (`computers.hidden`), for Settings › Computer.
    pub(crate) hidden_told: crate::computers_view::HiddenTold,
    pub(crate) paired_told: crate::computers_view::WindowComputersTold,
    /// The paired Computers' fork families shown open here, in memory only.
    pub(crate) families: HashMap<crate::front::Pin, Vec<String>>,
    /// This Mac's name as Settings shows it, read once it is needed and again when the pairings
    /// may have changed.
    pub(crate) this_mac: Option<String>,
    /// The chat in front's row as last drawn (its key's text), to bring into sight when it changes;
    /// its Bot's tile or row is lit, in the section and in the copy that fades while the chrome moves.
    drawn_front: String,
    /// The paired Computers' groups of «Per computer» in the order drawn, by pin: what a drag of
    /// one moves among.
    pub(crate) computer_headers: Vec<String>,
    /// The list was last drawn «Per computer»: a folder moves among its own Computer's.
    pub(crate) drawn_by_computer: bool,
    /// The saved chats «Per dopo» keeps while the person is on them (`cadrega_sidebar::LaterHeld`),
    /// stepped where the list is drawn, on the sidebar's clock (the moment a row was taken is
    /// what it goes on saying).
    pub(crate) later_held: cadrega_sidebar::LaterHeld,
    /// The take's wait (later.rs `Taking`): the chat the person brought in front, its rest.
    pub(crate) later_taking: later::Taking,
    /// The lists and «Per dopo»'s count as last made, kept while what they are made of stays
    /// (memo.rs), and this Mac's chats' revision as this frame reads it.
    lists_memo: RefCell<memo::Lists>,
    chats_rev: std::cell::Cell<(u64, usize)>,
    /// The switch's amber dot's wake as last armed (later.rs `dot_wake`).
    later_armed: std::cell::Cell<Option<later::DotArm>>,
}

/// A long list draws only the rows in sight (past `LONG` rows, as the web build's list): the
/// list's box and how far it scrolled since the headers' places were read; a run of rows out
/// of sight is a spacer as tall, which records where each of them would be.
#[derive(Clone, Copy, Debug)]
pub(crate) struct View {
    pub top: f32,
    pub bottom: f32,
    pub scrolled: f32,
}
const LONG: usize = 40;
/// A row brought into sight stays this far in from the list's edges, past their fades.
const REVEAL_MARGIN: f32 = crate::poses::RAMP;
/// The footer's height in the sidebar layout: the row of Settings, 8 under it and 9 over it
/// (the 8 of its padding and the line that was its rule): the list goes on under it.
pub const FOOTER: f32 = 54.;
const UPDATE_BAR: f32 = 34.;
/// Rows this far out of sight are drawn too: a scroll of a frame never shows a hole.
pub(crate) const OVERSCAN: f32 = 400.;

/// What one frame of the sidebar is drawn from.
pub struct Scene<'a> {
    pub model: Option<&'a Model>,
    /// The chat in front, "" for the new chat's page.
    pub selected: &'a str,
    pub connected: bool,
    /// The Bots in the rail: the sidebar is a card under the titlebar.
    pub rail: bool,
    /// The card's place in the window.
    pub rect: Rect,
    /// How it is laid out, moved and cut (at rest, or while the chrome moves).
    pub card: Card,
    pub now: f64,
    /// What a screen reader reads of the window (reading.rs registers the sidebar's).
    pub accessibility: &'a crate::accessibility::Accessibility<Shell>,
    /// The chat in front, whichever Computer's (`selected` is this Mac's alone).
    pub front: Option<&'a crate::front::ChatKey>,
    /// The paired Computers, as the broker says them.
    pub paired: &'a [crate::broker::model::ComputerEntry],
}

/// The card as chromeMotion.ts draws it: laid out at the window's left, `width` by `height`
/// (its content from 50 under the top and 4 over the bottom in the rail layout), moved `x`
/// and cut to what shows (`top`, `bottom`, `cut` off its left, its left corners `radius`).
/// While the chrome moves, what in it moves on its own is off its place: the New Chat row
/// (`nav`), the list (`list`, the Bot section out of its flow and hidden: its text and faces
/// are drawn apart), the footer (`footer`, its contents fading).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Card {
    pub x: f32,
    pub width: f32,
    pub height: f32,
    pub top: f32,
    pub bottom: f32,
    pub cut: f32,
    pub radius: f32,
    pub nav: f32,
    pub list: Option<f32>,
    pub footer: Option<(f32, f32)>,
    /// While the chrome moves, how much of the Bots' text shows (chrome_motion.rs `bots_text`):
    /// the one section's copy fades by it, and so do «Per computer»'s Bot blocks.
    pub bots: Option<f32>,
}

impl Card {
    /// At rest: beside the rail under the titlebar, or down the window's left edge.
    pub fn rest(rail: bool, width: f32, height: f32) -> Self {
        let (x, top, bottom, radius) = if rail { (crate::layout::RAIL, crate::layout::HEADER, crate::layout::EDGE, style::frame::RADIUS) } else { (0., 0., 0., 0.) };
        Card { x, width, height, top, bottom, cut: 0., radius, nav: 0., list: None, footer: None, bots: None }
    }
}

/// Whether the sidebar is laid out «Per computer»: a part for each Computer, each with its own
/// Bots, and no one Bot section over the lists.
pub(crate) fn by_computer(state: &SidebarState, paired: &[crate::broker::model::ComputerEntry]) -> bool {
    state.view.by_computer && !paired.is_empty()
}

/// How «Per computer»'s Bot blocks are drawn in a list.
#[derive(Clone, Copy, Debug, PartialEq)]
enum BotBlocks {
    /// Seen, their faces live, answering.
    Live,
    /// While the chrome moves: their faces in flight (laid out unseen, so their places are
    /// known), the rest fading by `Card::bots` as the one section's text does, taking nothing.
    Flying(f32),
    /// In the list a slide takes away: seen, their faces at rest, taking nothing.
    Leaving,
}

/// The Bot section as the sidebar layout last laid it out, against the card at the window's
/// left: where it is and how tall (its margin in), each Bot's face, the list's box. The faces
/// fly from and to there (chrome_motion.rs), and its text fades from there.
#[derive(Clone, Debug, Default)]
pub struct Measure {
    pub section: Option<Rect>,
    pub faces: Vec<(String, Rect)>,
    /// The list's top and bottom, in each layout (the sidebar's, the rail's).
    pub list: [Option<(f32, f32)>; 2],
}

/// The list's place in each layout: under the New Chat row, past the Bot section in the sidebar
/// layout (chrome_motion.rs's movers in the card). Artefatti has no row of its own here: the
/// header's choice, ⌥⌘A and the panel's tab open it.
pub const NAV_RAIL: f32 = crate::layout::HEADER + 10.;
pub const NAV_SIDEBAR: f32 = m::TOP;
/// The New Chat row, as tall as the list's rows.
pub const NAV_H: f32 = m::ROW;

/// Where the New Chat row's box begins in the card as laid out, and how tall it is (its own 10
/// over it in the rail layout): the list goes on under it.
fn nav_box(rail: bool) -> (f32, f32) {
    if rail { (crate::layout::HEADER, NAV_H + 10.) } else { (m::TOP, NAV_H) }
}

/// The run indicators' dots (`rows::run_dots`) move on, at `DOTS_EVERY` when nothing else moves:
/// a frame of theirs is the whole window's, for nine dots of 2.5 px. Only dots painted where
/// they show ask (`rows::dots_painted`): none in a folded group, scrolled away or cut off by a
/// strip's edge. Served here once a render of the shell (`Shell::render`), whatever shows them
/// (the sidebar's rows, the strip's tabs, the Panoramica's chips), so that no view can forget
/// them; and the runs that ended let their patterns go (`keepRunSlots`), `running` the runs of
/// every chat.
/// The shell's wake slots (`refresh::ambient_in`): the run dots' beat and the held chats' rest
/// are two, so that neither takes the other's place.
pub(crate) const DOTS_WAKE: &str = "dots";
pub(crate) const HELD_WAKE: &str = "held";
/// «Per dopo»'s rows kept while in front: their rest's wake (`LaterHeld`), a slot of its own.
pub(crate) const LATER_WAKE: &str = "later";

pub(crate) fn dots_upkeep(running: &[&str], window: &Window, cx: &mut Context<Shell>) {
    run_patterns::keep(running);
    if dots_beat() {
        crate::refresh::ambient_in(window, cx, DOTS_WAKE, Instant::now() + DOTS_EVERY, |_, cx| {
            rows::set_dots_waiting(false);
            cx.notify();
        });
    }
}

/// Whether the dots painted in sight since the last render want their next beat: with none
/// asked yet, taken; it is then asked (`rows::dots_waiting` until it comes). Asked while a beat
/// is on its way, they are left for the render it brings.
fn dots_beat() -> bool {
    if !rows::dots_waiting() && rows::take_dots_drawn() {
        rows::set_dots_waiting(true);
        true
    } else {
        false
    }
}

impl Sidebar {
    pub fn new() -> Self {
        Self {
            notice: None,
            app_update: None,
            retitling: Default::default(),
            marks: Marks::dark(),
            directory: String::new(),
            imagine: false,
            artifacts: false,
            clock: None,
            clock_runs: None,
            held: cadrega_sidebar::Held::default(),
            held_there: HashMap::new(),
            released: Vec::new(),
            held_epoch: Instant::now(),
            flip_view: None,
            invite_fade: Default::default(),
            pointer: None,
            pages: HashMap::new(),
            paged: None,
            show_all: None,
            scroll: ScrollHandle::new(),
            swipe: Default::default(),
            slide: None,
            placed: Rc::default(),
            edges: Rc::default(),
            cards: cards::Cards::default(),
            menu: menu::Menus::default(),
            orchestra: None,
            replica: Replica::new(),
            revision: 0,
            projects: Vec::new(),
            drawn_sections:Vec::new(),
            project_drag: None,
            drag_ended: false,
            measure: Measure::default(),
            drawn: None,
            reveal: None,
            relations:Default::default(),
            pressed_project:None,
            drawn_scroll: 0.,
            headers: HashMap::new(),
            computers: Default::default(),
            keeper: None,
            hidden_told: Default::default(),
            paired_told: Default::default(),
            families: HashMap::new(),
            this_mac: None,
            drawn_front: String::new(),
            computer_headers: Vec::new(),
            drawn_by_computer: false,
            later_held: cadrega_sidebar::LaterHeld::default(),
            later_taking: later::Taking::default(),
            later_armed: std::cell::Cell::new(None),
            lists_memo: RefCell::default(),
            chats_rev: std::cell::Cell::new((0, 0)),
        }
    }

    /// The menu's groupings: the lists slide sideways (a grouping leaves «Per dopo»).
    pub fn switch_view(&mut self, model: &Model, to: SidebarGroupBy) -> Option<SidebarOp> {
        self.slide_to(model, later::Shown { group_by: to, later: false }, ViewPatch { group_by: Some(to), ..Default::default() }, later::offered())
    }

    /// The switch's stops (Projects, Activity, «Per dopo»), by a press or two fingers: the lists
    /// slide sideways (`cadrega_sidebar::stop_view`: «Per dopo» keeps the grouping under it).
    pub fn switch_stop(&mut self, model: &Model, stop: SidebarStop) -> Option<SidebarOp> {
        self.switch_stop_as(model, stop, later::offered())
    }

    /// `switch_stop` in a window that offers «Per dopo» or not (`later::offered`): the view read as
    /// that window shows it (`later::shown_view`).
    pub(crate) fn switch_stop_as(&mut self, model: &Model, stop: SidebarStop, offered: bool) -> Option<SidebarOp> {
        if !later::stops(offered).contains(&stop) {
            return None;
        }
        let under = later::shown_view(model.sidebar.as_ref(), offered).group_by;
        let to = match stop {
            SidebarStop::Projects => later::Shown { group_by: SidebarGroupBy::Project, later: false },
            SidebarStop::Activity => later::Shown { group_by: SidebarGroupBy::Status, later: false },
            SidebarStop::Later => later::Shown { group_by: under, later: true },
        };
        self.slide_to(model, to, cadrega_sidebar::stop_view(stop), offered)
    }

    /// The lists to `to` by `patch`, from the view as this window shows it. Under Reduce Motion
    /// the views swap at once; else they slide, from where they are drawn (`Slide::toward`).
    fn slide_to(&mut self, model: &Model, to: later::Shown, patch: ViewPatch, offered: bool) -> Option<SidebarOp> {
        let from = later::Shown::of(&later::shown_view(model.sidebar.as_ref(), offered));
        if from == to {
            return None;
        }
        self.slide = (!crate::motion::reduced()).then(|| Slide::toward(self.slide.as_ref(), from, to, Instant::now()));
        self.pages.clear();
        Some(SidebarOp::SetView { view: patch })
    }

    /// Two fingers sideways over the list: one stop that way (`cadrega_sidebar::sidebar_step`),
    /// none at an end.
    fn swipe_stop(&mut self, model: &Model, event: &ScrollWheelEvent, deaf: bool) -> Option<SidebarOp> {
        let dir = self.swipe(event, deaf)?;
        self.step_stop(model, dir, later::offered())
    }

    /// One stop the fingers' way (`later::step`) from the view as this window shows it.
    pub(crate) fn step_stop(&mut self, model: &Model, dir: i8, offered: bool) -> Option<SidebarOp> {
        let stop = later::step(&later::shown_view(model.sidebar.as_ref(), offered), dir, offered)?;
        self.switch_stop_as(model, stop, offered)
    }

    /// Two fingers over the list. Answers the way they went (1: to the right, toward «Per dopo»;
    /// -1: to the left), when they went sideways; `deaf`: over the Bot section or Pinned, or while
    /// a project is dragged, their travel counts for nothing (Sidebar.tsx).
    fn swipe(&mut self, event: &ScrollWheelEvent, deaf: bool) -> Option<i8> {
        let s = &mut self.swipe;
        let delta = event.delta.pixel_delta(px(16.));
        // As in Panoramica, a pause with fingers down and the inertial tail belong to
        // this gesture. A fresh touch can reverse an unfinished slide immediately.
        s.delta(event.touch_phase, delta.x.into(), delta.y.into(), Instant::now());
        if deaf {
            s.done = true;
        }
        if s.done || s.axis != Some(true) || s.sum.0.abs() < SWIPE_DISTANCE {
            return None;
        }
        s.done = true;
        Some(s.sum.0.signum() as i8)
    }

    fn sideways(&self) -> bool {
        let (x, y) = self.swipe.sum;
        self.swipe.axis.unwrap_or(x.abs() > y.abs() * 2.)
    }

    pub fn page(&mut self, group: &str, delta: isize) {
        let page = self.pages.entry(group.to_string()).or_default();
        *page = page.saturating_add_signed(delta);
    }

    pub fn show_all(&mut self, view: (SidebarGroupBy, SidebarFilter)) {
        self.show_all = Some(view);
    }

    /// The row the pointer is on, by where the rows were last drawn, when it is not the one the
    /// hovers said: `Some(None)` for none. A row whose place is not known (a deck's card) is left
    /// as the hovers said it.
    fn pointer_checked(&self, mouse: gpui::Point<gpui::Pixels>) -> Option<Option<String>> {
        let row = |k: &str| k.starts_with("chat:") && !k.contains('#');
        let said = self.pointer.as_deref().filter(|p| row(p))?;
        if pointer_on(&self.placed, said, mouse)? {
            return None;
        }
        let under = self.placed.borrow().iter().find(|(k, b)| row(k) && b.contains(&mouse)).map(|(k, _)| k.clone());
        Some(under)
    }

    /// One step of the held chats (`cadrega_sidebar::Held::step`) with this Mac's chats as its
    /// core says them and its chat in front ("" for none), on the held clock: when the chats left
    /// go down, the one wake to arm. The same step twice is the same, so the arrival
    /// (`Shell::refresh_order`) and the drawing see one truth.
    /// Each paired Computer's (`entries`) the same, with its rows and its chat in front (`front`,
    /// whichever Computer's); the one wake is the nearest.
    pub(crate) fn step_held(&mut self, conversations: &[Conversation], selected: &str, entries: &[crate::broker::model::ComputerEntry], front: Option<&crate::front::ChatKey>) -> Option<Instant> {
        let now = self.held_epoch.elapsed().as_secs_f64() * 1000.;
        let wake = self.step_held_at(conversations, selected, entries, front, now)?;
        Some(Instant::now() + crate::refresh::wait_ms(wake - now)?)
    }

    /// The held clock now (ms): monotonic and running in every window, a fixture's too.
    pub(crate) fn held_now(&self) -> f64 {
        self.held_epoch.elapsed().as_secs_f64() * 1000.
    }

    /// The instant `at` ms on the held clock is: the same instant for the same moment, so a wake
    /// armed again at each draw adds no timer.
    pub(crate) fn held_instant(&self, at: f64) -> Instant {
        self.held_epoch + crate::refresh::wait_ms(at).unwrap_or_default()
    }

    /// `step_held` at `now` ms on the held clock.
    pub(crate) fn step_held_at(&mut self, conversations: &[Conversation], selected: &str, entries: &[crate::broker::model::ComputerEntry], front: Option<&crate::front::ChatKey>, now: f64) -> Option<f64> {
        use crate::front::{ChatKey, Computer};
        // A step of one Computer's held chats; those it let go and still lists, by their keys.
        fn step(held: &mut cadrega_sidebar::Held, chats: &[Conversation], selected: &str, now: f64, key: impl Fn(&str) -> String, released: &mut Vec<String>) -> Option<f64> {
            let before: Vec<String> = held.ids().map(str::to_string).collect();
            let wake = held.step(chats, selected, now);
            released.extend(before.iter().filter(|id| !cadrega_sidebar::Holds::holds(held, id) && chats.iter().any(|c| c.id == **id)).map(|id| key(id)));
            wake
        }
        let mut wakes = vec![step(&mut self.held, conversations, selected, now, |id| format!("chat:{id}"), &mut self.released)];
        self.held_there.retain(|pin, _| entries.iter().any(|e| e.pin == *pin));
        for entry in entries {
            let mine = front.filter(|k| k.computer().pin() == Some(&entry.pin)).map_or("", ChatKey::id);
            let pin = entry.pin.clone();
            let key = |id: &str| ChatKey::new(Computer::Paired(pin.clone()), id).map_or_else(|| format!("chat:{id}"), |k| format!("chat:{}", k.text()));
            let held = self.held_there.entry(entry.pin.clone()).or_default();
            wakes.push(step(held, &entry.rows, mine, now, key, &mut self.released));
        }
        wakes.into_iter().flatten().min_by(f64::total_cmp)
    }

    /// One step of «Per dopo»'s held rows (`cadrega_sidebar::LaterHeld`) on the held clock
    /// (`held_now`: as the held chats', so a fixture whose clock stands still lets them go), with
    /// this Mac's arrangement, chats and chat in front: when the rows left go (ms on the held
    /// clock), and the rows kept with the moment each was taken on the sidebar's clock (`sidebar_now`).
    pub(crate) fn step_later_at(&mut self, state: &SidebarState, conversations: &[Conversation], selected: &str, held_now: f64, sidebar_now: f64) -> (Option<f64>, Vec<cadrega_sidebar::LaterKept>) {
        let wake = self.later_held.step(state, conversations, selected, held_now);
        (wake, later::kept_on(self.later_held.kept(), held_now, sidebar_now))
    }

    /// The fixture's clock now, when the window is drawn from one.
    pub fn clock_now(&self) -> Option<f64> {
        self.clock.map(|at| at + self.clock_runs.map_or(0., |since| since.elapsed().as_secs_f64() * 1000.))
    }

    pub fn render(&mut self, scene: Scene, theme: &Theme, window: &mut Window, cx: &mut Context<Shell>) -> AnyElement {
        let rect = scene.rect;
        self.remeasure();
        self.drawn = Some((scene.rail, scene.card.x));
        // The chat in front's row, by its key's text (a bare id for this Mac's: its row's starter
        // for a started chat that is no row).
        let front_text = match scene.front {
            Some(key) if !key.computer().is_here() => key.text(),
            _ => scene.selected.to_string(),
        };
        // Another chat in front (the moveset walks the list): its row comes into sight.
        if self.drawn_front != front_text && !front_text.is_empty() {
            self.reveal = Some((format!("chat:{front_text}"), 4));
        }
        if let Some((id, frames)) = self.reveal.take() {
            if !self.bring_into_sight(&id) && frames > 0 {
                self.reveal = Some((id, frames - 1));
                window.request_animation_frame();
            }
        }
        self.drawn_front = front_text;
        self.headers = self.placed.borrow().iter().filter_map(|(k, b)| Some((k.strip_prefix("group:")?.to_string(), f32::from(b.origin.y + b.size.height)))).collect();
        // The pointer as the rows' hovers said it, against where they were last drawn: a scroll
        // moves rows under a still pointer and GPUI's hover listens to the pointer's moves only
        // (vendor/gpui div.rs, `hover_listener` on MouseMoveEvent): the row under it now is lit.
        if let Some(under) = self.pointer_checked(window.mouse_position()) {
            self.pointer = under;
            window.request_animation_frame();
        }
        let invite_hover = pointer_on(&self.placed, "bots-first", window.mouse_position()).unwrap_or(false);
        self.placed.borrow_mut().clear();
        self.chats_rev.set(scene.model.map_or((0, 0), Model::chats_rev));
        let empty = SidebarState::default();
        let (state, all) = match scene.model {
            Some(model) => (model.sidebar.as_ref().unwrap_or(&empty), model.state.conversations.as_slice()),
            None => (&empty, &[][..]),
        };
        // A window on another Computer shows no «Per dopo»: the grouping kept under its flag.
        let shown_state = later::shown(state, later::offered());
        let state: &SidebarState = &shown_state;
        let conversations: &[Conversation] = all;
        // The read chats left during the swiping leave together once it has rested: one wake of
        // its own (the run dots' beat has another), then a step, the walk's order, a drawing.
        if let Some(at) = self.step_held(all, scene.selected, scene.paired, scene.front) {
            crate::refresh::ambient_in(window, cx, HELD_WAKE, at, |shell: &mut Shell, cx| {
                shell.refresh_order();
                cx.notify();
            });
        }
        // The saved chats taken up while in front keep their rows in «Per dopo» until the person
        // moves on and the opening rests (`LaterHeld`, the same rule): one wake of its own.
        let (wake, kept) = self.step_later_at(state, all, scene.selected, self.held_now(), scene.now);
        if let Some(at) = wake {
            crate::refresh::ambient_in(window, cx, LATER_WAKE, self.held_instant(at), |_: &mut Shell, cx| cx.notify());
        }
        let approvals = scene.model.map(|m| m.state.approvals.as_slice()).unwrap_or_default();
        let no_prs = Default::default();
        let pull_requests = scene.model.map_or(&no_prs, |m| &m.pull_requests);
        // Read only beside a paired Computer (its header, the computer filter): nothing of Connect
        // is read on a window that shows none, as with the single-window switch off.
        let this_mac = if scene.paired.is_empty() {
            String::new()
        } else {
            self.this_mac.get_or_insert_with(|| crate::computers_view::this_mac_beside(true, crate::core::data_dir().as_deref())).clone()
        };
        let (directory, view, families) = (self.directory.clone(), self.computers.clone(), self.families.clone());
        let this_kind = scene.model.and_then(|m| m.state.machine.as_deref()).and_then(machine);
        let frame = Frame {
            conversations,
            approvals,
            held: &self.held,
            held_there: &self.held_there,
            pull_requests,
            selected: scene.selected,
            front: scene.front,
            entries: scene.paired,
            now: scene.now,
            directory: &directory,
            view: &view,
            families: &families,
            this_mac: &this_mac,
            this_kind,
            kept: &kept,
        };
        // Another grouping or filter (the menu's, the chip's, another window's): the groups
        // show their first rows again, as Sidebar.tsx's.
        let viewed = Some((state.view.group_by, state.view.filter));
        if self.paged != viewed {
            self.pages.clear();
            self.paged = viewed;
        }
        let show_all = self.show_all == Some((state.view.group_by, state.view.filter));
        let mut ink = Ink::new(theme, self.marks);
        ink.menu = self.menu.open_key().map(str::to_string);
        ink.pointer = self.pointer.clone();
        ink.measure = Some(end::Measure { system: window.text_system().clone(), font: theme.font });
        ink.list_w = rect.w - 2. * m::SIDE;
        ink.now = scene.now;
        ink.invite_opacity = self.invite_fade.opacity(invite_hover, window);
        flip::begin();
        flip::released(std::mem::take(&mut self.released));
        if later::by_project(&state.view) {
            rows::clock_off();
        }
        if self.flip_view != Some(later::Shown::of(&state.view)) {
            flip::forget();
            self.flip_view = Some(later::Shown::of(&state.view));
        }
        if theme.glass.sidebar.is_some() {
            ink.edges = Some(self.edges.clone());
        }

        // The lists: the one coming in, and while the view changes, the one leaving.
        let slide = self.slide.as_ref().map(|s| (s.from, s.dir, s.progress(Instant::now())));
        if let Some((_, _, p)) = slide.filter(|(_, _, p)| *p < 1.) {
            crate::motion::dump("slide", self.slide.as_ref().map_or_else(Instant::now, |s| s.at), p);
        }
        if slide.is_some_and(|(_, _, t)| t >= 1.) {
            self.slide = None;
        } else if slide.is_some() {
            window.request_animation_frame();
        }
        // A long list at rest draws only what is in sight (nothing moving in it that changes
        // where its rows are: a fold, a deck, a drag, the views sliding, the chrome).
        let scrolled = -f32::from(self.scroll.offset().y);
        let still = !folds::moving() && !motion::moving() && self.project_drag.is_none() && slide.is_none() && scene.card.list.is_none();
        let since = scrolled - self.drawn_scroll;
        self.drawn_scroll = scrolled;
        // Scrolled under a pointer on a row: once more, where the rows are now drawn, the row
        // under it is found (`pointer_checked` reads the places of the frame before).
        if since != 0. && self.pointer.is_some() {
            window.request_animation_frame();
        }
        let blocks = match scene.card.list {
            Some(_) => BotBlocks::Flying(scene.card.bots.unwrap_or(1.)),
            None => BotBlocks::Live,
        };
        let sources = frame.sources(state);
        let drawn = self.drawn_lists(&frame, state, &sources, scene.model, show_all, still.then_some(since), scene.accessibility.wanted().then_some(&scene), blocks, &ink, cx);
        self.projects = drawn.folders;
        self.drawn_sections=drawn.sections;
        self.computer_headers = drawn.computers;
        // «Per dopo» is one list even «Per computer» (drawn_lists): the Bot section stays in it.
        self.drawn_by_computer = by_computer(state, scene.paired) && !state.view.later;
        // Activity's rows and headers move from where they were drawn (flip.rs).
        let drawn_lists = if later::by_project(&state.view) { drawn.lists } else { flip::root(drawn.lists).into_any_element() };
        let lists: AnyElement = match slide.filter(|(_, _, t)| *t < 1.) {
            None => drawn_lists,
            Some((from, dir, t)) => {
                let old_state = from.applied(state);
                let old_sources = frame.sources(&old_state);
                // The list going is a picture of itself: drawn into places of its own (nothing is
                // anchored to it, found under the pointer or measured there), its ids under its
                // own, its Bots' faces at rest, and covered, so the pointer reaches nothing in it.
                // Nor does it touch the memory of the rows' moves (flip.rs `picture`): its rows
                // and groups would be read as the list coming in moving.
                let places = std::mem::take(&mut self.placed);
                let leaving_blocks = if blocks == BotBlocks::Live { BotBlocks::Leaving } else { blocks };
                let leaving = flip::picture(|| self.drawn_lists(&frame, &old_state, &old_sources, scene.model, show_all, None, None, leaving_blocks, &ink, cx).lists);
                self.placed = places;
                let (e, travel) = (t, rect.w);
                div()
                    .relative()
                    .child(div().relative().left(px(dir * travel * (1. - e))).child(drawn_lists))
                    .child(
                        div()
                            .id("sb-leaving")
                            .absolute()
                            .top_0()
                            .w(px(rect.w - 2. * m::SIDE))
                            .left(px(-dir * travel * e))
                            .child(leaving)
                            .child(div().absolute().inset_0().occlude()),
                    )
                    .into_any_element()
            }
        };
        // A group opening or closing moves every frame (folds.rs), and so does a deck (motion.rs).
        if folds::moving() || motion::moving() {
            window.request_animation_frame();
        }
        // The dots' beat and the ended runs' patterns are the shell's, once a render
        // (`dots_upkeep`).

        // The list runs from the New Chat row's top to the card's bottom, under the row and the
        // footer (drawn over it): its content keeps clear of both, so its first row at the top
        // and its last at the end are whole, in sight.
        let (nav_top, nav_h) = nav_box(scene.rail);
        let update = self.app_update.as_ref();
        let footer_h = if scene.rail { 0. } else { FOOTER } + if update.is_some() { UPDATE_BAR } else { 0. };
        let content = div()
            .relative()
            .flex()
            .flex_col()
            .pt(px(m::LIST_TOP + nav_h))
            .px(px(m::SIDE))
            .pb(px(m::LIST_BOTTOM + footer_h))
            .when(self.project_drag.is_some(), |d| d.child(project_drag::follow(cx)));
        // The Bot section, this Mac's Bots and the paired Computers' together: in the flow at
        // rest; while the chrome moves out of it and hidden, still laid out where it rests so its
        // faces' places are known, taking no pointer and asking for no face (theirs are in flight).
        let section = (!scene.rail && !self.drawn_by_computer).then(|| {
            let hidden = scene.card.list.is_some();
            let invite = bots::invites(&bots::Plus::Anywhere, conversations, scene.paired);
            let look = bots::Look { plus: bots::Plus::Anywhere, front: &self.drawn_front, computers: Some(scene.paired), faces: !hidden, inert: hidden, invite };
            div().relative().flex().flex_col().child(placed(&self.placed, "bots-section")).child(bots::section(&bots::of_sources(&sources), look, scene.model, &ink, &self.placed, cx))
        });
        let content = match (section, scene.card.list) {
            (Some(section), None) => content.child(section),
            (Some(section), Some(_)) => content.child(div().absolute().top(px(m::LIST_TOP + nav_h)).left(px(m::SIDE)).right(px(m::SIDE)).invisible().child(section)),
            (None, _) => content,
        };
        let computer_filter = view.filter_with(&scene.paired.iter().map(|e| e.pin.clone()).collect::<Vec<_>>());
        let filter_name = match &computer_filter {
            crate::computers_view::Filter::All => None,
            crate::computers_view::Filter::Here => Some(this_mac.clone()),
            crate::computers_view::Filter::Only(pin) => scene.paired.iter().find(|e| e.pin == *pin).map(|e| e.name.clone()),
        };
        let rest = div()
            .flex()
            .flex_col()
            .when_some(scene.card.list, |d, dy| d.relative().top(px(dy)))
            .when_some(drawn.pinned, |d, pinned| {
                d.child(div().relative().mb(px(m::GROUPS_GAP)).child(placed(&self.placed, "sb-pinned")).child(ink.edge(section_label(cadrega_i18n::t("shell.sidebar.pinned"), &ink))).child(pinned))
            })
            .child(ink.edge(self.view_header(state, &drawn.facts, &ink, window, cx)))
            .when(state.view.filter != SidebarFilter::All, |d| d.child(ink.edge(filter_chip(state.view.filter, &ink, cx))))
            .when_some(filter_name, |d, name| d.child(ink.edge(computer_chip(&name, &ink, cx))))
            // Where the rows end (`sb-rows`): below them a click is on nothing (`sb-scroll`).
            .child(div().relative().child(placed(&self.placed, "sb-rows")).child(lists))
            .when(drawn.facts.empty, |d| {
                let filtered = state.view.filter != SidebarFilter::All || computer_filter != crate::computers_view::Filter::All;
                // «Per dopo» with nothing saved says so, and how to save, filter or no filter.
                if state.view.later && later::says_empty(drawn.facts.later.saved) {
                    return d.child(ink.edge(later::empty(&ink)));
                }
                if filtered || state.view.later {
                    return d.child(div().p(px(7.)).text_color(ink.t.side.section).child(cadrega_i18n::t("shell.sidebar.noChatsMatchThisFilter")));
                }
                let (glyph, title, detail) = if later::by_project(&state.view) {
                    ("inline/projects-empty", cadrega_i18n::t("shell.sidebar.noProjectsYet"), cadrega_i18n::t("shell.sidebar.chooseAFolderToStart"))
                } else {
                    ("inline/activity-empty", cadrega_i18n::t("shell.sidebar.noChatsYet"), cadrega_i18n::t("shell.sidebar.yourConversationsWillAppearHere"))
                };
                d.child(ink.edge(sidebar_empty_view(&ink, glyph, title, detail)))
            });
        // A docked group fills what is left: the list's parts take it.
        // Handle the gesture on the child, before GPUI's scroll listener on its parent.
        // The entire horizontal gesture (including drift at the ends) belongs to the switch.
        let content = content.child(rest.flex_1()).min_h(gpui::relative(1.))
            .on_scroll_wheel(cx.listener(|shell: &mut Shell, event: &ScrollWheelEvent, _, cx| {
                shell.sidebar.cards.remove(cx);
                let over = |key: &str| shell.sidebar.placed.borrow().get(key).is_some_and(|b| b.contains(&event.position));
                let deaf = shell.sidebar.project_drag.is_some() || over("bots-section") || over("sb-pinned");
                let Some(model) = shell.model.as_ref() else { return };
                let op = shell.sidebar.swipe_stop(model, event, deaf);
                if shell.sidebar.sideways() {
                    cx.stop_propagation();
                }
                if let Some(op) = op {
                    shell.sidebar_event(Event::Arrange(op), cx);
                }
            }));

        let mut scroll = div()
            .id("sb-scroll")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            // What the rows leave below them is nobody's: a click there opens the Panoramica
            // (`Shell::empty_click`), as on the timeline beside its column.
            .on_mouse_down(gpui::MouseButton::Left, cx.listener(|shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| {
                let below = shell.sidebar.placed.borrow().get("sb-rows").is_some_and(|rows| f32::from(e.position.y) > f32::from(rows.origin.y + rows.size.height) + 8.);
                if below && e.click_count == 1 && !e.modifiers.modified() {
                    shell.empty_down = Some((e.position, std::time::Instant::now()));
                }
            }))
            .on_mouse_up(gpui::MouseButton::Left, cx.listener(|shell: &mut Shell, e: &gpui::MouseUpEvent, _, cx| {
                let Some((at, since)) = shell.empty_down.take() else { return };
                let moved = (f32::from(at.x) - f32::from(e.position.x)).hypot(f32::from(at.y) - f32::from(e.position.y));
                if moved <= 4. && since.elapsed() < std::time::Duration::from_millis(350) && e.click_count == 1 {
                    shell.empty_click(cx);
                }
            }))
            .child(content);
        // A y-only GPUI scroller otherwise treats pure deltaX as deltaY.
        scroll.style().restrict_scroll_to_axis = Some(true);

        // Each edge of the list fades while it hides rows, with the chat's top fade's curve
        // (poses.rs `edge`): as long as the list is scrolled from the edge, the curve's ramp
        // at most, so nothing is veiled at the top or at the end; past the edge, under the New
        // Chat row and the footer, the curve's 7 %. Over a card of one colour the veil is
        // painted in its colour.
        let offset = -f32::from(self.scroll.offset().y);
        let max = f32::from(self.scroll.max_offset().height);
        let (fade_top, fade_bottom) = (offset.clamp(0., crate::poses::RAMP), (max - offset).clamp(0., crate::poses::RAMP));
        let card = ink.card;
        let hold = 1. - crate::poses::VISIBILITY[0];
        let veil = |top: bool, length: f32, over: f32| {
            let band = |at: f32, h: f32, from: f32, to: f32| {
                let d = div().absolute().left_0().right_0().h(px(h)).bg(linear_gradient(180., linear_color_stop(card.opacity(from), 0.), linear_color_stop(card.opacity(to), 1.)));
                if top { d.top(px(at)) } else { d.bottom(px(at)) }
            };
            let mut out: Vec<gpui::Div> = crate::poses::edge_bands(length)
                .into_iter()
                .map(|(d0, d1, v0, v1)| if top { band(over + d0, d1 - d0, v0, v1) } else { band(over + d0, d1 - d0, v1, v0) })
                .collect();
            if over > 0. {
                out.push(band(0., over, hold, hold));
            }
            out
        };

        // With the sidebar's glass the card is clear: the chrome's layer under it is the glass
        // (chrome.css `body.glass-sidebar .cc-card`). The rows fade themselves at the list's
        // edges (`Ink::edge`), the list's bounds in sight recorded as it is laid out.
        let glass = theme.glass.sidebar.is_some();
        self.edges.top.set(fade_top);
        self.edges.bottom.set(fade_bottom);
        self.edges.over_top.set(nav_h);
        self.edges.over_bottom.set(footer_h);
        let edges = self.edges.clone();
        let bounds = canvas(move |b, _, _| edges.list.set(Some(b)), |_, _, _, _| {}).absolute().top(px(nav_h)).bottom(px(footer_h)).left_0().right_0();
        let card = if glass { crate::kit::theme::Surface { fill: crate::kit::css::Paint::Solid(gpui::transparent_black()), ..theme.sidebar_card.clone() } } else { theme.sidebar_card.clone() };
        // Laid out full height at the window's left, moved and cut as chromeMotion.ts's
        // clip-path cuts it: at rest in the rail layout, beside the rail under the titlebar.
        let k = scene.card;
        let (w, h) = (k.width, k.height);
        let (pad_top, pad_bottom) = if scene.rail { (crate::layout::HEADER, crate::layout::EDGE) } else { (0., 0.) };
        let foot = |fade: f32, cx: &mut Context<Shell>| footer(w, scene.connected, self.imagine, fade, &ink, &self.placed, cx).occlude();
        let footer = match (scene.rail, k.footer) {
            (false, None) => Some(foot(1., cx)),
            (false, Some((dy, fade))) => Some(foot(fade, cx).top(px(dy))),
            // In the rail layout the footer hangs under the card's bottom, on its way out.
            (true, Some((dy, fade))) => Some(foot(fade, cx).absolute().left_0().right_0().top(px(h - crate::layout::EDGE + dy))),
            (true, None) => None,
        };
        // Slide the contents behind the rail. Moving the clip too would
        // subtract the hidden width twice and leave a gap before the chat.
        let inner = div()
            .absolute()
            .left(px(-k.cut))
            .top(px(-k.top))
            .w(px(w))
            .h(px(h))
            .pt(px(pad_top))
            .pb(px(pad_bottom))
            .flex()
            .flex_col()
            .when(!scene.rail, |d| {
                // In flight the row is above the sliding clip (titlebar.rs).
                if k.list.is_some() {
                    d.child(div().flex_none().h(px(m::TOP)))
                } else {
                    d.child(top_row(w, &ink, &self.placed, cx))
                }
            })
            // The New Chat row's place: the row itself is drawn over the list, below.
            .child(div().flex_none().h(px(nav_h)))
            // The fades are the card's colour over the list, where the stylesheet masks it: on
            // glass there is no one colour to fade to, and the rows fade themselves.
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .mt(px(-nav_h))
                    .mb(px(-footer_h))
                    .child(scroll)
                    .child(bounds)
                    .when(!glass, |d| d.children(veil(true, fade_top, nav_h)).children(veil(false, fade_bottom, footer_h))),
            )
            .when_some(self.notice.clone(), |d, (_, message)| d.child(div().id("sidebar-notice").px(px(8.)).py(px(4.)).child(message)
                .on_click(cx.listener(|shell: &mut Shell, _, _, cx| { shell.sidebar.notice = None; cx.notify(); }))))
            .when_some(update, |d, u| {
                let (dy, fade) = k.footer.unwrap_or((0., 1.));
                d.child(update_bar(u, &ink.t, &self.placed, window, cx).top(px(dy)).opacity(fade).occlude())
            })
            .children(footer)
            // New Chat over the list's top, which goes on under it; nothing under it is reached.
            .child(self.nav(scene.selected.is_empty() && scene.front.is_none(), scene.rail, &ink, cx).absolute().left_0().right_0().top(px(nav_top + k.nav)).occlude())
            // The hairline between the sidebar and the chat, in the sidebar layout.
            .when(k.top < crate::layout::HEADER, |d| d.child(div().absolute().top_0().right_0().w(px(1.)).h_full()
                .bg(theme.border.opacity(1. - k.top / crate::layout::HEADER))));
        crate::kit::elements::surface(&card, theme.corners)
            .id("sidebar")
            .absolute()
            .left(px(k.x + k.cut))
            .top(px(k.top))
            .w(px((w - k.cut).max(0.)))
            .h(px((h - k.top - k.bottom).max(0.)))
            .overflow_hidden()
            .when(k.radius > 0., |d| d.rounded_tl(px(k.radius)).rounded_bl(px(k.radius)))
            .typeset(Type::ROW, theme.font)
            .text_color(theme.side.fg)
            .on_mouse_down(gpui::MouseButton::Left, cx.listener(|shell: &mut Shell, _, _, cx| shell.sidebar.cards.remove(cx)))
            .child(inner)
            .into_any_element()
    }

    /// The Bot section's text without its faces, `width` wide, for the chrome to fade while it
    /// moves (chromeMotion.ts's labels): nothing in it is placed, its faces are in flight.
    /// `paired`: the paired Computers, whose Bots the section holds with this Mac's.
    pub(crate) fn labels(&self, model: Option<&Model>, paired: &[crate::broker::model::ComputerEntry], theme: &Theme, width: f32, window: &gpui::Window, cx: &mut Context<Shell>) -> Option<AnyElement> {
        let model = model?;
        let state = model.sidebar.as_ref()?;
        let mut ink = Ink::new(theme, self.marks);
        ink.measure = Some(end::Measure { system: window.text_system().clone(), font: theme.font });
        let nowhere = Placed::default();
        let bots = bots::shown(&model.state.conversations, &state.pinned, paired, &self.computers);
        let invite = bots::invites(&bots::Plus::Anywhere, &model.state.conversations, paired);
        let look = bots::Look { plus: bots::Plus::Anywhere, front: &self.drawn_front, computers: Some(paired), faces: false, inert: true, invite };
        let section = bots::section(&bots, look, Some(model), &ink, &nowhere, cx);
        Some(div().id("bots-labels").w(px(width)).typeset(Type::ROW, theme.font).text_color(theme.side.fg).flex().flex_col().child(section).into_any_element())
    }

    /// Scrolls the list the least that shows a chat's row whole, clear of the edges' fades,
    /// from where the last frame put it; false while it has not been laid out.
    fn bring_into_sight(&self, id: &str) -> bool {
        let (Some(row), Some(list)) = (self.placed.borrow().get(id).copied(), self.edges.list.get()) else { return false };
        let (top, bottom) = (f32::from(list.origin.y) + REVEAL_MARGIN, f32::from(list.origin.y + list.size.height) - REVEAL_MARGIN);
        let (row_top, row_bottom) = (f32::from(row.origin.y), f32::from(row.origin.y + row.size.height));
        let mut offset = self.scroll.offset();
        let y = f32::from(offset.y);
        let to = if row_top < top {
            y + (top - row_top)
        } else if row_bottom > bottom {
            y - (row_bottom - bottom)
        } else {
            return true;
        };
        offset.y = px(to.clamp(-f32::from(self.scroll.max_offset().height), 0.));
        self.scroll.set_offset(offset);
        true
    }

    /// Reads what the last frame laid out: the list's box in its layout, and in the sidebar
    /// layout the Bot section and its faces, against the card at the window's left.
    fn remeasure(&mut self) {
        let Some((rail, x)) = self.drawn else { return };
        let list = self.edges.list.get().map(|b| (f32::from(b.origin.y), f32::from(b.origin.y + b.size.height)));
        let slot = &mut self.measure.list[usize::from(rail)];
        *slot = list.or(*slot);
        if rail {
            return;
        }
        let placed = self.placed.borrow();
        let rect = |b: &Bounds<Pixels>| Rect { x: f32::from(b.origin.x) - x, y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) };
        // The one section as laid out, or none «Per computer» (each part has its own Bots): never
        // the box of a layout no longer drawn.
        self.measure.section = placed.get("bots-section").map(rect);
        self.measure.faces = placed
            .iter()
            .filter_map(|(k, b)| {
                let id = k.strip_prefix("face:row:").or_else(|| k.strip_prefix("face:tile:"))?;
                Some((id.to_string(), rect(b)))
            })
            .collect();
    }

    /// New Chat (Immagini is in the footer, or in the rail; Artefatti in the header).
    /// `new`: no chat is in front, of any Computer (the new chat's page is).
    fn nav(&self, new: bool, rail: bool, ink: &Ink, cx: &mut Context<Shell>) -> gpui::Div {
        let (t, k) = (&ink.t, &ink.k);
        let on_new = new && !self.imagine && !self.artifacts;
        div().flex_none().relative().px(px(m::SIDE)).when(rail, |d| d.pt(px(10.))).child(
            div().relative().group("sb-new").child(
                crate::kit::elements::row("sb-new-chat", t, on_new)
                    .relative()
                    .child(placed(&self.placed, "sb-new-chat"))
                    .child(lead(icon("sidebar/newThread").size(px(18.))))
                    .child(div().flex_1().min_w_0().truncate().child(cadrega_i18n::t("shell.sidebar.newChatTitle")))
                    .child(div().ml_auto().flex().items_center().gap(px(4.)).invisible().group_hover("sb-new", |s| s.visible()).children(["⌘", "N"].map(|key| {
                        div()
                            .h(px(22.))
                            .min_w(px(22.))
                            .px(px(5.))
                            .flex()
                            .items_center()
                            .justify_center()
                            .rounded(px(5.))
                            .bg(k.key)
                            .text_color(t.side.muted)
                            .typeset(Type::KEY, t.font)
                            .child(key)
                    })))
                    .on_click(event(cx, Event::NewChat(None))),
            ),
        )
    }

    /// The Projects · Activity · «Per dopo» switch, the hover's tools and the search.
    fn view_header(&self, state: &SidebarState, facts: &Facts, ink: &Ink, window: &Window, cx: &mut Context<Shell>) -> impl IntoElement {
        let t = &ink.t;
        let shown = later::Shown::of(&state.view);
        let count = facts.later;
        // The pill slides with the lists; it is not there for the menu's other views.
        let slide = self.slide.as_ref().map(|s| (s.from, s.progress(Instant::now())));
        let titles = t.views == crate::kit::style::Views::Titles;
        let offered = later::offered();
        let add = later::by_project(&state.view);
        let style = |size| kind(size, 20., 400., crate::kit::fonts::Tracking::Normal);
        let visible_count = |tight| if tight { cadrega_sidebar::LaterCount { saved: 0, ..count } } else { count };
        let row = later::fit_header(ink.list_w, titles, add, offered, |size, compact, tight| {
            let words = style(size);
            [
                text_width(window, cadrega_i18n::t("shell.sidebar.projects"), words, t.font),
                text_width(window, cadrega_i18n::t("shell.sidebar.activity"), words, t.font),
                later::switch_width(visible_count(tight), compact, words, window, t.font),
            ]
        });
        let [projects, activity, saved] = row.tabs;
        let gap = row.gap;
        let words = style(row.font);
        let place = |s: later::Shown| match (s.later, s.group_by) {
            (true, _) => Some((projects + activity + 2. * gap, saved)),
            (false, SidebarGroupBy::Project) => Some((0., projects)),
            (false, SidebarGroupBy::Status) => Some((projects + gap, activity)),
            _ => None,
        };
        let pill = match (slide, place(shown)) {
            _ if titles => None,
            (Some((from, e)), Some((x1, w1))) => {
                let (x0, w0) = place(from).unwrap_or((x1, w1));
                Some((x0 + (x1 - x0) * e, w0 + (w1 - w0) * e))
            }
            (_, to) => to,
        };
        let (off, off_hover, off_ground) = if titles { (t.side.section, t.side.muted, None) } else { (t.side.muted, t.side.fg, Some(t.side.hover)) };
        let menu_open = self.menu.is_open("sb-view-menu");
        let (pill_ground, field) = (t.pill.clone(), t.switch.clone());
        let corners = t.corners;
        let field = if titles { None } else { Some(field) };
        let switch = div().relative().flex().items_center().gap(px(gap)).when_some(field, move |d, field| {
            d.child(canvas(|_, _, _| (), move |bounds, _, window, _| crate::kit::elements::paint_surface(bounds, &field, corners, window)).absolute().inset_0())
        });
        let switch = switch.when_some(pill, move |d, (x, w)| {
            d.child(
                div().absolute().top_0().bottom_0().left(px(x)).w(px(w)).child(
                    canvas(|_, _, _| (), move |bounds, _, window, _| crate::kit::elements::paint_surface(bounds, &pill_ground, corners, window)).size_full(),
                ),
            )
        });
        let at = cadrega_sidebar::sidebar_stop(&state.view);
        let key = |stop: SidebarStop| match stop {
            SidebarStop::Projects => "sb-projects",
            SidebarStop::Activity => "sb-activity",
            SidebarStop::Later => later::SWITCH,
        };
        let switch = later::stops(offered).into_iter().zip(row.tabs).fold(switch, |d, (stop, width)| {
            let id = key(stop);
            let on = at == Some(stop);
            let content = match stop {
                SidebarStop::Projects => cadrega_i18n::t("shell.sidebar.projects").into_any_element(),
                SidebarStop::Activity => cadrega_i18n::t("shell.sidebar.activity").into_any_element(),
                SidebarStop::Later => later::switch_content(visible_count(row.tight), row.compact, words, ink).into_any_element(),
            };
            let button = div()
                .id(id)
                .relative()
                .flex_none().w(px(width)).h(px(26.))
                .flex().items_center().justify_center().whitespace_nowrap().overflow_hidden()
                .typeset(words, t.font)
                .rounded(px(6.))
                .text_color(if on { t.side.label } else { off })
                .when(!on, |d| d.hover(move |s| match off_ground { Some(g) => s.bg(g).text_color(off_hover), None => s.text_color(off_hover) }))
                .child(content)
                .child(placed(&self.placed, id))
                .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                    let Some(model) = shell.model.as_ref() else { return };
                    if let Some(op) = shell.sidebar.switch_stop(model, stop) {
                        shell.sidebar_event(Event::Arrange(op), cx);
                    }
                }));
            d.child(if stop == SidebarStop::Later { tipped(button, id, Tip::new(cadrega_i18n::t("shell.sidebar.savedForLater")).board(), &self.placed, cx) } else { button })
        });
        // The amber dot comes when the next reminder does: one wake at one instant per moment
        // (`later::dot_wake`), armed again at each draw as the window's wakes ask, no timer added.
        if let Some(at) = later::dot_wake(&self.later_armed, count.next, ink.now, Instant::now()) {
            crate::refresh::ambient_in(window, cx, later::DOT_WAKE, at, |_: &mut Shell, cx| cx.notify());
        }
        let tool = |id: &'static str, glyph: &'static str| {
            crate::kit::elements::IconButton::new(id, glyph, crate::kit::elements::ButtonKind::Sidebar, t)
                .size(row.tool).height(30.).glyph(18.)
        };
        let tools = div().flex_none().flex().items_center().gap(px(later::TOOL_GAP))
            .when(row.filter, |d| d.child(tipped(
                div().id("tip-view-menu").relative()
                    .child(tool("sb-view-menu", "sidebar/filter").open(menu_open).on_click(cx.listener(|shell: &mut Shell, _: &ClickEvent, window, cx| shell.open_view_menu(window, cx))))
                    .child(placed(&self.placed, "sb-view-menu")),
                "sb-view-menu", Tip::new(cadrega_i18n::t("shell.sidebar.organizeChats")).board(), &self.placed, cx,
            )))
            .when(add, |d| {
                let plus = tool("sb-add-project", "sidebar/plus");
                let local = crate::core::window().is_none();
                let plus = if local { plus.on_click(event(cx, Event::AddProject)) } else { plus };
                d.child(tipped(
                    div().id("tip-add-project").relative().when(!local, |d| d.opacity(0.45))
                        .child(plus).child(placed(&self.placed, "sb-add-project")),
                    "sb-add-project", Tip::new(cadrega_i18n::t("shell.sidebar.addProject")).board(), &self.placed, cx,
                ))
            })
            .child(tipped(
                div().id("tip-search").relative()
                    .child(tool("sb-search", "sidebar/search").on_click(event(cx, Event::Overlay(serde_json::json!({ "kind": "search" })))))
                    .child(placed(&self.placed, "sb-search")),
                "sb-search", Tip::new(cadrega_i18n::t("shell.sidebar.search")).keys("⌘K").board(), &self.placed, cx,
            ));
        div().flex().items_center().gap(px(later::ROW_GAP)).pl(px(later::INSET)).h(px(m::SECTION))
            .child(div().flex_1().min_w_0().flex().items_center().child(switch))
            .child(tools)
    }

    /// The lists of this frame, drawn: the one list (its Pinned apart, above the view's header),
    /// or a part per Computer («Per computer»); with what the header and the drags need of them.
    /// `scrolled`: at rest, how far the list scrolled since the headers' places were read (a long
    /// list then draws only what is in sight); `accessible`: what a screen reader reads, registered.
    #[allow(clippy::too_many_arguments)]
    fn drawn_lists(&self, f: &Frame, state: &SidebarState, sources: &[merged::Source], model: Option<&Model>, show_all: bool, scrolled: Option<f32>, accessible: Option<&Scene>, blocks: BotBlocks, ink: &Ink, cx: &mut Context<Shell>) -> Drawn {
        // «Per dopo» is this Mac's (version 1): one list, never split «Per computer».
        let later_view = state.view.later;
        let by_computer = by_computer(state, f.entries) && !later_view;
        let seen = |at: Option<f64>| crate::seen::last_seen(at, f.now);
        let marks = merged::marks(sources, f.entries, by_computer, &seen);
        let positions = &f.view.positions;
        // The lists, kept while what they are made of stays (memo.rs): this Mac's chats read once
        // for their fingerprint, for the lists and «Per dopo»'s count.
        let rev = self.chats_rev.get();
        let here = (f.conversations, memo::fingerprint_here(f.conversations));
        let mut memo = self.lists_memo.borrow_mut();
        let (mut lists, kept) = memo.lists(sources, by_computer, f.now, positions, rev, Some(here));
        // «Per dopo»: the list keeps its Pinned; its groups are the third view's.
        if later_view {
            lists[0].1.groups = later::groups(sources, f.kept, f.now);
        }
        // Activity's rows («Per dopo»'s too), every one, before anything is built (flip.rs `scan`):
        // a change of group out of sight or in a folded group is known, the headers' counts wait for it.
        if !later::by_project(&state.view) {
            let rows = || -> Vec<(String, String)> {
                lists
                    .iter()
                    .flat_map(|(_, l)| l.groups.iter())
                    .flat_map(|g| g.members().filter_map(move |i| {
                        Some((format!("chat:{}", sources[i.on].key(i.chat)?.text()), g.key.clone()))
                    }))
                    .collect()
            };
            // A kept list's rows are those it had: their keys are made once. «Per dopo»'s groups
            // are made at every frame (`later::groups`), and so are their rows.
            if later_view { flip::scan(&rows()) } else { flip::scan(memo.scan_rows(kept, rows)) }
        }
        let x = rows::Ctx { relations:&self.relations, sources, marks: &marks, front: f.front, now: f.now, local: state, kept: f.kept };
        let count: usize = lists.iter().map(|(_, l)| l.count()).sum();
        // CADREGA_SIDEBAR_ALL=1 draws every row, for the check that nothing looks different.
        let long = count > LONG && crate::switches::sidebar_all().is_none();
        let view = scrolled.and_then(|since| self.edges.list.get().filter(|_| long).map(|b| View { top: f32::from(b.origin.y), bottom: f32::from(b.origin.y + b.size.height), scrolled: since }));
        let folders = lists.iter().flat_map(|(_, l)| l.folders(sources)).collect();
        if let Some(scene) = accessible {
            self.accessible(scene, &x, &lists, f, show_all);
        }
        // «Per dopo» is empty with nothing saved, whatever Pinned holds.
        let empty = !by_computer && lists.iter().all(|(_, l)| l.groups.is_empty() && (later_view || l.pinned.is_empty()));
        let facts = Facts { empty, later: memo.later_count(here.0, here.1, state, f.now, rev) };
        drop(memo);
        if !by_computer {
            let list = &lists[0].1;
            let pinned = (!list.pinned.is_empty()).then(|| rows::list(pinned_rows(list, &x), ink, &self.placed, cx).into_any_element());
            let groups = self.groups(list, &x, show_all, view, true, ink, cx);
            let notes = self.catalog_notes(sources, None, ink);
            let lists = if notes.is_empty() { groups } else { div().flex_1().flex().flex_col().child(groups).children(notes).into_any_element() };
            return Drawn { lists, pinned, folders, computers: Vec::new(), sections:Vec::new(), facts };
        }
        // «Per computer»: each Computer's header, then its own Pinned and groups.
        let when = |at: f64| crate::seen::last_when(at, f.now);
        let t = &ink.t;
        let mut computers = Vec::new();
        let mut sections=Vec::new();
        let mut parts = Vec::new();
        for (on, list) in &lists {
            let source = &sources[on.unwrap_or(0)];
            let header = merged::header(source, f.this_mac, f.this_kind, f.view, list.count(), &seen, &when);
            sections.push(header.clone());
            let who = source.pin().map_or_else(|| "here".to_string(), |pin| pin.to_string());
            let key = format!("computer:{who}");
            let menu_key = format!("computer-menu:{who}");
            let menu_open = self.menu.is_open(&menu_key);
            if let Some(pin) = source.pin() {
                computers.push(pin.to_string());
            }
            let drag = source.pin().map(|pin| pin.to_string());
            let mark = drag.as_ref().and_then(|pin| self.project_drag.as_ref()?.mark(pin));
            let press = header.press.clone();
            let (hover, label) = (t.side.hover, t.side.label);
            let more = {
                let target=source.computer.clone();
                let choice=Event::Launch {computer:target.clone(),incarnation:source.entry.map(|e|e.incarnation.clone()),intent:crate::launcher::Intent::ComputerHeading};
                let menu = menu_key.clone();
                div()
                    .absolute()
                    .right(px(4.))
                    .top_0()
                    .h(px(m::ROW))
                    .flex()
                    .items_center()
                    .when(!menu_open, |d| d.invisible().group_hover("sb-computer", |s| s.visible()))
                    .when(source.entry.is_none_or(|e| !crate::paired::retired(e)),|d|d.child(launch_button(choice,format!("new-computer:{who}"),t,&self.placed,cx)))
                    .child(tipped(
                        div().id("more").relative().child(placed(&self.placed, &menu_key)).child(crate::kit::elements::IconButton::new("more", "inline/cc/dots", crate::kit::elements::ButtonKind::Sidebar, t).open(menu_open).glyph(17.).on_click(cx.listener(
                            move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                                cx.stop_propagation();
                                shell.open_computer_menu(&menu, &target, window, cx);
                            },
                        ))),
                        format!("more:{key}"),
                        Tip::new(cadrega_i18n::t("shell.sidebar.more")).board(),
                        &self.placed,
                        cx,
                    ))
            };
            let head = div()
                .id(element_id("computer", &who))
                .relative()
                .group("sb-computer")
                .rounded(px(8.))
                .when(menu_open, |d| d.bg(hover))
                .hover(move |s| s.bg(hover).text_color(label))
                .child(computer_mark::header(&header, source.computer.is_here().then_some(cadrega_i18n::t("shell.sidebar.thisMacLower")), ink))
                .child(more)
                .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                    if !shell.project_click_after_drag() {
                        shell.sidebar_event(press.clone(), cx);
                    }
                }))
                .when_some(drag, |d, pin| d.on_mouse_down(gpui::MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_computer(&pin, f32::from(e.position.y)))))
                .child(placed(&self.placed, &key));
            let head = match header.detail.as_ref() {
                Some(detail) => tipped(head, format!("etat:{who}"), Tip::new(detail.clone()).board(), &self.placed, cx),
                None => head,
            };
            let body = header.open.then(|| {
                let pinned = (!list.pinned.is_empty()).then(|| rows::list(pinned_rows(list, &x), ink, &self.placed, cx));
                // Each Computer's own Bots in its own part, its «+» making one there.
                let bots = (state.bots != cadrega_core_client::BotsPlace::Rail).then(|| {
                    let plus = match source.entry { Some(entry) => bots::Plus::There(source.computer.clone(), entry.name.clone()), None => bots::Plus::Here };
                    let (faces, inert) = match blocks { BotBlocks::Live => (true, false), BotBlocks::Flying(_) => (false, true), BotBlocks::Leaving => (true, true) };
                    let invite = bots::invites(&plus, f.conversations, f.entries);
                    let look = bots::Look { plus, front: &self.drawn_front, computers: None, faces, inert, invite };
                    let block = bots::section(&bots::of_sources([source]), look, model, ink, &self.placed, cx);
                    match blocks {
                        BotBlocks::Flying(shown) => div().opacity(shown).child(block).into_any_element(),
                        _ => block,
                    }
                });
                div().flex().flex_col().gap(px(1.)).pt(px(1.)).children(bots).when_some(pinned, |d, pinned| d.child(pinned)).child(self.groups(list, &x, show_all, view, false, ink, cx))
            });
            let whole = div().relative().flex().flex_col().child(ink.edge(head)).when_some(body, |d, body| d.child(body)).children(self.catalog_notes(&sources, *on, ink)).when(source.pin().is_some(), |d| d.child(placed(&self.placed, &format!("computer-box:{who}"))));
            parts.push(match mark {
                Some(project_drag::Mark::Moving(dy)) => div().child(gpui::deferred(whole.top(px(dy)).opacity(0.8)).with_priority(1)).into_any_element(),
                Some(line) => whole.child(project_drag::line(line, ink)).into_any_element(),
                None => whole.into_any_element(),
            });
        }
        let lists = div().flex().flex_col().gap(px(m::GROUPS_GAP)).children(parts).into_any_element();
        Drawn { lists, pinned: None, folders, computers, sections, facts }
    }

    fn catalog_notes(&self, sources: &[merged::Source<'_>], part: Option<usize>, ink: &Ink) -> Vec<AnyElement> {
        merged::catalog_notes(sources, part).map(|(key, text)| {
            ink.edge(div().relative().px(px(8.)).pt(px(6.)).text_color(ink.t.side.section).typeset(Type::META, ink.t.font).child(text).child(placed(&self.placed, &key)))
        }).collect()
    }

    /// A list's groups, each with its header and its rows. `docks`: a closed Inattivo may rest at
    /// the list's foot (the one list; not in a part of «Per computer»).
    #[allow(clippy::too_many_arguments)]
    fn groups(&self, list: &merged::List, x: &rows::Ctx, show_all: bool, view: Option<View>, docks: bool, ink: &Ink, cx: &mut Context<Shell>) -> AnyElement {
        let shapes: Vec<merged::Shape> = list.groups.iter().map(|g| merged::shape(g, x.sources, x.local, x.front, self.pages.get(&g.key).copied().unwrap_or(0), show_all, docks && list.has_active)).collect();
        let docked = shapes.iter().any(|s| s.docked);
        // Activity's groups a move emptied, drawn while they go (flip.rs `groups`), each after the
        // group it followed.
        let going = if later::by_project(&x.local.view) { Vec::new() } else { flip::groups(&list.groups.iter().map(|g| (g.key.clone(), g.label.clone())).collect::<Vec<_>>()) };
        let mut order: Vec<Result<(&merged::Group, merged::Shape), (flip::Going, f32)>> = going.iter().filter(|(g, _)| g.after.is_none()).cloned().map(Err).collect();
        for (group, shape) in list.groups.iter().zip(shapes) {
            order.push(Ok((group, shape)));
            order.extend(going.iter().filter(|(g, _)| g.after.as_deref() == Some(group.key.as_str())).cloned().map(Err));
        }
        let last = order.len().saturating_sub(1);
        let mut groups = Vec::new();
        for (n, part) in order.into_iter().enumerate() {
            let (group, shape) = match part {
                Ok(part) => part,
                Err((gone, share)) => {
                    groups.push(rows::going_group(&gone, share, n == last, ink));
                    continue;
                }
            };
            let docked = shape.docked;
            let mark = group.cwd.as_ref().and_then(|_| self.project_drag.as_ref()?.mark(&group.key));
            // Its rows' top now, from its header's bottom as last drawn (none: all drawn).
            let seen = view.and_then(|v| Some((v, self.headers.get(&group.key)? - v.scrolled + 1.)));
            groups.push(rows::group(group, shape, x, self.menu.open_key(), mark, seen, ink, &self.placed, cx).when(docked, |d| d.mt_auto()));
        }
        div().flex().flex_col().gap(px(m::GROUPS_GAP)).when(docked, |d| d.flex_1()).children(groups).into_any_element()
    }
}

impl Sidebar {
    /// Whether another page than the new chat's is in its place: Immagini or Artefatti, views
    /// with no composer of their own.
    pub(crate) fn elsewhere(&self) -> bool {
        self.imagine || self.artifacts
    }

    /// Where the list was laid out last: what of it is in sight.
    pub(crate) fn list_bounds(&self) -> Option<gpui::Bounds<gpui::Pixels>> {
        self.edges.list.get()
    }

    /// Where its rows are drawn: what is in sight and the strips past its ends where they go on,
    /// under the New Chat row and the footer, at the fade's 7 %.
    #[cfg(test)]
    pub(crate) fn drawn_bounds(&self) -> Option<gpui::Bounds<gpui::Pixels>> {
        let b = self.edges.list.get()?;
        let (over_top, over_bottom) = (gpui::px(self.edges.over_top.get()), gpui::px(self.edges.over_bottom.get()));
        Some(gpui::Bounds { origin: gpui::point(b.origin.x, b.origin.y - over_top), size: gpui::size(b.size.width, b.size.height + over_top + over_bottom) })
    }
}

impl Default for Sidebar {
    fn default() -> Self {
        Self::new()
    }
}

/// Everything a frame of the sidebar draws with: the kit's theme, the marks, and the
/// card's colour and a lit row's, solid, for what is painted over a row's end in place of
/// the stylesheet's masks.
pub(crate) struct Ink {
    pub t: Theme,
    pub k: Marks,
    pub card: Hsla,
    pub hovered: Hsla,
    pub selected: Hsla,
    /// Over glass, the list's edges each row fades itself by (kit/edges.rs).
    pub edges: Option<Rc<Edges>>,
    /// The key of the menu open, if any: its control is drawn open.
    pub menu: Option<String>,
    /// What the pointer is on (`chat:<key>`, `deck:<family>`): its row draws its hovered look,
    /// which can change its layout (its end's signs give way to its actions).
    pub pointer: Option<String>,
    /// How wide text is set, for a row's end to give way before it is drawn.
    pub measure: Option<end::Measure>,
    /// The list's own width: a solo row's and a fork's; the original's card is wider.
    pub list_w: f32,
    invite_opacity: f32,
    /// The sidebar's clock as this frame reads it (ms since the epoch): Activity's phrases.
    pub now: f64,
}

impl Ink {
    pub fn new(theme: &Theme, marks: Marks) -> Self {
        let card = theme.sidebar_card.fill.solid();
        let selected = theme.selected_row.fill.solid();
        Self { t: theme.clone(), k: marks, card, hovered: over(card, theme.side.hover), selected: over(card, selected), edges: None, menu: None, pointer: None, measure: None, list_w: 0., invite_opacity: 0.46, now: 0. }
    }

    /// A row of the list, fading at the list's edges over glass.
    pub fn edge(&self, row: impl IntoElement) -> AnyElement {
        match &self.edges {
            Some(edges) => edged(row, edges),
            None => row.into_any_element(),
        }
    }
}

/// What one frame's lists are made of besides this Mac's arrangement (which a slide between two
/// views varies): this Mac's chats and what its rows read, the paired Computers, this window's
/// presentation of them.
pub(crate) struct Frame<'a> {
    pub conversations: &'a [Conversation],
    pub approvals: &'a [cadrega_core_client::Approval],
    /// The chats held among Completate (`Sidebar::held`).
    pub held: &'a dyn cadrega_sidebar::Holds,
    /// Each paired Computer's (`Sidebar::held_there`).
    pub held_there: &'a HashMap<crate::front::Pin, cadrega_sidebar::Held>,
    pub pull_requests: &'a cadrega_sidebar::PullRequests,
    /// The chat of this Mac in front, "" for none.
    pub selected: &'a str,
    /// The chat in front, whichever Computer's.
    pub front: Option<&'a crate::front::ChatKey>,
    pub entries: &'a [crate::broker::model::ComputerEntry],
    pub now: f64,
    pub directory: &'a str,
    pub view: &'a crate::computers_view::ComputersView,
    pub families: &'a HashMap<crate::front::Pin, Vec<String>>,
    pub this_mac: &'a str,
    pub this_kind: Option<crate::broker::protocol::Machine>,
    /// «Per dopo»'s rows kept while in front (`Sidebar::later_held`).
    pub kept: &'a [cadrega_sidebar::LaterKept],
}

impl Frame<'_> {
    /// The Computers listed, as the list's sources: this Mac's when the filter lists it, then the
    /// paired Computers' that are neither hidden nor left out (merged.rs `there`).
    pub fn sources<'s>(&'s self, state: &'s SidebarState) -> Vec<merged::Source<'s>> {
        let mut out = Vec::new();
        if merged::here_shown(self.entries, self.view) {
            out.push(merged::Source::here(self.conversations, state, attention(self.approvals), cadrega_sidebar::asked(self.approvals), self.held, self.directory, self.pull_requests, self.selected));
        }
        out.extend(merged::there(self.entries, state, self.view, self.families, self.front, self.held_there));
        out
    }
}

/// The chats a swipe walks (docs/shell.md, «The moveset's order»), from the list the sidebar
/// draws with these inputs: the one list, or each Computer's part in «Per computer», in their
/// order; chat by chat the Bots at work of this Mac first (when it is listed). A Computer hidden,
/// left out by the filter or not readable gives no step (merged.rs `walk`). `seen`: when a chat
/// of a Computer was last in front.
#[cfg(test)]
pub(crate) fn walk_of(model: &Model, f: &Frame, seen: &dyn Fn(&crate::front::Computer, &Conversation) -> f64) -> Vec<crate::front::ChatKey> {
    let empty = SidebarState::default();
    let state = model.sidebar.as_ref().unwrap_or(&empty);
    walk_sources(model, f, state, &f.sources(state), seen)
}

pub(crate) fn walk_sources(model: &Model, f: &Frame, state: &SidebarState, sources: &[merged::Source], seen: &dyn Fn(&crate::front::Computer, &Conversation) -> f64) -> Vec<crate::front::ChatKey> {
    let by_project = state.view.group_by == SidebarGroupBy::Project;
    let all: Vec<usize> = (0..sources.len()).collect();
    let parts: Vec<Vec<usize>> = if by_computer(state, f.entries) { all.iter().map(|i| vec![*i]).collect() } else { vec![all] };
    let seen = |i: merged::Item| seen(&sources[i.on].computer, i.chat);
    let mut row = if by_project || !merged::here_shown(f.entries, f.view) { Vec::new() } else { crate::front::here_keys(&model.working_bots(f.held)) };
    for which in parts {
        let list = merged::list(sources, &which, f.now, &f.view.positions);
        row.extend(merged::walk(&list, sources, by_project, f.front, &seen));
    }
    row
}

/// This Mac's kind, as its core's bootstrap says it.
fn machine(said: &str) -> Option<crate::broker::protocol::Machine> {
    use crate::broker::protocol::Machine;
    match said {
        "laptop" => Some(Machine::Laptop),
        "desktop" => Some(Machine::Desktop),
        "server" => Some(Machine::Server),
        _ => None,
    }
}

/// The lists as drawn, and what the rest of the sidebar needs of them.
struct Drawn {
    sections:Vec<merged::Header>,
    lists: AnyElement,
    /// The one list's Pinned, drawn above the view's header (in «Per computer» each part has its own).
    pinned: Option<AnyElement>,
    /// The project folders, in the order shown: what a drag of one moves among.
    folders: Vec<merged::Folder>,
    /// The paired Computers' groups, by pin, in the order shown («Per computer»).
    computers: Vec<String>,
    facts: Facts,
}

/// What the view's header reads of the lists.
struct Facts {
    /// Nothing is listed: the list says so.
    empty: bool,
    /// «Per dopo»'s saved chats, the reminders come and the next to come: the switch's button.
    later: cadrega_sidebar::LaterCount,
}

/// The rows of a list's Pinned.
fn pinned_rows<'x>(list: &'x merged::List<'x>, x: &'x rows::Ctx<'x, 'x>) -> impl Iterator<Item = (cadrega_sidebar::Row<'x>, rows::Whose<'x>)> + 'x {
    list.pinned.iter().filter_map(move |item| {
        let r = x.row(*item, Variant::Pinned);
        let who = x.whose(*item, &r, &[])?;
        Some((r, who))
    })
}

/// `top` laid over `under`, as one colour.
pub(crate) fn over(under: Hsla, top: Hsla) -> Hsla {
    let (u, t) = (gpui::Rgba::from(under), gpui::Rgba::from(top));
    let a = t.a;
    gpui::Rgba { r: u.r + (t.r - u.r) * a, g: u.g + (t.g - u.g) * a, b: u.b + (t.b - u.b) * a, a: 1. }.into()
}


/// A click that says `event`.
pub(crate) fn launch_button(event: Event, key:String, theme:&Theme, placed:&Placed, cx:&mut Context<Shell>) -> gpui::Stateful<gpui::Div> {
    let down=event.clone();
    let button=crate::kit::elements::IconButton::new("new","sidebar/newThread",crate::kit::elements::ButtonKind::Sidebar,theme)
        .glyph(17.).on_click(cx.listener(move |shell:&mut Shell,e:&ClickEvent,_,cx| {
            cx.stop_propagation();
            if matches!(e,ClickEvent::Keyboard(_)) || shell.sidebar.pressed_project.take().as_ref()==Some(&event) {
                shell.sidebar_event(event.clone(),cx);
            }
        }));
    tipped(div().id("new-project-action").relative().on_mouse_down(gpui::MouseButton::Left,cx.listener(move |shell:&mut Shell,_,_,cx| {
        shell.sidebar.pressed_project=Some(down.clone());
        cx.stop_propagation();
    })).child(button),key,Tip::new(cadrega_i18n::t("shell.sidebar.newChat")).board(),placed,cx)
}

pub(crate) fn event(cx: &mut Context<Shell>, event: Event) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
    cx.listener(move |shell: &mut Shell, click: &ClickEvent, _, cx| {
        match click {
            ClickEvent::Mouse(_) => shell.sidebar_press(event.clone(), cx),
            ClickEvent::Keyboard(_) => shell.sidebar_event(event.clone(), cx),
        }
    })
}

fn sidebar_empty_view(ink: &Ink, glyph: &str, title: &'static str, detail: &'static str) -> gpui::Div {
    empty_lines(ink, glyph, title, detail, |_| {})
}

// Center intrinsic, unwrapped lines once, in flex layout. A stretched text node with a
// separate wrap width can have a different alignment origin at paint time.
fn empty_lines(ink: &Ink, glyph: &str, title: &'static str, detail: &'static str, mut observe: impl FnMut(&gpui::TextLayout)) -> gpui::Div {
    let t = &ink.t;
    let room = (ink.list_w - 32.).clamp(1., 245.);
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in detail.split_whitespace() {
        let next = if line.is_empty() { word.to_owned() } else { format!("{line} {word}") };
        if !line.is_empty() && ink.measure.as_ref().is_some_and(|m| m.width(&next, Type::META, false) > room) {
            lines.push(line);
            line = word.to_owned();
        } else {
            line = next;
        }
    }
    lines.push(line);
    let title = gpui::StyledText::new(title);
    observe(title.layout());
    let mut subtitle = div().flex().flex_col().items_center();
    for line in lines {
        let detail = gpui::StyledText::new(line);
        observe(detail.layout());
        subtitle = subtitle.child(div().whitespace_nowrap().typeset(Type::META, t.font).text_color(t.side.fg.opacity(0.34)).child(detail));
    }
    div()
        .w_full().flex().flex_col().items_center().justify_center()
        .px(px(16.)).pt(px(28.)).pb(px(18.)).gap(px(7.))
        .child(div().mb(px(4.)).child(icon(glyph).size(px(42.)).color(t.side.fg.opacity(0.32))))
        .child(div().whitespace_nowrap().typeset(Type::ROW, t.font).text_color(t.side.fg.opacity(0.48)).child(title))
        .child(subtitle)
}

/// The 18 px column a row leads with: a folder's icon, a row's state.
pub(crate) fn lead(child: impl IntoElement) -> gpui::Div {
    div().flex_none().size(px(m::LEAD)).flex().items_center().justify_center().child(child)
}

/// Records where its parent was drawn, under `key`.
/// Whether the pointer, at `mouse` (the window's: `Window::POINTER_AWAY` while it is out of the
/// window or on a popover over it), is on what was drawn under `key` in the frame drawn last; None
/// when nothing was. GPUI tells hovers on the pointer's moves only (vendor/gpui div.rs,
/// `on_hover`): what moved under a pointer at rest (a scroll, a Computer's catalogue, a row gone)
/// is known here, from where things are drawn.
pub(crate) fn pointer_on(map: &Placed, key: &str, mouse: gpui::Point<gpui::Pixels>) -> Option<bool> {
    map.borrow().get(key).map(|b| b.contains(&mouse))
}

pub(crate) fn placed(map: &Placed, key: &str) -> impl IntoElement {
    let (map, key) = (map.clone(), key.to_string());
    // Pinned to its parent's corner: an absolute box without an inset sits where it would
    // have flowed, after its siblings.
    canvas(move |bounds, _, _| map.borrow_mut().insert(key, bounds), |_, _, _, _| {}).absolute().top_0().left_0().size_full()
}

thread_local! {
    /// Each closed group's number as drawn, the one it goes to, and when.
    static COUNTS: std::cell::RefCell<HashMap<String, (usize, usize, Option<Instant>)>> = std::cell::RefCell::new(HashMap::new());
}

/// A group's number as drawn: it changes when the cards moving into or out of it land
/// (flip.rs `landing`), at once otherwise.
pub(crate) fn shown_count(group: &str, count: usize) -> usize {
    let now = Instant::now();
    COUNTS.with(|c| {
        let mut c = c.borrow_mut();
        let entry = c.entry(group.to_string()).or_insert((count, count, None));
        if entry.1 != count {
            entry.1 = count;
            entry.2 = flip::landing();
        }
        if entry.2.is_none_or(|at| at <= now) {
            entry.0 = entry.1;
            entry.2 = None;
        }
        entry.0
    })
}

/// `placed` for a part of a row (its state, its title, a sign of its end), only while the
/// sidebar scene measures (switches.rs `sidebar_geometry`): otherwise nothing is built. The
/// parent must be positioned (`relative`), as for `placed`.
pub(crate) fn probe(map: &Placed, key: &str) -> Option<impl IntoElement> {
    crate::switches::sidebar_geometry().map(|_| placed(map, key))
}

fn section_label(text: &'static str, ink: &Ink) -> impl IntoElement {
    div().h(px(m::SECTION)).px(px(7.)).flex().items_center().text_color(ink.t.side.section).typeset(Type::SECTION, ink.t.font).child(text)
}

/// The filter in use, as a chip that takes it off.
fn filter_chip(filter: SidebarFilter, ink: &Ink, cx: &mut Context<Shell>) -> impl IntoElement {
    let t = &ink.t;
    let off = SidebarOp::SetView { view: ViewPatch { filter: Some(SidebarFilter::All), ..Default::default() } };
    div().flex().child(
        div()
            .id("sb-filter-chip")
            .flex()
            .items_center()
            .gap(px(12.))
            .mx(px(7.))
            .mb(px(8.))
            .px(px(8.))
            .py(px(3.))
            .border_1()
            .border_color(t.side.border)
            .rounded(px(6.))
            .bg(t.side.hover)
            .text_color(t.side.muted)
            .typeset(style::kind(13., 20., 400., crate::kit::fonts::Tracking::Normal), t.font)
            .hover(|s| s.text_color(t.side.fg))
            .child(div().truncate().child(filter_label(filter)))
            .child("×")
            .on_click(event(cx, Event::Arrange(off))),
    )
}

/// The Computer the list is filtered to, as a chip that lists every Computer again.
fn computer_chip(name: &str, ink: &Ink, cx: &mut Context<Shell>) -> impl IntoElement {
    let t = &ink.t;
    let all = Event::Present(crate::computers_view::Present::Filter(crate::computers_view::Filter::All));
    div().flex().child(
        div()
            .id("sb-computer-chip")
            .flex()
            .items_center()
            .gap(px(12.))
            .mx(px(7.))
            .mb(px(8.))
            .px(px(8.))
            .py(px(3.))
            .border_1()
            .border_color(t.side.border)
            .rounded(px(6.))
            .bg(t.side.hover)
            .text_color(t.side.muted)
            .typeset(style::kind(13., 20., 400., crate::kit::fonts::Tracking::Normal), t.font)
            .hover(|s| s.text_color(t.side.fg))
            .child(div().truncate().child(cadrega_i18n::tf("shell.sidebar.only", &[("name", &(name).to_string())])))
            .child("×")
            .on_click(event(cx, all)),
    )
}

/// The sidebar's own top row, in the sidebar layout: the lights' room, the name, Usage and
/// the toggle, each a circle of 32 as the titlebar's own are (`ButtonKind::Panel`).
fn top_row(width: f32, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> impl IntoElement {
    use crate::kit::elements::{ButtonKind, IconButton};
    let t = &ink.t;
    div()
        .relative()
        .flex_none()
        .h(px(m::TOP))
        .px(px(m::SIDE))
        .flex()
        .items_center()
        .justify_end()
        .window_control_area(gpui::WindowControlArea::Drag)
        .child(brand(width, t))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(4.))
                .child(tipped(
                    div().id("tip-sb-usage").relative().child(placed(placed_at, "sb-usage")).child(IconButton::new("sb-usage", "inline/usage", ButtonKind::Panel, t).glyph(18.).on_click(event(cx, Event::Usage))),
                    "sb-usage",
                    Tip::new(cadrega_i18n::t("shell.menu.usage")).keys("⇧⌘U"),
                    placed_at,
                    cx,
                ))
                .child(div().relative().child(placed(placed_at, "sb-toggle")).child(IconButton::new("sb-toggle", "sidebar", ButtonKind::Panel, t).on_click(event(cx, Event::ToggleSidebar)))),
        )
}

/// «▙▚ Cadrega», centred in a row `width` wide; under 268 px the name alone (chrome.css).
pub(crate) fn brand(width: f32, t: &Theme) -> impl IntoElement {
    div()
        .absolute()
        .top_0()
        .bottom_0()
        .left_0()
        .w(px(width))
        .flex()
        .items_center()
        .justify_center()
        .gap(px(8.))
        .text_color(t.chrome.ink_strong)
        .typeset(Type::BRAND, t.font)
        .when(width >= 268., |d| d.child(div().font_family(style::MONO).line_height(px(18.)).child("▙▚")))
        // A window on another Computer says which (core.rs `computer_name`): never taken for this Mac's.
        .child(div().min_w_0().truncate().child(crate::core::computer_name().unwrap_or("Cadrega")))
}

fn update_bar(update: &AppUpdateBanner, t: &Theme, placed: &Placed, window: &mut Window, cx: &mut Context<Shell>) -> gpui::Div {
    use cadrega_i18n::tf;
    let version = update.version.clone();
    let actual = update.verified.as_ref().and_then(|u| u.version.split('+').next()).unwrap_or(&version);
    let shown = format!("v{actual}");
    let vars = &[("version", shown.as_str())];
    let release = tf("common.update.tooltip", vars);
    let restart = matches!(update.phase, UpdatePhase::ReadyToRestart);
    let progress = update.fill(Instant::now());
    let (label, tooltip, action) = match &update.phase {
        UpdatePhase::Available => (tf("common.update.button", vars),
            if update.downloadable() { tf("common.update.downloadTooltip", vars) } else { release.clone() }, Some(Event::StartUpdate)),
        UpdatePhase::Downloading { progress: percent, .. } => {
            if progress < percent.map(f32::from) { window.request_animation_frame(); }
            let label = match percent {
                Some(n) => tf("common.update.downloading", &[("progress", &n.to_string())]),
                None => tf("common.update.downloadingUnknown", vars),
            };
            (label.clone(), label, None)
        }
        UpdatePhase::Verifying | UpdatePhase::Ready { .. } => {
            let label = tf("common.update.verifying", vars);
            (label.clone(), label, None)
        }
        UpdatePhase::Installing => {
            let label = tf("common.update.installing", vars);
            (label.clone(), label, None)
        }
        UpdatePhase::ReadyToRestart => (tf("common.update.restart", vars), tf("common.update.restartTooltip", vars), Some(Event::RestartToUpdate)),
        UpdatePhase::Error(reason) => (tf("common.update.retry", vars), tf("common.update.errorTooltip", &[("error", reason)]), Some(Event::StartUpdate)),
    };
    let glyph = match &update.phase {
        UpdatePhase::Available => "updateDownload",
        UpdatePhase::Downloading { .. } => "updateTransfer",
        UpdatePhase::Verifying | UpdatePhase::Ready { .. } => "shield",
        UpdatePhase::ReadyToRestart => "refresh",
        UpdatePhase::Installing => "clock",
        UpdatePhase::Error(_) => "alert",
    };
    let open = div().id("sb-update").relative().flex_1().min_w_0().flex().items_center()
        .h(px(28.)).px(px(8.)).gap(px(11.)).rounded(px(14.))
        .typeset(Type::FOOTER, t.font).text_color(if restart { t.side.fg } else { t.side.idle })
        .child(lead(icon(glyph).size(px(m::LEAD))))
        .child(div().min_w_0().truncate().child(label))
        .when_some(action, |d, event| d.cursor_pointer().hover(|s| s.bg(t.side.hover).text_color(t.side.fg))
            .on_click(cx.listener(move |shell: &mut Shell, _, _, cx| shell.sidebar_event(event.clone(), cx))));
    let mut pill = div().relative().flex().items_center().rounded(px(14.)).overflow_hidden()
        .bg(t.side.fg.opacity(if restart { 0.14 } else { 0.08 }))
        .when_some(progress, |d, n| d.child(div().absolute().left_0().top_0().h_full()
            .w(gpui::relative(n / 100.)).bg(t.side.fg.opacity(0.12))))
        .child(tipped(open, "sb-update", Tip::new(tooltip).board(), placed, cx));
    let button = |id, name| div().id(id).relative().flex_none().size(px(28.)).rounded(px(14.))
        .flex().items_center().justify_center().text_color(t.side.muted).cursor_pointer()
        .hover(|s| s.bg(t.side.hover).text_color(t.side.fg)).child(icon(name).size(px(14.)));
    if matches!(update.phase, UpdatePhase::Error(_)) && update.downloadable() {
        let url = update.url.clone();
        let link = button("sb-update-release", "external").on_click(move |_, _, cx| crate::panel::activity::open_outside(&url, cx));
        pill = pill.child(tipped(link, "sb-update-release", Tip::new(release).board(), placed, cx));
    }
    let cancel = matches!(update.phase, UpdatePhase::Downloading { .. });
    if cancel || update.phase.dismissible() {
        let tip = if cancel { cadrega_i18n::t("common.update.cancel") } else { cadrega_i18n::t("common.update.dismiss") };
        let dismiss = button("sb-dismiss-update", "close").on_click(cx.listener(move |shell: &mut Shell, _, _, cx| {
            cx.stop_propagation();
            shell.sidebar_event(if cancel { Event::CancelUpdate } else { Event::DismissUpdate(version.clone()) }, cx);
        }));
        pill = pill.child(tipped(dismiss, "sb-dismiss-update", Tip::new(tip).board(), placed, cx));
    }
    div().relative().flex_none().h(px(UPDATE_BAR)).px(px(m::SIDE)).pt(px(6.)).bg(t.footer.ground).child(pill)
}

/// Settings, Immagini and Connect, in the sidebar layout (in the other the rail has Settings
/// and Immagini). On the card's own ground, over the list that goes on under it: the list's
/// fade comes to it in place of a rule, so what scrolls under it dissolves rather than being
/// cut at a line. Narrower than 244, Connect gives up its glyph so Settings keeps its word (the
/// footer's container query).
fn footer(width: f32, connected: bool, imagine: bool, fade: f32, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::Div {
    let t = &ink.t;
    let f = &t.footer;
    let narrow = width <= 244.;
    let (connect, connect_hover, corners) = (f.connect.clone(), f.connect_hover.clone(), t.corners);
    let selected = t.selected_row.fill.solid();
    div()
        .relative()
        .flex_none()
        .flex()
        .items_center()
        .gap(px(8.))
        .px(px(m::SIDE))
        .pt(px(9.))
        .pb(px(8.))
        .h(px(FOOTER))
        .bg(f.ground)
        .child(
            crate::kit::elements::row("sb-settings", t, false)
                .relative()
                .opacity(fade)
                .child(placed(placed_at, "sb-settings"))
                // Only Settings yields space. The kit row starts w_full, and its
                // intrinsic text width must not push the last button past the edge.
                .flex_1()
                .flex_basis(px(0.))
                .min_w_0()
                .w_auto()
                .overflow_hidden()
                .child(lead(icon("sidebar/settings").size(px(18.))))
                .child(div().flex_1().min_w_0().truncate().child(cadrega_i18n::t("shell.sidebar.settings")))
                .when(!connected, |d| d.child(div().min_w_0().truncate().typeset(Type::META, t.font).text_color(t.side.section).child(cadrega_i18n::t("shell.sidebar.connectingStatus"))))
                .on_click(event(cx, Event::Settings(""))),
        )
        .child(div().flex_none().opacity(fade).child(tipped(
            div()
                .id("sb-images")
                .relative()
                .child(placed(placed_at, "sb-images"))
                .flex_none()
                .w(px(if narrow { 28. } else { 30. }))
                .h(px(30.))
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(7.))
                .text_color(if imagine { t.side.fg } else { t.side.muted })
                .when(imagine, |d| d.bg(selected))
                .hover(|s| s.bg(t.side.hover).text_color(t.side.fg))
                .child(icon("sidebar/imagine").size(px(18.)))
                .on_click(event(cx, Event::Imagine)),
            "sb-images",
            Tip::new(cadrega_i18n::t("shell.menu.images")).keys("⌘I").board(),
            placed_at,
            cx,
        )))
        .child(
            div()
                .id("sb-connect")
                .group("sb-connect")
                .relative()
                .opacity(fade)
                .child(placed(placed_at, "sb-connect"))
                .child(canvas(|_, _, _| (), move |bounds, _, window, _| crate::kit::elements::paint_surface(bounds, &connect, corners, window)).absolute().inset_0())
                .child(div().absolute().inset_0().invisible().group_hover("sb-connect", |s| s.visible()).child(
                    canvas(|_, _, _| (), move |bounds, _, window, _| {
                        let hover = crate::kit::theme::Surface { fill: connect_hover.clone(), rim: None, border: None, edge: None, shadows: vec![], radius: 999. };
                        crate::kit::elements::paint_surface(bounds, &hover, corners, window)
                    })
                    .size_full(),
                ))
                .flex_none()
                .flex()
                .items_center()
                .gap(px(6.))
                .h(px(26.))
                .pl(px(8.))
                .pr(px(if narrow { 8. } else { 10. }))
                .text_color(t.side.idle)
                .typeset(Type::FOOTER, t.font)
                .hover(|s| s.text_color(t.side.fg))
                .when(!narrow, |d| d.child(div().relative().child(icon("inline/mcp").size(px(15.)))))
                .child(div().relative().flex_none().whitespace_nowrap().child("Connect"))
                .on_click(event(cx, Event::Settings("connect"))),
        )
}

pub(crate) fn find<'a>(model: Option<&'a Model>, id: &str) -> Option<&'a Conversation> {
    model.and_then(|m| m.state.conversation(id))
}

pub(crate) fn element_id(prefix: &str, id: &str) -> ElementId {
    ElementId::Name(SharedString::from(format!("{prefix}:{id}")))
}

impl Shell {
    /// The time the sidebar reads: the fixture's, or now.
    pub fn now(&self) -> f64 {
        self.sidebar.clock_now().unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.))
    }

    /// What the sidebar, the titlebar's tools, the rail and the chat's header ask.
    /// Only the pointer proposes a field. Accessible and keyboard activations use sidebar_event.
    pub(crate) fn sidebar_press(&mut self, event: Event, cx: &mut Context<Self>) {
        use crate::front::Front;
        let front = match &event {
            Event::Select(id) => Front::here(id),
            Event::SelectPaired(key) => Some(Front::Chat(key.clone())),
            _ => None,
        };
        if let Some(front) = &front
            && (self.modal() || self.conversation_row(front).is_none() || !self.may_come_in(front)) { return }
        self.measure_row(&event, cx);
        if let Some(front) = front.as_ref().filter(|_| self.pano_is_open()) {
            self.later_brought(front);
            self.pano_preview(front.clone(), 1., false, cx);
            self.pano_close(Some(crate::model::CHAT_TAB.into()), cx);
            return;
        }
        self.sidebar_event(event, cx);
        if let Some(front) = front && self.pending_chat().as_ref().unwrap_or(&self.current) == &front {
            self.choose_field(front);
        }
    }

    fn reveal_project(&mut self, source:&crate::launcher::MatchFrom,target:&crate::launcher::MatchFrom,cx:&mut Context<Self>) {
        self.sync_project_links();
        let Some(on)=crate::launcher::computer(&target.computer) else {return};
        if self.sidebar.relations.source(&on,&target.cwd).as_ref()!=Some(target) ||
            !self.sidebar.relations.matches(source,&on).1.iter().any(|c| c.cwd==target.cwd) {
            self.sidebar.notice=Some((None,cadrega_i18n::t("shell.sidebar.theProjectRelationshipChanged").into())); cx.notify(); return;
        }
        let pins=self.paired_entries().iter().map(|e|e.pin.clone()).collect::<Vec<_>>();
        if !self.sidebar.computers.filter_with(&pins).shows(&on) {self.present(crate::computers_view::Present::Filter(crate::computers_view::Filter::All),cx);}
        self.present(crate::computers_view::Present::Fold {computer:on.clone(),folded:false},cx);
        if let Some(pin)=on.pin().filter(|pin| self.paired_entry(pin).is_some_and(|e|crate::paired::readable(e).is_none())) {
            self.present(crate::computers_view::Present::Saved(pin.clone(),true),cx);
        }
        let state=self.model.as_ref().and_then(|m|m.sidebar.as_ref());
        let empty=self.project_catalog(&on).and_then(|p|p.find(&target.cwd)).is_some_and(|p|p.chats==0);
        if state.is_some_and(|s| s.view.filter!=SidebarFilter::All || empty && !s.view.empty_groups) {
            self.sidebar_event(Event::Arrange(SidebarOp::SetView {view:ViewPatch{filter:Some(SidebarFilter::All),empty_groups:empty.then_some(true),..Default::default()}}),cx);
        }
        let key=merged::folder_key(&on,&target.cwd);
        self.sidebar.reveal=Some((format!("group:{key}"),5));
        cx.notify();
    }

    pub fn sidebar_event(&mut self, event: Event, cx: &mut Context<Self>) {
        match event {
            Event::Select(id) => {
                self.sidebar.imagine = false;
                self.sidebar.artifacts = false;
                self.select_chat(id, cx);
            }
            Event::RevealProject {source,target} => self.reveal_project(&source,&target,cx),
            Event::NewChat(Some(cwd)) => self.choose_launch(crate::front::Computer::Here,crate::launcher::Intent::Project(cwd),cx),
            Event::NewChat(None) => self.choose_hereabouts(cx),
            Event::NewBot(home) => { self.start_bot_form(home, None); cx.notify(); }
            Event::NewRecent => self.choose_launch(crate::front::Computer::Here,crate::launcher::Intent::Projectless,cx),
            Event::Launch {computer,incarnation,intent} => {
                if computer.pin().is_some_and(|p|self.paired_entry(p).is_none_or(|e|Some(&e.incarnation)!=incarnation.as_ref())) {
                    self.sidebar.notice=Some((None,cadrega_i18n::t("shell.sidebar.pairingChanged").into())); cx.notify();
                } else { self.choose_launch(computer,intent,cx); }
            }
            Event::Imagine => {
                self.sidebar.imagine = true;
                self.sidebar.artifacts = false;
                self.tell_new_chat();
                self.go_to(crate::front::Front::new_chat(), 1., 0., cx);
            }
            Event::Artifacts => {
                self.dismiss_settings(cx);
                self.sidebar.imagine = false;
                self.sidebar.artifacts = true;
                self.tell_new_chat();
                self.go_to(crate::front::Front::new_chat(), 1., 0., cx);
                cx.notify();
            }
            Event::Arrange(op) => arrange(self, op, cx),
            Event::ToggleSidebar => self.shortcut("b", true, false, false, false, cx),
            Event::StartUpdate => self.transfer_update(false, cx),
            Event::CancelUpdate => self.transfer_update(true, cx),
            Event::RestartToUpdate => {
                if let Some(update) = &self.sidebar.app_update && update.can_self_update
                    && matches!(update.phase, UpdatePhase::ReadyToRestart) && let Some(verified) = &update.verified {
                    crate::app::request_update_restart(verified.clone(), cx);
                }
            }
            Event::DismissUpdate(version) => {
                if crate::core::computer_name().is_some() || !self.sidebar.app_update.as_ref().is_some_and(|u| u.version == version && u.phase.dismissible()) { return }
                self.sidebar.app_update = None;
                cx.notify();
                if let Some(model) = &self.model {
                    let call = model.client.call("app.update.dismiss", serde_json::json!({ "version": version }));
                    cx.spawn(async move |_, _| { let _ = call.await; }).detach();
                }
            }
            Event::Settings(section) => self.open_settings((!section.is_empty()).then(|| section.to_string()), cx),
            Event::Overlay(mut overlay) => {
                if overlay["kind"] == "search" {
                    // A page of this Mac's: the chat in front by its local id (none for a paired Computer's).
                    overlay["args"] = serde_json::json!({ "conversationId": self.current.local().unwrap_or_default() });
                }
                self.show_overlay(overlay);
            }
            // A folder of this Mac means nothing to a core on another Computer (docs/connect.md).
            Event::AddProject if crate::core::window().is_some() => eprintln!("sidebar: a project of another Computer is not chosen from this Mac's folders yet"),
            Event::AddProject => {
                let paths = cx.prompt_for_paths(gpui::PathPromptOptions { files: false, directories: true, multiple: false, prompt: None });
                cx.spawn(async move |this, cx| {
                    let Ok(Ok(Some(paths))) = paths.await else { return };
                    let Some(folder) = paths.first().map(|p| p.to_string_lossy().to_string()) else { return };
                    let _ = this.update(cx, |shell, cx| {
                        shell.sidebar_event(Event::Arrange(SidebarOp::HideProject { cwd: folder.clone(), hidden: false }), cx);
                        shell.sidebar_event(Event::NewChat(Some(folder)), cx);
                    });
                })
                .detach();
            }
            Event::Usage => self.toggle_usage(cx),
            Event::SelectPaired(key) => self.select_paired(key, cx),
            Event::Present(change) => self.present(change, cx),
            Event::OpenThere { pin, root, open } => {
                let families = self.sidebar.families.entry(pin).or_default();
                families.retain(|f| *f != root);
                if open {
                    families.push(root);
                }
                self.refresh_order();
            }
            Event::Try(pin) => {
                if let Some(broker) = self.broker.as_ref() {
                    broker.try_computer(&pin);
                }
            }
        }
        cx.notify();
    }

    /// A paired Computer's chat to the front from its row: only through `go_to`, which brings it
    /// only while it may come in (paired.rs `may_come_in`). Nothing of this Mac's core is asked.
    fn select_paired(&mut self, key: crate::front::ChatKey, cx: &mut Context<Self>) {
        let front = crate::front::Front::Chat(key);
        if front.paired().is_none() || !self.may_come_in(&front) {
            return;
        }
        self.sidebar.imagine = false;
        self.sidebar.artifacts = false;
        if front == self.current { self.reads.pressed(&front); }
        self.go_to(front, 1., 0., cx);
    }

    /// A change to this window's presentation of the Computers: kept in its file by the shell that
    /// holds the data folder (computers_view.rs), and the list and its walk as they now show.
    pub(crate) fn present(&mut self, mut change: crate::computers_view::Present, cx: &mut Context<Self>) {
        if let crate::computers_view::Present::Panel(key, panel) = &mut change
            && (!panel.open || panel.full)
            && let Some(crate::shell::Resize::Remote { owner, width, .. }) = &self.resizing
            && owner == key {
            panel.width = *width;
            self.resizing = None;
        }
        if self.broker.is_none() || !self.sidebar.computers.apply(&change) {
            return;
        }
        self.save_computers_view();
        if !matches!(change, crate::computers_view::Present::Panel(..)) {
            self.tell_hidden(false);
            self.refresh_order();
        }
        cx.notify();
    }

    /// The Computers hidden from the sidebar, said to the helper for Settings › Computer when the
    /// list changed since it was last said, or whatever was said before (`again`: a helper ready, a
    /// «Mostra» heard).
    pub(crate) fn tell_hidden(&mut self, again: bool) {
        if self.broker.is_none() { return; }
        if again {
            self.sidebar.hidden_told.forget();
        }
        self.sidebar.hidden_told.tell(&self.sidebar.computers, &self.helper);
    }

    /// Whether this window lists paired Computers' chats, told to the helper when it changes
    /// (`again`: to a helper that says it is ready). Only with the switch on (a broker).
    pub(crate) fn tell_paired(&mut self, again: bool) {
        if self.broker.is_none() { return; }
        if again {
            self.sidebar.paired_told.forget();
        }
        let paired = !self.paired_entries().is_empty();
        self.sidebar.paired_told.tell(paired, &self.helper);
    }

    /// The new chat's page reads its folder and whether Immagini or Artefatti is in its place.
    pub(crate) fn tell_new_chat(&mut self) {
        // Returning to a native draft must not turn a parked gallery into a
        // web composer. Its directory is sent again on the next placement.
        if self.parking_artifacts() { return; }
        let context = serde_json::json!({ "directory": self.sidebar.directory, "imagine": self.sidebar.imagine, "artifacts": self.sidebar.artifacts });
        self.surfaces.context(&self.helper, "chat:new", context);
    }

    /// A chat to the front from the chrome. It is read once it is in front, as the web build
    /// marks it when shown (`Shell::see_front`): read at the press, before it was the chat in
    /// front, the list found it read already and never held it among Completate while open.
    fn select_chat(&mut self, id: String, cx: &mut Context<Self>) {
        // A fixture has no core: the window marks it read, a moment after the chat has come in
        // front, as a core's answer comes (the chat held among Completate meanwhile).
        if self.core.is_none() {
            let read = id.clone();
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(std::time::Duration::from_millis(50)).await;
                let _ = this.update(cx, |shell, cx| {
                    let now = shell.now();
                    if let Some(c) = shell.model.as_mut().and_then(|m| m.state.conversations.iter_mut().find(|c| c.id == read)).filter(|c| c.unseen()) {
                        c.read_at = Some(now);
                        c.seen = c.outcome;
                    }
                    cx.notify();
                });
            })
            .detach();
        }
        // A row of this Mac's sidebar names a chat of this Mac's.
        let Some(front) = crate::front::Front::here(&id) else { return };
        // The person brought it: its reminder is taken once it stays (later.rs `Taking`).
        self.later_brought(&front);
        // In front already, a press on its row reads what was left unread there: what a step
        // of the walk found so, or the person marked so.
        if front == self.current {
            self.reads.pressed(&front);
        }
        self.go_to(front, 1., 0., cx);
    }
}

#[test]
fn app_update_requires_an_available_release_of_cadrega() {
    use serde_json::json;
    let url = "https://github.com/Vitali115/Cadrega/releases/tag/v3.5.1";
    let mut status = json!({ "available": true, "latestVersion": "3.5.1", "releaseUrl": url });
    let banner = AppUpdateBanner::read(&status).unwrap();
    assert_eq!((banner.version.as_str(), banner.url.as_str()), ("3.5.1", url));
    status["available"] = json!(false);
    assert!(AppUpdateBanner::read(&status).is_none());
    status["available"] = json!(true);
    status["releaseUrl"] = json!("https://github.com/Vitali115/Cadrega/releases-other/latest");
    assert!(AppUpdateBanner::read(&status).is_none());
    assert!(AppUpdateBanner::read(&json!(null)).is_none());
}

#[test]
fn app_update_banner_tracks_transfers_and_dismissal() {
    use serde_json::json;
    use UpdatePhase::*;
    let mut status = json!({
        "available":true, "latestVersion":"3.5.2", "releaseUrl":"https://github.com/Vitali115/Cadrega/releases/tag/v3.5.2",
        "assetUrl":"https://github.com/Vitali115/Cadrega/releases/download/v3.5.2/Cadrega-3.zip",
        "sha256Url":"https://github.com/Vitali115/Cadrega/releases/download/v3.5.2/SHA256SUMS",
        "phase":"available", "progress":42, "downloadedBytes":420, "totalBytes":1000,
        "error":"bad digest", "stagedPath":"/stage/app.zip"
    });
    let mut banner = AppUpdateBanner::read(&status).unwrap();
    banner.can_self_update = true;
    assert!(banner.downloadable());
    banner.sha256_url = None;
    assert!(!banner.downloadable());
    for (name, phase, dismiss) in [
        ("available", Available, true),
        ("downloading", Downloading { progress: Some(42), downloaded: 420, total: Some(1000) }, false),
        ("verifying", Verifying, false),
        ("ready", Ready { staged_path: "/stage/app.zip".into() }, false),
        ("installing", Installing, false),
        ("error", Error("bad digest".into()), true),
    ] {
        status["phase"] = json!(name);
        let parsed = AppUpdateBanner::read(&status).unwrap().phase;
        assert_eq!(parsed, phase);
        assert_eq!(parsed.dismissible(), dismiss);
    }
    assert!(ReadyToRestart.dismissible());
    status["phase"] = json!("downloading");
    status["progress"] = json!(null);
    status["totalBytes"] = json!(null);
    assert_eq!(AppUpdateBanner::read(&status).unwrap().phase, Downloading { progress: None, downloaded: 420, total: None });
    let now = Instant::now();
    status["progress"] = json!(0);
    let from = AppUpdateBanner::read(&status).unwrap();
    status["progress"] = json!(42);
    let mut to = AppUpdateBanner::read(&status).unwrap();
    to.continue_fill(&from, now);
    assert_eq!(to.fill(now), Some(0.));
    assert_eq!(to.fill(now + Duration::from_millis(60)), Some(21.));
    assert_eq!(to.fill(now + Duration::from_millis(120)), Some(42.));
    status["dismissedVersion"] = json!("3.5.2");
    status["currentVersion"] = json!("3.5.1");
    assert!(AppUpdateBanner::read(&status).is_none());
    assert!(!AppUpdateBanner::dismissed_release(&status).unwrap().downloadable());
    status["currentVersion"] = json!("3.5.2");
    assert!(AppUpdateBanner::dismissed_release(&status).is_none());
}

#[cfg(test)]
mod dots_beat_tests {
    //! The dots' beat with its one consumer, the shell's render (`dots_upkeep`, its decision
    //! `dots_beat`), and the paint that asks (`rows::dots_painted`). A frame is a render then a
    //! paint; the beat's timer coming is `set_dots_waiting(false)` before the render it notifies.
    use super::*;
    use gpui::{Bounds, point, px, size};

    fn reset() {
        let _ = rows::take_dots_drawn();
        rows::set_dots_waiting(false);
    }
    fn clip() -> Bounds<gpui::Pixels> {
        Bounds { origin: point(px(0.), px(0.)), size: size(px(300.), px(60.)) }
    }
    /// Dots painted at `x` in a 300-wide clip; whether they asked a frame now.
    fn paint(x: f32) -> bool {
        rows::dots_painted(Bounds { origin: point(px(x), px(10.)), size: size(px(12.5), px(12.5)) }, clip())
    }
    /// The beat's timer comes.
    fn tick() {
        rows::set_dots_waiting(false);
    }

    // From GPT-6 Astra's third reading (review-tests/dots-third-scenarios.rs). Its harness ran
    // `ask_dots` with a stand-in executor; here the consumer is `dots_beat`, which decides what
    // `dots_upkeep` arms, and the timer coming is `tick`. Its failing case was the Panoramica
    // with the sidebar away, where no view called a consumer: now the shell's render serves the
    // beat whatever shows, so the case is the same as any other.
    /// The reader's ninth finding: a phrase's next change from a peer's absurd date, or none
    /// at all, arms a bounded wake or none, and never panics.
    #[test]
    fn an_absurd_next_change_never_panics() {
        use gpui::{Context, Render, TestAppContext, Window};
        struct Shown;
        impl Render for Shown {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                gpui::div()
            }
        }
        let mut cx = TestAppContext::single();
        let window = cx.add_window(|_, _| Shown);
        window
            .update(&mut cx, |_, _, cx| {
                for (next, now) in [(1e30, 0.), (f64::NAN, 0.), (-5., 0.), (f64::INFINITY, 0.), (0., 1e30)] {
                    rows::wake_at(next, now, cx.entity_id(), cx);
                }
            })
            .unwrap();
        cx.run_until_parked();
    }

    /// The reader's first finding: the held chats' wake, asked after the beat by the same entity,
    /// took the beat's place, and the dots never asked again. Two slots now: both come.
    #[test]
    fn the_held_wake_never_takes_the_dots_beats_place() {
        use gpui::{Context, Render, TestAppContext, Window};
        struct Shown;
        impl Render for Shown {
            fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
                gpui::div()
            }
        }
        reset();
        let mut cx = TestAppContext::single();
        let window = cx.add_window(|_, _| Shown);
        window
            .update(&mut cx, |_, window, cx| {
                // The beat first (`dots_upkeep`), the rest's wake after (the render's held step).
                assert!(paint(10.) && dots_beat());
                crate::refresh::ambient_in(window, cx, DOTS_WAKE, Instant::now() + DOTS_EVERY, |_, cx| {
                    rows::set_dots_waiting(false);
                    cx.notify();
                });
                crate::refresh::ambient_in(window, cx, HELD_WAKE, Instant::now() + Duration::from_millis(350), |_, cx| cx.notify());
            })
            .unwrap();
        assert!(rows::dots_waiting());
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_millis(400));
        cx.run_until_parked();
        assert!(!rows::dots_waiting(), "the beat came: the dots ask again");
        reset();
    }

    #[test]
    fn panorama_with_hidden_sidebar_must_keep_visible_chip_animating() {
        reset();
        // A working chat's chip is painted: its first frame asked.
        assert!(paint(10.));
        // The frame it asked: the render serves the beat, the chip is painted again.
        for _ in 0..120 {
            assert!(dots_beat(), "visible Panoramica chip stops: no timer and no next frame after the initial paint");
            assert!(!paint(10.));
            tick();
        }
        reset();
    }

    #[test]
    fn visible_rows_start_and_keep_a_single_33ms_timer() {
        reset();
        assert!(!dots_beat());
        assert!(paint(10.));
        for _ in 0..120 {
            assert!(dots_beat());
            assert!(!paint(10.) && !paint(60.));
            // Asked again before the beat comes: one timer.
            assert!(!dots_beat());
            tick();
        }
        reset();
    }

    #[test]
    fn sidebar_dots_only_join_the_shared_wake_for_their_own_active_row() {
        let row = |id: &str, silent: bool| {
            let mut value = serde_json::json!({"id":id,"title":id,"provider":"demo","cwd":"/test",
                                              "runId":id,"updatedAt":1,"state":"running"});
            if silent { value["silent"] = true.into(); }
            serde_json::from_value(value).unwrap()
        };
        let paint_row = |chat| {
            let status = cadrega_sidebar::row_status(chat, cadrega_sidebar::SidebarStatus::Running).unwrap();
            assert_eq!(status.run_id.as_deref(), Some(chat.id.as_str()));
            rows::run_dots_painted(status.resting, clip(), clip())
        };
        let quiet = row("conductor",true);
        let child = row("child",false);
        reset();
        assert!(!paint_row(&quiet));
        assert!(!dots_beat());
        assert!(paint_row(&child));
        assert!(dots_beat());
        assert_eq!(cadrega_sidebar::group_run([&quiet, &child].into_iter()), Some(("child", false)));
        assert_eq!(cadrega_sidebar::group_run([&quiet].into_iter()), Some(("conductor", true)));
        tick();
        assert!(paint_row(&row("conductor",false)));
        reset();
    }

    #[test]
    fn hide_then_show_and_scroll_into_view_restart_the_clock() {
        reset();
        // Out of the clip: nothing.
        assert!(!paint(-40.));
        assert!(!dots_beat());
        // In sight: a frame, then the beat.
        assert!(paint(10.));
        assert!(dots_beat());
        assert!(!paint(10.));
        // Gone before the beat comes: one more beat for what was painted, then none.
        tick();
        assert!(dots_beat());
        tick();
        assert!(!dots_beat());
        // Shown again: it starts once.
        assert!(paint(10.));
        assert!(dots_beat());
        reset();
    }
}

#[cfg(test)]
mod stops_tests {
    //! The switch's three stops and the slide between any two of them (docs/shell.md «Per dopo»):
    //! the side a slide comes from, the turn back from where both lists are drawn, a third stop
    //! asked mid-way, and the two fingers' one stop a gesture.
    use super::*;
    use cadrega_core_client::SidebarView;
    use gpui::{Modifiers, ScrollDelta, TouchPhase, point};

    const PROJECTS: later::Shown = later::Shown { group_by: SidebarGroupBy::Project, later: false };
    const ACTIVITY: later::Shown = later::Shown { group_by: SidebarGroupBy::Status, later: false };
    const LATER: later::Shown = later::Shown { group_by: SidebarGroupBy::Status, later: true };

    /// Where a slide draws its two lists, as shares of a list's width (`render`: the leaving one
    /// at `-dir · e`, the coming one at `dir · (1 − e)`).
    fn drawn(s: &Slide, now: Instant) -> (f32, f32) {
        let e = s.progress(now);
        (-s.dir * e, s.dir * (1. - e))
    }
    fn under_way(from: later::Shown, dir: f32, p: f32, now: Instant) -> Slide {
        Slide { from, dir, from_p: p, at: now }
    }

    #[test]
    fn a_slide_comes_from_the_side_its_stop_is_on() {
        let now = Instant::now();
        assert_eq!(Slide::toward(None, PROJECTS, ACTIVITY, now), Slide { from: PROJECTS, dir: 1., from_p: 0., at: now });
        assert_eq!(Slide::toward(None, ACTIVITY, LATER, now).dir, 1.);
        assert_eq!(Slide::toward(None, LATER, PROJECTS, now).dir, -1.);
        // From one of the menu's other groupings, the stops are on its left.
        assert_eq!(Slide::toward(None, later::Shown { group_by: SidebarGroupBy::Date, later: false }, LATER, now).dir, -1.);
    }

    #[test]
    fn back_to_the_list_leaving_both_turn_round_where_they_are_drawn() {
        let now = Instant::now();
        for p in [0.1, 0.3, 0.5, 0.8] {
            let running = under_way(ACTIVITY, 1., p, now);
            let back = Slide::toward(Some(&running), LATER, ACTIVITY, now);
            assert_eq!((back.from, back.dir), (LATER, -1.));
            // The one leaving now is where the one coming was, and the other way round.
            let (was_leaving, was_coming) = drawn(&running, now);
            let (leaving, coming) = drawn(&back, now);
            assert!((leaving - was_coming).abs() < 1e-6 && (coming - was_leaving).abs() < 1e-6, "{p}");
        }
    }

    #[test]
    fn on_to_a_third_stop_the_list_most_in_sight_leaves_from_where_it_is() {
        let now = Instant::now();
        // Projects → Activity at 0.3, then «Per dopo»: Projects, most in sight, goes on from where
        // it is, and «Per dopo» comes in where Activity was.
        let running = under_way(PROJECTS, 1., 0.3, now);
        let on = Slide::toward(Some(&running), ACTIVITY, LATER, now);
        assert_eq!((on.from, on.dir), (PROJECTS, 1.));
        assert!((drawn(&on, now).0 - drawn(&running, now).0).abs() < 1e-6);
        assert!((drawn(&on, now).1 - drawn(&running, now).1).abs() < 1e-6);
        // «Per dopo» → Activity at 0.3, then Projects: the same, the other way.
        let running = under_way(LATER, -1., 0.3, now);
        let on = Slide::toward(Some(&running), ACTIVITY, PROJECTS, now);
        assert_eq!((on.from, on.dir), (LATER, -1.));
        assert!((drawn(&on, now).0 - drawn(&running, now).0).abs() < 1e-6);
        // Past halfway the same way: Activity, most in sight, leaves from its own place (it had
        // 0.3 of a list to go): the only start that is not where it was drawn, never past half a list.
        let running = under_way(PROJECTS, 1., 0.7, now);
        let on = Slide::toward(Some(&running), ACTIVITY, LATER, now);
        assert_eq!((on.from, on.dir, on.from_p), (ACTIVITY, 1., 0.));
        assert!((drawn(&running, now).1 - drawn(&on, now).0).abs() <= 0.5);
    }

    #[test]
    fn a_slide_over_ends_in_its_time_from_where_it_began() {
        let now = Instant::now();
        let s = under_way(PROJECTS, 1., 0.5, now);
        assert!((s.progress(now) - 0.5).abs() < 1e-6);
        // The rest of the way in its share of 220 ms.
        assert!((s.progress(now + motion::times::SLIDE / 2) - 1.).abs() < 1e-6);
    }

    /// Two fingers moving `dx` (window points; positive to the right) and `dy`.
    fn fingers(dx: f32, dy: f32, phase: TouchPhase) -> ScrollWheelEvent {
        // GPUI's deltas move the content: the fingers' travel is their opposite.
        ScrollWheelEvent { position: point(px(100.), px(100.)), delta: ScrollDelta::Pixels(point(px(-dx), px(-dy))), modifiers: Modifiers::default(), touch_phase: phase }
    }

    #[test]
    fn two_fingers_go_one_stop_a_gesture_and_a_scroll_stays_a_scroll() {
        let mut s = Sidebar::new();
        // Under the 12 px: nothing yet; past them, to the right: toward «Per dopo».
        assert_eq!(s.swipe(&fingers(8., 0., TouchPhase::Started), false), None);
        assert_eq!(s.swipe(&fingers(6., 0., TouchPhase::Moved), false), Some(1));
        // The rest of the gesture and its momentum: spent.
        assert_eq!(s.swipe(&fingers(30., 0., TouchPhase::Moved), false), None);
        // A new gesture to the left: toward Projects.
        assert_eq!(s.swipe(&fingers(-14., 0., TouchPhase::Started), false), Some(-1));
        // A vertical scroll drifting sideways stays a scroll.
        assert_eq!(s.swipe(&fingers(0., 20., TouchPhase::Started), false), None);
        assert_eq!(s.swipe(&fingers(40., 0., TouchPhase::Moved), false), None);
        // Over the Bots or Pinned: deaf.
        assert_eq!(s.swipe(&fingers(30., 0., TouchPhase::Started), true), None);
        assert_eq!(s.swipe(&fingers(30., 0., TouchPhase::Moved), false), None);
    }

    #[test]
    fn sideways_drift_and_momentum_never_pull_the_list_or_skip_a_stop() {
        use TouchPhase::*;
        let mut s = Sidebar::new();
        assert_eq!(s.swipe(&fingers(7., 1., Started), false), None);
        assert!(s.sideways());
        assert_eq!(s.swipe(&fingers(10., 2., Moved), false), Some(1));
        s.swipe.last = Some(Instant::now() - Duration::from_secs(1));
        for (x, y, phase) in [(25., 4., Moved), (0., 0., Ended), (-20., 2., Moved), (0., 30., Moved)] {
            assert_eq!(s.swipe(&fingers(x, y, phase), false), None);
            assert!(s.sideways());
        }
        assert_eq!(s.swipe(&fingers(-19., 2., Started), false), Some(-1));
        assert_eq!(s.swipe(&fingers(3., 12., Started), false), None);
        assert!(!s.sideways());
        assert_eq!(s.swipe(&fingers(-50., 1., Moved), false), None);
        assert!(!s.sideways());
    }

    /// A model whose arrangement shows `group_by`, with «Per dopo» on or off.
    fn model(group_by: SidebarGroupBy, later: bool) -> Model {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        model.sidebar = Some(SidebarState { view: SidebarView { group_by, later, ..SidebarView::default() }, ..SidebarState::default() });
        model
    }

    /// The shell's own step: the stop the fingers' way from the view shown, the `view.set` sent,
    /// the slide's side; one stop a gesture, nothing at the ends.
    #[test]
    fn the_fingers_step_one_stop_from_the_view_this_window_shows() {
        let mut s = Sidebar::new();
        let set = |op: Option<SidebarOp>| match op {
            Some(SidebarOp::SetView { view }) => Some((view.group_by, view.later)),
            _ => None,
        };
        assert_eq!(set(s.step_stop(&model(SidebarGroupBy::Status, false), 1, true)), Some((None, Some(true))));
        // Under Reduce Motion (this Mac's setting) there is no slide to look at.
        if !crate::motion::reduced() {
            assert_eq!(s.slide.map(|sl| (sl.from, sl.dir)), Some((ACTIVITY, 1.)));
        }
        assert_eq!(set(s.step_stop(&model(SidebarGroupBy::Status, true), -1, true)), Some((Some(SidebarGroupBy::Status), None)));
        assert_eq!(s.step_stop(&model(SidebarGroupBy::Status, true), 1, true), None);
        assert_eq!(s.step_stop(&model(SidebarGroupBy::Project, false), -1, true), None);
    }

    /// D3: on another Computer whose own window shows «Per dopo» over Activity, this window reads
    /// Activity: the fingers to the left go to Projects (not Activity again), to the right nowhere,
    /// the slide leaves from Activity (never that Computer's «Per dopo»), its third stop is none.
    #[test]
    fn on_another_computer_the_switch_and_the_fingers_read_the_view_shown() {
        let mut s = Sidebar::new();
        let there = model(SidebarGroupBy::Status, true);
        let op = s.step_stop(&there, -1, false);
        assert!(matches!(op, Some(SidebarOp::SetView { ref view }) if view.group_by == Some(SidebarGroupBy::Project)), "{op:?}");
        if !crate::motion::reduced() {
            assert_eq!(s.slide.map(|sl| sl.from), Some(ACTIVITY));
        }
        assert_eq!(s.step_stop(&there, 1, false), None);
        // Activity is what shows: pressing it changes nothing; «Per dopo» is no stop there.
        assert_eq!(s.switch_stop_as(&there, SidebarStop::Activity, false), None);
        assert_eq!(s.switch_stop_as(&there, SidebarStop::Later, false), None);
        // What goes to that Computer keeps its flag (later.rs `keeping`, the one way ops take).
        let sent = later::keeping(op.unwrap(), there.sidebar.as_ref().unwrap(), false);
        assert!(matches!(&sent[..], [SidebarOp::SetView { view }] if view.later == Some(true)));
    }

    fn chat(id: &str) -> Conversation {
        serde_json::from_value(serde_json::json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1 })).unwrap()
    }

    /// D4: «Per dopo»'s held rows rest on the held clock: with the sidebar's clock standing still
    /// (a fixture's), a row kept while in front leaves once the person moved on and rested.
    #[test]
    fn the_rows_kept_while_in_front_leave_on_the_held_clock() {
        let mut s = Sidebar::new();
        let chats = [chat("a"), chat("b")];
        let still = 1_796_000_000_000.;
        let saved = SidebarState { later: vec![cadrega_core_client::Later { id: "a".into(), at: 1., until: Some(5.), note: None }], ..SidebarState::default() };
        // «a» saved, in front; then taken while in front: kept, its moment on the sidebar's clock.
        assert_eq!(s.step_later_at(&saved, &chats, "a", 0., still).0, None);
        let (wake, kept) = s.step_later_at(&SidebarState::default(), &chats, "a", 100., still);
        assert_eq!((wake, kept.len()), (None, 1));
        assert_eq!(kept[0].taken, still);
        // The person moves on: one wake at the rest, on the held clock; past it the row is gone.
        let (wake, kept) = s.step_later_at(&SidebarState::default(), &chats, "b", 200., still);
        assert_eq!((wake, kept.len()), (Some(200. + cadrega_sidebar::HELD_REST), 1));
        assert_eq!(kept[0].taken, still - 100.);
        let (wake, kept) = s.step_later_at(&SidebarState::default(), &chats, "b", 200. + cadrega_sidebar::HELD_REST, still);
        assert_eq!((wake, kept.len()), (None, 0));
    }
}

#[test]
fn footer_keeps_connect_inside_the_sidebar_in_both_languages() {
    use gpui::AppContext;
    // Locale is process-wide. Don't switch it under the rest of the suite.
    if std::env::var_os("CADREGA_TEST_FOOTER_LOCALE").is_none() {
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "sidebar::footer_keeps_connect_inside_the_sidebar_in_both_languages"])
            .env("CADREGA_TEST_FOOTER_LOCALE", "1").output().unwrap();
        let output = String::from_utf8_lossy(&result.stdout);
        assert!(result.status.success() && output.contains("1 passed"), "{output} {}", String::from_utf8_lossy(&result.stderr));
        return;
    }
    let mut app = gpui::TestAppContext::single();
    app.update(crate::app::init_test);
    let cx = app.add_empty_window();
    struct Probe(gpui::Entity<Shell>, f32, bool, Placed);
    impl gpui::Render for Probe {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let ink = Ink::new(&Theme::flat_dark(), Marks::dark());
            self.0.update(cx, |_, cx| footer(self.1, self.2, false, 1., &ink, &self.3, cx).w(px(self.1)))
        }
    }
    let shell = cx.new(|cx| Shell::new(crate::helper::Helper::none().0, cx));
    let ink = Ink::new(&Theme::flat_dark(), Marks::dark());
    let label = cx.update(|window, _| text_width(window, "Connect", Type::FOOTER, ink.t.font));
    for locale in [cadrega_i18n::Locale::It, cadrega_i18n::Locale::En] {
        cadrega_i18n::set_locale(locale);
        for w in [240., 244., 245., 280., 320.] {
            for connected in [true, false] {
                let placed = Placed::default();
                cx.draw(Default::default(), gpui::size(px(w), px(FOOTER)), |_, app| {
                    app.new(|_| Probe(shell.clone(), w, connected, placed.clone())).into_any_element()
                });
                let boxes = placed.borrow();
                let settings = boxes["sb-settings"];
                let images = boxes["sb-images"];
                let connect = boxes["sb-connect"];
                assert!(settings.right() < images.left() && images.right() < connect.left(), "{boxes:?}");
                assert!(connect.right() <= px(w - m::SIDE + 0.5), "{w} {locale:?} {boxes:?}");
                let trim = if w <= 244. { 16. } else { 18. + 6. + 15. };
                assert!(connect.size.width >= px(label + trim - 1.), "{w} {label} {boxes:?}");
            }
        }
    }
}

#[test]
fn empty_state_painted_lines_are_centered() {
    struct Probe(f32, &'static str, &'static str, Vec<gpui::TextLayout>);
    impl gpui::Render for Probe {
        fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let mut ink = Ink::new(&Theme::flat_dark(), Marks::dark());
            ink.measure = Some(end::Measure { system: window.text_system().clone(), font: ink.t.font });
            ink.list_w = self.0;
            self.3.clear();
            div().w(px(self.0)).child(empty_lines(&ink, "inline/activity-empty", self.1, self.2, |line| self.3.push(line.clone())))
        }
    }
    let mut app = gpui::TestAppContext::single();
    app.update(crate::app::init_test);
    for width in [386., 220.] {
        for (title, detail) in [
            ("Nessun progetto", "Le cartelle che aggiungi da + compariranno qui."),
            ("Ancora nessuna chat", "Le tue conversazioni appariranno qui."),
            ("Niente per dopo", "Dal menu ⋯ di una chat"),
        ] {
            let handle = app.add_window(|_, _| Probe(width, title, detail, vec![]));
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            handle.update(&mut app, |view, _, _| {
                // No text alignment transform: the first and last glyph advances
                // in each TextLayout are the actual painted line's endpoints.
                let center = |tl: &gpui::TextLayout| {
                    let start = tl.position_for_index(0).unwrap();
                    let end = tl.position_for_index(tl.text().len()).unwrap();
                    assert_eq!(start.y, end.y);
                    f32::from(start.x + end.x) / 2.
                };
                assert!(view.3.len() >= 2);
                assert_eq!(view.3[1..].iter().map(|l| l.text().to_string()).collect::<Vec<_>>().join(" "), detail);
                let heading = center(&view.3[0]);
                assert!((heading - width / 2.).abs() <= 2.);
                for line in &view.3[1..] {
                    assert!((center(line) - heading).abs() <= 2., "{width}: {} vs {heading}", center(line));
                }
            }).unwrap();
        }
    }
}
