//! The chat's column with its timeline drawn natively and its footer apart (docs/shell.md,
//! "The timeline: the composer apart"), under `CADREGA_NATIVE_TIMELINE=1`.
//!
//! A chat's column is two things then: the timeline, the shell's own drawing (timeline/, left
//! to its stage; a plain area until then), and under it the chat's interactive footer, which
//! stays web: one page for the window, the composer surface (`?surface=composer`), serving
//! whichever chat is in front and keeping every other chat's editing as it was.
//!
//! The height protocol. Each frame the column is placed, the shell says to the page, as its
//! context's `composer`, the chats on screen with their columns' sizes (the chat in front, and
//! while a switch waits or crosses, the other one), which one has the keyboard and the zoom,
//! numbered by a generation that grows whenever any of it changes. The page lays each chat's
//! footer out at the bottom of a box of its column's size and says, for that generation, where
//! the box is in the page and how tall the footer is (`footer`). The shell shows that band at
//! the column's bottom and gives the timeline the rest, both in the frame it heard it, so the
//! timeline above stays anchored while the composer grows. The page is the workspace's width
//! and two of its heights: two slots, so the chat a switch leaves and the chat it brings each
//! have their own box, and neither footer moves while it crosses. The one coming shows by the
//! page's own host; the one leaving by a second host of the same page (`Surfaces::echo`).
//!
//! What shows of the page at rest is the footer and what it paints just above it (shadows);
//! while something floats over the column (a tooltip, a menu, the error banner), the column's
//! whole box, which the page leaves clear, so the timeline shows through around it. The pointer
//! is the page's over the footer, and over the whole box while a menu or a dialog is open (a
//! press beside it closes it, as in the web build); elsewhere it is the timeline's.
//!
//! A paired Computer's chat (front.rs) is never told to the page: its column has no footer of
//! the page's, but a native line in its place (`PAIRED_LINE`, paired.rs `paired_line`), and while
//! it has the keyboard the page is told the chat it had before, hidden (no text, no Return for
//! it), the composition under way finished first (`tell_composer`).
use crate::front::{ChatKey, Computer, Front, Pin};
use crate::motion::Rect;
use crate::panel::activity::SummarySpace;
use crate::protocol::{Band, SurfaceQuery};
use crate::shell::Shell;
use crate::surfaces::Place;
use cocoa::base::id;
use gpui::{AnyElement, Context, IntoElement, ParentElement, Styled, div, linear_color_stop, linear_gradient, px};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// The composer surface: one for the window.
pub const COMPOSER: &str = "composer";

/// The height of the native line that stands in a paired Computer's chat's footer.
pub const PAIRED_LINE: f32 = 56.;

/// The native footer owns its geometry inside a native timeline column, even when enabled alone.
pub fn enabled() -> bool {
    crate::switches::native_timeline() == Some("1") || crate::composer::host::enabled()
}

#[derive(Default)]
pub struct Column {
    pub on: bool,
    pub(crate) selected_band: Option<crate::front::ChatKey>,
    pub(crate) pending_job: Option<crate::remote_tab::jobs::SideBinding>,
    job_focus: Option<(crate::remote_tab::jobs::SideBinding, u64)>,
    band_clock: u64,
    pub(crate) pressed_band: Option<(String,crate::front::ChatKey,u64)>,
    /// This Mac's composer page, its state as told and as it said (`ColumnPage`).
    pub(crate) here: ColumnPage,
    /// Each paired Computer's composer page, while its helper runs (P1a, computer_helpers.rs).
    pub(crate) computers: HashMap<Pin, ColumnPage>,
    /// The columns placed this frame with a composer page: the page, the chat as that page names
    /// it (a local id for this Mac's, its id on its Computer for a paired one's), its size as laid
    /// out, whether it floats over its tab and whether it is the floating card itself.
    laid: Vec<(PageKey, String, (f32, f32), bool, bool)>,
    /// The columns placed this frame, for their ground and their timeline.
    pub(crate) areas: Vec<Area>,
    /// The columns at rest of the frame being drawn, by chat, once `column_elements` has taken
    /// `areas` to draw them: what is asked after that (the deck's place, `column_area`).
    pub(crate) rested: Vec<(Front, Rect)>,
    /// Where the page of the chat in front lies over its timeline this frame, in the window:
    /// all of it while a menu or a dialog of its own is open, else the activity card over the
    /// column's corner and the error band over its top. The timeline takes the pointer
    /// everywhere else in its rectangle; there the page does (shell.rs `pages_over`).
    pub(crate) over_timeline: Vec<Rect>,
    /// How each chat's column stood beside its Riepilogo when it was last laid out (poses.rs
    /// `summary_dock`, panel/activity.rs `summary_dock_of`), unscaled: its composer moves and
    /// narrows with its rows (composer/host.rs `docked_span`).
    pub(crate) docks: HashMap<Front, crate::poses::Dock>,
}

/// Which composer page a chat's composer is (P1a): this Mac's, for its chats and drafts; a paired
/// Computer's, for that Computer's chats while its helper runs and its page is ready.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum PageKey {
    Here,
    Computer(Pin),
}

/// Whether a surface is a composer page: this Mac's (`composer`) or a paired Computer's
/// (`composer@<pin>`, computer_helpers.rs `page_of`). Never the side composer (`composer:side#n`).
pub fn is_composer_page(id: &str) -> bool {
    id == COMPOSER || id.starts_with("composer@")
}

/// A chat's id as its composer page names it: its local id for this Mac's chats and drafts, its
/// id on its Computer for a paired one's. The one translation of what is told to a page, of the
/// bands that come back, and of the cursor carried (keyboard.rs).
pub fn id_on_page(conversation: &Front) -> Option<&str> {
    match conversation {
        Front::Chat(key) => Some(key.id()),
        // A new chat, of this Mac or of a paired Computer (the launcher): "new" on its page.
        Front::Draft(_, id) => Some(id),
    }
}

/// What a paired Computer's composer page is told (P1a): the chats laid this frame that are its
/// own (`laid`: already by their ids on that Computer), the one the keyboard types into if it is
/// one of them; else, hidden, the one told before. Never a chat of this Mac or of another Computer.
/// Whether a paired Computer's composer page takes its chats' keys (`Shell::keyboard_page_key`):
/// its page coming and its surface opened, ready or not, placed or not, as this Mac's composer page
/// takes them once it is there (keyboard.rs `owner`). Pure, for the tests.
pub fn computer_page_takes_keys(coming: bool, page: Option<crate::keyboard::Page>) -> bool {
    coming && page.is_some()
}

pub fn computer_told(pin: &Pin, typing: &Front, laid: &[(String, (f32, f32), bool, bool)], typing_size: (f32, f32), before: Option<&str>, meant: bool, zoom: f32) -> Told {
    let ours = typing.paired() == Some(pin);
    let (front, away) = match id_on_page(typing).filter(|_| ours) {
        Some(id) => (id.to_string(), false),
        None => (before.map(str::to_string).or_else(|| laid.first().map(|c| c.0.clone())).unwrap_or_else(|| cadrega_core_client::NEW_CHAT.to_string()), true),
    };
    let mut chats: Vec<(String, (f32, f32), bool, bool)> = laid.to_vec();
    if !away && !chats.iter().any(|(c, ..)| *c == front) {
        chats.insert(0, (front.clone(), typing_size, false, false));
    }
    chats.sort_by_key(|(c, ..)| *c != front);
    chats.truncate(2);
    Told {
        front,
        // A paired Computer's page has no floating card here (the card is this Mac's).
        chats: chats.iter().map(|(c, (w, h), ..)| (c.clone(), w.round().max(1.), h.round().max(1.), false, false)).collect(),
        zoom,
        hidden: away || !meant,
        away,
    }
}

/// One composer page's state, as the shell told it and as it said (P1a: this Mac's, and one per
/// paired Computer whose helper runs): which generation it is at, what it was told, from when
/// each chat was told and its band, its size and its watch. Placing the frame's columns is the
/// window's (`Column`), never a page's.
#[derive(Default)]
pub struct ColumnPage {
    /// Only a changed launcher menu, visit, catalog or page lifetime rebuilds the project list.
    launcher: Option<(u64, serde_json::Value, Option<(u64, u64)>)>,
    watch: FooterWatch,
    generation: u64,
    told: Option<Told>,
    remote_bands: Option<RemoteBands>,
    pub(crate) band_generation: u64,
    /// The generation at which the chat with the keyboard last changed: a band measured
    /// before it was laid out for another arrangement.
    epoch: u64,
    /// The generation from which each chat on screen has been told: a band for it older than
    /// that is from an earlier time it was on screen.
    since: HashMap<String, u64>,
    /// Each chat's band as the page last said it, with the generation it was measured for.
    bands: HashMap<String, (u64, Band)>,
    /// The generation from which each chat told as the floating card's has been so: its
    /// bands from then are the card's composer (floating.rs).
    floating: HashMap<String, u64>,
    /// The page's size: the workspace's width and two of its heights.
    page: (f32, f32),
    /// A switch measured: the chat asked for, when, and when the page had laid it out.
    switch: Option<(Front, Instant, Option<Instant>)>,
}

#[derive(Clone, PartialEq)]
struct RemoteBands {
    keyboard: Option<String>,
    side: Option<String>,
    life: Option<u64>,
    pinned: Vec<bool>,
    job: Option<crate::remote_tab::jobs::SideBinding>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Told {
    /// The chat the keyboard types into, as the page names it: never a chat of another page.
    pub front: String,
    pub chats: Vec<(String, f32, f32, bool, bool)>,
    pub zoom: f32,
    /// The chat in front's composer is not meant to show (floating.rs `composer_meant`): the page
    /// takes no text and lets no Return through for it.
    pub hidden: bool,
    /// A chat of another page has the keyboard: `front` is the chat told before, hidden.
    pub away: bool,
}

impl Told {
    /// The same layout but for its chats' sizes: what a held divider changes, and nothing else
    /// (drag_freeze.rs).
    pub fn same_but_sizes(&self, other: &Told) -> bool {
        self.front == other.front && self.zoom == other.zoom && self.hidden == other.hidden && self.away == other.away
            && self.chats.len() == other.chats.len()
            && self.chats.iter().zip(&other.chats).all(|(a, b)| a.0 == b.0 && a.3 == b.3 && a.4 == b.4)
    }
}

/// A chat's column this frame, in the window: all of it (its ground), where its timeline goes
/// (above its footer, below the page's top band), and how it is faded and rounded.
#[derive(Clone, Debug)]
pub struct Area {
    /// A Panoramica miniature draws the saved native picture without subscribing or laying out the reader.
    pub picture_only: bool,
    /// Whose timeline it is: the native timeline of its Computer draws that chat's.
    pub conversation: Front,
    pub column: Rect,
    /// Where its timeline is laid out, and the part of it that shows: all of it but on the
    /// floating card as it opens, whose chat is laid out as tall as it is open and shows its
    /// bottom first, the latest on the composer (FloatingChat.tsx's `.fc-body-inner`).
    pub timeline: Rect,
    pub clip: Rect,
    pub opacity: f32,
    pub radius: f32,
    /// The column paints its ground: not over a floating card, whose ground is the card's.
    pub ground: bool,
    /// What its timeline is drawn on where that is not the column's ground (the floating
    /// card's colour there): its fade into the composer dissolves into it.
    pub under: Option<gpui::Hsla>,
    /// How far its content moves sideways beside the docked activity panel or our Riepilogo
    /// (poses.rs `summary_dock`; the footer moves so too; the timeline moves with it).
    pub shift: f32,
    /// How much narrower its content is to fit beside the docked activity panel (the footer
    /// narrows so in the page; the timeline narrows with it).
    pub narrow: f32,
    /// Its scale (the Panoramica), and the column and its timeline as laid out at home,
    /// unscaled: where the native timeline is laid out and its picture taken
    /// (shell/timeline.rs) while the column shows scaled.
    pub scale: f32,
    pub home_column: Rect,
    pub home_timeline: Rect,
    /// How far its rows go on above the timeline, under the header and its fade (poses.rs):
    /// a chat's own column at home in Normal-Full or Split; none anywhere else.
    pub underlap: f32,
    /// How far its rows go on below the timeline, under its footer and through the fade into
    /// it (poses.rs `FootFade`): the footer's height where it is a composer page's band (clear
    /// but for the composer) on a column at home; none on a card, a picture, a column cut to
    /// another's place or under a paired Computer's native line.
    pub footer_under: f32,
}

impl Area {
    /// Keep the viewport, pointer clip and unscaled picture in the same space. The card only
    /// stands beside the reader: its height, its top and its fade under the header stay.
    pub(crate) fn reserve_summary(&mut self, SummarySpace { right }: SummarySpace) {
        if right == 0. { return; }
        self.timeline.w -= right * self.scale;
        self.home_timeline.w -= right;
        self.clip = intersect(self.clip, self.timeline);
    }
}

/// Where a chat's column goes this frame: its top left in the window, its size as laid out (the
/// page's CSS pixels), its scale (the Panoramica), how much of its top is out of sight (the
/// floating card at rest), its fade (and its timeline's own, over it: the floating card's chat
/// goes at once as it closes), its corners and its layer; whether it is the chat that floats
/// over its tab (on the card, or its window in the Panoramica) and, on the card, the card it is
/// cut to while it shrinks into its round button.
#[derive(Clone, Copy, Debug)]
pub struct ColumnPlace {
    pub at: (f32, f32),
    /// Its top left at home, unscaled (where it is laid out).
    pub home: (f32, f32),
    pub size: (f32, f32),
    pub scale: f32,
    pub cut: f32,
    pub opacity: f32,
    pub fade: f32,
    pub radius: f32,
    pub z: f32,
    pub ground: bool,
    pub under: Option<gpui::Hsla>,
    pub floating: bool,
    /// On the card itself (floating.rs), its composer the card's: a chat that floats at home
    /// is shown as a window in the Panoramica, floating (no activity panel) but not on its card.
    pub card: bool,
    pub within: Option<Rect>,
    /// It carries the chat's composer. A column going down as the full view takes the
    /// workspace has its timeline and ground only: the composer is the card's from the start.
    pub footer: bool,
    /// Its content goes on under the header row by this much (poses.rs `underlap`).
    pub underlap: f32,
}

impl Column {
    /// Keep the measured bands for fronts that still exist on their Computer.
    pub(crate) fn retain_fronts(&mut self, still: &dyn Fn(&Front) -> bool) {
        let kept = |id: &str| Front::here(id).is_some_and(|f| still(&f));
        self.here.bands.retain(|id, _| kept(id));
        self.here.floating.retain(|id, _| kept(id));
        self.docks.retain(|front, _| still(front));
        for (pin, page) in self.computers.iter_mut() {
            page.bands.retain(|id, _| {
                // The paired composer reports its launcher as "new", whose front is <pin>/new.
                if id == cadrega_core_client::NEW_CHAT {
                    return still(&Front::new_chat_on(pin.clone()));
                }
                ChatKey::new(Computer::Paired(pin.clone()), id).is_some_and(|key| still(&Front::Chat(key)))
            });
        }
    }

    /// The composer's page is a new one (the helper or the page came back): it is told its
    /// layout anew, from its next generation.
    pub fn forget_told(&mut self) {
        self.here.forget_told();
    }

    pub fn new() -> Self {
        Self { on: enabled(), ..Default::default() }
    }
}

/// A page without a band cannot be placed, so the frame watchdog cannot see it.
#[derive(Default)]
pub(crate) struct FooterWatch {
    missing: Option<(Front, Instant, bool)>,
    retries: u8,
}

enum FooterAction {
    Wait(Duration),
    Retell,
    Reopen,
}

impl FooterWatch {
    fn step(&mut self, front: &Front, now: Instant, quiet: bool) -> FooterAction {
        if self.missing.as_ref().is_some_and(|(chat, ..)| chat != front) {
            *self = Self::default();
        }
        let (_, since, told_again) = self.missing.get_or_insert_with(|| (front.clone(), now, false));
        let elapsed = now.saturating_duration_since(*since);
        let wake = Duration::from_millis(1500);
        let reopen = Duration::from_secs((5 << self.retries.min(4)).min(60));
        if elapsed < wake { return FooterAction::Wait(wake - elapsed); }
        if !std::mem::replace(told_again, true) { return FooterAction::Retell; }
        if elapsed < reopen { return FooterAction::Wait(reopen - elapsed); }
        if !quiet { return FooterAction::Wait(Duration::from_secs(1)); }
        FooterAction::Reopen
    }
}

impl ColumnPage {
    /// The page is a new one: it is told its layout anew, from its next generation.
    pub fn forget_told(&mut self) {
        self.told = None;
        self.remote_bands = None;
        self.watch = FooterWatch::default();
        self.launcher = None;
        self.bands.clear();
        self.since.clear();
        self.floating.clear();
        self.epoch = self.generation + 1;
    }
}

impl ColumnPlace {
    /// A column at home: its rect, `dx` off its place, at `opacity`.
    pub fn home(r: Rect, dx: f32, opacity: f32) -> Self {
        Self { at: (r.x + dx, r.y), home: (r.x + dx, r.y), size: (r.w, r.h), scale: 1., cut: 0., opacity, fade: 1., radius: 0., z: 0., ground: true, under: None, floating: false, card: false, within: None, footer: true, underlap: 0. }
    }
}

impl Shell {
    /// Whether a chat's column is made natively: with the switch on, every chat but a Bot's
    /// in bubbles (its own web timeline stays its chat page).
    /// Paired columns use their Computer’s composer, including those with a page-drawn transcript.
    pub(crate) fn column_native(&self, conversation: &Front) -> bool {
        if !self.column.on {
            return false;
        }
        // Immagini's and Artefatti's pages have no composer: their column is their page's.
        if crate::composer::host::enabled() && self.sidebar.elsewhere() && conversation == &Front::new_chat() { return false; }
        let Some(id) = conversation.local() else { return true };
        let bot = self.model.as_ref().and_then(|m| m.state.conversation(id)).and_then(|c| c.bot.as_ref());
        bot.is_none_or(|b| b.display == "full")
    }

    pub(crate) fn paired_bot_transcript(&self, front: &Front) -> bool {
        front.chat().and_then(|key| self.paired_row(key)).and_then(|row| row.bot.as_ref())
            .is_some_and(|bot| bot.display != "full")
    }

    pub(crate) fn native_transcript(&self, front: &Front) -> bool {
        self.column_native(front) && !self.paired_bot_transcript(front)
    }

    /// Whether the page has laid a chat out on the floating card since it was asked to.
    pub(crate) fn column_on_card(&self, conversation: &str) -> bool {
        self.column.here.floating.get(conversation).is_some_and(|since| self.column.here.bands.get(conversation).is_some_and(|(g, _)| *g >= *since))
    }

    /// The surface a chat's column takes the pointer and the keyboard by: its composer page's.
    pub(crate) fn column_surface(&self, conversation: &Front) -> String {
        if !self.column_native(conversation) {
            return crate::shell::chat_surface(&conversation.text());
        }
        self.page_key(conversation).map_or_else(|| COMPOSER.to_string(), |key| self.page_surface(&key))
    }

    /// Which composer page a chat's composer is (P1a). None: a paired Computer's chat whose
    /// helper is not started, gone or refused, or whose page is not ready: it keeps its native
    /// line, never a field that cannot send.
    pub(crate) fn page_key(&self, conversation: &Front) -> Option<PageKey> {
        if self.native_footer(conversation) || self.unconfirmed_bot(conversation) { return None; }
        match conversation.paired() {
            None => Some(PageKey::Here),
            Some(pin) => self.computer_page_ready(pin).then(|| PageKey::Computer(pin.clone())),
        }
    }

    /// Whether a paired Computer's composer page is there to show its chats' composers: its
    /// helper's page ready, and that Computer reachable as the broker says it now. Cut off, its
    /// chats show the native line again (what to say while it comes back is the second trial's):
    /// never a field that cannot send.
    fn computer_page_ready(&self, pin: &Pin) -> bool {
        self.computer_page_coming(pin)
            && self.column.computers.contains_key(pin)
            && self.computers.live.get(pin).is_some_and(|live| self.surfaces.is_ready(&live.page))
    }

    /// Whether a paired Computer's composer page is there or on its way: the switch on, its helper
    /// startable and not stopped for good (a key refused, another version, restarts too often),
    /// that Computer reachable as the broker says it now. Only then is its page that chat's composer,
    /// as this Mac's is for this Mac's chats; otherwise its reader is all there is (`read_only`).
    pub(crate) fn computer_page_coming(&self, pin: &Pin) -> bool {
        let entry = self.paired_entry(pin);
        let reachable = self.computer_reachable_now(pin);
        // P5, «la rete cade» (the conductor's B): a page already here stays when its Computer is
        // cut off, its field writable and its link said there; with none here (a cold start with
        // that Computer down), its reader and the native line, as before.
        let here = self.computers.live.contains_key(pin) && self.surfaces.has(&crate::computer_helpers::page_of(pin)) && !entry.is_some_and(crate::paired::retired);
        self.column.on && self.computers.starter.is_some() && !self.computers.clients.stopped_for_good(pin) && (reachable || here)
    }

    /// Whether the broker says that Computer reachable NOW: on its connection up now, by a list of
    /// that connection (broker/model.rs `reachable_on`). The one place the window reads it: whether
    /// its page is coming, whether its helper starts for its chat in front (`computer_wanted`), and
    /// whether a broker change starts a client not reached (`paired_heard`). Its broker detached,
    /// what it had said is said no longer: a suspended helper waits for a «reachable» said after
    /// the next attachment, never one kept from before (the first reading of P5's shell).
    pub(crate) fn computer_reachable_now(&self, pin: &Pin) -> bool {
        let attachment = self.broker.as_ref().and_then(|b| b.attachment());
        self.paired_entry(pin).is_some_and(|entry| entry.reachable_on(attachment))
    }

    /// Which composer page a chat's KEYBOARD goes to (the eleventh reading), a question apart from
    /// what is drawn: this Mac's composer page takes the keys once it is there, ready or not
    /// (keyboard.rs `owner`, its last rule), and a paired Computer's the same, once it is coming
    /// and its surface opened (`computer_page_takes_keys`). What is drawn still waits for the page's
    /// readiness (`page_key`): no field that cannot send is ever drawn; letters typed while the page
    /// comes go to it not drawn yet, as to this Mac's before its first frame. With none, the
    /// chat's reader is all there is (`read_only`).
    pub(crate) fn keyboard_page_key(&self, conversation: &Front) -> Option<PageKey> {
        if self.native_footer(conversation) || self.unconfirmed_bot(conversation) { return None; }
        match conversation.paired() {
            None => Some(PageKey::Here),
            Some(pin) => {
                let page = self.computers.live.get(pin).and_then(|live| self.surfaces.page(&live.page));
                computer_page_takes_keys(self.computer_page_coming(pin), page).then(|| PageKey::Computer(pin.clone()))
            }
        }
    }

    /// The surface a chat's keyboard goes to: as `column_surface`, its page by `keyboard_page_key`.
    pub(crate) fn keyboard_surface(&self, conversation: &Front) -> String {
        if !self.column_native(conversation) {
            return crate::shell::chat_surface(&conversation.text());
        }
        self.keyboard_page_key(conversation).map_or_else(|| COMPOSER.to_string(), |key| self.page_surface(&key))
    }

    /// What the launcher's «Lavora in» lists to a composer page (`launcher` in its context): this
    /// Mac and the paired Computers by the names the sidebar shows, and which of them this page's new
    /// chat is on (`on`: none for this Mac's page). Only with the switch on (another Computer's chats
    /// in this window); else none, and this Mac's page opens «Apri» as before. Always the shell's
    /// word, never another Computer's.
    fn launcher_menu(&self, on: Option<&Pin>) -> serde_json::Value {
        if !self.launcher_on() { return serde_json::Value::Null; }
        let computers: Vec<serde_json::Value> = self
            .paired_entries()
            .iter()
            .filter(|entry| !self.sidebar.computers.is_hidden(&entry.pin))
            .map(|entry| {
                let state = crate::sidebar::merged::readiness(entry).0;
                serde_json::json!({
                    "id": entry.pin.as_str(), "name": entry.name, "state": state,
                    "seen": entry.status.reach.last_contact.or(entry.seen_at),
                    "selectable": crate::sidebar::merged::selectable(state) && self.launcher_offers(&entry.pin)
                })
            })
            .collect();
        let here = self.sidebar.this_mac.clone().filter(|name| !name.is_empty()).unwrap_or_else(|| cadrega_i18n::t("shell.sidebar.thisMac").to_string());
        serde_json::json!({ "here": here, "hereState": "reachable", "computers": computers, "on": on.map(Pin::as_str) })
    }

    fn launcher_patch(&mut self, on: Option<&Pin>, surface: &str) -> Option<serde_json::Value> {
        let life = self.surfaces.generation(surface)?;
        let mut menu = self.launcher_menu(on);
        let destination = crate::launcher::destination(&self.current, self.pending_chat());
        let active = match destination {
            Front::Draft(owner, id) if !menu.is_null() && id == cadrega_core_client::NEW_CHAT
                && owner.pin() == on && (owner.is_here() || self.project_catalog(&owner).is_some()) => Some(owner),
            _ => None,
        };
        let revision = active.as_ref().map(|_| (self.launch.n, self.sidebar.relations.revision));
        let page = match on {
            Some(pin) => self.column.computers.get_mut(pin)?,
            None => &mut self.column.here,
        };
        if page.launcher.as_ref().is_some_and(|(g, m, r)| *g == life && m == &menu && *r == revision) {
            return None;
        }
        page.launcher = Some((life, menu.clone(), revision));
        if let Some(owner) = active && let serde_json::Value::Object(facts) = self.launch_facts(&owner) {
            menu.as_object_mut().unwrap().extend(facts);
        }
        Some(menu)
    }

    /// Whether the single window's chip «Lavora in» is on: the switch on, the Connect client and the
    /// broker up. Off, no page is given the launcher's list and no `chat.new` is served.
    pub(crate) fn launcher_on(&self) -> bool {
        self.column.on && self.computers.starter.is_some() && self.broker.is_some()
    }

    /// Whether «Lavora in» offers `pin` (`launcher::may_offer`): paired and not retired, not hidden
    /// from the sidebar, not being forgotten.
    pub(crate) fn launch_selectable(&self,pin:&Pin) -> bool {
        self.paired_entry(pin).is_some_and(|e| crate::sidebar::merged::selectable(crate::sidebar::merged::readiness(e).0))
    }

    pub(crate) fn launcher_offers(&self, pin: &Pin) -> bool {
        self.paired_entry(pin).is_some_and(|entry| crate::launcher::may_offer(entry, self.sidebar.computers.is_hidden(pin), self.computers.is_leaving(pin, std::time::Instant::now())))
    }

    /// The surface of a composer page.
    pub(crate) fn page_surface(&self, key: &PageKey) -> String {
        match key {
            PageKey::Here => COMPOSER.to_string(),
            PageKey::Computer(pin) => crate::computer_helpers::page_of(pin),
        }
    }

    fn page_state(&self, key: &PageKey) -> Option<&ColumnPage> {
        match key {
            PageKey::Here => Some(&self.column.here),
            PageKey::Computer(pin) => self.column.computers.get(pin),
        }
    }

    fn page_state_mut(&mut self, key: &PageKey) -> Option<&mut ColumnPage> {
        match key {
            PageKey::Here => Some(&mut self.column.here),
            PageKey::Computer(pin) => self.column.computers.get_mut(pin),
        }
    }

    /// The page whose surface is `surface`, if it is a composer page.
    fn page_of_surface(&self, surface: &str) -> Option<PageKey> {
        if surface == COMPOSER {
            return Some(PageKey::Here);
        }
        self.column.computers.keys().find(|pin| crate::computer_helpers::page_of(pin) == surface).cloned().map(PageKey::Computer)
    }

    /// The composer surface, opened once and kept: at the workspace's width and two of its heights.
    pub(crate) fn keep_column(&mut self) {
        if !self.column.on {
            return;
        }
        let workspace = self.frame.page_frame().regions().workspace;
        self.column.here.page = (workspace.w.max(1.), (workspace.h * 2.).max(1.));
        if !crate::composer::host::enabled() {
            self.surfaces.open(&self.helper, COMPOSER, SurfaceQuery::Composer, self.column.here.page);
        }
        // Each paired Computer's composer page, once its helper is up (P1a): opened on that
        // helper by its id, at the same size; its state goes with its helper (computer_close).
        let size = self.column.here.page;
        let live: Vec<(Pin, String)> = self.computers.live.iter().map(|(pin, live)| (pin.clone(), live.page.clone())).collect();
        for (pin, page) in live {
            // A departing Bot's footer is still visible during the crossing.
            if crate::composer::host::enabled() && !std::iter::once(&self.current).chain(self.crossing_chats().iter())
                .chain(self.pano_cross_from()).any(|f| f.paired() == Some(&pin) && self.paired_bot_transcript(f)) {
                if self.surfaces.has(&page) { self.surfaces.close(&self.helper,&page); self.column.computers.remove(&pin); }
                continue;
            }
            if !self.helper.is_up_for(&page) {
                continue;
            }
            self.column.computers.entry(pin).or_default().page = size;
            self.surfaces.open(&self.helper, &page, SurfaceQuery::Composer, size);
        }
    }


    pub(crate) fn forget_composer_page(&mut self, id: &str) {
        if id == crate::side::SIDE_COMPOSER {
            self.side.forget_told();
        } else if let Some(key) = self.page_of_surface(id)
            && let Some(page) = self.page_state_mut(&key)
        {
            page.forget_told();
        }
    }

    /// Check after layout, including the first frame after a reopen. Use the same
    /// idle wake as the frame watchdog, even before a page has ever reported ready.
    pub(crate) fn watch_composer(&mut self, now: Instant, looked: &mut crate::surfaces::Looked) {
        use crate::side::SIDE_COMPOSER;
        if !self.column.on || !self.in_sight() { return; }
        if crate::composer::host::enabled() && self.column.computers.is_empty() && looked.reopen.is_empty() { return; }
        let mut pages = std::mem::take(&mut looked.reopen);
        let mut schedule = |id: &str, action: FooterAction| {
            let wait = match action {
                FooterAction::Wait(wait) => wait,
                FooterAction::Retell => Duration::ZERO,
                FooterAction::Reopen => {
                    pages.push(id.to_owned());
                    Duration::ZERO
                }
            };
            looked.next = Some(looked.next.map_or(wait, |next| next.min(wait)));
            matches!(action, FooterAction::Retell)
        };
        if self.column_native(&self.current)
            && let Some(key) = self.keyboard_page_key(&self.current)
        {
            let id = self.page_surface(&key);
            if self.surfaces.has(&id) && self.helper.is_up_for(&id) {
                let ready = self.surfaces.is_ready(&id) && self.column_ready(&self.current);
                let quiet = self.composer_quiet(&id);
                let page = match key {
                    PageKey::Here => Some(&mut self.column.here),
                    PageKey::Computer(pin) => self.column.computers.get_mut(&pin),
                };
                if let Some(page) = page {
                    if ready {
                        page.watch = FooterWatch::default();
                    } else if schedule(&id, page.watch.step(&self.current, now, quiet)) {
                        self.sight_told = None;
                        page.told = None;
                    }
                }
            }
        }
        if let Some(front) = self.side.live_footer()
            && self.surfaces.has(SIDE_COMPOSER) && self.helper.is_up()
        {
            if self.surfaces.is_ready(SIDE_COMPOSER) && self.side.band.is_some() {
                self.side.watch = FooterWatch::default();
            } else if schedule(SIDE_COMPOSER, self.side.watch.step(&front, now, true)) {
                self.sight_told = None;
                self.side.retell_footer();
            }
        }
        pages.sort_unstable();
        pages.dedup();
        for id in pages {
            if !self.composer_quiet(&id) { continue; }
            let key = self.page_of_surface(&id);
            let retries = if id == SIDE_COMPOSER { self.side.watch.retries }
                else { key.as_ref().and_then(|k| self.page_state(k)).map_or(0, |p| p.watch.retries) };
            let retries = retries.saturating_add(1);
            eprintln!("Shell: reopening stalled composer {id}");
            self.surfaces.close(&self.helper, &id);
            self.forget_composer_page(&id);
            if id == SIDE_COMPOSER { self.side.watch.retries = retries; }
            else if let Some(page) = key.as_ref().and_then(|k| self.page_state_mut(k)) { page.watch.retries = retries; }
            looked.next = Some(Duration::ZERO);
        }
    }

    // A remote request in flight is never evidence that its renderer stalled.
    fn composer_quiet(&self, id: &str) -> bool {
        !id.starts_with("composer@") || self.computers.live.values().any(|live|
            live.page == id && live.door.quiet_for().is_some_and(|q| q >= Duration::from_secs(5)))
    }

    /// Whether a chat a switch waits for has its footer laid out in the page, as the chat
    /// surface it replaces would have drawn: then the switch may cross.
    /// A paired Computer's chat has no footer of the page's: its native line is always there.
    pub(crate) fn column_ready(&self, conversation: &Front) -> bool {
        if self.native_footer(conversation) { return !self.composer_meant(conversation) || self.composer.measured(conversation); }
        if self.paired_bot_transcript(conversation) && conversation.paired().is_some_and(|pin|
            self.computer_page_coming(pin) && !self.computer_page_ready(pin)) { return false; }
        // A paired Computer's chat with no page of its own: its native line is always there.
        let Some(key) = self.page_key(conversation) else { return true };
        let (Some(page), Some(id)) = (self.page_state(&key), id_on_page(conversation)) else { return true };
        let since = page.since.get(id).copied().unwrap_or(u64::MAX);
        self.surfaces.is_ready(&self.page_surface(&key)) && page.bands.get(id).is_some_and(|(g, _)| *g >= since)
    }

    /// A chat's footer as the page last laid it out, by its local id: none for a paired
    /// Computer's chat, which is never told to the page.
    fn band_of(&self, conversation: &Front) -> Option<&(u64, Band)> {
        let page = self.page_state(&self.page_key(conversation)?)?;
        let measured = page.bands.get(id_on_page(conversation)?)?;
        if let Some(job) = self.exposed_job().filter(|j| conversation.is(&j.owner) || conversation.is(&j.target))
            && (page.remote_bands.as_ref().and_then(|b| b.job.as_ref()) != Some(&job) || measured.0 < page.epoch) {
            return None;
        }
        Some(measured)
    }

    pub(crate) fn bot_transcript_inset(&self, conversation: &Front) -> f32 {
        self.band_of(conversation).map_or(PAIRED_LINE, |(_, b)| b.footer)
    }

    /// The height of a chat's footer in a column `height` tall: the page's (all of it for a new
    /// chat, which has no timeline), or a paired Computer's chat's native line.
    fn footer_of(&self, conversation: &Front, height: f32, scale: f32) -> (f32, f32) {
        match conversation {
            // A new chat: all of its page (it has no timeline). A paired Computer's (the launcher)
            // with no page of it here: its native line, as for its chats.
            Front::Draft(computer, _) => match self.band_of(conversation) {
                Some((_, b)) => (height, b.top),
                None if !computer.is_here() => (PAIRED_LINE.min(height), 0.),
                None => (height, 0.),
            },
            // A paired Computer's chat: its composer page's footer while it has one, else its native line.
            Front::Chat(key) if !key.computer().is_here() => match self.band_of(conversation) {
                Some((_, b)) => ((b.footer * scale).min(height), b.top * scale),
                None => (PAIRED_LINE.min(height), 0.),
            },
            Front::Chat(_) => self.band_of(conversation).map_or((0., 0.), |(_, b)| ((b.footer * scale).min(height), b.top * scale)),
        }
    }

    /// Places a chat's column: its footer out of the composer surface (by the page's own host
    /// for the chat in front, by the echo for another), and its timeline's area above it.
    pub(crate) fn place_column(&mut self, view: id, conversation: &Front, p: ColumnPlace) {
        self.lay_column(view, conversation, p, false);
    }

    pub(crate) fn place_child_picture(&mut self, view: id, owner: &Front, tab: &cadrega_core_client::WorkspaceTab, home: Rect, rect: Rect, opacity: f32, radius: f32) {
        let Some((parent, child)) = owner.chat().zip(tab.chat.as_ref()) else { return };
        if !owner.paired().and_then(|pin| self.paired_entry(pin)).is_some_and(|entry| crate::remote_tab::descendant(&entry.rows, parent.id(), &child.conversation_id)) { return; }
        let Some(child) = crate::front::ChatKey::new(parent.computer().clone(), &child.conversation_id) else { return };
        let place = ColumnPlace { at: (rect.x, rect.y), scale: rect.w / home.w.max(1.), radius, footer: false, ground: false, ..ColumnPlace::home(home, 0., opacity) };
        self.lay_column(view, &Front::Chat(child), place, true);
    }

    fn lay_column(&mut self, view: id, conversation: &Front, p: ColumnPlace, picture_only: bool) {
        let native_footer = self.native_footer(conversation);
        let front = *conversation == self.current;
        // The chat in front held out of sight by a crossing in the Panoramica (it waits for its
        // picture) is laid out and measured all the same: its picture is taken above the footer
        // it measures, and the crossing goes on once it has it. Out of sight, never another chat.
        let held = front && self.pano_crossing_held();
        let measure_footer = native_footer && p.footer && !picture_only && (p.opacity > 0. || held);
        if measure_footer {
            self.composer.columns.push((self.column.areas.len(),conversation.clone(),p));
        }
        // Each chat told to its own page, by the id that page names it (a paired Computer's
        // chat to that Computer's page, never to this Mac's).
        let key = self.page_key(conversation);
        let landing = if p.card || p.floating || self.pano_showing() { None } else { self.bot_landing(conversation, p.size.0) };
        if let (Some(key), Some(id)) = (key.clone(), id_on_page(conversation).filter(|_| p.footer))
            && !self.column.laid.iter().any(|(k, c, ..)| *k == key && c == id)
        {
            self.column.laid.push((key, id.to_string(), (landing.unwrap_or(p.size.0), p.size.1), p.floating, p.card));
        }
        let s = p.scale.max(0.01);
        let bottom = p.at.1 + p.size.1 * s;
        let shown_top = p.at.1 + p.cut * s;
        let column = Rect { x: p.at.0, y: shown_top, w: p.size.0 * s, h: (bottom - shown_top).max(0.) };
        let band = self.band_of(conversation).map(|(_, b)| b.clone());
        let (shift, narrow) = band.as_ref().map_or((0., 0.), |b| (b.shift, b.narrow));
        // Beside the Riepilogo in a wide window (Normal-Full, the chat at home or on its way to
        // the Panoramica): the rows and the composer step aside on the card's own curve, never
        // under it. A picture of a child, the floating card: never.
        let dock = if picture_only || p.card || p.floating { crate::poses::Dock::default() } else { self.summary_dock_of(conversation, p.size.0) };
        if dock == crate::poses::Dock::default() {
            self.column.docks.remove(conversation);
        } else {
            self.column.docks.insert(conversation.clone(), dock);
        }
        let (shift, narrow) = (shift + dock.shift, narrow + dock.narrow);
        // A new chat has no timeline: its page is all of its column, or on the floating card its
        // composer at the card's bottom, the card's ground above it. A paired Computer's chat has
        // its native line where the footer goes.
        let mut page_size = key.as_ref().and_then(|k| self.page_state(k)).map_or(self.column.here.page, |page| page.page);
        let fit = band.as_ref().filter(|_| !p.card && p.within.is_none()).map(|b|
            crate::drag_freeze::composer_fit(b.area[0], b.area[2], p.size.0, page_size.0));
        let footer_scale = fit.map_or(1., |f| f.scale);
        let (footer, top) = if native_footer { (0., 0.) } else { self.footer_of(conversation, p.size.1, footer_scale) };
        // Laid out as the whole page is, under its top band and above its footer; what shows of
        // it is below the cut.
        let timeline = Rect { y: p.at.1 + top * s, h: (p.size.1 - top - footer).max(0.) * s, ..column };
        let clip_top = timeline.y.max(shown_top);
        let mut clip = Rect { y: clip_top, h: (timeline.y + timeline.h - clip_top).max(0.), ..timeline };
        if let Some(w) = p.within {
            clip = intersect(clip, w);
        }
        let home_column = Rect { x: p.home.0, y: p.home.1 + p.cut, w: p.size.0, h: (p.size.1 - p.cut).max(0.) };
        let home_timeline = Rect { y: home_column.y + top, h: (home_column.h - top - footer).max(0.), ..home_column };
        let at_home = !picture_only && (s - 1.).abs() <= 1e-3 && p.within.is_none();
        let footer_under = if at_home && p.footer && p.ground && band.is_some() { footer.min(column.h) } else { 0. };
        let mut area = Area { picture_only, conversation: conversation.clone(), column, timeline, clip, opacity: p.opacity * p.fade, radius: p.radius, ground: p.ground, under: p.under, shift: shift * s, narrow: narrow * s, scale: s, home_column, home_timeline, underlap: if at_home { p.underlap } else { 0. }, footer_under };
        // A native footer will do this with this frame's measurement in host.rs.
        if !measure_footer && !picture_only && !p.card && !p.floating {
            area.reserve_summary(self.summary_space(conversation, p.size.0, home_timeline.h));
        }
        self.column.areas.push(area);
        let bot_page = self.paired_bot_transcript(conversation);
        if bot_page {
            let page = crate::bot::chat_page(conversation);
            let under = if self.pano_showing() { 0. } else { crate::layout::HEADER.min(p.at.1) };
            // Keep the document at its final height even when the composer is
            // late. Clip the temporary native line out of its visible part.
            let height = p.size.1 + under;
            let visible_height = if band.is_none() { (height - footer).max(0.) } else { height };
            let hole = (under > 0.).then(|| self.bot_pill_hole(conversation, p.at.0 - self.frame_for(conversation).0.regions().chat.map_or(p.at.0, |r| r.x))).flatten();
            // A transcript can still be cropped horizontally at its final width.
            let width = landing.unwrap_or(p.size.0);
            let (left, shown, dx) = crate::drag_freeze::anchor(0., width, p.size.0, width);
            let visible_width = p.within.map_or(shown, |r| shown.min((r.w / s - dx).max(0.)));
            let window = (visible_width < width || visible_height < height)
                .then_some([left, 0., visible_width, visible_height]);
            let visible = Place { size:(width, height), at:(p.at.0 + dx * s, p.at.1 - under * s),
                opacity:p.opacity, scale:s, radius:p.radius, z:p.z, window, hole, ..Place::at_home(0.,0.,width,height) };
            let laid = self.frame.chrome.and_then(|_| self.frame_for(conversation).0.page_frame().regions().chat);
            self.surfaces.place(view, &self.helper, &page, laid.map_or(visible, |r| visible.reveal(r.w, 0.5)));
            if front && !self.pano_showing() { self.column.over_timeline.push(clip); }
        }
        if !p.footer {
            return;
        }
        let (Some(b), Some(key)) = (band, key) else { return };
        let surface = self.page_surface(&key);
        let [_, by, _, bh] = b.area;
        // The entire frozen band stays visible until the page reports its new
        // width. Only the floating card keeps its existing reveal from the left.
        let (bx, bw, dx) = if let Some(fit) = fit {
            page_size.0 = fit.page;
            (fit.x, fit.width, fit.offset)
        } else {
            (b.area[0], p.size.0.min(page_size.0), 0.)
        };
        let s = s * footer_scale;
        let whole = b.afloat || b.top > 0. || !b.over.is_empty();
        let mut window = if whole {
            [bx, by, bw, bh]
        } else {
            let h = (b.footer + b.bleed).min(bh);
            [bx, by + bh - h, bw, h]
        };
        // On the column's bottom, never above what shows of it; on the floating card, above it
        // while a menu or a dialog of the page is open: a new chat's card shows its composer
        // alone, and what opens above it (the page's room for it is the chat's box, inside the
        // window: menuBounds.ts) was cut to the card.
        let mut y = bottom - window[3] * s;
        if y < shown_top && !(p.card && b.open) {
            let over = (shown_top - y) / s;
            window[1] += over;
            window[3] = (window[3] - over).max(0.);
            y = shown_top;
        }
        let mut at = (p.at.0 + dx * s, y);
        // Cut to the card while it shrinks (the floating card reduced): what shows of it is inside.
        if let Some(w) = p.within {
            let shown = Rect { x: at.0, y: at.1, w: window[2] * s, h: window[3] * s };
            let inside = intersect(shown, w);
            if inside.w <= 0. || inside.h <= 0. {
                return;
            }
            window = [window[0] + (inside.x - shown.x) / s, window[1] + (inside.y - shown.y) / s, inside.w / s, inside.h / s];
            at = (inside.x, inside.y);
        }
        let place = Place { size: page_size, at, scale: s, opacity: p.opacity, radius: p.radius, top: false, z: p.z + if bot_page { 0.1 } else { 0. }, cut: 0., hole: None, window: Some(window) };
        let beside = (!front && !self.pano_showing() && self.switch.is_none())
            .then(|| self.side_binding(&self.current)).flatten().filter(|b| conversation.is(&b.target));
        if front || beside.is_some() {
            let shares_document = beside.as_ref().is_some_and(|b| b.owner.computer() == b.target.computer());
            if shares_document { self.surfaces.echo(view,&self.helper,&surface,place); }
            else { self.surfaces.place(view,&self.helper,&surface,place); }
            let takes = if b.open {
                vec![[bx, by, bw, bh]]
            } else {
                let mut takes = vec![[bx, by + bh - b.footer, bw, b.footer]];
                if b.top > 0. {
                    takes.push([bx, by, bw, b.top]);
                }
                takes.extend(b.over.iter().copied());
                takes
            };
            // In the window, as the page shows them (its window from `at`, at its scale), cut
            // to what shows of it; the footer is below the timeline already.
            let shown = Rect { x: at.0, y: at.1, w: window[2] * s, h: window[3] * s };
            let in_window = |[x, y, w, h]: [f32; 4]| intersect(Rect { x: at.0 + (x - window[0]) * s, y: at.1 + (y - window[1]) * s, w: w * s, h: h * s }, shown);
            let over: Vec<Rect> = if b.open { vec![shown] } else { takes.iter().skip(1).copied().map(in_window).collect() };
            self.column.over_timeline.extend(over.into_iter().filter(|r| r.w > 0. && r.h > 0.));
            if let Some(binding) = beside.filter(|_| shares_document) {
                self.surfaces.set_band_takes(&surface, binding.target, binding.exposure, takes);
            } else {
                self.surfaces.set_takes(&surface, Some(takes));
                if let Some(binding) = self.exposed_job().filter(|b| conversation.is(&b.owner) || conversation.is(&b.target))
                    && let Some(chat) = conversation.chat() {
                    self.surfaces.mark_host_band(&surface, chat.clone(), binding.exposure);
                }
            }
        } else {
            self.surfaces.echo(view, &self.helper, &surface, place);
        }
    }

    pub(crate) fn at_composer_band(&self, page:&str,x:f32,y:f32) -> Option<crate::front::ChatKey> {
        let key = self.current.chat()?;
        if self.pano_showing() || self.pending_chat().is_some() || self.switch.is_some() || self.modal() {return None;}
        if let Some((drawn, exposure)) = self.surfaces.host_band(page) {
            let binding = self.exposed_job()?;
            let correct_page = if drawn == &binding.target {
                page == binding.target_surface()
            } else {
                drawn == &binding.owner && page == self.column_surface(&self.current)
            };
            return (correct_page && *exposure == binding.exposure && self.surfaces.takes(page, x, y)).then(|| drawn.clone());
        }
        if page != crate::computer_helpers::page_of(key.computer().pin()?) { return None; }
        if self.surfaces.band_takes(page,x,y) {
            let (drawn,exposure) = self.surfaces.drawn_band(page)?;
            return self.side_binding(&self.current).filter(|b| &b.target == drawn && *exposure == b.exposure).map(|b| b.target);
        }
        Some(key.clone())
    }

    pub(crate) fn clear_band_choice(&mut self) {
        self.column.pending_job = None;
        self.column.job_focus = None;
        self.column.selected_band = None;
    }

    pub(crate) fn band_down_allowed(&mut self, page:&str, p:gpui::Point<gpui::Pixels>)->bool {
        let (x,y)=(p.x.into(),p.y.into());
        let host = self.surfaces.host_band(page).is_some();
        if (host || self.surfaces.band_takes(page,x,y)) && (self.at_composer_band(page,x,y).is_none()
            || host && !self.surfaces.band_painted(page)) {
            self.pointer_surface = None;
            return false;
        }
        true
    }

    pub(crate) fn hold_drawn_band(&mut self,page:&str,p:gpui::Point<gpui::Pixels>) {
        if let Some(band) = self.at_composer_band(page,p.x.into(),p.y.into()) {
            self.choose_composer_band(Some(band.clone()));
            self.column.pressed_band = self.band_number(&band).map(|g|(page.into(),band,g));
        }
    }

    pub(crate) fn release_band(&mut self, id:&str)->bool {
        self.column.pressed_band.take().is_none_or(|(page,band,g)| page != id || self.band_number(&band)==Some(g))
    }

    pub(crate) fn band_number(&self, band:&crate::front::ChatKey) -> Option<u64> {
        if band.computer().is_here() {
            let job = self.exposed_job()?;
            if &job.target == band { return self.side.job_band_number(&job); }
            if &job.owner != band { return None; }
            return self.column.here.remote_bands.as_ref().filter(|b| b.job.as_ref() == Some(&job) && b.keyboard.as_deref() == Some(band.id()))
                .map(|_| self.column.here.band_generation);
        }
        let page = self.column.computers.get(band.computer().pin()?)?;
        let bands = page.remote_bands.as_ref()?;
        (bands.keyboard.as_deref() == Some(band.id()) && bands.job.as_ref().is_none_or(|j| Some(j) == self.exposed_job().as_ref()))
            .then_some(page.band_generation)
    }

    pub(crate) fn band_press_matches(&self, page:&str, x:f32,y:f32) -> bool {
        self.column.pressed_band.as_ref().is_none_or(|(id,band,g)| id != page ||
            (self.band_number(band) == Some(*g) && self.at_composer_band(page,x,y).as_ref() == Some(band)))
    }

    pub(crate) fn enter_child_band(&mut self, child:crate::front::ChatKey) {
        let Some(pin) = child.computer().pin() else {return};
        let surface = crate::computer_helpers::page_of(pin);
        self.press_keyboard(Some(&surface));
        self.choose_composer_band(Some(child));
    }

    pub(crate) fn choose_composer_band(&mut self, band:Option<crate::front::ChatKey>) {
        self.column.pending_job = None;
        self.column.job_focus = self.exposed_job().filter(|j| Some(&j.target) == band.as_ref())
            .and_then(|j| self.surfaces.generation(&j.target_surface()).map(|life| (j, life)));
        self.column.selected_band = band.filter(|b| !self.current.is(b));
        self.sync_composer_band();
    }

    pub(crate) fn sync_composer_band(&mut self) {
        let job = self.exposed_job();
        let current = self.current.paired().cloned();
        let other = job.as_ref().and_then(|j| j.target.computer().pin()).cloned();
        for pin in current.into_iter().chain(other) {
            if let Some(told) = self.column.computers.get(&pin).and_then(|p| p.told.clone()) {
                self.tell_computer_page(PageKey::Computer(pin),told);
            }
        }
        if job.is_some() || self.column.here.remote_bands.is_some() {
            if let Some(told) = self.column.here.told.clone() { self.tell_page(PageKey::Here, told); }
        }
        self.sync_side_job();
    }

    /// Explicit Open may transfer the keys once the destination's own measured field is
    /// painted. Losing its proof or its document while typing returns them to the native root.
    pub(crate) fn settle_job_focus(&mut self) {
        if self.column.pending_job.is_none() && self.column.job_focus.is_none() { return; }
        let active = self.exposed_job();
        if let Some((job, life)) = &self.column.job_focus {
            let surface = job.target_surface();
            let same_document = self.surfaces.generation(&surface) == Some(*life);
            if Some(job) != active.as_ref() || !same_document {
                use crate::remote_tab::jobs::JobRelease;
                self.note_job_release(&job.owner, &job.target, if same_document { JobRelease::KeyboardLeft } else { JobRelease::DocumentChanged });
                self.surfaces.finish_bound_field(&self.helper, &surface, false);
                self.keyboard.choose_job_root(self.current.text());
                self.clear_band_choice();
                self.sync_composer_band();
            }
            return;
        }
        let Some(job) = self.column.pending_job.as_ref() else { return };
        if Some(job) != active.as_ref() || !self.keyboard.at_root(&self.current.text()) {
            self.column.pending_job = None;
            return;
        }
        let surface = job.target_surface();
        if self.surfaces.host_band(&surface) != Some(&(job.target.clone(), job.exposure)) || !self.surfaces.band_painted(&surface) { return; }
        let target = job.target.clone();
        self.keyboard.press(Some(&surface), &self.current.text(), &self.surfaces);
        self.choose_composer_band(Some(target));
    }

    pub(crate) fn leave_job_field(&mut self) -> bool {
        let Some((job, life)) = &self.column.job_focus else { return false };
        let surface = job.target_surface();
        let original = self.exposed_job().as_ref() == Some(job) && self.surfaces.generation(&surface) == Some(*life);
        self.surfaces.finish_bound_field(&self.helper, &surface, original);
        true
    }

    pub(crate) fn job_keyboard<'a>(&self, job: &'a crate::remote_tab::jobs::SideBinding) -> Option<&'a crate::front::ChatKey> {
        let scope = self.current.text();
        if self.keyboard.at_root(&scope) || self.keyboard.native_pressed(&scope) || self.keyboard.remote_pressed().is_some() {
            return None;
        }
        if self.column.selected_band.as_ref() == Some(&job.target) {
            return self.column.job_focus.as_ref().filter(|(j,_)| j == job).map(|_| &job.target);
        }
        Some(&job.owner)
    }

    pub(crate) fn accepts_composer_reply(&self, message: &crate::protocol::FromHelper) -> bool {
        use crate::protocol::FromHelper;
        let (page, reply) = match message {
            FromHelper::Field { id, band, .. } | FromHelper::Caret { id, band, .. } |
                FromHelper::Dropped { id, band, .. } => (id.as_str(), band),
            _ => return true,
        };
        if !is_composer_page(page) && page != crate::side::SIDE_COMPOSER { return true; }
        let stamped = reply.chat.is_some() || reply.band_generation.is_some();
        let job = self.exposed_job().filter(|j| page == j.target_surface() || page == self.column_surface(&self.current));
        if let Some(job) = job {
            let Some(chat) = self.job_keyboard(&job) else { return false };
            return self.surfaces.focused.as_deref() == Some(page)
                && self.surfaces.host_band(page).is_some_and(|(drawn, exposure)| drawn == chat && *exposure == job.exposure)
                && reply.chat.as_deref() == Some(chat.id()) && reply.band_generation.is_some()
                && reply.band_generation == self.band_number(chat);
        }
        if self.surfaces.host_band(page).is_some() { return false; }
        if !stamped { return true; }
        // The same helper can also number a delivery-1 Child. A delayed Job reply on an
        // ordinary local page, or on a helper that has moved elsewhere, has no such band.
        let Some(PageKey::Computer(pin)) = self.page_of_surface(page) else { return false };
        let Some(chat) = reply.chat.as_deref().and_then(|s| crate::front::ChatKey::new(crate::front::Computer::Paired(pin), s)) else { return false };
        self.surfaces.focused.as_deref() == Some(page) && reply.band_generation.is_some() && self.band_number(&chat) == reply.band_generation
    }

    /// Once the frame's columns are placed: what the page lays out, told when it changed. The
    /// chat a switch waits for is laid out before it is shown. When the chat with the keyboard
    /// changes, a composition is committed where it was being written, as a press elsewhere
    /// commits it, and the field is read again from the page.
    pub(crate) fn tell_column(&mut self, window_zoom: f32) {
        self.sync_launch_proposal();
        let all = std::mem::take(&mut self.column.laid);
        if !self.column.on {
            return;
        }
        // Each paired Computer's page its own chats; hidden while the keyboard is another page's.
        self.tell_computer_pages(&all, window_zoom);
        let laid: Vec<(String, (f32, f32), bool, bool)> = all.into_iter().filter(|(key, ..)| *key == PageKey::Here).map(|(_, id, size, floating, card)| (id, size, floating, card)).collect();
        if !self.surfaces.has(COMPOSER) {
            return;
        }
        let typing = self.typing_front();
        if !self.column_native(&typing) {
            return;
        }
        let (front, away) = self.composer_front();
        let local = |c: &str| Front::here(c).filter(|f| self.column_native(f));
        let mut chats: Vec<(String, (f32, f32), bool, bool)> = laid.into_iter().filter(|(c, ..)| local(c).is_some()).collect();
        if !away && !chats.iter().any(|(c, ..)| *c == front) {
            chats.insert(0, (front.clone(), self.column_size(&typing), false, false));
        }
        if let Some((to, size)) = self.pending_chat().filter(|to| self.column_native(to)).and_then(|to| Some((to.local()?.to_string(), self.column_size(&to)))).filter(|(to, _)| !chats.iter().any(|(c, ..)| c == to)) {
            chats.push((to, size, false, false));
        }
        // The chat in front first; at most two.
        chats.sort_by_key(|(c, ..)| *c != front);
        chats.truncate(2);
        let told = Told {
            front: front.clone(),
            chats: chats
                .iter()
                .map(|(c, (w, h), floating, card)| (c.clone(), w.round().max(1.), h.round().max(1.), *floating, *card))
                .collect(),
            zoom: window_zoom,
            hidden: away || !self.composer_meant(&typing),
            away,
        };
        // The new chats "+" made, each with its project; one left out is gone.
        let drafts: serde_json::Map<String, serde_json::Value> = self.drafts.iter().map(|d| (d.id.clone(), d.directory.clone().into())).collect();
        let mut context = serde_json::json!({ "visible": true, "directory": self.sidebar.directory, "imagine": self.sidebar.imagine, "artifacts": self.sidebar.artifacts, "drafts": drafts });
        if let Some(launcher) = self.launcher_patch(None, COMPOSER) { context["launcher"] = launcher; }
        self.surfaces.context(&self.helper, COMPOSER, context);
        self.tell_composer(told);
    }

    /// Each paired Computer's composer page told its own chats (`computer_told`), and only the
    /// window's sight: this Mac's folder, drafts and Immagini are never another Computer's.
    fn tell_computer_pages(&mut self, all: &[(PageKey, String, (f32, f32), bool, bool)], zoom: f32) {
        let typing = self.typing_front();
        let typing_size = self.column_size(&typing);
        // Its composer meant, and the keyboard its page's: with Settings or a layer holding the
        // keys, their text is theirs and another Computer's page is told hidden (no text, no Return
        // for it there). This Mac's page is told as before.
        let meant = self.composer_meant(&typing) && !self.modal();
        let job = self.exposed_job();
        let pins: Vec<Pin> = self.column.computers.keys().cloned().collect();
        for pin in pins {
            let surface = crate::computer_helpers::page_of(&pin);
            if !self.surfaces.has(&surface) {
                continue;
            }
            let key = PageKey::Computer(pin.clone());
            let laid: Vec<(String, (f32, f32), bool, bool)> = all.iter().filter(|(k, ..)| *k == key).map(|(_, id, size, floating, card)| (id.clone(), *size, *floating, *card)).collect();
            let before = self.column.computers.get(&pin).and_then(|page| page.told.as_ref()).map(|told| told.front.clone());
            let right = job.as_ref().filter(|j| j.target.computer().pin() == Some(&pin));
            let told = match right {
                Some(j) => computer_told(&pin, &Front::Chat(j.target.clone()), &laid, typing_size, before.as_deref(), true, zoom),
                None => computer_told(&pin, &typing, &laid, typing_size, before.as_deref(), meant, zoom),
            };
            // This window's light or dark and style: the page draws itself in them (windowLook.ts
            // `thisWindowLook`), never in the other Computer's appearance or style.
            let mut context = serde_json::json!({"visible":true});
            self.tell_window_look(&mut context);
            if let Some(launcher) = self.launcher_patch(Some(&pin), &surface) {
                if launcher.get("draft").is_some() {
                    context["directory"] = launcher.pointer("/folder/cwd").cloned().unwrap_or_else(|| {
                        serde_json::json!(if launcher.pointer("/folder/projectless").is_some() { cadrega_sidebar::NO_PROJECT } else { "" })
                    });
                }
                context["launcher"] = launcher;
            }
            self.surfaces.context(&self.helper,&surface,context);
            self.tell_page(key, told);
        }
    }

    /// The caret carried into a paired Computer's composer page (the form-«b» trial's carry): the
    /// page that has the keyboard is told which of its chats has it, every other page that none
    /// has. This Mac's composer page carries its caret between its chats itself (ComposerSurface.tsx
    /// `giveCaret`, from the field that had it); another Computer's page is only ever entered from
    /// this Mac's, so nothing of it had the caret to carry. Its helper confirms the chat in front as
    /// for this Mac's composer page (shell-host.ts `confirmFront`).
    pub(crate) fn carry_computer_caret(&mut self) {
        let typing = self.typing_front();
        let meant = self.composer_meant(&typing);
        let pins: Vec<Pin> = self.column.computers.keys().cloned().collect();
        for pin in pins {
            let surface = crate::computer_helpers::page_of(&pin);
            if !self.surfaces.has(&surface) {
                continue;
            }
            let beside = self.exposed_job().is_some_and(|j| self.job_keyboard(&j).is_some_and(|k| k.computer().pin() == Some(&pin)));
            let has = self.surfaces.focused.as_deref() == Some(surface.as_str()) && (beside ||
                meant && typing.paired() == Some(&pin) && self.keyboard_page_key(&typing) == Some(PageKey::Computer(pin.clone())));
            let chat = self.column.computers.get(&pin).and_then(|p| p.remote_bands.as_ref()).and_then(|b| b.keyboard.clone()).filter(|_| has);
            self.surfaces.context(&self.helper, &surface, serde_json::json!({ "focusComposer": chat }));
        }
    }

    /// The chat the keyboard types into: the one a switch is bringing in front as soon as the
    /// person asked for it (the chat in front changes only once the page has laid it out, up to
    /// 300 ms later), else the chat in front.
    pub(crate) fn typing_front(&self) -> Front {
        self.pending_chat().filter(|to| self.column_native(to)).unwrap_or_else(|| self.current.clone())
    }

    /// The chat the composer's page is told the keyboard types into, by its local id, and
    /// whether a paired Computer's chat has the keyboard instead (`away`): then the one told
    /// before (the new chat's page if none was), which the page is told hidden. Nothing of a
    /// paired Computer ever reaches the page.
    fn composer_front(&self) -> (String, bool) {
        composer_front(&self.typing_front(), self.column.here.told.as_ref().map(|t| t.front.as_str()))
    }

    /// The composer's page told at once that the keyboard now types into another chat, in the same
    /// turn as the switch that asked for it, before any key that follows: a key typed a few
    /// milliseconds after ⌃⌘→ landed in the chat that was leaving, the page being told up to
    /// 300 ms later (seen 2026-11-17, scripts/shell/superfici-check.mjs `typing`). The chat's
    /// column at its size at home; the layout of the frame follows in `tell_column`.
    pub(crate) fn tell_front_now(&mut self) {
        let front = self.typing_front();
        if self.native_footer(&front) {return}
        let hidden = !self.composer_meant(&front);
        self.prepare_parent_input(&front, hidden);
        self.prepare_computer_input(&front, hidden || self.modal());
    }

    /// A paired Computer's chat taking the keyboard: its page told at once, as this Mac's is
    /// (`prepare_parent_input`), before any key that follows.
    fn prepare_computer_input(&mut self, typing: &Front, hidden: bool) {
        let (Some(pin), Some(id)) = (typing.paired().cloned(), id_on_page(typing).map(str::to_string)) else { return };
        let key = PageKey::Computer(pin.clone());
        if self.keyboard_page_key(typing).as_ref() != Some(&key) || !self.surfaces.has(&self.page_surface(&key)) {
            return;
        }
        let told = self.column.computers.get(&pin).and_then(|page| page.told.clone());
        if told.as_ref().is_some_and(|t| t.front == id && t.hidden == hidden && !t.away) {
            return;
        }
        let (w, h) = self.column_size(typing);
        let chat = told.as_ref().and_then(|t| t.chats.iter().find(|c| c.0 == id).cloned()).unwrap_or_else(|| (id.clone(), w.round().max(1.), h.round().max(1.), false, false));
        let zoom = told.as_ref().map_or(self.column.here.told.as_ref().map_or(1., |t| t.zoom), |t| t.zoom);
        self.tell_page(key, Told { front: id, chats: vec![chat], zoom, hidden, away: false });
    }

    pub(crate) fn prepare_parent_input(&mut self, typing: &Front, hidden: bool) {
        let (front, away) = composer_front(typing, self.column.here.told.as_ref().map(|t| t.front.as_str()));
        if !self.column_native(typing) || !self.surfaces.has(COMPOSER)
            || self.column.here.told.as_ref().is_some_and(|t| t.front == front && t.hidden == hidden && t.away == away) {
            return;
        }
        // Each chat of this Mac as the page has it laid out already (its size, its floating
        // card), else at home.
        let as_told = |shell: &Self, c: &Front| {
            let id = c.local()?;
            Some(shell.column.here.told.as_ref().and_then(|t| t.chats.iter().find(|t| t.0 == id).cloned()).unwrap_or_else(|| {
                let (w, h) = shell.column_size(c);
                (id.to_string(), w.round().max(1.), h.round().max(1.), false, false)
            }))
        };
        let mut chats: Vec<_> = if away { Vec::new() } else { as_told(self, typing).into_iter().collect() };
        if &self.current != typing && self.column_native(&self.current) {
            chats.extend(as_told(self, &self.current));
        }
        let zoom = self.column.here.told.as_ref().map_or(1., |t| t.zoom);
        self.tell_composer(Told { front, chats, zoom, hidden, away });
    }

    /// The layout told to the composer's page, when it changed: a new generation; and when the chat
    /// the keyboard types into changed, the composition in the one it leaves committed there (with
    /// that chat's name on it), then every input after named for the new one (helper.rs
    /// `set_chat`), then the context that says so, in that order.
    fn tell_composer(&mut self, told: Told) {
        self.tell_page(PageKey::Here, told);
    }

    /// The layout told to a composer page, when it changed (see `tell_composer`): the page's own
    /// generation, epoch, since and floating card (this Mac's only), on its own surface.
    fn tell_page(&mut self, key: PageKey, told: Told) {
        if key != PageKey::Here {
            return self.tell_computer_page(key, told);
        }
        let job = self.exposed_job().filter(|j| j.owner.computer().is_here() && j.owner.id() == told.front && !told.away);
        let band = job.as_ref().map(|j| RemoteBands {
            keyboard: self.job_keyboard(j).filter(|k| k.computer().is_here() && !told.hidden).map(|k| k.id().into()),
            side: None, life: self.surfaces.generation(COMPOSER), pinned: Vec::new(), job: Some(j.clone()),
        });
        let changed_band = self.column.here.remote_bands != band;
        if self.column.here.told.as_ref() == Some(&told) && !changed_band {
            return;
        }
        // A held divider changes the column's width alone: the page keeps the layout it has
        // until it is let go, and the window places that layout (drag_freeze.rs).
        let slot = self.here_slot(&told.front, self.column.here.generation);
        if !changed_band && self.column.here.told.as_ref().is_some_and(|t| t.same_but_sizes(&told)) && self.drag_freeze.hold(COMPOSER, &slot) {
            return;
        }
        let new_visit = self.column.here.remote_bands.as_ref().and_then(|b| b.job.as_ref()) != job.as_ref();
        if changed_band {
            self.column.band_clock += 1;
            self.column.here.band_generation = self.column.band_clock;
        }
        self.column.here.remote_bands = band.clone();
        self.column.here.generation += 1;
        let generation = self.column.here.generation;
        let changed_front = self.column.here.told.as_ref().is_some_and(|t| t.front != told.front);
        // A paired Computer's chat taking the keyboard detaches the page's input: what was being
        // composed is committed where it was written, as for another chat.
        let went_away = told.away && !self.column.here.told.as_ref().is_some_and(|t| t.away);
        if changed_front || went_away || new_visit || self.column.here.told.is_none() {
            self.column.here.epoch = generation;
            if self.surfaces.focused.as_deref() == Some(COMPOSER) {
                self.surfaces.finish_composition(&self.helper, COMPOSER);
                self.surfaces.text.reset();
            }
        }
        let was: Vec<String> = self.column.here.told.as_ref().map(|t| t.chats.iter().map(|c| c.0.clone()).collect()).unwrap_or_default();
        self.column.here.since.retain(|c, _| told.chats.iter().any(|t| t.0 == *c));
        for (c, ..) in &told.chats {
            if !was.contains(c) || !self.column.here.since.contains_key(c) {
                self.column.here.since.insert(c.clone(), generation);
            }
        }
        self.column.here.floating.retain(|c, _| told.chats.iter().any(|t| t.0 == *c && t.4));
        for (c, .., card) in &told.chats {
            if *card {
                self.column.here.floating.entry(c.clone()).or_insert(generation);
            }
        }
        if let Some(to) = self.pending_chat().filter(|to| self.column.here.switch.as_ref().is_none_or(|(c, ..)| c != to)) {
            self.column.here.switch = Some((to, Instant::now(), None));
        }
        let chats: Vec<serde_json::Value> = told.chats.iter().map(|(c, w, h, floating, card)| serde_json::json!({ "conversation": c, "width": w, "height": h, "floating": floating, "card": card })).collect();
        crate::motion::frame_log(|| format!("  told {generation} {}", told.chats.iter().map(|(c, w, h, ..)| format!("{} {w}x{h}", crate::shell::short(c))).collect::<Vec<_>>().join(", ")));
        let mut composer = serde_json::json!({ "generation": generation, "front": told.front, "chats": chats, "zoom": told.zoom, "hidden": told.hidden });
        if let Some(band) = band {
            let number = self.column.here.band_generation;
            composer["keyboard"] = serde_json::json!(band.keyboard);
            composer["bandGeneration"] = number.into();
            self.surfaces.publish_composer_bands(&self.helper, COMPOSER, changed_band, band.keyboard.as_deref(), number, serde_json::json!({ "composer": composer }));
        } else {
            self.helper.set_chat(COMPOSER, &told.front);
            self.surfaces.context(&self.helper, COMPOSER, serde_json::json!({ "composer": composer }));
        }
        let slot = self.here_slot(&told.front, generation);
        self.drag_freeze.told(COMPOSER, slot);
        self.column.here.told = Some(told);
    }

    fn here_slot(&self, front: &str, generation: u64) -> crate::drag_freeze::Slot {
        crate::drag_freeze::Slot { owner: front.to_string(), generation, life: self.surfaces.generation(COMPOSER) }
    }

    /// Each composer page's layout as last told, this Mac's and each paired Computer's: the slots
    /// a held divider keeps (drag_freeze.rs).
    pub(crate) fn composer_slots(&self) -> Vec<(String, crate::drag_freeze::Slot)> {
        let mut slots: Vec<(String, crate::drag_freeze::Slot)> = Vec::new();
        if let Some(told) = &self.column.here.told {
            slots.push((COMPOSER.to_string(), self.here_slot(&told.front, self.column.here.generation)));
        }
        for (pin, page) in &self.column.computers {
            let surface = self.page_surface(&PageKey::Computer(pin.clone()));
            if let Some(told) = &page.told {
                let life = self.surfaces.generation(&surface);
                slots.push((surface, crate::drag_freeze::Slot { owner: told.front.clone(), generation: page.generation, life }));
            }
        }
        slots.extend(self.side_slot());
        slots
    }

    /// A paired Computer's composer page told its layout (P1a), as this Mac's is but with no
    /// floating card and no switch measured, on that page's surface and generation.
    fn tell_computer_page(&mut self, key: PageKey, told: Told) {
        let PageKey::Computer(pin) = &key else { return };
        let job = self.exposed_job().filter(|j| j.target.computer().pin() == Some(pin) || j.owner.computer().pin() == Some(pin));
        let intended_side = (!told.away && self.pending_chat().is_none() && self.switch.is_none() && !self.pano_showing())
            .then(|| self.selected_child(&self.current)).flatten().filter(|k| k.computer().pin() == Some(pin));
        let side = intended_side.as_ref().filter(|child| told.chats.iter().any(|c| c.0 == child.id()));
        let keyboard = if let Some(binding) = &job {
            self.job_keyboard(binding).filter(|k| k.computer().pin() == Some(pin) && !told.hidden && !told.away).map(|k| k.id().into())
        } else { (!told.hidden && !told.away && !self.pano_is_open() && !self.modal()
            && !self.keyboard.at_root(&self.typing_front().text()) && self.keyboard.remote_pressed().is_none()).then(|| {
            if self.column.selected_band.is_some() && self.column.selected_band == intended_side {
                return side.map(|k| k.id().to_string());
            }
            Some(told.front.clone())
        }).flatten() };
        let pinned = told.chats.iter().map(|(id,..)| crate::front::ChatKey::new(crate::front::Computer::Paired(pin.clone()),id)
            .and_then(|k| self.sidebar.computers.panel(&k)).is_some_and(|r| r.summary_pinned)).collect();
        let surface = self.page_surface(&key);
        let bands = RemoteBands {keyboard,side:side.as_ref().map(|k| k.id().into()),life:self.surfaces.generation(&surface),pinned,job};
        let panel_context = self.remote_panel_context(&surface);
        let Some(page) = self.page_state(&key) else { return };
        // As for this Mac's page, a held divider's widths wait for its release (drag_freeze.rs).
        let unchanged = page.told.as_ref() == Some(&told) && page.remote_bands.as_ref() == Some(&bands);
        let sizes_only = page.remote_bands.as_ref() == Some(&bands) && page.told.as_ref().is_some_and(|t| t.same_but_sizes(&told));
        let slot = crate::drag_freeze::Slot { owner: told.front.clone(), generation: page.generation, life: bands.life };
        if unchanged || sizes_only && self.drag_freeze.hold(&surface, &slot) {
            self.surfaces.context(&self.helper,&surface,serde_json::json!({"remotePanel":panel_context}));
            return;
        }
        let Some(page) = self.page_state(&key) else { return };
        let new_visit = page.remote_bands.as_ref().and_then(|b| b.job.as_ref()) != bands.job.as_ref();
        let changed_band = new_visit || page.remote_bands.as_ref().is_none_or(|old| old.keyboard != bands.keyboard || old.side != bands.side || old.life != bands.life)
            || page.told.as_ref().is_none_or(|old| old.front != told.front || old.away != told.away);
        if changed_band {
            self.column.band_clock += 1;
        }
        let clock = self.column.band_clock;
        let Some(page) = self.page_state_mut(&key) else { return };
        if changed_band {page.band_generation = clock;}
        let band_generation = page.band_generation;
        page.remote_bands = Some(bands.clone());
        page.generation += 1;
        let generation = page.generation;
        let changed_front = page.told.as_ref().is_some_and(|t| t.front != told.front);
        let went_away = told.away && !page.told.as_ref().is_some_and(|t| t.away);
        if changed_front || went_away || new_visit || page.told.is_none() {
            page.epoch = generation;
        }
        let was: Vec<String> = page.told.as_ref().map(|t| t.chats.iter().map(|c| c.0.clone()).collect()).unwrap_or_default();
        page.since.retain(|c, _| told.chats.iter().any(|t| t.0 == *c));
        for (c, ..) in &told.chats {
            if !was.contains(c) || !page.since.contains_key(c) {
                page.since.insert(c.clone(), generation);
            }
        }
        page.told = Some(told.clone());
        let chats: Vec<_> = told.chats.iter().enumerate().map(|(i,(c,w,h,floating,card))| serde_json::json!({
            "conversation":c,"width":w,"height":h,"floating":floating,"card":card,"summaryPinned":bands.pinned[i],"side":bands.side.as_ref()==Some(c)
        })).collect();
        let composer = serde_json::json!({"generation":generation,"front":told.front,"keyboard":bands.keyboard,"bandGeneration":band_generation,
            "chats":chats,"zoom":told.zoom,"hidden":told.hidden});
        self.surfaces.publish_composer_bands(&self.helper, &surface, changed_band, bands.keyboard.as_deref(), band_generation,
            serde_json::json!({ "composer": composer, "remotePanel": panel_context }));
        self.drag_freeze.told(&surface, crate::drag_freeze::Slot { owner: told.front.clone(), generation, life: bands.life });
    }

    /// The page says where its footers are, for a generation: taken unless the chat with the
    /// keyboard changed since it was laid out, or a later report already came.
    pub(crate) fn column_footer(&mut self, from: &str, generation: u64, bands: Vec<Band>, cx: &mut Context<Self>) {
        // A paired Computer's page: its bands, by its chats' ids there (P1a).
        match self.page_of_surface(from) {
            Some(PageKey::Here) => {}
            Some(key) => {
                if let Some(page) = self.page_state_mut(&key).filter(|page| generation >= page.epoch) {
                    for band in bands {
                        if !crate::drag_freeze::accepts(page.epoch, page.bands.get(&band.conversation).map(|(g, _)| *g), generation) {
                            continue;
                        }
                        page.bands.insert(band.conversation.clone(), (generation, band));
                    }
                }
                cx.notify();
                return;
            }
            None => return,
        }
        if generation < self.column.here.epoch {
            return;
        }
        for band in bands {
            if !crate::drag_freeze::accepts(self.column.here.epoch, self.column.here.bands.get(&band.conversation).map(|(g, _)| *g), generation) {
                continue;
            }
            crate::motion::frame_log(|| format!("  footer {} for {generation} box {:?} footer {:.1}", crate::shell::short(&band.conversation), band.area, band.footer));
            // The floating card's composer begins there, as a chat's page said it (floating.rs):
            // while the chat floats, from a band laid out on the card; before, a chat's own (the
            // same composer), never a new chat's, whose band is its whole page.
            let card = match self.column.here.floating.get(&band.conversation) {
                Some(since) => generation >= *since,
                None => !crate::model::is_draft(&band.conversation),
            };
            if card {
                self.floating_foot(&crate::shell::chat_surface(&band.conversation), band.footer, band.card);
            }
            if let Some((to, asked, laid @ None)) = self.column.here.switch.as_mut() {
                if to.local() == Some(band.conversation.as_str()) && generation >= self.column.here.since.get(band.conversation.as_str()).copied().unwrap_or(u64::MAX) {
                    *laid = Some(Instant::now());
                    if crate::switches::shell_debug().is_some() {
                        eprintln!("column: {to} laid out {:.1} ms after it was asked for", asked.elapsed().as_secs_f64() * 1000.);
                    }
                }
            }
            self.column.here.bands.insert(band.conversation.clone(), (generation, band));
        }
        cx.notify();
    }

    /// Where a chat's column is this frame, at rest (whole, unscaled, opaque): the deck keeps
    /// to it. None for a column not made natively or not placed so.
    pub(crate) fn column_area(&self, conversation: &Front) -> Option<Rect> {
        // The deck asks once the columns are drawn, when `areas` was taken to draw them: it found
        // none, and hung in the composer's band instead, its cards off the window's bottom
        // (seen 2026-11-14: its area was the band's 110 points, not the column's 906).
        self.column.areas.iter().find(|a| a.conversation == *conversation && a.opacity >= 1. && a.ground).map(|a| a.column).or_else(|| self.column.rested.iter().find(|(chat, _)| chat == conversation).map(|(_, column)| *column))
    }

    /// A switch began crossing: how long it waited, for the measures.
    pub(crate) fn column_crossed(&mut self, to: &Front) {
        if let Some((chat, asked, laid)) = self.column.here.switch.take() {
            if chat == *to && crate::switches::shell_debug().is_some() {
                let laid = laid.map_or("never laid out".into(), |l| format!("laid out at {:.1} ms", l.duration_since(asked).as_secs_f64() * 1000.));
                eprintln!("column: switch to {to}: {laid}, crossing at {:.1} ms", asked.elapsed().as_secs_f64() * 1000.);
            }
        }
    }

    /// Occupied bands before reserving room for the pinned summary.
    pub(crate) fn column_bands(&self, conversation: &Front, width: f32, height: f32) -> (f32, f32) {
        if self.native_footer(conversation) && let Some(h) = self.composer.footer_height(conversation) {
            return (h, 0.);
        }
        let scale = self.band_of(conversation).map_or(1., |(_, b)|
            crate::drag_freeze::composer_fit(b.area[0], b.area[2], width, width).scale);
        self.footer_of(conversation, height, scale)
    }

    /// The size a chat's timeline has in a column of `size`, unscaled: as `place_column`
    /// leaves it above the footer the page last said.
    /// A native composer's footer is no page's: its height is the one it was last laid out at
    /// (`native_column_footers` takes it off the timeline as it draws), so the size asked of a
    /// picture is the size the picture was taken at.
    pub(crate) fn column_timeline_size(&self, conversation: &Front, size: (f32, f32)) -> (f32, f32) {
        let (footer, top) = self.column_bands(conversation, size.0, size.1);
        let room = (size.1 - top - footer).max(0.);
        let space = self.summary_space(conversation, size.0, room);
        (size.0 - space.right, room)
    }

    /// A chat's column at home as its timeline has it: the width, how much narrower its rows
    /// are beside its activity panel (as the page last said), the timeline's height.
    pub(crate) fn column_home(&self, conversation: &Front) -> (f32, f32, f32) {
        let (w, h) = self.column_size(conversation);
        let narrow = self.band_of(conversation).map_or(0., |(_, b)| b.narrow);
        let (width, height) = self.column_timeline_size(conversation, (w, h));
        (width, narrow, height)
    }

    /// A chat's column as laid out at home: beside the panel, or the whole workspace when it is
    /// the full view's tab.
    fn column_size(&self, conversation: &Front) -> (f32, f32) {
        let (frame, panel) = self.frame_for(conversation);
        // Layouts prepared ahead must not chase intermediate sidebar widths.
        let regions = frame.page_frame().regions();
        let r = if panel.open && panel.full { regions.workspace } else { regions.chat.unwrap_or(regions.workspace) };
        (self.bot_landing(conversation, r.w).unwrap_or(r.w), r.h)
    }

    /// The column's ground and its timeline, drawn under the pages: what the chat's page painted
    /// itself (surfaces.css: its leaf on the bar's ground, `#agents` on a translucent window).
    /// The timeline is a plain area until the native timeline takes its place.
    #[cfg(test)]
    pub(crate) fn column_elements(&mut self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        crate::shell::layers::untagged(self.column_grounds(cx))
    }

    /// `column_elements`, each with the chat it is of: a crossing draws each chat whole, its
    /// ground under its own timeline and over the chat going (shell/layers.rs).
    pub(crate) fn column_grounds(&mut self, cx: &mut Context<Self>) -> Vec<(Option<Front>, AnyElement)> {
        let areas = std::mem::take(&mut self.column.areas);
        self.column.rested = areas.iter().filter(|a| a.opacity >= 1. && a.ground).map(|a| (a.conversation.clone(), a.column)).collect();
        // A paired Computer's chat: its native line where the footer goes (paired.rs).
        // Not while its Computer's composer page shows its composer there (P1a).
        let lines: Vec<Option<String>> = areas.iter().map(|a| if (self.native_footer(&a.conversation) || self.page_key(&a.conversation).is_some()) && a.conversation.paired().is_some() { None } else { self.paired_line(&a.conversation, cx) }).collect();
        let theme = &self.theme;
        let glass = theme.glass;
        let mut out = Vec::new();
        for (area, line) in areas.into_iter().zip(lines) {
            let Area { column: c, timeline: t, opacity, radius, ground, conversation, .. } = area;
            if c.w <= 0. || c.h <= 0. {
                continue;
            }
            let mut layer = div().absolute().left(px(c.x)).top(px(c.y)).w(px(c.w)).h(px(c.h)).opacity(opacity).rounded(px(radius)).overflow_hidden();
            if ground {
                if glass.translucent {
                    let main = glass.center.map_or(theme.main, |fill| theme.bg.opacity(fill));
                    layer = layer.bg(main);
                }
                layer = layer.child(match &theme.tab_bar {
                    crate::kit::css::Paint::Solid(color) => div().absolute().size_full().bg(*color),
                    crate::kit::css::Paint::Vertical(stops) => {
                        let (a, b) = (stops[0], *stops.last().unwrap());
                        div().absolute().size_full().bg(linear_gradient(180., linear_color_stop(a.0, a.1), linear_color_stop(b.0, b.1)))
                    }
                });
            }
            // The timeline's place: the native timeline goes here (its own stage).
            layer = layer.child(timeline_area(Rect { x: t.x - c.x, y: t.y - c.y, ..t }));
            if let Some(line) = line {
                let top = (t.y + t.h - c.y).max(0.);
                layer = layer.child(
                    div()
                        .absolute()
                        .left(px(0.))
                        .top(px(top))
                        .w(px(c.w))
                        .h(px((c.h - top).max(0.)))
                        .flex()
                        .items_center()
                        .justify_center()
                        .px(px(24.))
                        .text_size(px(13.))
                        .text_color(theme.muted)
                        .child(line),
                );
            }
            out.push((Some(conversation), layer.into_any_element()));
        }
        out
    }
}

/// The chat the composer's page is told it types into, by its local id, from the chat the
/// keyboard types into and the one told before: a paired Computer's chat is never told (`away`:
/// the one before stays, hidden; the new chat's page if none was).
fn composer_front(typing: &Front, told: Option<&str>) -> (String, bool) {
    match typing.local() {
        Some(id) => (id.to_string(), false),
        None => (told.unwrap_or(cadrega_core_client::NEW_CHAT).to_string(), true),
    }
}

/// What two rectangles share (none: an empty one at the first's corner).
pub fn intersect(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.max(b.x), a.y.max(b.y));
    let (r, bottom) = ((a.x + a.w).min(b.x + b.w), (a.y + a.h).min(b.y + b.h));
    Rect { x, y, w: (r - x).max(0.), h: (bottom - y).max(0.) }
}

/// Where the timeline goes, in its column: nothing drawn until the native timeline is there.
fn timeline_area(r: Rect) -> AnyElement {
    div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w.max(0.))).h(px(r.h.max(0.))).into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The launcher: another Computer's new chat is told to that Computer's page as its "new" chat
    /// in front (not hidden, not away), as one of its chats is by its id; this Mac's page is told
    /// it is away.
    #[test]
    fn another_computers_new_chat_is_told_to_its_page_as_its_new_chat() {
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let launcher = Front::new_chat_on(pin.clone());
        assert_eq!(id_on_page(&launcher), Some(cadrega_core_client::NEW_CHAT));
        let told = computer_told(&pin, &launcher, &[], (800., 600.), None, true, 1.);
        assert_eq!(told.front, cadrega_core_client::NEW_CHAT);
        assert!(!told.away && !told.hidden);
        assert_eq!(told.chats.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), vec![cadrega_core_client::NEW_CHAT]);
        // Another Computer's page is not told this one's launcher.
        let other = Pin::new(&"L".repeat(43)).unwrap();
        assert!(computer_told(&other, &launcher, &[], (800., 600.), None, true, 1.).away);
        // This Mac's page: the launcher is not its own (away, as for another Computer's chat).
        assert!(composer_front(&launcher, Some("a")).1);
    }

    /// The shell's half of «K's keyboard is this Mac's composer page's» (the eleventh reading: the
    /// reviewer's probe on both sockets, brought into the branch). Two windows' worth of the real
    /// pieces, no GPUI: the real `Surfaces`, a helper per socket (this Mac's, and K's holding K's
    /// composer page, as `computer_helpers` gives it), the real `Keyboard` and `Names`, the page
    /// chosen by the rule `keyboard_page_key` uses (`computer_page_takes_keys`). The same gestures
    /// for this Mac's chat and for K's (the front changed and its chat told, as `tell_page` and
    /// `tell_computer_page` do; text, as `replace_text_in_range` sends it; ⌘↵, as `surface_key`
    /// sends a chord; Settings over it at one step) give the same owner and, on each page's own
    /// socket, the same messages, the page's id aside: with the pages ready (the six warm steps,
    /// A→B→A and Settings) and with their surfaces opened but not ready (the cold case: this Mac's
    /// composer page takes the keys before its first frame, so K's does). What is drawn is not
    /// here: it waits for readiness (`page_key`).
    #[test]
    fn another_computers_chat_types_as_this_macs_on_its_own_socket_ready_or_not() {
        use crate::helper::Helper;
        use crate::keyboard::{Keyboard, Names, SETTINGS, Scene};
        use crate::protocol::ToHelper;
        use std::io::Read;
        use std::os::unix::net::UnixStream;
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let page_k = crate::computer_helpers::page_of(&pin);
        struct Lab {
            helper: Helper,
            surfaces: crate::surfaces::Surfaces,
            keyboard: Keyboard,
            names: Names,
            ours: UnixStream,
            theirs: UnixStream,
        }
        let lab = |ready: bool| {
            let (helper, ours) = Helper::piped();
            let (k, theirs) = Helper::piped();
            helper.hold_page(&page_k, std::sync::Arc::new(k));
            let mut surfaces = crate::surfaces::Surfaces::new();
            for id in [COMPOSER, page_k.as_str(), SETTINGS] {
                surfaces.test_open(&helper, id, SurfaceQuery::Composer);
            }
            for id in [COMPOSER, page_k.as_str()] {
                surfaces.test_ready(id, ready);
            }
            ours.set_nonblocking(true).unwrap();
            theirs.set_nonblocking(true).unwrap();
            let mut lab = Lab { helper, surfaces, keyboard: Keyboard::default(), names: Names::default(), ours, theirs };
            wire(&mut lab.ours);
            wire(&mut lab.theirs);
            lab
        };
        fn wire(socket: &mut UnixStream) -> Vec<serde_json::Value> {
            let (mut text, mut buf) = (String::new(), [0u8; 8192]);
            loop {
                match socket.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => text.push_str(std::str::from_utf8(&buf[..n]).unwrap()),
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(e) => panic!("{e}"),
                }
            }
            text.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
        }
        // One step as the shell takes it: the keyboard's page by the rule, the owner settled, the
        // chat told to the page, then text and ⌘↵ to whoever has the keys.
        let step = |lab: &mut Lab, front: &Front, settings: bool| -> Option<String> {
            let page = match front.paired() {
                None => COMPOSER.to_string(),
                Some(pin) if computer_page_takes_keys(true, lab.surfaces.page(&crate::computer_helpers::page_of(pin))) => crate::computer_helpers::page_of(pin),
                Some(_) => COMPOSER.to_string(),
            };
            let read_only = front.paired().is_some() && page == COMPOSER;
            let (scope, composer, _) = lab.names.of_page(front, true, crate::model::ChatPlace::Column, &page, read_only);
            let scene = Scene { layer: false, settings, pano: false, read_only, front: scope, composer, bot: None, composer_meant: !read_only };
            lab.keyboard.settle(&scene, &mut lab.surfaces, &lab.helper);
            lab.helper.set_chat(&page, id_on_page(front).unwrap_or_default());
            let owner = lab.surfaces.focused.clone();
            if let Some(id) = owner.clone() {
                let edit = lab.surfaces.text.commit(None, "mini");
                crate::surfaces::send_edit(&lab.helper, &id, edit);
                let crate::keys::Chord { key, code, key_code, modifiers, commands } = crate::keys::chord("enter", false, false, false, true).unwrap();
                lab.helper.send(&ToHelper::Key { id, key, code, key_code, modifiers, commands });
            }
            owner
        };
        let named = |messages: Vec<serde_json::Value>, page: &str| -> Vec<serde_json::Value> {
            messages
                .into_iter()
                .filter(|m| m["id"].as_str().is_some_and(|id| id.split('#').next() == Some(page)))
                .map(|mut m| {
                    m["id"] = "page".into();
                    m
                })
                .collect()
        };
        for ready in [true, false] {
            let (mut here, mut there) = (lab(ready), lab(ready));
            let mut compared = 0;
            // The launcher too (`new`): this Mac's new chat against another Computer's, on its page.
            for (n, chat) in ["a", "b", "a", "new", "b", "b", "new", "a"].into_iter().enumerate() {
                let settings = n == 2;
                let ours = step(&mut here, &Front::here(chat).unwrap(), settings);
                let theirs = step(&mut there, &if chat == "new" { Front::new_chat_on(pin.clone()) } else { Front::parse(&format!("{pin}/chat/{chat}")).unwrap() }, settings);
                assert_eq!(ours.as_deref() == Some(COMPOSER), theirs.as_deref() == Some(page_k.as_str()), "ready {ready}, step {n}: owner {ours:?} / {theirs:?}");
                assert_eq!(ours.as_deref() == Some(SETTINGS), theirs.as_deref() == Some(SETTINGS), "ready {ready}, step {n}: Settings");
                let local = named(wire(&mut here.ours), COMPOSER);
                let other = named(wire(&mut there.theirs), &page_k);
                assert_eq!(local, other, "ready {ready}, step {n}, chat {chat}");
                // Nothing of K's page on this Mac's socket, ever.
                assert!(named(wire(&mut there.ours), &page_k).is_empty());
                compared += local.len();
            }
            // The roads are taken: focus, text and ⌘↵ at the five steps without Settings.
            assert!(compared >= 12, "ready {ready}: {compared} messages compared");
        }
        // The rule itself: opened is enough, ready or placed or not; not opened, or not coming
        // (the Computer cut off, its helper stopped for good), the reader is all there is.
        let page = |ready, placed| Some(crate::keyboard::Page { generation: 1, ready, placed });
        assert!(computer_page_takes_keys(true, page(false, false)) && computer_page_takes_keys(true, page(true, true)));
        assert!(!computer_page_takes_keys(true, None) && !computer_page_takes_keys(false, page(true, true)));
    }

    fn band(area: [f32; 4], footer: f32) -> Band {
        Band { conversation: "a".into(), area, footer, bleed: 32., top: 0., over: vec![], shift: 0., narrow: 0., afloat: false, open: false, card: None }
    }

    #[test]
    fn pruning_keeps_the_remote_launchers_measured_band_on_its_computer() {
        let studio = Pin::new(&"S".repeat(43)).unwrap();
        let other = Pin::new(&"T".repeat(43)).unwrap();
        let mut column = Column::default();
        let footer = band([0., 0., 1052., 846.], 846.);
        for pin in [&studio, &other] {
            let page = column.computers.entry(pin.clone()).or_default();
            for id in ["new", "chat-a"] {
                page.bands.insert(id.into(), (1, Band { conversation: id.into(), ..footer.clone() }));
            }
        }
        let launcher = Front::new_chat_on(studio.clone());
        let chat = Front::Chat(ChatKey::new(Computer::Paired(other.clone()), "chat-a").unwrap());
        column.retain_fronts(&|front| *front == launcher || *front == chat);

        let bands = &column.computers[&studio].bands;
        assert_eq!(bands.get("new").map(|(_, b)| (b.area, b.footer)), Some((footer.area, 846.)));
        assert!(!bands.contains_key("chat-a"));
        let bands = &column.computers[&other].bands;
        assert!(bands.contains_key("chat-a"));
        assert!(!bands.contains_key("new"));
    }

    #[test]
    fn a_band_reads_as_the_contract_writes_it() {
        let b: Band = serde_json::from_str(r#"{"conversation":"a","box":[0,900,700,850],"footer":140,"bleed":32,"top":0,"afloat":false,"open":false}"#).unwrap();
        assert_eq!(b, band([0., 900., 700., 850.], 140.));
    }

    #[test]
    fn what_two_rects_share() {
        let a = Rect { x: 0., y: 0., w: 100., h: 50. };
        assert_eq!(intersect(a, Rect { x: 60., y: 20., w: 100., h: 100. }), Rect { x: 60., y: 20., w: 40., h: 30. });
        assert_eq!(intersect(a, Rect { x: 200., y: 0., w: 10., h: 10. }).w, 0.);
    }

    #[test]
    fn a_column_at_home_is_its_rect() {
        let p = ColumnPlace::home(Rect { x: 300., y: 50., w: 700., h: 850. }, -12., 0.5);
        assert_eq!((p.at, p.size, p.scale, p.opacity), ((288., 50.), (700., 850.), 1., 0.5));
    }

    #[test]
    fn the_composers_page_is_never_told_a_paired_chat() {
        let pin = crate::front::Pin::new(&"A".repeat(43)).unwrap();
        let there = Front::Chat(crate::front::ChatKey::new(crate::front::Computer::Paired(pin), "x").unwrap());
        assert_eq!(composer_front(&Front::here("x").unwrap(), None), ("x".to_string(), false));
        assert_eq!(composer_front(&Front::here("new:7").unwrap(), Some("x")), ("new:7".to_string(), false));
        // The paired x has the keyboard: the page keeps the chat told before, hidden.
        assert_eq!(composer_front(&there, Some("y")), ("y".to_string(), true));
        assert_eq!(composer_front(&there, None), ("new".to_string(), true));
    }

    /// P1a: a paired Computer's composer page is told only its own chats, by their ids there;
    /// the chat with the keyboard if it is one of them, else hidden with the one told before
    /// (the prototype's page went on believing it had its chat in front with the keyboard).
    #[test]
    fn a_computers_composer_page_is_told_its_own_chats_and_is_hidden_while_another_page_types() {
        let pin = |c: char| crate::front::Pin::new(&c.to_string().repeat(43)).unwrap();
        let (k, l) = (pin('K'), pin('L'));
        let chat = |p: &crate::front::Pin, id: &str| Front::Chat(ChatKey::new(Computer::Paired(p.clone()), id).unwrap());
        let laid = vec![("b".to_string(), (600., 800.), false, false)];
        // K's chat c has the keyboard: told c, first, shown; b beside it.
        let told = computer_told(&k, &chat(&k, "c"), &laid, (600., 800.), Some("b"), true, 2.);
        assert_eq!((told.front.as_str(), told.hidden, told.away), ("c", false, false));
        assert_eq!(told.chats.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), ["c", "b"]);
        // Its composer not meant to show (a card minimised): told, hidden.
        assert!(computer_told(&k, &chat(&k, "c"), &laid, (600., 800.), None, false, 2.).hidden);
        // This Mac's chat, or another Computer's, has the keyboard: K's page keeps the chat told
        // before, hidden; never told a chat of this Mac or of L.
        for typing in [Front::here("x").unwrap(), chat(&l, "c")] {
            let told = computer_told(&k, &typing, &laid, (600., 800.), Some("b"), true, 2.);
            assert_eq!((told.front.as_str(), told.hidden, told.away), ("b", true, true), "{typing}");
            assert!(told.chats.iter().all(|c| c.0 == "b"));
        }
        // Nothing told before: the first of its own laid, else the new chat's name.
        assert_eq!(computer_told(&k, &Front::here("x").unwrap(), &laid, (1., 1.), None, true, 1.).front, "b");
        assert_eq!(computer_told(&k, &Front::here("x").unwrap(), &[], (1., 1.), None, true, 1.).front, "new");
        // No floating card on another Computer's page, whatever was laid.
        let floating = vec![("b".to_string(), (600., 800.), true, true)];
        assert!(computer_told(&k, &chat(&k, "b"), &floating, (1., 1.), None, true, 1.).chats.iter().all(|c| !c.3 && !c.4));
    }

    #[test]
    fn a_chat_is_named_on_its_page_by_its_local_id_here_and_its_id_on_its_computer_there() {
        let k = crate::front::Pin::new(&"K".repeat(43)).unwrap();
        assert_eq!(id_on_page(&Front::here("x").unwrap()), Some("x"));
        assert_eq!(id_on_page(&Front::here("new:7").unwrap()), Some("new:7"));
        assert_eq!(id_on_page(&Front::Chat(ChatKey::new(Computer::Paired(k), "c").unwrap())), Some("c"));
    }

    mod held_divider {
        use super::*;
        use crate::helper::Helper;
        use crate::shell::Resize;
        use crate::side::SIDE_COMPOSER;
        use gpui::AppContext;
        use serde_json::Value;

        struct Blank;
        impl gpui::Render for Blank {
            fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement { gpui::div() }
        }

        fn messages(socket: &mut std::os::unix::net::UnixStream) -> Vec<Value> {
            use std::io::Read;
            socket.set_nonblocking(true).unwrap();
            let mut data = String::new();
            if let Err(err) = socket.read_to_string(&mut data) { assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock); }
            data.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
        }

        /// The layouts and sizes told to the composers' pages, by page: what a width changes.
        fn layouts<'a>(wire: &'a [Value], page: &str) -> Vec<&'a Value> {
            // On the wire a page is named with its life (`composer#1`).
            let named = |m: &Value| m["id"].as_str().and_then(|id| id.split('#').next()) == Some(page);
            wire.iter().filter(|m| named(m) && (m["type"] == "surface.size" || m["type"] == "surface.context" && m["context"].get("composer").is_some())).collect()
        }

        fn told(w: f32) -> Told {
            Told { front: "a".into(), chats: vec![("a".into(), w, 900., false, false)], zoom: 1., hidden: false, away: false }
        }

        fn band(w: f32, footer: f32) -> Band {
            Band { conversation: "a".into(), area: [0., 0., w, 1800.], footer, bleed: 0., top: 0., over: Vec::new(), shift: 0., narrow: 0., afloat: false, open: false, card: None }
        }

        /// One frame of a drag as the shell draws it: the hold followed, then each composer
        /// page told the layout of its column (the chat in front's, the side chat's).
        fn frame(s: &mut Shell, main: f32, side: f32) {
            s.freeze_frame();
            s.tell_composer(told(main));
            s.side_page("s", Rect { x: 900., y: 44., w: side, h: 800. }, 1., true);
        }

        #[test]
        fn panoramica_keeps_the_web_composer_painted_without_the_keyboard() {
            if crate::composer::host::ran_with_web_composer() { return; }
            for name in ["new", "new:1", "a"] {
                let mut app = gpui::TestAppContext::single();
                let window = app.add_window(|_, _| Blank);
                let (helper, mut wire) = Helper::piped();
                let shell = app.new(|cx| Shell::new(helper, cx));
                window.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| {
                    let _layers = s.surfaces.test_layer_tree();
                    let front = Front::here(name).unwrap();
                    s.current = front.clone();
                    s.column.on = true;
                    s.frame.width = 1200.;
                    s.frame.height = 800.;
                    s.keep_column();
                    s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                    s.tell_column(1.);
                    let r = s.frame.regions().workspace;
                    let h = if front.is_draft() { r.h } else { 124. };
                    let report = Band { conversation: name.into(), area: [0., 0., r.w, r.h], ..band(r.w, h) };
                    s.column_footer(COMPOSER, s.column.here.generation, vec![report], cx);
                    s.surfaces.focus(&s.helper, Some(COMPOSER));
                    s.pano_open(cx);
                    let sent = messages(&mut wire);
                    let preview = sent.iter().position(|m| m["context"]["composerPreview"] == true).unwrap();
                    let blur = sent.iter().position(|m| m["type"] == "surface.focus" && m["focused"] == false).unwrap();
                    assert!(preview < blur);
                    for scale in [1., 0.72, 0.72] {
                        s.place_column(std::ptr::null_mut(), &front, ColumnPlace { scale, ..ColumnPlace::home(r, 0., 1.) });
                        s.tell_column(1.);
                        s.surfaces.hide_unplaced();
                        let layer = s.surfaces.placed(COMPOSER).unwrap();
                        assert!((layer.shown().3 - h * scale).abs() < 0.1);
                        assert!(!s.column.here.told.as_ref().unwrap().hidden);
                    }
                    s.pano_close(None, cx);
                    assert!(s.pano_showing() && !s.pano_is_open());
                    s.settle_keyboard();
                    assert!(messages(&mut wire).iter().all(|m| m["context"]["composerPreview"] != false));
                    *s.pano_for_test() = None;
                    s.settle_keyboard();
                    assert!(messages(&mut wire).iter().any(|m| m["context"]["composerPreview"] == false));
                })).unwrap();
            }
        }

        #[test]
        fn missing_composer_retries_cold_after_reopen_and_after_renderer_loss() {
            if crate::composer::host::ran_with_web_composer() { return; }
            let mut app = gpui::TestAppContext::single();
            let window = app.add_window(|_, _| Blank);
            let (helper, _wire) = Helper::piped();
            let shell = app.new(|cx| Shell::new(helper, cx));
            window.update(&mut app, |_, window, cx| shell.update(cx, |s, cx| {
                s.column.on = true;
                s.current = Front::here("a").unwrap();
                let start = Instant::now();
                let step = |s: &mut Shell, ms| {
                    let mut looked = crate::surfaces::Looked::default();
                    s.watch_composer(start + Duration::from_millis(ms), &mut looked);
                    looked.next
                };
                for (ms, delay) in [(0, 5000), (6000, 10000)] {
                    s.keep_column();
                    s.tell_composer(told(600.));
                    assert_eq!(step(s, ms), Some(Duration::from_millis(1500)));
                    assert_eq!(step(s, ms + 1500), Some(Duration::ZERO));
                    assert!(s.column.here.told.is_none());
                    s.tell_composer(told(600.));
                    assert_eq!(step(s, ms + delay - 1), Some(Duration::from_millis(1)));
                    assert_eq!(step(s, ms + delay), Some(Duration::ZERO));
                    assert!(!s.surfaces.has(COMPOSER));
                }
                s.keep_column();
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.tell_composer(told(600.));
                let generation = s.column.here.generation;
                s.column_footer(COMPOSER, generation, vec![band(600., 120.)], cx);
                assert_eq!(step(s, 17000), None);
                let before = s.helper.generation(COMPOSER);
                s.receive(crate::protocol::FromHelper::Gone { id: COMPOSER.into(), reason: "oom".into() }, window, cx);
                assert!(s.column.here.bands.is_empty() && s.column.here.watch.missing.is_none());
                s.keep_column();
                assert_ne!(s.helper.generation(COMPOSER), before);
                s.tell_composer(told(600.));
                s.column_footer(COMPOSER, generation, vec![band(600., 120.)], cx);
                assert!(s.column.here.bands.is_empty());
                assert_eq!(step(s, 18000), Some(Duration::from_millis(1500)));
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.column_footer(COMPOSER, s.column.here.generation, vec![band(600., 120.)], cx);
                s.tell_composer(Told { front: "b".into(), chats: vec![("b".into(), 600., 900., false, false)], ..told(600.) });
                s.current = Front::here("b").unwrap();
                assert_eq!(step(s, 19000), Some(Duration::from_millis(1500)), "stalled after a working chat");
                assert_eq!(step(s, 20500), Some(Duration::ZERO));
                assert_eq!(step(s, 24000), Some(Duration::ZERO));
                assert!(!s.surfaces.has(COMPOSER));
                s.side_page("side", Rect { x: 0., y: 0., w: 400., h: 800. }, 1., true);
                assert_eq!(step(s, 25000), Some(Duration::from_millis(1500)));
                assert_eq!(step(s, 26500), Some(Duration::ZERO));
                s.side_page("side", Rect { x: 0., y: 0., w: 400., h: 800. }, 1., true);
                assert_eq!(step(s, 30000), Some(Duration::ZERO));
                assert!(!s.surfaces.has(SIDE_COMPOSER));
                s.helper_lost(cx);
                assert!(s.column.here.watch.missing.is_none());
            })).unwrap();
        }

        #[test]
        fn the_frozen_web_footer_layer_and_clicks_follow_the_sidebar_through_500() {
            if crate::composer::host::ran_with_web_composer() { return; }
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (helper, mut wire) = Helper::piped();
            let shell = cx.new(|cx| Shell::new(helper, cx));
            window.update(&mut cx, |_, _, cx| shell.update(cx, |s, cx| {
                let _layers = s.surfaces.test_layer_tree();
                let chat = Front::here("a").unwrap();
                s.column.on = true;
                s.current = chat.clone();
                s.frame.width = 800.;
                s.frame.height = 900. + crate::layout::HEADER + crate::layout::EDGE;
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.tell_composer(told(560.));
                s.column_footer(COMPOSER, s.column.here.generation, vec![band(560., 120.)], cx);
                s.resizing = Some(Resize::Sidebar { x0: 240., w0: 240. });
                for width in [560., 501., 500., 499., 422., 380., 422.] {
                    s.frame.sidebar = 800. - width;
                    s.keep_column();
                    s.freeze_frame();
                    let column = s.frame.regions().chat.unwrap();
                    let p = ColumnPlace::home(column, 0., 1.);
                    s.place_column(std::ptr::null_mut(), &chat, p);
                    s.tell_composer(told(width));
                    let area = s.column.areas.pop().unwrap();
                    let layer = s.surfaces.placed(COMPOSER).unwrap();
                    let (x, y, w, h) = layer.shown();
                    assert_eq!(layer.size.0, 560.);
                    assert!((x - column.x).abs() < 0.01 && (w - width).abs() < 0.01);
                    assert!((y - area.timeline.y - area.timeline.h).abs() < 0.01);
                    assert!((y + h - column.y - column.h).abs() < 0.01);
                    for button in [24., 536.] {
                        let point = (column.x + button * width / 560., y + h / 2.);
                        assert!(s.surfaces.takes(COMPOSER, point.0, point.1));
                        let local = s.surfaces.point_in(COMPOSER, point.0, point.1).unwrap();
                        assert!((local.0 - button).abs() < 0.01 && (local.1 - 1740.).abs() < 0.01);
                    }
                    if width == 560. { messages(&mut wire); }
                }
                assert!(layouts(&messages(&mut wire), COMPOSER).is_empty());
                s.resizing = None;
                s.freeze_frame();
                s.tell_composer(told(422.));
                s.column_footer(COMPOSER, s.column.here.generation, vec![band(422., 120.)], cx);
                s.place_column(std::ptr::null_mut(), &chat, ColumnPlace::home(s.frame.regions().chat.unwrap(), 0., 1.));
                let layer = s.surfaces.placed(COMPOSER).unwrap();
                assert_eq!((layer.size.0, layer.scale, layer.shown().2), (422., 1., 422.));
            })).unwrap();
        }

        /// A divider dragged fast over thirty steps: the pages are told nothing of the widths it
        /// goes through, the window keeps the composer each laid out centred in its column at
        /// every step, and once let go each page is told once, at the width it ended on, the
        /// side chat's size and layout together, and the panel's width is kept once.
        #[test]
        fn a_held_divider_tells_the_composers_nothing_until_it_is_let_go_then_once() {
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (helper, mut wire) = Helper::piped();
            let shell = cx.new(|cx| Shell::new(helper, cx));
            window.update(&mut cx, |_, _, cx| shell.update(cx, |s, cx| {
                s.column.on = true;
                s.current = Front::here("a").unwrap();
                s.workspace_receive(Default::default(), 0, None);
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.surfaces.test_open(&s.helper, SIDE_COMPOSER, SurfaceQuery::Composer);
                frame(s, 800., 500.);
                assert_eq!(layouts(&messages(&mut wire), SIDE_COMPOSER).len(), 2, "the side page sized and told before the press");
                s.column_footer(COMPOSER, s.column.here.generation, vec![band(800., 120.)], cx);
                let revision = s.workspace_revision;
                // Pressed: the divider between the chat (800) and the panel (500).
                s.resizing = Some(Resize::Panel { x0: 900., w0: 500., swapped: false });
                frame(s, 800., 500.);
                assert!(s.drag_freeze.armed());
                for step in 1..=30 {
                    let d = (step as f32 * 23.) % 300. - 150.;
                    s.panel_width = Some(500. - d);
                    frame(s, 800. + d, 500. - d);
                    // Where the window shows the composer laid out at 800 in a column 800 + d wide.
                    let column = 800. + d;
                    let fit = crate::drag_freeze::composer_fit(0., 800., column, s.column.here.page.0.max(column));
                    assert_eq!((fit.x, fit.width), (0., 800.));
                    let (shown, dx) = (fit.width * fit.scale, fit.offset);
                    assert!(dx >= 0. && dx + shown <= column + 1e-3);
                    assert!((dx + shown / 2. - column / 2.).abs() < 1e-3, "step {step}: centred");
                }
                let during = messages(&mut wire);
                assert!(layouts(&during, COMPOSER).is_empty(), "nothing told to the composer for a width: {during:?}");
                assert!(layouts(&during, SIDE_COMPOSER).is_empty(), "nor to the side chat's: {during:?}");
                assert_eq!(s.drag_freeze.holds, 60);
                assert_eq!(s.workspace_revision, revision, "the width is kept only once let go");
                // Let go at the last step's width.
                let last = s.panel_width.unwrap();
                s.finish_resize(cx);
                frame(s, 1300. - last, last);
                let after = messages(&mut wire);
                let main = layouts(&after, COMPOSER);
                assert_eq!(main.len(), 1, "one layout for the chat in front: {after:?}");
                assert_eq!(main[0]["context"]["composer"]["chats"][0]["width"], Value::from(1300. - last));
                let side = layouts(&after, SIDE_COMPOSER);
                assert_eq!(side.iter().map(|m| m["type"].as_str().unwrap()).collect::<Vec<_>>(), ["surface.size", "surface.context"], "the side page's size and layout, together");
                assert_eq!(side[0]["width"], Value::from(last));
                assert_eq!(side[1]["context"]["composer"]["chats"][0]["width"], Value::from(last));
                assert_eq!(s.workspace_revision, revision + 1, "the panel's width kept once");
                // And nothing more, frame after frame.
                frame(s, 1300. - last, last);
                assert!(layouts(&messages(&mut wire), COMPOSER).is_empty());
            })).expect("the test window");
        }

        /// A second drag pressed before the page reported for the layout the first one ended
        /// on: that report is taken when it comes, a late report for the layout before it is
        /// refused, and a line typed meanwhile (the footer's own height) is taken.
        #[test]
        fn a_second_drag_before_the_first_ones_report_refuses_the_late_one() {
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (helper, mut wire) = Helper::piped();
            let shell = cx.new(|cx| Shell::new(helper, cx));
            window.update(&mut cx, |_, _, cx| shell.update(cx, |s, cx| {
                s.column.on = true;
                s.current = Front::here("a").unwrap();
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.surfaces.test_open(&s.helper, SIDE_COMPOSER, SurfaceQuery::Composer);
                frame(s, 800., 500.);
                let first = s.column.here.generation;
                s.column_footer(COMPOSER, first, vec![band(800., 120.)], cx);
                // The first drag, let go at 700.
                s.resizing = Some(Resize::Panel { x0: 900., w0: 500., swapped: false });
                frame(s, 800., 500.);
                frame(s, 700., 600.);
                s.resizing = None;
                frame(s, 700., 600.);
                let second = s.column.here.generation;
                assert_eq!(second, first + 1);
                // The second drag, pressed before the page said anything for 700.
                s.resizing = Some(Resize::Panel { x0: 800., w0: 600., swapped: false });
                frame(s, 700., 600.);
                messages(&mut wire);
                frame(s, 650., 650.);
                // A line typed on the page still at 800: its footer grows, for the first layout.
                s.column_footer(COMPOSER, first, vec![band(800., 140.)], cx);
                assert_eq!(s.column.here.bands["a"].1.footer, 140.);
                // Its report for 700 comes during the drag: taken.
                s.column_footer(COMPOSER, second, vec![band(700., 140.)], cx);
                assert_eq!(s.column.here.bands["a"].0, second);
                // A late one for 800: refused, the layout since kept.
                s.column_footer(COMPOSER, first, vec![band(800., 120.)], cx);
                assert_eq!((s.column.here.bands["a"].0, s.column.here.bands["a"].1.area[2]), (second, 700.));
                frame(s, 600., 700.);
                assert!(layouts(&messages(&mut wire), COMPOSER).is_empty(), "nothing told during the second drag");
                s.resizing = None;
                frame(s, 600., 700.);
                let after = messages(&mut wire);
                assert_eq!(layouts(&after, COMPOSER).len(), 1);
                assert_eq!(s.column.here.generation, second + 1);
            })).expect("the test window");
        }

        /// The chat in front changing under a held divider: its new layout is told at once, and
        /// held again from there.
        #[test]
        fn another_chat_under_a_held_divider_is_told_at_once_then_held() {
            if crate::composer::host::ran_with_web_composer() { return; }
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (helper, mut wire) = Helper::piped();
            let shell = cx.new(|cx| Shell::new(helper, cx));
            window.update(&mut cx, |_, _, cx| shell.update(cx, |s, _| {
                s.column.on = true;
                s.current = Front::here("a").unwrap();
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.tell_composer(told(800.));
                s.resizing = Some(Resize::Panel { x0: 900., w0: 500., swapped: false });
                s.freeze_frame();
                messages(&mut wire);
                s.current = Front::here("b").unwrap();
                s.freeze_frame();
                let b = |w: f32| Told { front: "b".into(), chats: vec![("b".into(), w, 900., false, false)], ..told(w) };
                s.tell_composer(b(760.));
                assert_eq!(layouts(&messages(&mut wire), COMPOSER).len(), 1, "another chat: told at once");
                for w in [740., 720., 700.] {
                    s.freeze_frame();
                    s.tell_composer(b(w));
                }
                assert!(layouts(&messages(&mut wire), COMPOSER).is_empty(), "then held again");
                // The page opened again under the hold: told at once.
                s.surfaces.close(&s.helper, COMPOSER);
                s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                s.column.here.forget_told();
                s.freeze_frame();
                s.tell_composer(b(690.));
                assert_eq!(layouts(&messages(&mut wire), COMPOSER).len(), 1);
            })).expect("the test window");
        }
    }
}
