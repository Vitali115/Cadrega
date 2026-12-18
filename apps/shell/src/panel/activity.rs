//! Our Riepilogo in every pose (poses.rs): the renderer's ActivityCard, never inside the
//! composer's page. A chat of this Mac's is drawn here, natively (`card.rs`, from `data.rs`), in a
//! window of its own over the shell's (popover.rs: the panel's pages are layers over everything
//! GPUI draws in the window); no page of this Mac's helper draws it. Another Computer's chat is
//! still drawn by that Computer's page (`activity@<pin>/<owner>` on its helper, remote_tab),
//! whose data are that Computer's. The shell owns everything about where and when: its place for
//! the pose, its clip, its coming and going (a drawer of the right edge, or growing from its
//! button in the split), what takes the pointer, Escape and a press beside it. The card says its
//! height for the opening it is drawn for, here as there.
//!
//! - **The pin** (the header's switch, the strip's at full view with the chat in front) is the
//!   person's preference, kept independently per chat (`activity` in this Mac's workspace,
//!   `summary_pinned` in this window's record of a paired chat): pinned, the Riepilogo shows in
//!   Normal-Full, Split and the full view with the chat in front. In Panoramica its picture
//!   rides with the chat (pictures.rs). The live window is parked without polling or taking
//!   input. A switch moves and fades both owners' cards with their respective timelines.
//! - **The full view with another tab in front**: the strip's switch opens it for that chat
//!   until that chat or that pose is left, a press beside it or Escape (not a pin).
//! - **Every new owner or pose is a new opening** (`opened`): the card is told it, its height
//!   is taken only for it, and nothing shows until it has said one: never a card of the chat
//!   before.
//! - **The native card's motion**: its window stands where the card rests and the card moves
//!   inside it, so a drawer comes in from the card's own right edge (the page came from the
//!   window's, 10 further), and the split's card fades in from 4 % to the right of its place
//!   where the page grew from 96 %. Its shadow is its window's.
pub mod branch_menu;
pub mod card;
pub mod data;
pub mod prefs;
mod pictures;

use crate::front::Front;
use crate::motion::Rect;
use crate::popover::{self, Place as PopoverPlace};
use crate::poses::{Entrance, Pose, SUMMARY_GAP, SUMMARY_RIGHT, SummaryPlace, summary_fits_beside, summary_motion, summary_place};
use crate::shell::Shell;
use card::{Act, CardView};
use cocoa::base::id;
use gpui::{AnyWindowHandle, AppContext as _, Context, Entity, RenderImage, Task, Window};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const ACTIVITY: &str = "activity";
/// The room round the card in its page, for its shadow (0 10 28).
const MARGIN: f32 = 40.;
/// Over the panel's pages, as the preview.
const Z: f32 = 40.;

/// Who the Riepilogo is for and in which pose.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub front: Front,
    pub pose: Pose,
}

#[derive(Default)]
pub struct Summary {
    /// The strip's switch with a tab in front of the full view: the chat it opened it for.
    transient: Option<Front>,
    /// What shows, as reconciled for this frame (`Shell::summary_reconcile`).
    target: Option<Target>,
    /// Held out of sight (the Panoramica, a layer, a switch): what would show, kept.
    held: Option<Target>,
    /// Going: what it was, until its exit ends.
    leaving: Option<(Target, Instant)>,
    /// This exit belongs to a chat switch, rather than a press on the drawer.
    leaving_for_switch: bool,
    /// Reversals start at the last frame actually shown, even if a click arrived mid-flight.
    last: Option<Reveal>,
    from: Option<Reveal>,
    /// Coming: since when (none, it lands at rest).
    coming: Option<Instant>,
    /// Where the chat beside it stood when its coming or going began (poses.rs
    /// `summary_dock_progress`): a click reversing it mid-way goes on from there.
    dock_from: f32,
    /// Openings so far: each new owner or pose is one, and the page names it back; and what the
    /// last one is of (a crossing that held one chat's and lands on another's is a new one).
    opened: u64,
    opened_for: Option<Target>,
    /// The card's height, as its page laid it out for `opened`.
    height: f32,
    /// Where it showed last frame, in the window, while it takes the pointer.
    shown: Option<Rect>,
    /// The Riepilogo this frame is of a chat of this Mac's: drawn here, by no page.
    local: bool,
    /// Its card's window while it shows (card.rs), and what the frame last decided of it
    /// (`place_summary_native`): the window is made, moved and closed once that frame is over
    /// (`summary_card_sync`).
    native: Option<Native>,
    want: Option<Want>,
    syncing: bool,
    pictures: pictures::Pictures,
    /// The remote page can be placed directly in its tile without a second renderer.
    grid: Option<pictures::Tile>,
    /// What the core said for the chat the native card is for (data.rs), kept while it shows
    /// or is held out of sight, and the reads that keep it.
    pub(crate) facts: data::Facts,
    reading: Option<(String, Task<()>)>,
    /// The folder's branch is to be read again at the next round: its chat's run changed state.
    git_due: bool,
    state_seen: Option<cadrega_core_client::RunState>,
    /// The chat's pictures in the card's strip, by attachment, and those asked of the core.
    tiles: HashMap<String, Arc<RenderImage>>,
    tiles_asked: HashSet<String>,
    /// The native card was pressed last: Escape is its, until a press elsewhere.
    engaged: bool,
    /// What the eye chose in each chat's card (its sections folded, every process shown): kept
    /// while its window comes and goes (a layer over it, another chat in front and back).
    views: HashMap<String, View>,
    /// The menu the card opened, by its button («project», «pr:<url>»), while it is open; and
    /// the one the press under way closed, so that its button's click does not open it again.
    menu: Option<(String, AnyWindowHandle)>,
    menu_closed: Option<String>,
    /// The terminal the card asked to see in each chat's Terminale tab (its process's row,
    /// «Nuovo terminale»), told to that chat's Terminale pages as `terminalSelection`.
    terminals: HashMap<String, String>,
    /// What the core said for the chats whose card showed lately (the one in front's is
    /// `facts`), and the card's height at each width it was laid out at: a chat seen again
    /// shows at once, at its height, while its first round reads it again. The least recently
    /// seen go first, past `KEPT`.
    kept: Vec<data::Facts>,
    heights: Vec<(String, i32, f32)>,
    /// Bounds the initial wait for the environment and branch of this owner.
    read_began: Option<Instant>,
    /// The chat in front and its pose as the last frame had them: a card that shows because
    /// another chat or pose came in front lands, it does not come in (`summary_reconcile`).
    front_seen: Option<(Front, Pose, bool)>,
    /// While the switch's card floats: Escape is its, ahead of the focused timeline or composer
    /// (which take Escape for themselves), read before any binding (`summary_escape_watch`).
    escape_keys: Option<gpui::Subscription>,
    /// The shell's own window, as the last frame placed the card in it: the only one whose
    /// Escape closes it.
    main: Option<AnyWindowHandle>,
}

/// What the eye chose in a chat's card: the sections folded, and whether every process shows.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub folded: HashSet<data::Section>,
    pub all_processes: bool,
}

impl Default for View {
    /// Every section open: Orchestra is a section of its own now, its chats its rows (the review
    /// of 8 December), no longer one line of counts to open.
    fn default() -> Self {
        Self { folded: HashSet::new(), all_processes: false }
    }
}

    /// The native card's window: where it stands over the shell's, how much of it shows, and the
    /// opening it draws.
    struct Native {
        handle: AnyWindowHandle,
        view: Entity<CardView>,
        rect: [f32; 4],
        alpha: f32,
        interactive: bool,
        opened: u64,
        /// Its corners as its window was shaped (radius, squircle): reused across chat switches
        /// whenever the shape matches, avoiding NSWindow teardown/creation flicker.
        shape: (f32, bool),
    }

/// The native card as a frame decided it: its window's box over the shell's, how much of it
/// shows, the card and where it stands inside its window.
#[derive(Clone, PartialEq)]
struct Want {
    card: data::Card,
    opened: u64,
    rect: [f32; 4],
    alpha: f32,
    dx: f32,
}

/// Normalised displacement, scale and opacity, independent of chat travel.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Reveal {
    offset: f32,
    scale: f32,
    alpha: f32,
}

impl Reveal {
    const OPEN: Self = Self { offset: 0., scale: 1., alpha: 1. };

    fn at(entrance: Entrance, opening: bool, ms: f32, from: Option<Self>) -> (Self, bool) {
        let (offset, scale, alpha, done) = summary_motion(entrance, opening, ms, 1.);
        if done && opening { return (Self::OPEN, true); }
        let Some(start) = from else { return (Self { offset, scale, alpha }, done) };
        let blend = |p: f32, a: f32, b: f32| a + (b - a) * p.clamp(0., 1.);
        let offset = if opening { start.offset * offset } else { blend(offset, start.offset, 1.) };
        let scale = if entrance == Entrance::Grow {
            let small = (1. - scale) / 0.04;
            if opening { blend(small, 1., start.scale) } else { blend(small, start.scale, 0.96) }
        } else { 1. };
        let alpha = if opening { blend(alpha, start.alpha, 1.) } else { start.alpha * alpha };
        (Self { offset, scale, alpha }, done)
    }
}

const SUMMARY_TOP: f32 = crate::poses::SUMMARY_UNDER_HEADER + SUMMARY_GAP;

/// The regular wide dock moves the composer and rows together. Elsewhere only
/// the reader makes room for the card, keeping the composer at its own width.
/// The card only ever stands beside the messages: never above them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct SummarySpace {
    pub right: f32,
}

/// Whether the Riepilogo floats in `pose` for a column `width` wide: over a tab at full view,
/// or in a column too narrow to keep the messages beside it. It then tucks away, opens only on
/// demand (the switch, `transient`) over the messages, and takes no room from them.
pub(crate) fn summary_floats_in(pose: Pose, width: f32) -> bool {
    pose == Pose::FullTab || !summary_fits_beside(width)
}

/// `docks`: the chat's rows and composer move aside together in a wide Normal-Full column
/// (`summary_dock_of`, this Mac's chats only). A chat that never docks (a paired Computer's)
/// keeps its reader clear of the card there too.
fn reserves_space(pose: Pose, width: f32, docks: bool) -> bool {
    if summary_floats_in(pose, width) {
        return false;
    }
    match pose {
        Pose::FullTab => false,
        Pose::NormalFull => !docks || width < crate::poses::SUMMARY_DOCK_MIN_COLUMN,
        Pose::Split | Pose::FullChat => true,
    }
}

/// Beside the messages the card may take the whole height above the composer.
fn summary_limit(room: f32) -> f32 {
    (room - SUMMARY_TOP).floor().max(0.)
}

/// The card's height before it has laid itself out: its window opens this tall, unseen.
const UNMEASURED: f32 = 200.;
/// How often the chat's terminals and agents are read while its card shows (environment.ts).
const ROUND: Duration = Duration::from_millis(2500);
/// A picture of the strip is read up to this many bytes.
const TILE_BYTES: u64 = 24 * 1024 * 1024;
/// How many chats' facts and heights are kept (`Summary::kept`).
const KEPT: usize = 32;
/// Pictures of the strip kept from chat to chat; past this many, those the chat in front does
/// not show are let go as another chat comes.
const TILES_KEPT: usize = 48;
/// Maximum delay to open at the measured height with both initial replies.
const GIT_GRACE: Duration = Duration::from_millis(250);

impl Summary {
    /// Data and measurements wake the window themselves. Only a visible
    /// transition needs a continuous stream of frames.
    pub(crate) fn animating(&self) -> bool {
        self.leaving.is_some() || (self.coming.is_some() && self.height > 0. && (!self.local || self.want.is_some()))
    }

    /// Shown, or on its way in.
    pub fn is_open(&self) -> bool {
        self.target.is_some()
    }
    /// The card, as last shown, while it shows.
    pub fn shown_rect(&self) -> Option<Rect> {
        self.shown.filter(|_| self.target.is_some())
    }
    /// Over the card, as last shown.
    pub fn contains(&self, x: f32, y: f32) -> bool {
        self.shown_rect().is_some_and(|r| x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h)
    }
    /// The card as a page draws it (another Computer's chat), as last shown: where the window
    /// hands the pointer to that page. A native card is its own window's.
    pub fn page_rect(&self) -> Option<Rect> {
        self.shown_rect().filter(|_| !self.local)
    }
    pub fn page_contains(&self, x: f32, y: f32) -> bool {
        self.page_rect().is_some_and(|r| x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h)
    }
    /// The native card was pressed last: Escape closes it.
    pub fn engaged(&self) -> bool {
        self.engaged && self.target.is_some() && self.local
    }
    /// A press elsewhere in the window: Escape is no longer the card's.
    pub fn disengage(&mut self) {
        self.engaged = false;
    }
    /// Stops the Riepilogo's background polling task without discarding what was already read.
    pub(crate) fn stop_reading(&mut self) {
        self.reading = None;
    }
    /// What the eye chose in `chat`'s card, or what a card starts with.
    pub fn view_of(&self, chat: &str) -> View {
        self.views.get(chat).cloned().unwrap_or_default()
    }
    /// The card of `chat` folded or unfolded a section, or showed every process.
    pub fn remember_view(&mut self, chat: &str, view: View) {
        self.views.insert(chat.to_string(), view);
        self.pictures.invalidate(chat);
    }
    /// The facts of `chat` in front of the card: what was kept of it (an empty record if
    /// nothing), the chat's before put aside with the others. True when the chat changed.
    pub(crate) fn facts_for(&mut self, chat: &str) -> bool {
        if self.facts.chat == chat {
            return false;
        }
        let before = std::mem::take(&mut self.facts);
        if !before.chat.is_empty() {
            self.kept.retain(|f| f.chat != before.chat);
            self.kept.push(before);
            if self.kept.len() > KEPT {
                self.kept.remove(0);
            }
        }
        self.facts = match self.kept.iter().position(|f| f.chat == chat) {
            Some(at) => self.kept.remove(at),
            None => data::Facts { chat: chat.to_string(), ..data::Facts::default() },
        };
        true
    }
    /// The card's height for `chat` as it was last laid out `width` wide.
    pub(crate) fn kept_height(&self, chat: &str, width: f32) -> Option<f32> {
        let w = (width * 2.).round() as i32;
        self.heights.iter().rev().find(|(c, at, _)| c == chat && *at == w).map(|(.., h)| *h)
    }
    fn keep_height(&mut self, chat: &str, width: f32, height: f32) {
        let w = (width * 2.).round() as i32;
        self.heights.retain(|(c, at, _)| !(c == chat && *at == w));
        self.heights.push((chat.to_string(), w, height));
        if self.heights.len() > 2 * KEPT {
            self.heights.remove(0);
        }
    }
    /// Whether the window's Escape is held for the floating card (for the checks).
    #[cfg(test)]
    pub(crate) fn escape_held(&self) -> bool {
        self.escape_keys.is_some()
    }
    /// Whether its loop of reads runs now (for the checks).
    #[cfg(test)]
    pub(crate) fn reading(&self) -> bool {
        self.reading.is_some()
    }
    /// The terminal the card asked to see in `chat` (for the checks).
    #[cfg(test)]
    pub(crate) fn terminal_chosen(&self, chat: &str) -> Option<&str> {
        self.terminals.get(chat).map(String::as_str)
    }
    /// The native card's window, for the checks.
    #[cfg(test)]
    pub(crate) fn card_window(&self) -> Option<(AnyWindowHandle, Entity<CardView>, [f32; 4], f32)> {
        self.native.as_ref().map(|n| (n.handle, n.view.clone(), n.rect, n.alpha))
    }
    /// Its page is still wanted: shown, going, or held out of sight to come back.
    pub fn keeps_page(&self) -> bool {
        self.target.is_some() || self.leaving.is_some() || self.held.is_some()
    }
    /// Opened by the strip's switch (a press beside it closes it), not pinned.
    pub fn transient(&self) -> bool {
        self.transient.is_some()
    }
    /// The opening the page draws.
    #[cfg(test)]
    pub fn opened(&self) -> u64 {
        self.opened
    }
    #[cfg(test)]
    pub fn target(&self) -> Option<&Target> {
        self.target.as_ref()
    }
    /// The page it is drawn by while held (for the checks): the held chat's.
    #[cfg(test)]
    pub fn summary_page_name_for_check(&self) -> String {
        self.held.as_ref().map_or_else(|| ACTIVITY.to_string(), |t| Shell::summary_page_of(&t.front))
    }
}

/// What the Riepilogo should show this frame: `pose` of the chat in front, whether it floats
/// there (`summary_floats_in`), its pin, the strip's switch, and whether anything holds it out
/// of sight. A floating card is the switch's alone: a pin waits, untouched, for a column wide
/// enough again (or for the full view's tab to go). Pure, for the checks.
pub fn wanted(front: &Front, pose: Pose, floats: bool, pinned: bool, transient: Option<&Front>, summary: bool) -> Option<Target> {
    if !summary {
        return None;
    }
    let on = if floats || pose == Pose::FullTab { transient == Some(front) } else { pinned };
    on.then(|| Target { front: front.clone(), pose })
}

/// How a change of what shows is drawn: a new owner or pose lands at once (a new opening, no
/// entrance: a pinned card stays put through a swipe or a change of view); the same one coming
/// or going moves (the switch pressed). Coming back from being held lands at once, for the chat
/// it was held for or for the next one a switch brought in front while it was held (a card open
/// from chat to chat never comes in again).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Same,
    Opens,
    Closes,
    Lands,
}

pub fn change(was: Option<&Target>, now: Option<&Target>, held: Option<&Target>) -> Change {
    match (was, now) {
        (None, None) => Change::Same,
        (Some(a), Some(b)) if a == b => Change::Same,
        (Some(_), Some(_)) => Change::Lands,
        (None, Some(_)) if held.is_some() => Change::Lands,
        (None, Some(_)) => Change::Opens,
        (Some(_), None) => Change::Closes,
    }
}

impl Shell {
    /// The pose of the chat in front, as its panel stands.
    pub(crate) fn front_pose(&self) -> Pose {
        Pose::of(&self.panel_of(&self.current))
    }

    /// Whether the chat in front has a Riepilogo: not a Bot's, not a new chat's page.
    fn has_summary(&self, front: &Front) -> bool {
        front.chat().is_some() && !self.is_bot(front) && !front.is_draft()
    }

    /// In the grid the chat's own picture carries its card. The live window
    /// stays out of the way, and a paired page is placed in its own tile.
    fn summary_held(&self) -> bool {
        self.modal() || (self.pano_drawn().is_some_and(|p| p > 0.) && self.panel.summary.grid.is_none())
    }

    /// The card's height for `target` as it was last laid out at the width its pose gives it:
    /// a chat of this Mac's seen again shows at once at its height, measured again as it draws.
    fn summary_kept_height(&self, target: &Target) -> Option<f32> {
        let chat = target.front.local()?;
        if target.front.paired().is_some() || self.remote_owner(&target.front).is_some() {
            return None;
        }
        self.panel.summary.kept_height(chat, self.summary_place_for(target).w)
    }

    /// Neither a slow branch nor a missing environment can block the card indefinitely.
    fn summary_facts_ready(&self, chat: &str) -> bool {
        let s = &self.panel.summary;
        s.facts.chat == chat && (s.facts.ready() || s.read_began.is_none_or(|t| t.elapsed() >= GIT_GRACE))
    }

    /// The frame's state, before anything is placed: the strip's switch let go once its chat or
    /// pose is left, what shows now, and how it changes. Placing (`place_summary`) only reads it.
    pub(crate) fn summary_reconcile(&mut self, cx: &mut Context<Self>) {
        let front = self.current.clone();
        let pose = self.front_pose();
        let floats = self.summary_floats(&front);
        // The switch's card belongs to the chat and the floating layout it was opened in.
        if self.panel.summary.transient.as_ref().is_some_and(|t| *t != front || !floats) {
            self.panel.summary.transient = None;
        }
        let would = if self.pano_showing() && self.panel.summary.grid.is_some() {
            // A paired owner's pinned summary rides in its chat tile even
            // when another full tab was covering that chat at home.
            Some(Target { front: front.clone(), pose })
        } else {
            wanted(&front, pose, floats, self.activity_open(&front), self.panel.summary.transient.as_ref(), self.has_summary(&front))
        };
        let held = self.summary_held();
        let now = if held { None } else { would.clone() };
        let was = self.panel.summary.target.clone();
        let held_before = self.panel.summary.held.clone();
        let mut how = change(was.as_ref(), now.as_ref(), held_before.as_ref());
        // Shown because another chat or pose came in front (or while a chat switch is active):
        // it lands directly, never re-triggering the drawer/grow entrance animation. Only toggling
        // the switch on the same settled chat plays the entrance animation.
        // Crossing the breakpoint (a divider dragged, the window resized) is such a change too: a
        // pinned card lands beside the messages or tucks away at once, never sliding over them.
        let came = self.panel.summary.front_seen.as_ref().is_some_and(|seen| *seen != (front.clone(), pose, floats));
        if how == Change::Opens && (came || self.switch.is_some() || self.resizing.is_some()) {
            how = Change::Lands;
        }
        self.panel.summary.front_seen = Some((front.clone(), pose, floats));
        self.panel.summary.held = if held { would.clone() } else { None };
        if how == Change::Same {
            if held {
                self.panel.summary.leaving = None;
                self.panel.summary.leaving_for_switch = false;
            }
            return;
        }
        let t = Instant::now();
        // Where the chat beside it stands as this change begins (the motion under way, if any).
        let before = self.summary_dock_motion();
        let reversing = match how {
            Change::Opens => self.panel.summary.leaving.as_ref().is_some_and(|(w, _)| now.as_ref() == Some(w)),
            Change::Closes => self.panel.summary.coming.is_some() && !came && !held,
            _ => false,
        };
        let start = self.panel.summary.last.take().filter(|_| reversing);
        self.panel.summary.from = start;
        match how {
            Change::Opens => {
                // Coming back over its own going: the chat goes on from where it is.
                self.panel.summary.dock_from = if reversing { before } else { 0. };
                self.panel.summary.leaving = None;
                self.panel.summary.leaving_for_switch = false;
                self.panel.summary.coming = (!crate::motion::reduced_cached()).then_some(t);
            }
            Change::Closes => {
                self.panel.summary.dock_from = before;
                // Closed, not held: opened again it is a new opening.
                if !held {
                    self.panel.summary.opened_for = None;
                }
                let for_switch = came || self.switch.is_some() || self.resizing.is_some();
                self.panel.summary.leaving_for_switch = for_switch && !held;
                // Cancelling a cold opening must not first show a full card just to close it.
                let visible = !reversing || start.is_some_and(|s| s.alpha > 0.);
                self.panel.summary.leaving = was.clone().filter(|_| visible && !held && !crate::motion::reduced_cached()).map(|w| (w, t));
                self.panel.summary.coming = None;
            }
            Change::Lands => {
                self.panel.summary.leaving = None;
                self.panel.summary.leaving_for_switch = false;
                self.panel.summary.coming = None;
            }
            Change::Same => {}
        }
        // Never borrow a previous owner's height. Measure a cold card before exposing it.
        if now.is_some() && self.panel.summary.opened_for != now {
            self.panel.summary.opened += 1;
            self.panel.summary.height = now
                .as_ref()
                .and_then(|t| self.summary_kept_height(t))
                .unwrap_or(0.);
            self.panel.summary.opened_for = now.clone();
        }
        if now.is_none() {
            self.panel.summary.shown = None;
        }
        // A pin taken off while held: nothing to come back to.
        if held && self.panel.summary.held.is_none() {
            self.panel.summary.height = 0.;
            self.panel.summary.opened_for = None;
        }
        self.panel.summary.target = now;
        self.summary_exposure_changed();
        self.summary_escape_watch(cx);
        cx.notify();
    }

    /// Holds the window's Escape while the switch's card floats, and lets it go with the card.
    /// A focused native timeline clears its selection on Escape and a focused composer binds it
    /// (`KeyCancel`): both take it before the window's own key handler, so the card is closed
    /// from GPUI's keystroke interceptors, which run before any binding or listener.
    fn summary_escape_watch(&mut self, cx: &mut Context<Self>) {
        let want = self.panel.summary.transient.is_some();
        if want == self.panel.summary.escape_keys.is_some() {
            return;
        }
        if !want {
            // Never dropped from inside its own callback.
            let keys = self.panel.summary.escape_keys.take();
            cx.defer(move |_| drop(keys));
            return;
        }
        let shell = cx.entity().downgrade();
        self.panel.summary.escape_keys = Some(cx.intercept_keystrokes(move |event, window, cx| {
            let k = &event.keystroke;
            if k.key != "escape" || k.modifiers.modified() {
                return;
            }
            let Some(shell) = shell.upgrade() else { return };
            let main = window.window_handle();
            if shell.update(cx, |s, cx| s.summary_escape(main, cx)) {
                cx.stop_propagation();
            }
        }));
    }

    /// Escape in `window` with the switch's card floating: closed (its pin untouched), unless
    /// something over it takes Escape first (a layer, a menu, the card's branch menu).
    pub(crate) fn summary_escape(&mut self, window: AnyWindowHandle, cx: &mut Context<Self>) -> bool {
        let s = &self.panel.summary;
        if s.transient.is_none() || s.main.is_some_and(|main| main != window) || self.modal() {
            return false;
        }
        let branch_menu = s.native.as_ref().is_some_and(|n| n.view.read(cx).branch_menu_open());
        if branch_menu || self.panel.menu.is_some() || self.panel.tabs_menu.is_open() || self.sidebar.menu.open_key().is_some() {
            return false;
        }
        self.close_summary(cx);
        true
    }

    /// How far the chat beside the Riepilogo has gone, as its motion stands: 1 open at rest,
    /// on the card's curve while it comes or goes, 0 once gone.
    fn summary_dock_motion(&self) -> f32 {
        let s = &self.panel.summary;
        let ms = |since: &Instant| since.elapsed().as_secs_f32() * 1000.;
        if s.target.is_some() {
            if s.local && s.coming.is_some() && (s.height <= 0. || s.want.is_none()) {
                return s.dock_from;
            }
            s.coming.as_ref().map_or(1., |since| crate::poses::summary_dock_progress(true, ms(since), s.dock_from))
        } else if let Some((_, since)) = &s.leaving {
            crate::poses::summary_dock_progress(false, ms(since), s.dock_from)
        } else {
            0.
        }
    }

    /// How a chat's column, `column_w` wide at home, stands beside its Riepilogo this frame
    /// (poses.rs `summary_dock`): only this Mac's chat, alone in the workspace (Normal-Full: no
    /// panel, no tab in front, not the floating card), in a column wide enough; the chat in front
    /// on its card's curve, held out of sight (a layer, the Panoramica, a switch) where it was;
    /// another chat on screen (a switch crossing) beside its card if it has it pinned, as its card
    /// lands there at once. Other columns make room separately (`summary_space`).
    pub(crate) fn summary_dock_of(&self, conversation: &Front, column_w: f32) -> crate::poses::Dock {
        let none = crate::poses::Dock::default();
        if !self.summary_docks(conversation) || !self.has_summary(conversation) {
            return none;
        }
        if Pose::of(&self.panel_of(conversation)) != Pose::NormalFull {
            return none;
        }
        let s = &self.panel.summary;
        let mine = |t: &Target| t.front == *conversation && t.pose == Pose::NormalFull;
        // An outgoing chat during a swipe keeps its own dock at rest (1 if its Riepilogo was open,
        // 0 if closed) so its timeline never shifts sideways while fading out.
        let p = if *conversation != self.current {
            if self.activity_open(conversation) { 1. } else { 0. }
        } else if s.target.as_ref().is_some_and(mine) || (s.target.is_none() && s.leaving.as_ref().is_some_and(|(t, _)| mine(t))) {
            self.summary_dock_motion()
        } else if s.held.as_ref().is_some_and(mine) {
            1.
        } else {
            0.
        };
        crate::poses::moving_dock(&self.frame, column_w, p)
    }

    /// The Riepilogo's switch as the person presses it (the chat's header, the strip, the
    /// command bar, a shortcut): the pin where the card fits beside the messages, the floating
    /// card's own switch where it does not (a narrow column, a tab at full view).
    pub(crate) fn press_summary(&mut self, cx: &mut Context<Self>) {
        if self.summary_floats(&self.current) {
            self.toggle_summary(cx);
        } else {
            self.toggle_activity(cx);
        }
    }

    /// What a press of a pin (`Change::PinSummary`) does to `front` now: a floating card's pin is
    /// its switch (`Change::Summary`), so the pin set for wider columns is left as it was.
    pub(crate) fn summary_change(&self, front: &Front, change: crate::remote_tab::Change) -> crate::remote_tab::Change {
        match change {
            crate::remote_tab::Change::PinSummary if self.summary_floats(front) => crate::remote_tab::Change::Summary,
            other => other,
        }
    }

    /// A pin among `front`'s panel controls as it reads and acts now: where the card floats (a
    /// narrow column) it is the card's switch, named so («Attiva/disattiva il riepilogo»), as
    /// over a tab at full view. The header's and the strip's alike.
    pub(crate) fn summary_control(&self, front: &Front, mut control: crate::panel::controls::Control) -> crate::panel::controls::Control {
        if self.summary_change(front, control.change.clone()) != control.change {
            control.change = crate::remote_tab::Change::Summary;
            control.label = crate::panel::controls::summary_tab_label();
        }
        control
    }

    /// Whether the Riepilogo switch of `front` shows lit: its pin where the card stands beside
    /// the messages, the floating card where it floats (not lit while tucked away).
    pub(crate) fn summary_switch_on(&self, front: &Front) -> bool {
        if self.summary_floats(front) {
            self.panel.summary.transient.as_ref() == Some(front)
        } else {
            self.activity_open(front)
        }
    }

    /// Whether `front`'s chat moves its rows and composer beside its card in a wide Normal-Full
    /// column (`summary_dock_of`): this Mac's own chats; a paired Computer's chat reserves room.
    fn summary_docks(&self, front: &Front) -> bool {
        front.local().is_some() && front.paired().is_none() && self.remote_owner(front).is_none()
    }

    /// Whether `front`'s Riepilogo floats now (`summary_floats_in`), in its pose and column.
    pub(crate) fn summary_floats(&self, front: &Front) -> bool {
        let pose = Pose::of(&self.panel_of(front));
        pose == Pose::FullTab || summary_floats_in(pose, self.summary_bare_place(front, pose).within.w)
    }

    /// Whether `front`'s card shows on its own: pinned where it fits, or opened by its switch.
    pub(crate) fn summary_shows(&self, front: &Front) -> bool {
        self.has_summary(front) && self.summary_switch_on(front)
    }

    /// The strip's switch, with a tab other than the chat in front of the full view.
    pub(crate) fn toggle_summary(&mut self, cx: &mut Context<Self>) {
        if self.panel.summary.transient.take().is_none() {
            self.panel.summary.transient = Some(self.current.clone());
        }
        self.summary_reconcile(cx);
    }

    /// The strip's switch let go: something else opened from it, a press beside it. A pinned
    /// Riepilogo is the person's to unpin.
    pub(crate) fn close_summary(&mut self, cx: &mut Context<Self>) {
        if self.panel.summary.transient.take().is_some() {
            self.summary_reconcile(cx);
        }
    }

    /// Escape on it, or its page asking it closed: the switch's goes; a pinned one is unpinned
    /// (the same as its switch), and the keyboard goes back to the window.
    pub(crate) fn dismiss_summary(&mut self, cx: &mut Context<Self>) {
        let Some(target) = self.panel.summary.target.clone() else { return };
        if self.panel.summary.transient.take().is_none() && target.front == self.current && self.activity_open(&target.front) {
            self.apply_panel_op(&target.front, crate::remote_tab::Change::PinSummary, cx);
        }
        // The keyboard back to the window: the page told it lost it (its composition finished).
        if self.surfaces.focused.as_deref() == Some(self.summary_page().as_str()) {
            self.surfaces.focus(&self.helper, None);
        }
        self.summary_reconcile(cx);
    }

    pub(crate) fn activity_contact(&self, page: &str, x: f32, y: f32) -> bool {
        self.panel.summary.is_open() && self.panel.summary.contains(x, y) && page == self.summary_page() && self.surfaces.is_ready(page)
    }

    /// The page drawing the Riepilogo of `front`: this Mac's one, or a paired chat's own.
    pub(crate) fn summary_page_of(front: &Front) -> String {
        front.chat().and_then(crate::remote_tab::activity_name).unwrap_or_else(|| ACTIVITY.into())
    }

    pub(crate) fn summary_page(&self) -> String {
        let shown = self.panel.summary.target.as_ref().or(self.panel.summary.leaving.as_ref().map(|(t, _)| t)).or(self.panel.summary.held.as_ref());
        Self::summary_page_of(shown.map_or(&self.current, |t| &t.front))
    }

    /// The page's word: its height for the opening it names, or none to close it. A word of an
    /// earlier opening (another chat's, another pose's) does nothing.
    pub(crate) fn summary_request(&mut self, from: &str, opened: Option<u64>, height: Option<f32>, cx: &mut Context<Self>) {
        if from != self.summary_page() || !self.panel.summary.is_open() || opened != Some(self.panel.summary.opened) {
            return;
        }
        match height {
            Some(h) if h.is_finite() && h >= 0. => {
                let s = &mut self.panel.summary;
                if h > 0. && s.height <= 0. && s.coming.is_some() { s.coming = Some(Instant::now()); }
                s.height = h;
            }
            None => {
                self.dismiss_summary(cx);
                return;
            }
            _ => return,
        }
        cx.notify();
    }

    /// The same space for the live reader, its hit area and its picture. A card
    /// beside the reader can grow without moving any row or changing its scroll.
    /// The card floats (a narrow column, a tab at full view): the messages keep the whole column.
    pub(crate) fn summary_space(&self, conversation: &Front, width: f32, room: f32) -> SummarySpace {
        if !self.activity_open(conversation) || !self.has_summary(conversation) {
            return SummarySpace::default();
        }
        let pose = Pose::of(&self.panel_of(conversation));
        if !reserves_space(pose, width, self.summary_docks(conversation)) || summary_limit(room) <= 0. {
            return SummarySpace::default();
        }
        SummarySpace { right: SUMMARY_RIGHT }
    }

    /// Where the pose puts `front`'s Riepilogo, before any limit of the messages beside it.
    fn summary_bare_place(&self, front: &Front, pose: Pose) -> SummaryPlace {
        let (frame, _) = self.frame_for(front);
        let regions = frame.regions();
        let column = regions.chat.unwrap_or(regions.workspace);
        summary_place(pose, column, regions.workspace, regions.strip, self.frame.height)
    }

    /// Where the Riepilogo of `target` stands now, in the window. Floating, it reaches down to
    /// the window's bottom margin as over a tab at full view; beside the messages, it stays
    /// above the composer.
    fn summary_place_for(&self, target: &Target) -> SummaryPlace {
        let mut place = self.summary_bare_place(&target.front, target.pose);
        if reserves_space(target.pose, place.within.w, self.summary_docks(&target.front)) {
            let (footer, top) = self.column_bands(&target.front, place.within.w, place.within.h);
            place.max_h = place.max_h.min(summary_limit(place.within.h - footer - top));
        }
        place
    }

    fn summary_reveal(&mut self, p: SummaryPlace, opening: bool, since: Option<Instant>, now: Instant) -> Reveal {
        let s = &mut self.panel.summary;
        let (reveal, done) = match since {
            Some(at) if !s.leaving_for_switch => Reveal::at(p.entrance, opening, now.saturating_duration_since(at).as_secs_f32() * 1000., s.from),
            _ => (Reveal::OPEN, true),
        };
        if done && opening && s.height > 0. { s.coming = None; }
        s.last = (s.height > 0.).then_some(reveal);
        reveal
    }

    /// Places the page as the state says (`summary_reconcile`): where the pose has it, on its
    /// way in or out, cut to what it stays inside. Nothing here changes what shows.
    pub(crate) fn place_summary(&mut self, view: id, window: &mut Window, cx: &mut Context<Self>) {
        let now = Instant::now();
        self.panel.summary.main = Some(window.window_handle());
        // Its exit ended: gone.
        if self.panel.summary.leaving.as_ref().is_some_and(|(t, since)| {
            if self.panel.summary.leaving_for_switch {
                self.switch.as_ref().is_none_or(|sw| sw.from != t.front || sw.placement(true).1 <= 0.)
            } else {
                let p = self.summary_place_for(t);
                summary_motion(p.entrance, false, since.elapsed().as_secs_f32() * 1000., p.w + 22.).3
            }
        }) {
            self.panel.summary.leaving = None;
            self.panel.summary.leaving_for_switch = false;
        }
        let open = self.panel.summary.target.clone();
        let drawn = open.clone().map(|t| (t, true, self.panel.summary.coming)).or_else(|| self.panel.summary.leaving.clone().map(|(t, since)| (t, false, Some(since))));
        let page = self.summary_page();
        // Held out of sight, the page keeps its card for when it comes back (not placed: hidden).
        let told = drawn.as_ref().map(|(t, ..)| t.clone()).or_else(|| self.panel.summary.held.clone());
        let local = told.as_ref().is_none_or(|t| t.front.paired().is_none() && self.remote_owner(&t.front).is_none());
        let place = told.as_ref().map(|t| self.summary_place_for(t));
        // A chat of this Mac's: its card is drawn here, in its own window; no page is opened.
        self.panel.summary.local = local && told.is_some();
        if local {
            self.place_summary_native(drawn, told, place, now, window, cx);
            return;
        }
        self.summary_want(None, window, cx);
        self.panel.summary.reading = None;
        // A paired summary in a very narrow split can change width too.
        // Its page keeps the widest layout and reveals only the visible card.
        let layout = match (&told, self.frame.chrome) {
            (Some(t), Some(_)) => {
                let r = self.frame_for(&t.front).0.page_frame().regions();
                Some(summary_place(t.pose, r.chat.unwrap_or(r.workspace), r.workspace, r.strip, self.frame.height))
            }
            _ => place,
        };
        let page_size = layout.map_or((crate::poses::SUMMARY_W + 2. * MARGIN, 200.), |p| (p.w + 2. * MARGIN, p.max_h.max(120.) + 2. * MARGIN));
        if told.is_some() {
            self.ensure_remote_page(&page, page_size);
        }
        // What the page draws: the chat, the opening, its width; nothing once it is gone.
        let card = told.as_ref().and_then(|t| crate::column::id_on_page(&t.front)).map(|conversation| {
            serde_json::json!({"conversation": conversation, "opened": self.panel.summary.opened, "margin": MARGIN, "width": layout.map_or(crate::poses::SUMMARY_W, |p| p.w)})
        });
        let visible = card.is_some() && drawn.is_some();
        let theme = if self.theme.mode == crate::kit::css::Mode::Light { "light" } else { "dark" };
        let mut context = serde_json::json!({"summary": card, "visible": visible, "theme": theme});
        // Another Computer's page: this window's light or dark and style (contract T1).
        context["remotePanel"] = if visible && open.is_some() { self.remote_panel_context(&page) } else { serde_json::Value::Null };
        self.tell_window_look(&mut context);
        self.surfaces.context(&self.helper, &page, context);
        let (Some((target, coming, since)), Some(p)) = (drawn, place) else {
            self.panel.summary.shown = None;
            return;
        };
        let h = self.panel.summary.height;
        let ready = self.surfaces.is_ready(&page) && h > 0.;
        let (travel, presence) = self.chat_travel(&target.front);
        let reveal = self.summary_reveal(p, coming, since, now);
        let dx = reveal.offset * ((self.frame.width - p.x).max(p.w) + 12.);
        let tile = self.panel.summary.grid;
        let scale = tile.map_or(reveal.scale, |g| g.scale);
        let opacity = tile.map_or(reveal.alpha * presence, |g| g.opacity);
        let morphing = self.pano_showing() || self.switch.is_some() || travel != 0.;
        let shown_h = h.min(tile.map_or(p.max_h, |g| g.max_h));
        // Grown from its button: SUMMARY_ORIGIN_IN in from its right, at its top.
        let origin = p.x + p.w - crate::poses::SUMMARY_ORIGIN_IN;
        let card_x = tile.map_or(travel + origin + (p.x + dx - origin) * scale, |g| g.x);
        let card_y = tile.map_or(p.y, |g| g.y);
        let mut window = [0., 0., p.w + 2. * MARGIN, (shown_h + 2. * MARGIN).min(page_size.1)];
        // Inside what it stays in (the split's column): its shadow too.
        if p.entrance == Entrance::Grow && tile.is_none() {
            let right = p.within.x + p.within.w + travel;
            let page_right = card_x - MARGIN * scale + window[2] * scale;
            if page_right > right {
                window[2] = ((right - (card_x - MARGIN * scale)) / scale.max(0.01)).max(0.);
            }
        }
        let place = crate::surfaces::Place {
            size: page_size,
            at: (card_x - MARGIN * scale, card_y - MARGIN * scale),
            scale,
            opacity: if ready { opacity } else { 0. },
            radius: 0.,
            top: false,
            z: Z,
            cut: 0.,
            hole: None,
            window: Some(window),
        };
        self.surfaces.place(view, &self.helper, &page, place);
        self.surfaces.set_takes(&page, Some(if morphing { Vec::new() } else { vec![[MARGIN, MARGIN, p.w, shown_h]] }));
        // It takes the pointer while it is open and has drawn; going, the press is beside it; on
        // the way to the Panoramica the Panoramica's windows and chips take it.
        self.panel.summary.shown = (ready && coming && !morphing).then_some(Rect { x: card_x, y: card_y, w: p.w * scale, h: shown_h * scale });
    }
}

// ── The native card ─────────────────────────────────────────────────────────────

impl Shell {
    /// What the Riepilogo of `chat` shows now (data.rs), from the window's records and what the
    /// core said for it. None once the chat is gone.
    pub(crate) fn summary_card(&self, chat: &str) -> Option<data::Card> {
        let model = self.model.as_ref()?;
        let c = model.state.conversation(chat)?;
        let pull_requests = model.pull_requests.get(chat).map(Vec::as_slice).unwrap_or_default();
        let plan_docked = model.appearance.as_ref().is_some_and(|a| a.plan_placement == cadrega_core_client::PlanPlacement::Panel);
        let colors = model.appearance.as_ref().map(|a| a.providers.colors.clone()).unwrap_or_default();
        let summary = &self.panel.summary;
        let empty = data::Facts::default();
        let facts = if summary.facts.chat == chat { &summary.facts } else {
            summary.kept.iter().find(|f| f.chat == chat).unwrap_or(&empty)
        };
        let mut card = data::card(data::Of { chat: c, all: &model.state.conversations, pull_requests, facts, plan_docked, orchestra: self.summary_orchestra(chat), colors: &colors, now: self.now() });
        if let Some(Front::Chat(owner)) = Front::here(chat) {
            card.jobs = self.computers.jobs.card_summary(&owner, self.delegations_paused(), &facts.jobs);
        }
        Some(card)
    }

    /// Orchestra's section in the card: the chats in sight (those at work, those that ask, those
    /// that ended), in the sidebar dropdown's order, each with what its stop names as drawn and
    /// the account it runs on; the counts the dropdown heads with, for the title's tooltip.
    fn summary_orchestra(&self, chat: &str) -> Option<data::Orchestra> {
        use crate::sidebar::orchestra::{Piece, Told, Tone, snapshot};
        use cadrega_sidebar::ChatState;
        let model = self.model.as_ref()?;
        cadrega_sidebar::Orchestras::new(&model.state.conversations).indicator(chat)?;
        let setting = model.orchestra_settings.as_ref().map_or(0., |s| s.budget);
        let snap = snapshot(&model.state.conversations, chat, &Told::default(), setting, self.now(), &HashSet::new());
        let chats = snap
            .pieces
            .iter()
            .filter_map(|piece| match piece {
                Piece::Chat(line) => {
                    let record = model.state.conversation(&line.id);
                    Some(data::Started {
                        id: line.id.clone(),
                        title: line.title.clone(),
                        provider: line.provider,
                        word: line.word.clone(),
                        depth: line.depth,
                        amber: line.tone == Tone::Amber,
                        red: line.tone == Tone::Red,
                        working: matches!(line.state, ChatState::Running | ChatState::Waiting | ChatState::Queued),
                        done: line.state == ChatState::Completed,
                        stop: record.and_then(data::stop_subject),
                        instance: record.and_then(|c| c.running_provider_instance_id.clone().or_else(|| c.provider_instance_id.clone())),
                    })
                }
                _ => None,
            })
            .collect();
        Some(data::Orchestra { counts: snap.counts, chats })
    }

    /// The card's height as it laid itself out, for the opening it is drawn for: the shell
    /// sizes its window to it. One of an earlier opening does nothing.
    pub(crate) fn summary_card_height(&mut self, opened: u64, height: f32, cx: &mut Context<Self>) {
        let s = &mut self.panel.summary;
        if opened != s.opened || s.native.is_none() || !height.is_finite() || height <= 0. {
            return;
        }
        // Keep measurements per owner even if the cached estimate was exact.
        let chat = s.target.as_ref().and_then(|t| t.front.local()).map(str::to_string);
        if let (Some(chat), Some(width)) = (chat, s.native.as_ref().map(|n| n.rect[2])) {
            s.keep_height(&chat, width, height);
        }
        if s.height == height {
            return;
        }
        if s.height <= 0. && s.coming.is_some() { s.coming = Some(Instant::now()); }
        s.height = height;
        cx.notify();
    }

    /// Decide the native card once per main frame. AppKit placement follows in
    /// `summary_card_sync` after layout. Hidden cards do not poll or take input.
    fn place_summary_native(&mut self, drawn: Option<(Target, bool, Option<Instant>)>, told: Option<Target>, place: Option<SummaryPlace>, now: Instant, window: &mut Window, cx: &mut Context<Self>) {
        let Some(chat) = told.as_ref().and_then(|t| t.front.local()).map(str::to_string) else {
            self.summary_want(None, window, cx);
            self.panel.summary.reading = None;
            self.panel.summary.shown = None;
            return;
        };
        // What was kept of this chat stands in at once (its card at its height on the first
        // frame); the chat's before is put aside with the others.
        if self.panel.summary.facts_for(&chat) {
            self.summary_prune_tiles(cx);
        }
        // The core is read only while the card can be seen: held out of sight (a layer, the
        // Panoramica) or with the window hidden its loop stops, what it read stays, and seen
        // again it reads everything at once (a new loop starts at its first round).
        let drawing = drawn.is_some();
        if !drawing && self.pano_showing() && !self.modal() {
            // Park only this exact opening. Returning to it does not recreate
            // an empty window or lose its scroller, and no polling continues.
            self.panel.summary.reading = None;
            self.panel.summary.shown = None;
            let s = &mut self.panel.summary;
            if s.want.as_ref().is_some_and(|w| w.opened == s.opened && w.card.chat == chat && w.alpha == 0.) {
                return;
            }
            let parked = s.want.clone().filter(|w| w.card.chat == chat && w.opened == s.opened)
                .map(|w| Want { alpha: 0., ..w });
            self.summary_want(parked, window, cx);
            return;
        }
        if drawing && self.in_sight() {
            self.summary_read(&chat, cx);
        } else {
            self.panel.summary.reading = None;
        }
        self.summary_tell_terminals();
        // Explicit opens can wait briefly for their initial facts. A swipe
        // or a return from Panoramica should use the owner's cache immediately.
        let ready = self.panel.summary.coming.is_none() || self.summary_facts_ready(&chat);
        let card = (drawing && ready).then(|| self.summary_card(&chat)).flatten();
        let (Some((target, coming, since)), Some(p), Some(card)) = (drawn, place, card) else {
            // Nothing to draw yet: an entrance waits for the card it is of.
            if self.panel.summary.coming.is_some() {
                self.panel.summary.coming = Some(now);
            }
            self.summary_want(None, window, cx);
            self.panel.summary.shown = None;
            return;
        };
        if p.max_h <= 0. {
            self.summary_want(None, window, cx);
            self.panel.summary.shown = None;
            return;
        }
        let mut card = card;
        if let (Some(agents), Some(timeline)) = (&mut card.agents, &self.native) {
            let timeline = timeline.read(cx);
            for face in &mut agents.faces {
                face.tones = timeline.agent_tones(&chat, &face.provider);
            }
        }
        self.summary_tiles(&chat, &card, cx);
        let opened = self.panel.summary.opened;
        let h = self.panel.summary.height;
        // Start at the first drawable frame, even when a cached height
        // arrived before the environment, or the click preceded an idle gap.
        let since = if coming && since.is_some() && (h <= 0. || self.panel.summary.want.is_none()) {
            self.panel.summary.coming = Some(now);
            Some(now)
        } else { since };
        let (travel, presence) = self.chat_travel(&target.front);
        let reveal = self.summary_reveal(p, coming, since, now);
        // Keep the child window inside the parent. Excess travel is clipped by the card.
        let left = (p.x + travel).clamp(0., (self.frame.width - p.w).max(0.));
        let dx = (p.x + travel - left) + reveal.offset * (p.w + 12.)
            + (1. - reveal.scale) * (p.w - crate::poses::SUMMARY_ORIGIN_IN).max(0.);
        let morphing = self.pano_showing() || self.switch.is_some() || travel != 0.;
        let alpha = if h > 0. { reveal.alpha * presence } else { 0. };
        let shown_h = if h > 0. { h.min(p.max_h) } else { UNMEASURED.min(p.max_h.max(1.)) };
        let rect = [left.round(), p.y.round(), p.w, shown_h];
        crate::motion::frame_log(|| format!("  summary {opened} at {:.1} delta {dx:.2} alpha {alpha:.3} dx {travel:.2} h {h:.1}", rect[0]));
        self.summary_want(Some(Want { card, opened, rect, alpha, dx }), window, cx);
        // Where it shows, while it is open and has laid itself out; going, the press is beside it.
        self.panel.summary.shown = (h > 0. && coming && !morphing).then_some(Rect { x: rect[0], y: rect[1], w: rect[2], h: rect[3] });
    }

    /// What this frame decided of the native card; its window follows once the frame is over.
    fn summary_want(&mut self, want: Option<Want>, window: &mut Window, cx: &mut Context<Self>) {
        let s = &mut self.panel.summary;
        let idle = want.is_none() && s.native.is_none();
        if want.is_none() {
            s.engaged = false;
        }
        if let Some(next) = &want && s.want.as_ref().is_none_or(|old|
            old.opened != next.opened || old.card != next.card || old.rect[2..] != next.rect[2..])
        {
            if s.facts.chat == next.card.chat && s.facts.jobs != next.card.jobs {
                s.facts.jobs.clone_from(&next.card.jobs);
            }
            s.pictures.invalidate(&next.card.chat);
        }
        s.want = want;
        if idle || std::mem::replace(&mut s.syncing, true) {
            return;
        }
        cx.defer_in(window, |shell, window, cx| {
            shell.panel.summary.syncing = false;
            shell.summary_card_sync(window, cx);
        });
    }

    /// The native card's window as the last frame decided it: opened where the pose has it,
    /// moved and sized, faded, told the card as it is now; or off the screen at once. Whenever
    /// the window's corner shape matches, the existing NSWindow is reused in place across chat
    /// switches and pose changes by replacing its CardView — zero NSWindow teardown/recreation
    /// and zero flicker.
    fn summary_card_sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let want = self.panel.summary.want.clone();
        let (theme, marks) = (self.theme.clone(), self.sidebar.marks);
        let shape = (theme.panel.summary.card.radius, theme.corners == crate::kit::style::Corners::Squircle);
        let keep = |n: &Native| match &want {
            None => false,
            Some(_) => n.shape == shape,
        };
        if let Some(native) = self.panel.summary.native.take_if(|n| !keep(n)) {
            popover::withdraw(native.handle, cx);
        }
        let Some(Want { card, opened, rect, alpha, dx }) = want else {
            return;
        };
        let interactive = self.panel.summary.shown_rect().is_some() && alpha > 0.;
        let place = PopoverPlace { at: (rect[0], rect[1]), size: (rect[2], rect[3]), interactive, glass: None };
        let tiles = self.panel.summary.tiles.clone();
        let (shell, main) = (cx.entity().downgrade(), window.window_handle());
        // What the eye chose in this chat's card before: its folds, every process.
        let seen = self.panel.summary.view_of(&card.chat);
        match &mut self.panel.summary.native {
            Some(native) => {
                let handle = native.handle;
                let mut replaced = false;
                if native.opened != opened {
                    // Next chat's or pose's own CardView swapped into the existing NSWindow
                    // directly — resets scroll/branch menu while preserving per-chat folds.
                    let view = cx.new(|_| {
                        let mut view = CardView::new(card.clone(), opened, rect[2], theme.clone(), marks, shell, main).with_view(seen);
                        view.show_at(&tiles, dx);
                        view
                    });
                    if popover::replace_view(handle, view.clone(), cx) {
                        native.view = view;
                        native.opened = opened;
                        replaced = true;
                    }
                }
                popover::sync_frame(handle, window, place, native.rect != rect, cx);
                native.rect = rect;
                if native.interactive != interactive {
                    native.interactive = interactive;
                    popover::interactive(handle, interactive, cx);
                }
                if native.alpha != alpha {
                    native.alpha = alpha;
                    popover::fade(handle, alpha, cx);
                }
                let changed = replaced || native.view.update(cx, |view, cx| {
                    let changed = view.show(&card, &theme, marks, &tiles, rect[2], dx);
                    if changed { cx.notify(); }
                    changed
                });
                if changed {
                    popover::refresh_card(handle, dx == 0., cx);
                }
            }
            None => {
                let (radius, squircle) = shape;
                let mut made = None;
                let handle = popover::open_card(window, place, card::SHADOW_PAD, radius, squircle, cx, |_, cx| {
                    let view = cx.new(|_| {
                        let mut view = CardView::new(card, opened, rect[2], theme, marks, shell, main).with_view(seen);
                        view.show_at(&tiles, dx);
                        view
                    });
                    made = Some(view.clone());
                    view
                });
                // None in a Collaudo in the background: no window is shown there.
                if let Some((handle, view)) = handle.zip(made) {
                    // It stays while pinned: its window's own, not above every app.
                    popover::attach(handle, window, cx);
                    popover::sync_frame(handle, window, place, false, cx);
                    popover::fade(handle, alpha, cx);
                    self.panel.summary.native = Some(Native { handle, view, rect, alpha, interactive, opened, shape });
                }
            }
        }
    }

    /// Keeps what the core says of `chat` while its card shows (or a switch crossing brings it):
    /// its terminals and agents every round (environment.ts' 2.5 s), its folder's branch as its
    /// run changes state and twice a minute (ActivityPanel.tsx `useGitSummary`'s safety net), its
    /// pictures and widgets every fourth round, its pull requests and the installed apps' rows
    /// once a minute. Every read of a round is asked at once, each on a thread of its own
    /// (core-client `call`), and lands as it comes (`summary_land`): the chat's own (terminals,
    /// agents, branch) first, and the card shows with them; its pictures and widgets next; its
    /// pull requests (GitHub's network) and the apps' rows (their tools) never hold it back.
    /// One loop for the chat: another chat's card starts another, and with no card there is none.
    fn summary_read(&mut self, chat: &str, cx: &mut Context<Self>) {
        let state = self.model.as_ref().and_then(|m| m.state.conversation(chat)).map(|c| c.state);
        if self.panel.summary.reading.as_ref().is_some_and(|(of, _)| of == chat) {
            if self.panel.summary.state_seen != state {
                self.panel.summary.state_seen = state;
                self.panel.summary.git_due = true;
            }
            return;
        }
        let Some(model) = self.model.as_ref() else { return };
        let Some(cwd) = model.state.conversation(chat).map(|c| c.cwd.clone()) else { return };
        let client = model.client.clone();
        // The answers staged for a scene's pictures stand in for the core's (fixture.rs).
        let staged = model.staged.clone();
        if self.panel.summary.facts_for(chat) {
            self.summary_prune_tiles(cx);
        }
        let s = &mut self.panel.summary;
        s.state_seen = state;
        s.git_due = false;
        // One wake-up for a cold, explicit opening. No redraw loop while
        // waiting for the core, and a late wake-up cannot reopen an old chat.
        s.read_began = (!s.facts.ready()).then(Instant::now);
        if s.read_began.is_some() && s.coming.is_some() {
            let opened = s.opened;
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(GIT_GRACE).await;
                let _ = this.update(cx, |shell, cx| {
                    let s = &mut shell.panel.summary;
                    if s.opened == opened && s.coming.is_some() && s.want.is_none() {
                        s.read_began = None;
                        cx.notify();
                    }
                });
            }).detach();
        }
        let chat = chat.to_string();
        let of = chat.clone();
        let task = cx.spawn(async move |this, cx| {
            let ask = |method: &'static str, params: Value| {
                let staged = staged.get(&format!("{method}:{chat}")).cloned();
                let call = staged.is_none().then(|| client.call(method, params));
                async move {
                    match (staged, call) {
                        (Some(answer), _) => Ok(answer),
                        (None, Some(call)) => call.await.map_err(|e| e.to_string()),
                        (None, None) => Err(String::new()),
                    }
                }
            };
            let list = |answer: Result<Value, String>, key: &str| answer.ok().map(|v| v.get(key).and_then(Value::as_array).or(v.as_array()).cloned().unwrap_or_default());
            let land = |landed: Landed, cx: &mut gpui::AsyncApp| this.update(cx, |shell, cx| shell.summary_land(&chat, landed, cx)).unwrap_or(false);
            let mut round = 0u64;
            loop {
                let due = this.update(cx, |shell, _| shell.in_sight() && shell.panel.summary.facts.chat == chat && shell.panel.summary.reading.as_ref().is_some_and(|(of, _)| *of == chat)).unwrap_or(false);
                if !due {
                    return;
                }
                let git_due = this.update(cx, |shell, _| std::mem::take(&mut shell.panel.summary.git_due)).unwrap_or(false);
                // All asked now: each runs on its own thread while the others are awaited.
                let environment = ask("environment.list", json!({ "conversationId": chat }));
                let executions = ask("executions.list", json!({ "conversationId": chat }));
                let git = (round.is_multiple_of(12) || git_due).then(|| ask("git.summary", json!({ "cwd": cwd })));
                let pictures = round.is_multiple_of(4).then(|| (ask("media.list", json!({ "conversationId": chat })), ask("widgets.list", json!({ "conversationId": chat, "limit": 60 }))));
                let slow = round.is_multiple_of(24).then(|| {
                    // While a chat's pull requests are on screen they are read again when older than a
                    // minute (the core decides); its answer comes as the `pullRequests` push. The apps'
                    // rows are the chat's (a core that knows no `conversationId` lists them all).
                    (ask("pullRequests.refresh", json!({ "conversationId": chat })), ask("apps.activity", json!({ "conversationId": chat })))
                });
                let own = Landed {
                    environment: Some(list(environment.await, "resources")),
                    executions: Some(list(executions.await, "executions")),
                    // Outside Git, or with a core that has no summary: the row stays away.
                    git: match git {
                        Some(git) => Some(git.await.ok().filter(Value::is_object)),
                        None => None,
                    },
                    ..Landed::default()
                };
                if !land(own, cx) {
                    return;
                }
                if let Some((media, widgets)) = pictures {
                    let strip = Landed { media: Some(list(media.await, "media")), widgets: Some(list(widgets.await, "entries")), ..Landed::default() };
                    if !land(strip, cx) {
                        return;
                    }
                }
                if let Some((refresh, apps)) = slow {
                    let apps = Landed { apps: Some(list(apps.await, "sections")), ..Landed::default() };
                    if !land(apps, cx) {
                        return;
                    }
                    let _ = refresh.await;
                }
                cx.background_executor().timer(ROUND).await;
                round += 1;
            }
        });
        self.panel.summary.reading = Some((of, task));
    }

    /// What a group of the round's reads said for `chat`, kept with what was there. False once
    /// the card is of another chat: the loop ends.
    pub(crate) fn summary_land(&mut self, chat: &str, landed: Landed, cx: &mut Context<Self>) -> bool {
        let facts = &mut self.panel.summary.facts;
        if facts.chat != chat {
            return false;
        }
        if landed.apply(facts) {
            cx.notify();
        }
        true
    }

    /// The pictures kept from chat to chat, past `TILES_KEPT`: those the chat in front does not
    /// show are let go (and asked again if it shows them later). A read that failed is asked
    /// again for the chat that comes.
    fn summary_prune_tiles(&mut self, cx: &mut Context<Self>) {
        let s = &mut self.panel.summary;
        if s.tiles.len() > TILES_KEPT {
            let shown: HashSet<&str> = s.facts.media.iter().flatten().filter_map(|m| m["id"].as_str()).collect();
            let gone: Vec<String> = s.tiles.keys().filter(|id| !shown.contains(id.as_str())).cloned().collect();
            for id in gone {
                if let Some(image) = s.tiles.remove(&id) {
                    cx.drop_image(image, None);
                }
            }
        }
        let tiles = &s.tiles;
        s.tiles_asked.retain(|id| tiles.contains_key(id));
    }

    /// The pictures of the card's strip, read from the core once each and kept small: the
    /// strip's places are about 80 × 60.
    fn summary_tiles(&mut self, chat: &str, card: &data::Card, cx: &mut Context<Self>) {
        let Some(strip) = &card.media else { return };
        let Some(client) = self.model.as_ref().map(|m| m.client.clone()) else { return };
        for id in &strip.ids {
            if self.panel.summary.tiles.contains_key(id) || !self.panel.summary.tiles_asked.insert(id.clone()) {
                continue;
            }
            let (id, chat, read) = (id.clone(), chat.to_string(), client.attachment(id, TILE_BYTES));
            cx.spawn(async move |this, cx| {
                let Ok(bytes) = read.await else { return };
                let Some(image) = cx.background_executor().spawn(async move { tile(&bytes) }).await else { return };
                // Kept by its attachment, whichever chat is in front now (`summary_prune_tiles`).
                let _ = this.update(cx, |shell, cx| {
                    shell.panel.summary.tiles.insert(id, image);
                    shell.panel.summary.pictures.invalidate(&chat);
                    if shell.panel.summary.facts.chat == chat {
                        cx.notify();
                    }
                });
            })
            .detach();
        }
    }

    /// One of the core's commands asked from the card. What it could not do is undone in the
    /// card (a process asked to stop is no longer dimmed) and said to the person
    /// (`summary_command_failed`). The answers staged for a scene stand in for the core's.
    fn summary_command(&self, method: &'static str, params: Value, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref() else { return };
        let chat = params["conversationId"].as_str().unwrap_or_default().to_string();
        let staged = model.staged.get(&format!("{method}:{chat}")).cloned();
        let call = staged.is_none().then(|| model.client.call(method, params.clone()));
        cx.spawn(async move |this, cx| {
            let Some(call) = call else { return };
            if let Err(error) = call.await {
                let error = error.to_string();
                let _ = this.update(cx, |shell, cx| shell.summary_command_failed(method, &params, &error, cx));
            }
        })
        .detach();
    }

    /// A command of the card the core refused or could not answer: the card shows again what
    /// is (a process asked to stop is no longer «stopping» until the core says it is), and the
    /// person is told what did not happen, natively.
    pub(crate) fn summary_command_failed(&mut self, method: &str, params: &Value, error: &str, cx: &mut Context<Self>) {
        eprintln!("riepilogo: {method}: {error}");
        if method == "environment.stop"
            && let Some(id) = params["id"].as_str()
        {
            self.panel.summary.facts.stopping.remove(id);
        }
        self.alert(command_failure_title(method), error);
        cx.notify();
    }

    /// An address in a new browser tab of `chat`'s panel, beside the chat (pullRequests.tsx
    /// `viewPullRequest`, ServersSection.tsx `openServerHere`): the tab's first page, opened
    /// under the tab's own id as the browser's row opens one (panel/browser.rs `open_at`). In a
    /// window on another Computer the browser is that Computer's: the system's opens it.
    pub(crate) fn summary_open_address(&mut self, chat: &str, url: String, cx: &mut Context<Self>) {
        if crate::core::window().is_some() {
            open_outside(&url, cx);
            return;
        }
        let id = crate::header::new_id();
        self.apply(vec![json!({ "type": "tab.new", "owner": chat, "id": id })], cx);
        self.panel.browser.open_at(id, url);
        cx.notify();
    }

    /// The card's box in the window with a box of the card's own added to it: where a menu of
    /// the card hangs from.
    fn summary_anchor(&self, at: [f32; 4]) -> Option<crate::panel::menu::Anchor> {
        let card = self.panel.summary.native.as_ref()?.rect;
        Some(crate::panel::menu::Anchor::Below { x: card[0] + at[0], y: card[1] + at[1], w: at[2], h: at[3] })
    }

    /// The menus open as the card is pressed close, as a press in the window closes them; the
    /// card's own among them is named, so its button's click (which comes after) closes it
    /// rather than opening it again.
    fn summary_press_menus(&mut self, cx: &mut Context<Self>) -> Option<String> {
        let open = self.panel.menu;
        let own = self.panel.summary.menu.take().filter(|(_, handle)| open == Some(*handle)).map(|(key, _)| key);
        self.close_menus(cx);
        own
    }

    /// A menu the card opened from its button `key`, remembered while it is open.
    fn summary_menu_opened(&mut self, key: String) {
        self.panel.summary.menu = self.panel.menu.map(|handle| (key, handle));
    }

    /// A press in the native card (card.rs `Act`). Nothing while the Panoramica comes over it,
    /// or once the card is of another chat.
    pub(crate) fn summary_act(&mut self, act: Act, window: &mut Window, cx: &mut Context<Self>) {
        use crate::panel::menu::Row;
        let Some(target) = self.panel.summary.target.clone() else { return };
        let Some(chat) = target.front.local().map(str::to_string) else { return };
        if self.pano_showing() || self.panel.summary.native.is_none() {
            return;
        }
        // The menu this gesture's press closed: a press always comes before its click.
        let closed_by_press = if act == Act::Pressed { None } else { self.panel.summary.menu_closed.take() };
        let shell = cx.entity().downgrade();
        let tool = |shell: &mut Shell, tool: &str, cx: &mut Context<Shell>| shell.apply(vec![json!({ "type": "tool.show", "owner": chat, "tool": tool, "id": crate::header::new_id() })], cx);
        match act {
            Act::Pressed => {
                // A press on the card is a press on what the shell draws: the menus open close
                // (the card's own named for its button's click), and the keyboard is the
                // window's, its owner told so (never left with a page behind, which would
                // then take Escape): Escape is the card's now.
                self.panel.summary.menu_closed = self.summary_press_menus(cx);
                self.press_keyboard(None);
                self.follow_keyboard(window, cx);
                self.panel.summary.engaged = true;
            }
            Act::Menu { at } => {
                // Its menu was open as the button was pressed: the press closed it, and it stays so.
                if closed_by_press.as_deref() == Some(PROJECT_MENU) {
                    return;
                }
                let Some(anchor) = self.summary_anchor(at) else { return };
                let cwd = self.model.as_ref().and_then(|m| m.state.conversation(&chat)).map(|c| c.cwd.clone()).unwrap_or_default();
                let (terminal, hide, of, sections, main) = (shell.clone(), shell.clone(), chat.clone(), shell.clone(), window.window_handle());
                let rows = vec![
                    Row::item(cadrega_i18n::t("shell.panel.newTerminal"), Some("terminal"), false, move |cx| {
                        let _ = terminal.update(cx, |shell, cx| shell.summary_new_terminal(&of, cx));
                    }),
                    // A chat with no project has no path to copy (its folder is a name, not a place).
                    Row::item(cadrega_i18n::t("shell.panel.copyPath"), Some("copy"), cwd.is_empty() || cwd == cadrega_sidebar::NO_PROJECT, move |cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string(cwd.clone()))),
                    Row::Separator,
                    // The sections shown and their order, under the same «⋯» (the right press on
                    // the card opens it too): once this menu has closed, in the shell's window.
                    Row::item(cadrega_i18n::t("shell.panel.customizeSections"), Some("customize"), false, move |cx| {
                        let sections = sections.clone();
                        cx.defer(move |cx| {
                            let _ = main.update(cx, |_, window, cx| {
                                let _ = sections.update(cx, |shell, cx| shell.summary_sections_menu(at, None, window, cx));
                            });
                        });
                    }),
                    Row::item(cadrega_i18n::t("shell.panel.hidePanel"), Some("activity"), false, move |cx| {
                        let _ = hide.update(cx, |shell, cx| shell.dismiss_summary(cx));
                    }),
                ];
                self.open_panel_menu(anchor, 236., false, rows, window, cx);
                self.summary_menu_opened(PROJECT_MENU.into());
            }
            // Its own terminal in front in the Terminale tab, not whichever runs.
            Act::Terminal { id } => self.summary_show_terminal(&chat, Some(id), cx),
            Act::Stop { resource } => {
                self.panel.summary.facts.stopping.insert(resource.clone());
                self.summary_command("environment.stop", json!({ "conversationId": chat, "id": resource }), cx);
                cx.notify();
            }
            Act::PullRequest { url } => self.summary_open_address(&chat, url, cx),
            Act::PullRequestMenu { url, at } => {
                let key = format!("pr:{url}");
                if closed_by_press.as_ref() == Some(&key) {
                    return;
                }
                let Some(anchor) = self.summary_anchor(at) else { return };
                let open = |address: String| {
                    let (shell, chat) = (shell.clone(), chat.clone());
                    move |cx: &mut gpui::App| {
                        let _ = shell.update(cx, |shell, cx| shell.summary_open_address(&chat, address.clone(), cx));
                    }
                };
                let (link, github, gone, dismiss, of) = (url.clone(), url.clone(), url.clone(), shell.clone(), chat.clone());
                let rows = vec![
                    Row::item(cadrega_i18n::t("shell.panel.viewPR"), Some("cxPageLines"), false, open(url.clone())),
                    Row::item(cadrega_i18n::t("shell.panel.copyLink"), Some("link"), false, move |cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string(link.clone()))),
                    // Its page as a website, in the person's browser; nothing but GitHub's from here.
                    Row::item(cadrega_i18n::t("shell.panel.openOnGitHub"), Some("github"), !github.starts_with("https://github.com/"), move |cx| open_outside(&github, cx)),
                    Row::item(cadrega_i18n::t("shell.panel.codeChanges"), Some("changes"), false, open(format!("{url}/files"))),
                    Row::Separator,
                    Row::item(cadrega_i18n::t("shell.panel.removePRFromActivity"), None, false, move |cx| {
                        let _ = dismiss.update(cx, |shell, cx| shell.summary_command("pullRequests.dismiss", json!({ "conversationId": of, "url": gone }), cx));
                    }),
                ];
                self.open_panel_menu(anchor, 262., false, rows, window, cx);
                self.summary_menu_opened(key);
            }
            Act::PlanToChat => self.undock_plan(cx),
            Act::Chat { id, front: true, .. } => self.sidebar_event(crate::sidebar::Event::Select(id), cx),
            Act::Chat { id, title, front: false } => {
                self.apply(vec![json!({ "type": "chat.open", "owner": chat, "conversationId": id, "title": if title.is_empty() { cadrega_i18n::t("shell.header.sideChat").to_string() } else { title }, "id": crate::header::new_id() })], cx);
            }
            // One started chat and what is under it, as its row was drawn (delivery 1, as
            // orchestraChats.tsx `stopStartedChat`): the core checks the subject before any
            // effect and stops nothing that changed since; its starter and the others go on.
            Act::StopChat { id, subject } => self.summary_command("orchestra.stop", json!({ "conversationId": id, "subject": subject }), cx),
            Act::Routine { id, enable } => self.summary_command("routine.action", json!({ "conversationId": chat, "routineId": id, "action": if enable { "enable" } else { "disable" } }), cx),
            Act::Server { port, .. } => self.summary_open_address(&chat, format!("http://localhost:{port}/"), cx),
            Act::Assignment { owner, id } => {
                if owner == chat { self.open_assignment(&chat, &id, cx); }
            }
            Act::Agents => self.apply(vec![json!({ "type": "agents.show", "owner": chat, "executionId": null, "id": crate::header::new_id() })], cx),
            Act::Tool { tool: which } => tool(self, which, cx),
            // A picture of the strip: the image viewer on the chat's pictures, at that one.
            Act::Picture { index } => {
                let images = strip_images(self.panel.summary.facts.media.as_deref());
                if index < images.len() {
                    self.show_overlay(json!({ "kind": "image", "args": { "images": images, "index": index } }));
                    cx.notify();
                } else {
                    tool(self, "media", cx);
                }
            }
            // A widget of the strip: the widget viewer on it, ← and → through the chat's.
            Act::Widget { index } => {
                let item = self.panel.summary.facts.widgets.as_ref().and_then(|w| w.get(index)).and_then(|w| w["itemId"].as_str()).map(str::to_string);
                match item {
                    Some(item) => {
                        self.show_overlay(json!({ "kind": "widget", "args": { "conversationId": chat, "itemId": item, "list": { "conversationId": chat }, "owner": chat } }));
                        cx.notify();
                    }
                    None => tool(self, "widgets", cx),
                }
            }
            Act::Link { url } => open_outside(&url, cx),
            Act::Sections { at } => self.summary_sections_menu(at, closed_by_press, window, cx),
        }
    }

    /// The chat's Terminale tab in front, on `terminal` when the card names one (its process's
    /// row, «Nuovo terminale»): the choice is kept and told to the chat's Terminale pages
    /// (`summary_tell_terminals`), as the app's card selects it before showing the tool.
    fn summary_show_terminal(&mut self, chat: &str, terminal: Option<String>, cx: &mut Context<Self>) {
        if let Some(id) = terminal.filter(|id| !id.is_empty()) {
            self.panel.summary.terminals.insert(chat.to_string(), id);
        }
        self.apply(vec![json!({ "type": "tool.show", "owner": chat, "tool": "terminal", "id": crate::header::new_id() })], cx);
        self.summary_tell_terminals();
    }

    /// The terminal the card chose in each chat, told to that chat's Terminale pages that are
    /// open (each frame: a page opened later hears it as it comes; `context` sends a change once).
    fn summary_tell_terminals(&mut self) {
        if self.panel.summary.terminals.is_empty() {
            return;
        }
        let Some(tabs) = self.model.as_ref().and_then(|m| m.workspace.as_ref()).map(|w| w.tabs.clone()) else { return };
        for (chat, terminal) in self.panel.summary.terminals.clone() {
            for tab in tabs.iter().filter(|t| t.kind == cadrega_core_client::TabKind::Terminal && t.owner.as_deref() == Some(chat.as_str())) {
                let page = crate::shell::tab_surface(&tab.id);
                self.surfaces.context(&self.helper, &page, json!({ "terminalSelection": { "conversationId": chat, "id": terminal } }));
            }
        }
    }

    /// «Nuovo terminale»: a terminal of the chat, and its Terminale tab in front on it.
    fn summary_new_terminal(&mut self, chat: &str, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref() else { return };
        let params = json!({ "conversationId": chat });
        let staged = model.staged.get(&format!("terminal.open:{chat}")).cloned();
        let call = staged.is_none().then(|| model.client.call("terminal.open", params.clone()));
        let chat = chat.to_string();
        cx.spawn(async move |this, cx| {
            let answer = match (staged, call) {
                (Some(answer), _) => Ok(answer),
                (None, Some(call)) => call.await.map_err(|e| e.to_string()),
                (None, None) => return,
            };
            let _ = this.update(cx, |shell, cx| match answer {
                Ok(terminal) => {
                    let id = terminal["id"].as_str().map(str::to_string);
                    shell.summary_show_terminal(&chat, id, cx);
                }
                Err(error) => shell.summary_command_failed("terminal.open", &params, &error, cx),
            });
        })
        .detach();
    }

    /// The plan's arrow in the Riepilogo: back in the chat (planPlacement.ts `movePlan` to
    /// "chat"); the Riepilogo stays as it is. Saved in the appearance, as the arrow on the
    /// timeline's own card saves the other way (shell/timeline.rs `dock_plan`).
    fn undock_plan(&mut self, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_mut() else { return };
        let Some(mut appearance) = model.appearance.clone() else { return };
        if appearance.plan_placement == cadrega_core_client::PlanPlacement::Chat {
            return;
        }
        appearance.plan_placement = cadrega_core_client::PlanPlacement::Chat;
        if let Ok(value) = serde_json::to_value(&appearance) {
            model.appearance = Some(appearance);
            let client_id = model.client.client_id().to_string();
            let call = model.client.call("appearance.save", json!({ "appearance": value, "clientId": client_id }));
            cx.spawn(async move |_, _| {
                if let Err(error) = call.await {
                    eprintln!("riepilogo: the plan's place not saved: {error}");
                }
            })
            .detach();
        }
        cx.notify();
    }
}

/// What a group of a round's reads said (`summary_read`): each field none when not asked this
/// time, its inner none when the read failed.
#[derive(Default)]
pub(crate) struct Landed {
    pub environment: Option<Option<Vec<Value>>>,
    pub executions: Option<Option<Vec<Value>>>,
    /// `git.summary`: the inner none for a folder outside Git (or a read that failed).
    pub git: Option<Option<Value>>,
    pub media: Option<Option<Vec<Value>>>,
    pub widgets: Option<Option<Vec<Value>>>,
    pub apps: Option<Option<Vec<Value>>>,
}

impl Landed {
    /// Kept with what was there: a read that failed leaves it; the environment's first one, an
    /// empty answer, so the card shows (as the app's card shows on its first error). True when
    /// anything changed.
    pub(crate) fn apply(self, facts: &mut data::Facts) -> bool {
        let before = facts.clone();
        if let Some(environment) = self.environment {
            facts.environment = environment.or(facts.environment.take()).or(Some(Vec::new()));
            if let Some(now) = &facts.environment {
                // Asked to stop from here, and the core says so now, or it is gone.
                facts.stopping.retain(|id| now.iter().any(|r| r["id"].as_str() == Some(id.as_str()) && r["status"].as_str() == Some("running")));
            }
        }
        if let Some(executions) = self.executions {
            facts.executions = executions.or(facts.executions.take());
        }
        if let Some(git) = self.git {
            facts.git = Some(git);
        }
        if let Some(media) = self.media {
            facts.media = media.or(facts.media.take());
        }
        if let Some(widgets) = self.widgets {
            facts.widgets = widgets.or(facts.widgets.take());
        }
        if let Some(Some(apps)) = self.apps {
            facts.apps = apps;
        }
        *facts != before
    }
}

/// The chat's pictures as the card's strip has them (data.rs `strip`), in its order: what the
/// image viewer goes through from one of them.
pub fn strip_images(media: Option<&[Value]>) -> Vec<Value> {
    media
        .unwrap_or_default()
        .iter()
        .filter(|m| matches!(m["type"].as_str(), Some("image/png" | "image/jpeg" | "image/gif" | "image/webp")) && m["id"].as_str().is_some_and(|id| !id.is_empty()))
        .cloned()
        .collect()
}

/// The project's «⋯» menu, by its button.
const PROJECT_MENU: &str = "project";

/// What the person is told when a command of the card did not happen.
pub fn command_failure_title(method: &str) -> &'static str {
    match method {
        "environment.stop" => cadrega_i18n::t("shell.panel.couldntStopProcess"),
        "terminal.open" => cadrega_i18n::t("shell.panel.couldntOpenTerminal"),
        "routine.action" => cadrega_i18n::t("shell.panel.couldntUpdateRoutine"),
        "pullRequests.dismiss" => cadrega_i18n::t("shell.panel.couldntRemovePR"),
        "orchestra.stop" => cadrega_i18n::t("shell.panel.couldntStopChat"),
        _ => cadrega_i18n::t("shell.dialog.actionFailed"),
    }
}

/// A page in the person's own browser, by a press in the card (a pull request on GitHub, an
/// installed app's row): an address of the web, nothing else is handed to the system.
pub(crate) fn open_outside(url: &str, cx: &mut gpui::App) {
    if url.starts_with("https://") || url.starts_with("http://") {
        cx.open_url(url);
    } else {
        eprintln!("riepilogo: not an address of the web, not opened: {url}");
    }
}

/// A picture of the chat as a place of the strip draws it: cut to 4 : 3 about its centre
/// (`object-fit: cover`), at twice the place's points.
pub fn tile(bytes: &[u8]) -> Option<Arc<RenderImage>> {
    let picture = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?.decode().ok()?;
    let (w, h) = (picture.width().max(1), picture.height().max(1));
    let (cw, ch) = if w * 3 > h * 4 { ((h * 4 / 3).clamp(1, w), h) } else { (w, (w * 3 / 4).clamp(1, h)) };
    let cut = picture.crop_imm((w - cw) / 2, (h - ch) / 2, cw, ch);
    let mut small = if cw > 176 { cut.thumbnail_exact(176, 132).into_rgba8() } else { cut.into_rgba8() };
    // GPUI's textures are BGRA.
    for pixel in small.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(small)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str) -> Front {
        Front::here(id).unwrap()
    }
    const A: &str = "11111111-1111-4111-8111-111111111111";
    const B: &str = "22222222-2222-4222-8222-222222222222";

    #[test]
    fn reversing_a_drawer_or_a_split_card_never_jumps_to_an_endpoint() {
        for entry in [Entrance::Drawer, Entrance::Grow] {
            let (opening, _) = Reveal::at(entry, true, 55., None);
            let (reverse, _) = Reveal::at(entry, false, 0., Some(opening));
            assert_eq!(reverse, opening);
            let (closing, _) = Reveal::at(entry, false, 36., Some(opening));
            let (back, _) = Reveal::at(entry, true, 0., Some(closing));
            assert!((back.alpha - closing.alpha).abs() < 1e-5);
            assert!((back.scale - closing.scale).abs() < 1e-5);
            assert!((back.offset - closing.offset).abs() < 1e-5);
            assert!(closing.alpha < opening.alpha && closing.alpha > 0.);
            assert_eq!(Reveal::at(entry, true, 300., Some(closing)), (Reveal::OPEN, true));
        }
    }

    #[test]
    fn pinned_it_shows_in_normal_full_split_and_the_full_view_with_the_chat() {
        for pose in [Pose::NormalFull, Pose::Split, Pose::FullChat] {
            assert_eq!(wanted(&chat(A), pose, false, true, None, true), Some(Target { front: chat(A), pose }));
            assert_eq!(wanted(&chat(A), pose, false, false, None, true), None);
            // A narrow column tucks the pinned card away, exactly as a tab at full view does:
            // only the switch opens it there, for that chat, and the pin stays the person's.
            assert_eq!(wanted(&chat(A), pose, true, true, None, true), None);
            assert_eq!(wanted(&chat(A), pose, true, false, Some(&chat(A)), true), Some(Target { front: chat(A), pose }));
            assert_eq!(wanted(&chat(A), pose, true, true, Some(&chat(B)), true), None);
        }
        // With a tab in front, only the strip's switch opens it, for that chat.
        for floats in [false, true] {
            assert_eq!(wanted(&chat(A), Pose::FullTab, floats, true, None, true), None);
            assert_eq!(wanted(&chat(A), Pose::FullTab, floats, false, Some(&chat(A)), true).map(|t| t.pose), Some(Pose::FullTab));
            assert_eq!(wanted(&chat(A), Pose::FullTab, floats, false, Some(&chat(B)), true), None);
        }
        // A chat with no Riepilogo (a Bot's, a new chat's page): never.
        assert_eq!(wanted(&chat(A), Pose::Split, false, true, None, false), None);
        assert_eq!(wanted(&chat(A), Pose::Split, true, false, Some(&chat(A)), false), None);
    }

    #[test]
    fn it_floats_exactly_where_it_no_longer_fits_beside_the_messages() {
        for pose in [Pose::NormalFull, Pose::Split, Pose::FullChat] {
            for (width, floats) in [(360., true), (381., true), (620., true), (740., true), (740.9, true), (741., false), (951., false), (1200., false)] {
                assert_eq!(summary_floats_in(pose, width), floats, "{pose:?} at {width}");
                assert_eq!(reserves_space(pose, width, true), !floats && (pose != Pose::NormalFull || width < crate::poses::SUMMARY_DOCK_MIN_COLUMN));
                assert_eq!(reserves_space(pose, width, false), !floats, "a chat that never docks keeps its reader clear");
            }
        }
        assert!(summary_floats_in(Pose::FullTab, 1800.) && !reserves_space(Pose::FullTab, 1800., true) && !reserves_space(Pose::FullTab, 1800., false));
    }

    /// A real shell: a model with chats `a` and `b` and a Bot, and this Mac's workspace with a
    /// tab for each chat, `a`'s panel and pin as `layout` says (`b` pinned beside its tab).
    mod shell {
        use super::super::*;
        use crate::helper::Helper;
        use crate::layout::Regions;
        use crate::model::{ChatPlace, Panel};
        use crate::panel::controls::{Act, Spot};
        use gpui::AppContext;
        use serde_json::{Value, json};

        struct Blank;
        impl gpui::Render for Blank {
            fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
                gpui::div()
            }
        }

        fn model() -> crate::model::Model {
            let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
            let snapshot = json!({"conversations":[
                {"id":"a","title":"Alpha","provider":"demo","cwd":"/w","state":"completed","updatedAt":2},
                {"id":"b","title":"Beta","provider":"demo","cwd":"/w","state":"completed","updatedAt":1},
                {"id":"bot","title":"Bot","provider":"demo","cwd":"/w","state":"completed","updatedAt":3,"bot":{"name":"Ada","label":"Ada"}}
            ],"approvals":[],"defaultCwd":"/w","providers":[]});
            model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
            model
        }

        fn doc(a: Value) -> cadrega_core_client::WorkspaceState {
            serde_json::from_value(json!({
                "tabs":[{"id":"t1","title":"Uno","type":"media","owner":"a"},{"id":"t2","title":"Due","type":"media","owner":"b"},{"id":"t3","title":"Tre","type":"media","owner":"bot"}],
                "layouts":{"a":a,"b":{"open":true,"view":"side","active":"t2","activity":true},"bot":{"open":false,"activity":true}}
            }))
            .unwrap()
        }

        fn normal(pin: bool) -> Value { json!({"open":false,"activity":pin}) }
        fn split(pin: bool) -> Value { json!({"open":true,"view":"side","active":"t1","activity":pin}) }
        fn full_chat(pin: bool) -> Value { json!({"open":true,"view":"full","active":"chat","activity":pin}) }
        fn full_tab(pin: bool) -> Value { json!({"open":true,"view":"full","active":"t1","activity":pin}) }

        fn with(layout: Value, f: impl FnOnce(&mut Shell, &mut gpui::Context<Shell>)) {
            with_window(layout, |s, _, cx| f(s, cx));
        }

        fn with_window(layout: Value, f: impl FnOnce(&mut Shell, &mut Window, &mut gpui::Context<Shell>)) {
            let mut cx = gpui::TestAppContext::single();
            let window = cx.add_window(|_, _| Blank);
            let (helper, _wire) = Helper::piped();
            let shell = cx.new(|cx| Shell::new(helper, cx));
            window
                .update(&mut cx, |_, window, cx| {
                    shell.update(cx, |s, cx| {
                        s.model = Some(model());
                        // Wide enough for a split chat's column (879 pt) to keep its card beside it.
                        s.frame.width = 1800.;
                        s.frame.height = 900.;
                        s.frame.rail = false;
                        s.frame.sidebar_open = true;
                        s.current = Front::here("a").unwrap();
                        // The window's own workspace numbers (a fixture: what it does is what holds).
                        s.workspace_revision = 1;
                        s.workspace_receive(doc(layout), 1, None);
                        f(s, window, cx);
                    })
                })
                .unwrap();
        }

        fn set(s: &mut Shell, layout: Value) {
            s.workspace_revision += 1;
            let revision = s.workspace_revision;
            s.workspace_receive(doc(layout), revision, None);
        }

        fn home(s: &Shell) -> (Front, Regions, Panel, f32, f32) {
            let (frame, panel) = s.frame_for(&s.current);
            (s.current.clone(), frame.regions(), panel, 0., 1.)
        }

        #[test]
        fn sidebar_and_rail_at_120_hz_keep_one_opening_and_one_clip() {
            use crate::layout::{Chrome, EDGE, RAIL};
            for layout in [normal(true), split(true), full_chat(true), full_tab(true)] {
                with(layout, |s, cx| {
                    // A split chat's column stays wider than the breakpoint (779 pt beside the
                    // sidebar): its card stays beside the messages throughout.
                    s.frame.width = if s.front_pose() == Pose::Split { 1700. } else { 1290. };
                    s.frame.sidebar = 320.;
                    s.summary_reconcile(cx);
                    if s.front_pose() == Pose::FullTab {
                        s.toggle_summary(cx);
                    }
                    let target = s.panel.summary.target().cloned().unwrap();
                    let opened = s.panel.summary.opened;
                    s.panel.summary.coming = None;
                    for (rail, open) in [(false, false), (true, false), (true, true), (false, true)] {
                        let start = s.frame.phase();
                        let rail_moves = s.frame.rail != rail;
                        s.frame.rail = rail;
                        s.frame.sidebar_open = open;
                        let end = s.frame.phase();
                        for i in 0..=36 {
                            let t = crate::chrome_motion::smooth(i as f32 / 36.);
                            let p = start.p + (end.p - start.p) * t;
                            let c = start.c + (end.c - start.c) * t;
                            s.frame.chrome = (i < 36).then_some(Chrome { p, c, rail_moves, sidebar_moves: !rail_moves });
                            s.summary_reconcile(cx);
                            let clip = s.main_clip();
                            assert!((clip.x - (RAIL * p + 320. * (1. - c))).abs() < 0.002);
                            assert!((clip.x + clip.w - (s.frame.width - EDGE * p)).abs() < 0.002);
                            let r = home(s).1;
                            let edge = r.chat.unwrap_or(r.workspace);
                            let card = s.summary_place_for(&target);
                            let inset = if target.pose == Pose::FullTab { crate::poses::SUMMARY_TAB_INSET } else { crate::poses::SUMMARY_INSET };
                            assert!((card.x + card.w + inset - edge.x - edge.w).abs() < 0.002);
                            assert_eq!(s.panel.summary.target(), Some(&target));
                            assert_eq!(s.panel.summary.opened, opened);
                            assert!(s.panel.summary.coming.is_none());
                            if target.pose == Pose::NormalFull {
                                assert_eq!(s.summary_dock_of(&s.current, edge.w), crate::poses::moving_dock(&s.frame, edge.w, 1.));
                            }
                        }
                    }
                });
            }
        }

        #[test]
        fn our_riepilogo_follows_each_pose_of_a_pinned_chat() {
            for (layout, pose) in [(normal(true), Pose::NormalFull), (split(true), Pose::Split), (full_chat(true), Pose::FullChat)] {
                with(layout, |s, cx| {
                    assert_eq!(s.front_pose(), pose);
                    s.summary_reconcile(cx);
                    let target = s.panel.summary.target().cloned().expect("pinned: it shows");
                    assert_eq!(target, Target { front: s.current.clone(), pose });
                    assert_eq!(s.summary_page(), ACTIVITY, "this Mac's chat: this Mac's page");
                    let (frame, _) = s.frame_for(&s.current);
                    let regions = frame.regions();
                    let p = s.summary_place_for(&target);
                    match pose {
                        Pose::NormalFull => {
                            let c = regions.chat.unwrap();
                            assert_eq!(p.entrance, Entrance::Drawer);
                            assert_eq!((p.x + p.w, p.y, p.w), (c.x + c.w - 10., c.y + 4., 361.));
                        }
                        Pose::Split => {
                            let c = regions.chat.unwrap();
                            assert_eq!(p.entrance, Entrance::Grow);
                            assert!(p.x >= c.x && p.x + p.w <= c.x + c.w, "inside the chat's column");
                            assert_eq!(p.x + p.w, c.x + c.w - 10.);
                        }
                        Pose::FullChat => {
                            let strip = regions.strip.expect("the full view's strip");
                            assert_eq!(p.entrance, Entrance::Drawer);
                            assert_eq!(p.y, strip.y + strip.h + 4., "just under the strip, under its switch");
                            assert_eq!(p.x + p.w, regions.workspace.x + regions.workspace.w - 10.);
                        }
                        Pose::FullTab => unreachable!(),
                    }
                });
            }
        }

        #[test]
        fn with_a_tab_in_front_only_the_strips_switch_opens_it_and_it_goes_with_its_chat_or_pose() {
            with(full_tab(true), |s, cx| {
                s.summary_reconcile(cx);
                assert!(s.panel.summary.target().is_none(), "the pin is the chat's view's, not the tab's");
                s.toggle_summary(cx);
                assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(Pose::FullTab));
                assert!(s.panel.summary.transient());
                // The chat comes in front: the switch's goes, the pin shows it under the strip.
                set(s, full_chat(true));
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.transient());
                assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(Pose::FullChat));
            });
            with(full_tab(false), |s, cx| {
                s.toggle_summary(cx);
                assert!(s.panel.summary.is_open());
                // A press beside it closes it; the pin is untouched.
                s.close_summary(cx);
                assert!(!s.panel.summary.is_open());
                assert!(!s.activity_open(&s.current));
                // Opened again, then another chat in front: it goes with its chat.
                s.toggle_summary(cx);
                s.current = Front::here("b").unwrap();
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.transient());
                assert_eq!(s.panel.summary.target().map(|t| (t.front.clone(), t.pose)), Some((Front::here("b").unwrap(), Pose::Split)), "b's own pin");
            });
        }

        #[test]
        fn held_out_of_sight_its_pin_is_kept_and_it_lands_back_on_the_same_opening() {
            with(split(true), |s, cx| {
                s.summary_reconcile(cx);
                let opened = s.panel.summary.opened();
                s.summary_request(ACTIVITY, Some(opened), Some(240.), cx);
                // Usage, the image viewer, Settings: a window-wide layer holds it out of sight.
                s.overlay = Some(json!({"kind":"usage"}));
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
                assert!(s.panel.summary.keeps_page(), "its page kept for when it comes back");
                assert!(s.activity_open(&s.current), "the pin is the person's");
                assert_eq!(s.panel.summary.summary_page_name_for_check(), ACTIVITY);
                s.overlay = None;
                s.summary_reconcile(cx);
                assert!(s.panel.summary.is_open());
                assert_eq!(s.panel.summary.opened(), opened, "no new opening: the page kept its card");
                assert!(s.panel.summary.coming.is_none(), "it lands, no entrance again");
                assert_eq!(s.panel.summary.height, 240.);
            });
        }

        #[test]
        fn an_owner_switch_is_a_new_opening_and_a_late_height_of_the_one_before_does_nothing() {
            with(split(true), |s, cx| {
                s.summary_reconcile(cx);
                let first = s.panel.summary.opened();
                s.summary_request(ACTIVITY, Some(first), Some(300.), cx);
                assert_eq!(s.panel.summary.height, 300.);
                s.current = Front::here("b").unwrap();
                s.summary_reconcile(cx);
                let second = s.panel.summary.opened();
                assert!(second > first);
                assert_eq!(s.panel.summary.height, 0., "nothing shown until b's page says its height");
                assert!(s.panel.summary.coming.is_none(), "a pinned card lands on a swipe");
                s.summary_request(ACTIVITY, Some(first), Some(500.), cx);
                assert_eq!(s.panel.summary.height, 0., "a's late height is not b's");
                s.summary_request(ACTIVITY, None, Some(500.), cx);
                assert_eq!(s.panel.summary.height, 0., "a word naming no opening is refused");
                s.summary_request(ACTIVITY, Some(second), Some(180.), cx);
                assert_eq!(s.panel.summary.height, 180.);
                // Another pose of the same chat is a new opening too.
                set(s, split(true));
                s.current = Front::here("a").unwrap();
                s.summary_reconcile(cx);
                set(s, full_chat(true));
                s.summary_reconcile(cx);
                assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(Pose::FullChat));
                assert!(s.panel.summary.opened() > second + 1);
            });
        }

        #[test]
        fn escape_unpins_a_pinned_one_and_the_switch_opens_and_closes_it_on_its_way() {
            with(normal(false), |s, cx| {
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
                // Pinned by its switch: it comes in, as a drawer.
                s.apply_panel_op(&s.current.clone(), crate::remote_tab::Change::PinSummary, cx);
                assert!(s.activity_open(&s.current));
                s.summary_reconcile(cx);
                assert!(s.panel.summary.is_open());
                assert!(s.panel.summary.coming.is_some() || crate::motion::reduced_cached(), "its entrance");
                // Escape in its page: unpinned, and it leaves on its way.
                let opened = s.panel.summary.opened();
                s.summary_request(ACTIVITY, Some(opened), None, cx);
                assert!(!s.activity_open(&s.current), "Escape unpins");
                assert!(!s.panel.summary.is_open());
                assert!(s.panel.summary.leaving.is_none(), "dismissed before the first measurement");
            });
        }

        #[test]
        fn the_composer_moves_with_the_rows_only_alone_in_a_wide_window_on_the_cards_curve() {
            use crate::poses::{Dock, summary_dock};
            let wide = 1354.;
            let docked = summary_dock(wide).unwrap();
            with(normal(false), |s, cx| {
                let a = s.current.clone();
                s.summary_reconcile(cx);
                assert_eq!(s.summary_dock_of(&a, wide), Dock::default(), "closed: where it always stood");
                s.apply_panel_op(&a, crate::remote_tab::Change::PinSummary, cx);
                s.summary_reconcile(cx);
                // Coming, 130 ms in: on the card's own curve, between where it stood and beside it.
                s.panel.summary.coming = Some(Instant::now() - Duration::from_millis(130));
                let mid = s.summary_dock_of(&a, wide);
                assert!(mid.shift < 0. && mid.shift > docked.shift && mid.narrow < docked.narrow, "{mid:?} vs {docked:?}");
                let p = crate::poses::summary_dock_progress(true, 130., 0.);
                assert!((mid.shift - docked.shift * p).abs() < 1.5, "{mid:?} at {p}");
                // At rest open: beside it, or below its measured height in a narrow column.
                s.panel.summary.coming = None;
                assert_eq!(s.summary_dock_of(&a, wide), docked);
                s.panel.summary.height = 191.;
                let narrow = crate::poses::SUMMARY_DOCK_MIN_COLUMN - 1.;
                assert_eq!(s.summary_dock_of(&a, narrow), Dock::default());
                assert_eq!(s.summary_space(&a, narrow, 800.), SummarySpace { right: 381. });
                assert_eq!(s.summary_space(&a, 740., 800.), SummarySpace::default(), "tucked: the messages keep the column");
                assert_eq!(s.summary_space(&a, wide, 800.), SummarySpace::default());
                // Held out of sight (a window-wide layer): it stays where it was, no jump.
                s.overlay = Some(json!({"kind":"usage"}));
                s.summary_reconcile(cx);
                assert_eq!(s.summary_dock_of(&a, wide), docked);
                s.overlay = None;
                s.summary_reconcile(cx);
                assert_eq!(s.summary_dock_of(&a, wide), docked, "back at rest, beside it");
                // Closed by its switch: back on the card's going, from where it stood.
                s.apply_panel_op(&a, crate::remote_tab::Change::PinSummary, cx);
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
                s.panel.summary.leaving = Some((Target { front: a.clone(), pose: Pose::NormalFull }, Instant::now() - Duration::from_millis(40)));
                s.panel.summary.dock_from = 1.;
                let going = s.summary_dock_of(&a, wide);
                assert!(going.shift < 0. && going.shift > docked.shift, "{going:?}");
                s.panel.summary.leaving = Some((Target { front: a.clone(), pose: Pose::NormalFull }, Instant::now() - Duration::from_millis(100)));
                assert_eq!(s.summary_dock_of(&a, wide), Dock::default(), "gone with the card, no step left");
                s.panel.summary.leaving = None;
                assert_eq!(s.summary_dock_of(&a, wide), Dock::default());
            });
            // Beside a panel or in the full view the composer keeps its usual place.
            for layout in [split(true), full_chat(true), full_tab(true)] {
                with(layout, |s, cx| {
                    s.summary_reconcile(cx);
                    s.panel.summary.coming = None;
                    let a = s.current.clone();
                    assert_eq!(s.summary_dock_of(&a, wide), Dock::default(), "{:?}", s.front_pose());
                });
            }
            // A Bot's chat has no Riepilogo; another chat crossing in with its panel open neither.
            with(normal(true), |s, cx| {
                s.summary_reconcile(cx);
                assert_eq!(s.summary_dock_of(&Front::here("bot").unwrap(), wide), Dock::default());
                assert_eq!(s.summary_dock_of(&Front::here("b").unwrap(), wide), Dock::default(), "b stands beside its panel");
            });
        }

        /// Sets the chat column of `pose` (sidebar closed, a 600 pt panel beside a split chat).
        fn column_at(s: &mut Shell, pose: Pose, width: f32) {
            s.frame.width = width + if pose == Pose::Split { 600. + crate::layout::DIVIDER } else { 0. };
            assert_eq!(home(s).1.chat.unwrap_or(home(s).1.workspace).w, width);
        }

        #[test]
        fn a_narrow_column_tucks_the_pin_and_floats_the_card_on_its_switch_as_a_full_tab_does() {
            use crate::remote_tab::Change;
            for layout in [split(true), full_chat(true), normal(true)] {
                with(layout, |s, cx| {
                    let a = s.current.clone();
                    s.frame.sidebar_open = false;
                    s.panel_width = Some(600.);
                    let pose = s.front_pose();
                    column_at(s, pose, 951.);
                    s.summary_reconcile(cx);
                    assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(pose));
                    assert!(!s.summary_floats(&a) && s.summary_switch_on(&a));
                    assert_eq!(s.summary_change(&a, Change::PinSummary), Change::PinSummary, "wide: the header's button is the pin");
                    // Narrow: tucked away as over a tab, the pin kept, its switch unlit.
                    column_at(s, pose, 620.);
                    s.summary_reconcile(cx);
                    assert!(s.panel.summary.target().is_none(), "{pose:?}: tucked");
                    assert!(s.activity_open(&a) && s.summary_floats(&a) && !s.summary_switch_on(&a));
                    assert_eq!(s.summary_space(&a, 620., 800.), SummarySpace::default());
                    assert_eq!(s.summary_change(&a, Change::PinSummary), Change::Summary, "narrow: the header's button is the switch");
                    // The header's (or strip's) button: the card floats over the messages, 361 wide.
                    s.apply_panel_op(&a, s.summary_change(&a, Change::PinSummary), cx);
                    assert!(s.panel.summary.transient() && s.summary_switch_on(&a));
                    let target = s.panel.summary.target().cloned().expect("floating");
                    assert_eq!(target.pose, pose);
                    let place = s.summary_place_for(&target);
                    assert_eq!(place.w, crate::poses::SUMMARY_W);
                    assert_eq!(place.max_h, s.frame.height - place.y - crate::poses::SUMMARY_BOTTOM, "not cramped: down to the window's margin");
                    assert_eq!(s.summary_space(&a, 620., 800.), SummarySpace::default(), "over the messages, taking no room");
                    // Pressed again: closed (a press on the button never closes it only to reopen it).
                    s.apply_panel_op(&a, s.summary_change(&a, Change::PinSummary), cx);
                    assert!(!s.panel.summary.transient() && s.panel.summary.target().is_none() && s.activity_open(&a));
                    // Escape or a press beside it, its page closing it: the pin is untouched.
                    s.press_summary(cx);
                    assert!(s.panel.summary.transient());
                    s.close_summary(cx);
                    assert!(!s.panel.summary.transient() && s.activity_open(&a));
                    s.press_summary(cx);
                    s.dismiss_summary(cx);
                    assert!(!s.panel.summary.transient() && s.panel.summary.target().is_none() && s.activity_open(&a));
                    // Open, then widened: the switch's card goes and the pinned one is back beside
                    // the messages. Both stand at the same place: the same opening, nothing moves.
                    s.press_summary(cx);
                    let opened = s.panel.summary.opened();
                    column_at(s, pose, 951.);
                    s.summary_reconcile(cx);
                    assert!(!s.panel.summary.transient(), "the switch's card belongs to the narrow column");
                    assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(pose));
                    assert_eq!(s.panel.summary.opened(), opened);
                    assert!(s.panel.summary.leaving.is_none());
                    // Wide, the same button is the pin again; narrow once more, nothing lingers.
                    s.press_summary(cx);
                    assert!(!s.activity_open(&a));
                    s.press_summary(cx);
                    assert!(s.activity_open(&a));
                    column_at(s, pose, 620.);
                    s.summary_reconcile(cx);
                    assert!(s.panel.summary.target().is_none() && !s.panel.summary.transient());
                    // Unpinned, a narrow column still floats the card on demand.
                    s.toggle_activity(cx);
                    s.press_summary(cx);
                    assert!(s.panel.summary.target().is_some() && !s.activity_open(&a));
                });
            }
        }

        #[test]
        fn a_divider_dragged_across_the_breakpoint_only_moves_the_card_and_never_leaves_it_behind() {
            for layout in [split(true), full_chat(true)] {
                with(layout, |s, cx| {
                    let a = s.current.clone();
                    s.frame.sidebar_open = false;
                    s.panel_width = Some(600.);
                    let pose = s.front_pose();
                    let target = Target { front: a.clone(), pose };
                    let mut widths: Vec<f32> = (0..=117).map(|i| 1200. - i as f32 * 7.).collect();
                    widths.extend((0..=117).map(|i| 381. + i as f32 * 7.));
                    widths.extend([740., 741., 740.5, 741., 381.]);
                    let mut before = None;
                    for width in widths {
                        column_at(s, pose, width);
                        s.summary_reconcile(cx);
                        assert_eq!(s.summary_place_for(&target).w, crate::poses::SUMMARY_W, "{width}: one width, never an intermediate one");
                        let fits = width >= 741.;
                        assert_eq!(s.panel.summary.target().is_some(), fits, "{width}");
                        if let Some((t, _)) = &s.panel.summary.leaving {
                            assert!(s.panel.summary.leaving_for_switch, "{width}: tucked at once, no card sliding over the messages");
                            assert_eq!(s.summary_place_for(t).w, crate::poses::SUMMARY_W);
                        }
                        if fits && before == Some(false) {
                            assert!(s.panel.summary.coming.is_none(), "{width}: lands beside the messages");
                        }
                        let space = s.summary_space(&a, width, 800.);
                        assert_eq!(space, if fits { SummarySpace { right: 381. } } else { SummarySpace::default() });
                        before = Some(fits);
                    }
                    assert!(s.activity_open(&a));
                });
            }
        }

        #[test]
        fn pinned_card_leaves_the_first_message_and_scroll_anchor_reachable() {
            use crate::timeline::list::{Item, List, PAD_TOP};
            for layout in [normal(true), split(true), full_chat(true)] {
                with_window(layout, |s, window, cx| {
                    let a = s.current.clone();
                    s.frame.sidebar_open = false;
                    s.panel_width = Some(600.);
                    s.summary_reconcile(cx);
                    let target = s.panel.summary.target().unwrap().clone();
                    let opened = s.panel.summary.opened();
                    let mut list = List::default();
                    list.replace((0..50).map(|i| Item::new(i.to_string(), 0., 46., ())).collect(), PAD_TOP);
                    list.set_viewport(800.);
                    list.pinned = false; // Reading a previous turn, away from the live tail.
                    list.scroll_to(347.);
                    let anchor = list.anchor();
                    for width in [951., 733., 360., 380., 381., 468., 500., 620., 740., 741., 1034., 1035., 1036., 381.] {
                        s.frame.width = width + if target.pose == Pose::Split { 600. + crate::layout::DIVIDER } else { 0. };
                        let r = home(s).1;
                        let column = r.chat.unwrap_or(r.workspace);
                        assert_eq!(column.w, width);
                        s.summary_reconcile(cx);
                        if width < 741. {
                            // Tucked away as over a tab at full view: no card, the pin untouched.
                            assert!(s.panel.summary.target().is_none(), "tucked at {width} pt");
                            assert!(s.panel.summary.leaving.is_none() || s.panel.summary.leaving_for_switch, "gone at once, never sliding over the messages");
                        } else {
                            assert_eq!(s.panel.summary.target(), Some(&target), "back beside the messages at {width} pt");
                        }
                        assert!(s.activity_open(&a));
                        for height in [128., 1900., 128.] {
                            s.panel.summary.height = height;
                            let mut p = crate::column::ColumnPlace::home(column, 0., 1.);
                            p.underlap = 50.;
                            s.place_column(std::ptr::null_mut(), &a, p);
                            let _ = s.native_column_footers(window, cx);
                            let area = s.column.areas.pop().unwrap();
                            let card = s.summary_place_for(&target);
                            assert_eq!(card.x + card.w, column.x + width - 10.);
                            let shown = height.min(card.max_h);
                            let foot = s.composer.footer_height(&a).unwrap_or_default();
                            let room = column.h - foot;
                            assert_eq!(area.timeline.y + area.timeline.h, column.y + room);
                            assert_eq!(area.timeline, area.clip);
                            assert_eq!(area.home_timeline, area.timeline);
                            assert_eq!(s.column_timeline_size(&a, p.size), (area.timeline.w, area.timeline.h));
                            list.set_viewport(area.timeline.h);
                            assert_eq!(list.anchor(), anchor);
                            // Its one width, whatever the column: a drag only moves it.
                            assert_eq!(card.w, 361f32.min(width - 20.));
                            if width < 741. {
                                // The whole column, its whole height and its fade under the header.
                                assert_eq!(area.timeline.w, width);
                                assert_eq!(area.timeline.y, column.y);
                                assert_eq!(area.underlap, 50.);
                                assert_eq!(card.max_h, s.frame.height - card.y - crate::poses::SUMMARY_BOTTOM, "floating, as over a tab: down to the window's margin");
                            } else {
                                assert_eq!(card.w, 361.);
                                assert_eq!(area.timeline.y, column.y, "the card must not clip the whole conversation");
                                assert_eq!(area.underlap, 50.);
                                if width >= 1035. && target.pose == Pose::NormalFull {
                                    assert_eq!(area.timeline.w, width, "the wide dock already moves the rows");
                                } else {
                                    assert!(area.timeline.w >= crate::layout::CHAT_MIN);
                                    assert_eq!(area.timeline.x + area.timeline.w, card.x - 10.);
                                    assert!(card.y + shown <= column.y + room - 10.);
                                }
                            }
                            assert!(s.activity_open(&a));
                        }
                    }
                    // Same pin, same chat: the opening a narrow column tucked away comes back as it was.
                    assert!(s.panel.summary.opened() >= opened);
                    for _ in 0..3 {
                        s.toggle_activity(cx);
                        s.summary_reconcile(cx);
                        assert_eq!(s.summary_space(&a, 381., 600.), SummarySpace::default());
                        assert_eq!(s.summary_space(&a, 951., 600.), SummarySpace::default());
                        s.toggle_activity(cx);
                        s.summary_reconcile(cx);
                        s.panel.summary.height = 1900.;
                        assert_eq!(s.summary_space(&a, 381., 600.), SummarySpace::default());
                        assert_eq!(s.summary_space(&a, 733., 900.), SummarySpace::default());
                        assert_eq!(s.summary_space(&a, 951., 600.).right, 381.);
                    }
                    set(s, full_tab(true));
                    s.summary_reconcile(cx);
                    s.toggle_summary(cx);
                    s.panel.summary.height = 250.;
                    assert_eq!(s.summary_space(&a, 381., 600.), SummarySpace::default());
                    assert_eq!(s.summary_space(&a, 951., 600.), SummarySpace::default());
                });
            }
        }

        #[test]
        fn a_bots_chat_keeps_its_own_way_no_riepilogo_no_fade_no_hairline() {
            with(split(true), |s, cx| {
                s.current = Front::here("bot").unwrap();
                assert!(s.is_bot(&s.current));
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open(), "a Bot's chat has none, pinned or not");
                let h = home(s);
                assert_eq!(s.top_fade_of(&h.0, &h.1, &h.2, 0.), None);
                assert!(s.header_hairlines(&[h]).is_empty());
            });
        }

        #[test]
        fn the_fade_and_the_hairline_of_each_pose() {
            for (layout, fade, hairline) in [(normal(false), true, 0), (split(false), true, 1), (full_chat(false), true, 0), (full_tab(false), false, 0)] {
                with(layout, |s, _| {
                    let h = home(s);
                    let f = s.top_fade_of(&h.0, &h.1, &h.2, 0.);
                    assert_eq!(f.is_some(), fade, "{:?}", s.front_pose());
                    if s.front_pose() == Pose::FullChat {
                        assert_eq!(f, crate::poses::TopFade::below_strip(h.1.workspace));
                    } else if let Some(f) = f {
                        let c = h.1.chat.unwrap();
                        assert_eq!((f.top, f.from, f.end()), (c.y - crate::layout::HEADER, c.y - crate::layout::HEADER, c.y - crate::layout::HEADER + 63.));
                        assert_eq!((f.x, f.w), (c.x, c.w), "over the chat's column only");
                    }
                    assert_eq!(s.header_hairlines(&[h]).len(), hairline, "{:?}", s.front_pose());
                });
            }
            // The rail layout: the island's edge is the end of it, no hairline drawn over it.
            with(split(false), |s, _| {
                s.frame.rail = true;
                let h = home(s);
                let f = s.top_fade_of(&h.0, &h.1, &h.2, 0.).unwrap();
                assert_eq!(f.from, h.1.chat.unwrap().y);
                assert!(s.header_hairlines(&[h]).is_empty());
            });
        }

        #[test]
        fn the_full_view_has_no_capsule_its_riepilogo_is_the_strips_and_the_composer_card_floats_with_a_tab() {
            with(full_chat(false), |s, _| {
                let panel = s.panel_of(&s.current);
                assert_eq!(s.front_pose(), Pose::FullChat);
                assert_eq!(panel.place_for(&s.current), ChatPlace::Column);
                let controls = crate::panel::controls::controls(&panel, s.panel_caps(&s.current, &panel));
                let summary = controls.iter().find(|c| c.act == Act::Summary).expect("the Riepilogo at the strip's end");
                assert_eq!((summary.spot, summary.change.clone(), summary.id), (Spot::End, crate::remote_tab::Change::PinSummary, "tools-env"));
                assert!(!controls.iter().any(|c| c.act == Act::Pin), "nothing floats: no capsule's pin");
                let end: Vec<Act> = controls.iter().filter(|c| c.spot == Spot::End).map(|c| c.act).collect();
                assert_eq!(end, [Act::Summary, Act::Fold], "Riepilogo, then «Esci», nothing after");
            });
            with(full_tab(false), |s, _| {
                let panel = s.panel_of(&s.current);
                assert_eq!(s.front_pose(), Pose::FullTab);
                assert_eq!(panel.place_for(&s.current), ChatPlace::Card, "the chat floats as its card");
                let controls = crate::panel::controls::controls(&panel, s.panel_caps(&s.current, &panel));
                let summary = controls.iter().find(|c| c.act == Act::Summary).unwrap();
                assert_eq!((summary.spot, summary.change.clone()), (Spot::End, crate::remote_tab::Change::Summary));
                let end: Vec<Act> = controls.iter().filter(|c| c.spot == Spot::End).map(|c| c.act).collect();
                assert_eq!(end, [Act::Summary, Act::Fold]);
            });
            // Back and forth: the card comes and goes with the tab in front, the Riepilogo stays at the end.
            with(full_chat(false), |s, _| {
                for (layout, card, change) in [(full_tab(false), true, crate::remote_tab::Change::Summary), (full_chat(false), false, crate::remote_tab::Change::PinSummary), (full_tab(false), true, crate::remote_tab::Change::Summary)] {
                    set(s, layout);
                    let panel = s.panel_of(&s.current);
                    assert_eq!(panel.place_for(&s.current) == ChatPlace::Card, card);
                    let controls = crate::panel::controls::controls(&panel, s.panel_caps(&s.current, &panel));
                    assert_eq!(controls.iter().find(|c| c.act == Act::Summary).map(|c| c.change.clone()), Some(change));
                }
            });
        }

        /// Where the card floats (a narrow column), the strip's and the header's Riepilogo say what
        /// they do: the card's switch («Attiva/disattiva il riepilogo»), not its pin.
        #[test]
        fn a_floating_cards_button_is_named_as_its_switch_in_the_strip_and_the_header() {
            use crate::panel::controls::{summary_tab_label, pin_tab_label, Act};
            use crate::remote_tab::Change;
            for (layout, spot) in [(full_chat(true), crate::panel::controls::Spot::End), (split(true), crate::panel::controls::Spot::Header)] {
                with(layout, |s, cx| {
                    s.frame.sidebar_open = false;
                    s.panel_width = Some(600.);
                    let front = s.current.clone();
                    let pose = s.front_pose();
                    for (width, floats) in [(951., false), (620., true)] {
                        column_at(s, pose, width);
                        s.summary_reconcile(cx);
                        assert_eq!(s.summary_floats(&front), floats);
                        let panel = s.panel_of(&front);
                        let summary = if spot == crate::panel::controls::Spot::End {
                            let plan = crate::panel::strip::plan(&panel, s.panel_caps(&front, &panel));
                            let c = plan.end.into_iter().find(|c| c.act == Act::Summary).expect("the strip's Riepilogo");
                            s.summary_control(&front, c)
                        } else {
                            let actions = crate::header::Actions::of(s, &front, &panel);
                            actions.controls.into_iter().find(|c| c.act == Act::Pin).expect("the header's Riepilogo")
                        };
                        let (change, label) = if floats { (Change::Summary, summary_tab_label()) } else { (Change::PinSummary, pin_tab_label()) };
                        assert_eq!((summary.change, summary.label), (change, label), "{pose:?} at {width}");
                    }
                });
            }
        }

        /// The pinned Riepilogo of the chat in front of the full view is opened and closed from the
        /// strip's switch; a press beside it leaves it (it is the person's pin), as before.
        #[test]
        fn at_full_view_with_the_chat_the_strips_switch_pins_and_unpins_it() {
            with(full_chat(false), |s, cx| {
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
                let front = s.current.clone();
                s.apply_panel_op(&front, crate::remote_tab::Change::PinSummary, cx);
                s.summary_reconcile(cx);
                assert_eq!(s.panel.summary.target().map(|t| t.pose), Some(Pose::FullChat));
                assert!(!s.panel.summary.transient(), "a pin, not the switch's");
                s.close_summary(cx);
                assert!(s.panel.summary.is_open(), "a press beside a pinned one leaves it");
                s.apply_panel_op(&front, crate::remote_tab::Change::PinSummary, cx);
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
            });
        }

        fn doc_ab(a: Value, b: Value) -> cadrega_core_client::WorkspaceState {
            serde_json::from_value(json!({
                "tabs":[{"id":"t1","title":"Uno","type":"media","owner":"a"},{"id":"t2","title":"Due","type":"media","owner":"b"}],
                "layouts":{"a":a,"b":b,"bot":{"open":false,"activity":false}}
            }))
            .unwrap()
        }

        fn set_ab(s: &mut Shell, a: Value, b: Value) {
            s.workspace_revision += 1;
            let revision = s.workspace_revision;
            s.workspace_receive(doc_ab(a, b), revision, None);
        }

        fn go(s: &mut Shell, to: &str, cx: &mut gpui::Context<Shell>) {
            s.current = Front::here(to).unwrap();
            s.summary_reconcile(cx);
        }

        /// Each chat independently remembers whether its Riepilogo is open or closed: toggling
        /// on chat `a` never alters `b`, and switching between them never re-triggers the entrance
        /// animation.
        #[test]
        fn each_chat_remembers_its_own_riepilogo_independently() {
            with(normal(false), |s, cx| {
                set_ab(s, normal(false), normal(false));
                s.summary_reconcile(cx);
                go(s, "b", cx);
                assert!(!s.panel.summary.is_open());
                go(s, "a", cx);
                // Opened on a: a is open, b stays strictly closed (no cross-chat overwrite).
                s.toggle_activity(cx);
                s.summary_reconcile(cx);
                assert!(s.activity_open_of("a") && s.panel.summary.is_open());
                go(s, "b", cx);
                assert!(!s.activity_open_of("b"), "b keeps its own closed state");
                assert!(!s.panel.summary.is_open());
                // Open b independently, then close a: b stays open and lands without entrance.
                s.toggle_activity(cx);
                s.summary_reconcile(cx);
                assert!(s.activity_open_of("b") && s.panel.summary.is_open());
                go(s, "a", cx);
                assert!(s.panel.summary.is_open() && s.panel.summary.coming.is_none(), "a stays open, no re-entry");
                s.dismiss_summary(cx);
                assert!(!s.activity_open_of("a") && !s.panel.summary.is_open());
                // Bot and new chat leave b's saved pin intact.
                go(s, "bot", cx);
                assert!(!s.panel.summary.is_open() && !s.activity_open_of("bot"));
                s.current = Front::new_chat();
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open());
                go(s, "b", cx);
                assert!(s.activity_open_of("b"), "b remembers its own open state");
                assert!(s.panel.summary.is_open() && s.panel.summary.coming.is_none(), "b lands directly, never re-triggers entrance");
            });
        }

        /// Swiping between two chats that both have Riepilogo open keeps it live continuously
        /// (never held/hidden during the switch), lands at b's kept height with zero re-entry,
        /// and keeps the outgoing chat's dock steady when swiping to a chat with Riepilogo closed.
        #[test]
        fn an_idle_opening_waits_only_for_its_own_facts_then_drives_frames_to_rest() {
            with(normal(false), |s, cx| {
                s.summary_reconcile(cx);
                s.toggle_activity(cx);
                s.summary_reconcile(cx);
                let owner = s.current.clone();
                let target = s.panel.summary.target().unwrap().clone();
                let place = s.summary_place_for(&target);
                s.panel.summary.facts_for("a");
                s.panel.summary.read_began = Some(Instant::now());
                assert!(!s.summary_facts_ready("a"));
                s.panel.summary.read_began = Some(Instant::now() - GIT_GRACE);
                assert!(s.summary_facts_ready("a"));
                assert!(!s.summary_facts_ready("b"), "one owner's clock cannot unblock another");
                let start = Instant::now();
                s.panel.summary.height = 191.;
                s.panel.summary.coming = Some(start);
                let reveal = s.summary_reveal(place, true, Some(start), start + Duration::from_millis(33));
                assert!(reveal.alpha > 0. && reveal.alpha < 1. && s.panel.summary.animating());
                let reveal = s.summary_reveal(place, true, Some(start), start + Duration::from_millis(300));
                assert_eq!(reveal, Reveal::OPEN);
                assert!(!s.panel.summary.animating());
                assert_eq!(s.chat_travel(&owner), (0., 1.));
                s.dismiss_summary(cx);
                assert!(s.panel.summary.animating() || crate::motion::reduced_cached());
            });
        }

        #[test]
        fn the_two_summary_positions_are_the_very_same_samples_as_the_columns() {
            with(normal(true), |s, cx| {
                set_ab(s, normal(true), normal(true));
                let a = s.current.clone();
                go(s, "b", cx);
                let time = Instant::now();
                s.switch = Some(crate::switch::Switch::new(a.clone(), -1., 37., 0., time));
                for ms in [0, 8, 24, 50, 86, 100, 140, 370] {
                    let step = s.switch.as_mut().unwrap().step(time + Duration::from_millis(ms));
                    assert_eq!(s.chat_travel(&a), (step.gone, step.gone_opacity));
                    assert_eq!(s.chat_travel(&s.current), (step.x, step.opacity));
                    assert_eq!(s.chat_travel(&Front::here("other").unwrap()).1, 0.);
                }
            });
        }

        #[test]
        fn a_switch_from_an_open_riepilogo_stays_open_and_lands_at_kept_height() {
            with(normal(true), |s, cx| {
                set_ab(s, normal(true), normal(true));
                s.summary_reconcile(cx);
                let a = s.panel.summary.target().cloned().unwrap();
                let w = s.summary_place_for(&a).w;
                s.panel.summary.keep_height("b", w, 377.);
                // Start switch crossing from a -> b: Riepilogo is NOT held/hidden!
                s.current = Front::here("b").unwrap();
                s.switch = Some(crate::switch::Switch::new(a.front.clone(), 1., 0., 0., Instant::now()));
                let before = s.panel.summary.opened();
                s.summary_reconcile(cx);
                assert!(s.panel.summary.is_open() && s.panel.summary.held.is_none(), "stays open during switch, never hidden");
                assert_eq!(s.chat_travel(&a.front), (0., 1.));
                assert_eq!(s.chat_travel(&s.current), (crate::switch::ENTRY, 0.));
                assert_eq!(s.panel.summary.target().map(|t| t.front.clone()), Some(Front::here("b").unwrap()));
                assert!(s.panel.summary.coming.is_none(), "lands, never re-triggers entrance");
                assert!(s.panel.summary.opened() > before, "b's own opening");
                assert_eq!(s.panel.summary.height, 377., "at b's height at once");
                // Finish switch: still open, no entrance.
                s.switch = None;
                s.summary_reconcile(cx);
                assert!(s.panel.summary.is_open() && s.panel.summary.coming.is_none());
                // Now swipe to a chat with Riepilogo closed: outgoing b stays docked while leaving,
                // the outgoing column carries its card rather than playing a drawer exit.
                set_ab(s, normal(false), normal(true));
                s.current = Front::here("a").unwrap();
                s.switch = Some(crate::switch::Switch::new(Front::here("b").unwrap(), -1., 0., 0., Instant::now()));
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open() && s.panel.summary.leaving_for_switch);
                let dock_b = s.summary_dock_of(&Front::here("b").unwrap(), 1400.);
                assert_eq!(dock_b, crate::poses::summary_dock(1400.).unwrap(), "outgoing b keeps its dock while fading out");
                assert_eq!(s.summary_dock_of(&Front::here("a").unwrap(), 1400.), crate::poses::Dock::default(), "closed a stays centered");
                // A modal layer still holds an open Riepilogo out of sight.
                s.switch = None;
                s.current = Front::here("b").unwrap();
                s.summary_reconcile(cx);
                s.overlay = Some(json!({"kind":"usage"}));
                s.summary_reconcile(cx);
                assert!(!s.panel.summary.is_open() && s.panel.summary.held.is_some());
            });
        }

        #[test]
        fn a_paired_chat_alone_in_a_wide_window_keeps_its_rows_clear_of_its_card() {
            with(normal(true), |s, cx| {
                let pin = crate::front::Pin::new(&"K".repeat(43)).unwrap();
                let key = crate::front::ChatKey::new(crate::front::Computer::Paired(pin), "m1").unwrap();
                let paired = Front::Chat(key.clone());
                s.sidebar.computers.panels.push((key, crate::remote_tab::RemotePanel { summary_pinned: true, ..Default::default() }));
                s.current = paired.clone();
                s.frame.sidebar_open = false;
                s.frame.width = 1200.;
                s.summary_reconcile(cx);
                assert_eq!(s.front_pose(), Pose::NormalFull);
                assert!(s.activity_open(&paired) && !s.summary_floats(&paired));
                let target = s.panel.summary.target().cloned().expect("pinned, beside its rows");
                let column = home(s).1.chat.unwrap_or(home(s).1.workspace);
                assert!(column.w >= crate::poses::SUMMARY_DOCK_MIN_COLUMN, "{}: past the dock's width", column.w);
                // Its rows never move aside (no dock of this Mac's)...
                assert_eq!(s.summary_dock_of(&paired, column.w), crate::poses::Dock::default());
                // ...so its reader makes room for the card instead, as in a split view.
                assert_eq!(s.summary_space(&paired, column.w, 800.), SummarySpace { right: 381. });
                let (reader, _) = s.column_timeline_size(&paired, (column.w, column.h));
                let card = s.summary_place_for(&target);
                assert!(column.x + reader + 10. <= card.x + 0.01, "rows end {} before the card at {}", column.x + reader, card.x);
                // This Mac's chat at the same width keeps its own dock.
                let a = Front::here("a").unwrap();
                assert_eq!(s.summary_space(&a, column.w, 800.), SummarySpace::default());
            });
        }

        #[test]
        fn a_paired_chats_riepilogo_is_drawn_on_its_computers_page() {
            let pin = crate::front::Pin::new(&"K".repeat(43)).unwrap();
            let key = crate::front::ChatKey::new(crate::front::Computer::Paired(pin), "m1").unwrap();
            let page = Shell::summary_page_of(&Front::Chat(key.clone()));
            assert_eq!(Some(page.clone()), crate::remote_tab::activity_name(&key));
            assert_ne!(page, ACTIVITY);
            assert_eq!(Shell::summary_page_of(&Front::here("a").unwrap()), ACTIVITY);
            // The same rules decide it for both owners.
            for pose in [Pose::NormalFull, Pose::Split, Pose::FullChat] {
                assert_eq!(wanted(&Front::Chat(key.clone()), pose, false, true, None, true).map(|t| t.pose), Some(pose));
                assert_eq!(wanted(&Front::Chat(key.clone()), pose, true, true, None, true), None);
            }
        }
    }

    #[test]
    fn a_new_owner_or_pose_lands_the_same_one_moves() {
        let a_split = Target { front: chat(A), pose: Pose::Split };
        let a_full = Target { front: chat(A), pose: Pose::FullChat };
        let b_split = Target { front: chat(B), pose: Pose::Split };
        assert_eq!(change(None, Some(&a_split), None), Change::Opens);
        assert_eq!(change(Some(&a_split), None, None), Change::Closes);
        assert_eq!(change(Some(&a_split), Some(&a_split), None), Change::Same);
        // A swipe to another pinned chat, the full view taken: lands, no entrance again.
        assert_eq!(change(Some(&a_split), Some(&b_split), None), Change::Lands);
        assert_eq!(change(Some(&a_split), Some(&a_full), None), Change::Lands);
        // Back from the Panoramica, a layer or a switch: where it was, at once.
        assert_eq!(change(None, Some(&a_split), Some(&a_split)), Change::Lands);
        // Held for a chat, landing on the next one a switch brought (a's held through the
        // pending frames, b's in front as the switch ends): it lands, no entrance again.
        assert_eq!(change(None, Some(&b_split), Some(&a_split)), Change::Lands);
        assert_eq!(change(None, Some(&b_split), Some(&a_full)), Change::Lands);
        // Nothing held, nothing shown: the switch pressed brings it in.
        assert_eq!(change(None, Some(&b_split), None), Change::Opens);
    }

    #[test]
    fn a_rounds_reads_land_in_groups_the_chats_own_first() {
        let mut facts = data::Facts { chat: A.into(), ..data::Facts::default() };
        // The chat's own: its terminals, agents and branch. The card can show with them alone.
        let own = Landed { environment: Some(Some(vec![json!({ "id": "t1", "status": "running" })])), executions: Some(Some(Vec::new())), git: Some(Some(json!({ "branch": "main" }))), ..Landed::default() };
        assert!(own.apply(&mut facts));
        assert!(facts.ready(), "ready before its pictures, pull requests or apps");
        assert_eq!((facts.media.as_ref(), facts.widgets.as_ref(), facts.apps.len()), (None, None, 0));
        // Its pictures and widgets next; then the apps' rows. Nothing asked is nothing changed.
        assert!(Landed { media: Some(Some(vec![json!({ "id": "m1", "type": "image/png" })])), widgets: Some(Some(Vec::new())), ..Landed::default() }.apply(&mut facts));
        assert!(Landed { apps: Some(Some(vec![json!({ "id": "video" })])), ..Landed::default() }.apply(&mut facts));
        assert_eq!((facts.media.as_ref().map(Vec::len), facts.apps.len()), (Some(1), 1));
        assert!(!Landed::default().apply(&mut facts), "a group with nothing in it changes nothing");
        // A read that failed leaves what was there; the environment's first, an empty answer.
        assert!(!Landed { environment: Some(None), media: Some(None), apps: Some(None), ..Landed::default() }.apply(&mut facts));
        assert_eq!(facts.environment.as_ref().map(Vec::len), Some(1));
        let mut first = data::Facts { chat: A.into(), ..data::Facts::default() };
        Landed { environment: Some(None), git: Some(None), ..Landed::default() }.apply(&mut first);
        assert_eq!(first.environment, Some(Vec::new()));
        assert!(first.ready(), "outside Git, or a core that could not say: the card shows");
    }

    #[test]
    fn each_chats_facts_and_heights_are_kept_and_the_least_recent_go_first() {
        let mut s = Summary::default();
        assert!(s.facts_for(A));
        s.facts.environment = Some(vec![json!({ "id": "a-term" })]);
        s.facts.git = Some(None);
        s.keep_height(A, 361., 412.);
        assert!(s.facts_for(B));
        assert_eq!(s.facts.chat, B);
        assert!(!s.facts.ready(), "b never read: nothing of a's");
        // Back on a: what was read for it, at once, at its height at that width only.
        assert!(s.facts_for(A));
        assert!(s.facts.ready() && s.facts.environment.as_ref().unwrap()[0]["id"] == "a-term");
        assert!(!s.facts_for(A), "the same chat: nothing changes");
        assert_eq!((s.kept_height(A, 361.), s.kept_height(A, 400.), s.kept_height(B, 361.)), (Some(412.), None, None));
        // Bounded: past KEPT chats, the least recently seen go first.
        for i in 0..KEPT + 4 {
            s.facts_for(&format!("chat-{i}"));
            s.keep_height(&format!("chat-{i}"), 361., 100.);
        }
        assert!(s.kept.len() <= KEPT && s.heights.len() <= 2 * KEPT);
        assert!(!s.kept.iter().any(|f| f.chat == A), "a, seen longest ago, went first");
        assert!(s.kept.iter().any(|f| f.chat == format!("chat-{}", KEPT + 2)));
    }
}

/// The card's window through a switch crossing: kept, hidden and taking nothing, and the next
/// chat's card put in it as the switch lands; never the card of the chat before.
#[cfg(test)]
mod parked {
    use super::*;
    use crate::helper::Helper;
    use gpui::{IntoElement, Render, TestAppContext};

    struct Host {
        shell: Entity<Shell>,
    }
    impl Render for Host {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            self.shell.update(cx, |s, cx| {
                s.summary_reconcile(cx);
                s.place_summary(cocoa::base::nil, window, cx);
            });
            gpui::div()
        }
    }

    fn model() -> crate::model::Model {
        let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
        let snapshot = json!({"conversations":[
            {"id":"a","title":"Alpha","provider":"demo","cwd":"/w/app","state":"completed","updatedAt":2},
            {"id":"b","title":"Beta","provider":"demo","cwd":"/w/site","state":"completed","updatedAt":1}
        ],"approvals":[],"defaultCwd":"/w","providers":[]});
        model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
        for (chat, branch) in [("a", "main"), ("b", "site")] {
            model.staged.insert(format!("git.summary:{chat}"), json!({ "branch": branch, "additions": 3, "deletions": 1, "files": 1 }));
            model.staged.insert(format!("environment.list:{chat}"), json!({ "resources": [] }));
            for method in ["executions.list", "media.list", "widgets.list", "pullRequests.refresh", "apps.activity"] {
                model.staged.insert(format!("{method}:{chat}"), json!([]));
            }
        }
        model
    }

    fn settle(app: &mut TestAppContext, handle: gpui::WindowHandle<Host>, shell: &Entity<Shell>) {
        for _ in 0..6 {
            handle.update(app, |_, window, _| window.refresh()).unwrap();
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            if let Some((card, ..)) = shell.read_with(app, |s, _| s.panel.summary.card_window()) {
                let _ = card.update(app, |_, window, _| window.refresh());
                app.simulate_display_frame(card);
                app.run_until_parked();
            }
        }
    }

    #[test]
    fn a_switch_crossing_reuses_the_window_but_moves_it_with_the_arriving_chat() {
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(model());
                s.frame.width = 1800.;
                s.frame.height = 900.;
                s.frame.rail = false;
                s.frame.sidebar_open = true;
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                let doc = json!({
                    "tabs":[{"id":"t1","title":"Uno","type":"media","owner":"a"},{"id":"t2","title":"Due","type":"media","owner":"b"}],
                    "layouts":{"a":{"open":true,"view":"side","active":"t1","activity":true},"b":{"open":true,"view":"side","active":"t2","activity":true}}
                });
                s.workspace_receive(serde_json::from_value(doc).unwrap(), 1, None);
                s
            });
            Host { shell }
        });
        let shell = handle.update(&mut app, |host, _, _| host.shell.clone()).unwrap();
        settle(&mut app, handle, &shell);
        shell.update(&mut app, |s, _| s.panel.summary.coming = None);
        settle(&mut app, handle, &shell);
        let (window, first, rect, alpha) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("a's card");
        assert_eq!(alpha, 1.);
        // Both summaries open at the same split position. The new one enters with b.
        shell.update(&mut app, |s, _| {
            s.current = Front::here("b").unwrap();
            s.switch = Some(crate::switch::Switch::new(Front::here("a").unwrap(), 1., 0., 0., Instant::now()));
        });
        settle(&mut app, handle, &shell);
        let (during_win, during_view, during_rect, during_alpha) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("stays visible during switch");
        assert!(during_win == window, "reuses the exact same NSWindow");
        assert!(during_view != first, "immediately swapped to b's card");
        assert_eq!(during_alpha, 0., "the next chat has not moved into view yet");
        assert!(!popover::WITHDRAWN.with(|w| w.borrow().contains(&window)));
        assert!(shell.read_with(&app, |s, _| s.panel.summary.coming.is_none()), "no entrance animation on swipe");
        assert_eq!((during_rect[0], during_rect[1], during_rect[2]), (rect[0] + crate::switch::ENTRY, rect[1], rect[2]));
        during_view.read_with(&app, |v, _| assert_eq!((v.card().chat.as_str(), v.card().branch.as_ref().map(|b| b.name.as_str())), ("b", Some("site"))));
        // Switch ends: still the same window, alpha 1, no entrance animation.
        shell.update(&mut app, |s, _| s.switch = None);
        settle(&mut app, handle, &shell);
        let (again, view, back, shown) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("b's card");
        assert!(again == window, "same NSWindow kept through switch end");
        assert!(view == during_view, "same view kept without rebuild");
        assert_eq!((back[0], back[1], back[2], shown), (rect[0], rect[1], rect[2], 1.));
        assert!(shell.read_with(&app, |s, _| s.panel.summary.coming.is_none()));
        assert!(!popover::WITHDRAWN.with(|w| w.borrow().contains(&window)));
        // A modal layer over it still withdraws the window cleanly.
        shell.update(&mut app, |s, _| s.overlay = Some(json!({ "kind": "usage" })));
        settle(&mut app, handle, &shell);
        assert!(shell.read_with(&app, |s, _| s.panel.summary.card_window().is_none()));
        assert!(popover::WITHDRAWN.with(|w| w.borrow().contains(&window)));
        app.quit();
    }

    #[test]
    fn window_sight_changed_hidden_stops_summary_polling_without_a_frame_and_restarts_when_shown() {
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(model());
                s.frame.width = 1800.;
                s.frame.height = 900.;
                s.frame.rail = false;
                s.frame.sidebar_open = true;
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                let doc = json!({
                    "tabs":[{"id":"t1","title":"Uno","type":"media","owner":"a"}],
                    "layouts":{"a":{"open":true,"view":"side","active":"t1","activity":true}}
                });
                s.workspace_receive(serde_json::from_value(doc).unwrap(), 1, None);
                s
            });
            Host { shell }
        });
        let shell = handle.update(&mut app, |host, _, _| host.shell.clone()).unwrap();
        settle(&mut app, handle, &shell);
        shell.update(&mut app, |s, _| s.panel.summary.coming = None);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(s.panel.summary.reading(), "visible window polls summary");
            assert!(s.panel.summary.facts.ready() && s.panel.summary.facts.chat == "a");
        });

        // Window becomes hidden: polling stops immediately without requiring a GPUI render frame,
        // while already-read facts remain cached for instant redisplay.
        shell.update(&mut app, |s, cx| s.window_sight_changed(false, cx));
        app.run_until_parked();
        shell.read_with(&app, |s, _| {
            assert!(!s.panel.summary.reading(), "hidden window must stop summary polling immediately");
            assert!(s.panel.summary.facts.ready() && s.panel.summary.facts.chat == "a", "cached facts are preserved");
        });

        // Window becomes visible again: next render restarts the polling loop cleanly.
        shell.update(&mut app, |s, cx| s.window_sight_changed(true, cx));
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(s.panel.summary.reading(), "visible window restarts summary polling");
            assert!(s.panel.summary.card_window().is_some());
        });
        app.quit();
    }
}

#[cfg(test)]
mod card_tests;

/// Escape with the switch's card floating, whatever holds the keyboard: the real composer field
/// (its `KeyCancel` binding) or a timeline that takes Escape as timeline/native.rs does.
#[cfg(test)]
mod escape_tests {
    use super::*;
    use crate::composer::editor::{ComposerEditor, EditorConstraints, EditorEvent, EditorStyle};
    use crate::helper::Helper;
    use gpui::{FocusHandle, Focusable, InteractiveElement, IntoElement, KeyDownEvent, ParentElement, Render, Styled, TestAppContext};
    use std::cell::RefCell;
    use std::rc::Rc;

    struct Host {
        editor: Entity<ComposerEditor>,
        timeline: FocusHandle,
        taken: Rc<RefCell<Vec<&'static str>>>,
    }

    impl Render for Host {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let taken = self.taken.clone();
            gpui::div().size_full().child(self.editor.clone()).child(
                gpui::div().id("timeline").size(gpui::px(100.)).track_focus(&self.timeline).on_key_down(move |e: &KeyDownEvent, _, cx| {
                    // As the native timeline: Escape clears its selection and goes no further.
                    if e.keystroke.key == "escape" {
                        taken.borrow_mut().push("timeline");
                        cx.stop_propagation();
                    }
                }),
            )
        }
    }

    fn editor(w: &mut Window, cx: &mut Context<ComposerEditor>) -> ComposerEditor {
        let ink = gpui::black();
        let style = EditorStyle {
            font: gpui::font("Menlo"), font_size: gpui::px(14.), line_height: gpui::px(20.), padding: gpui::px(2.), max_lines: 2,
            max_height: gpui::px(200.), text: ink, placeholder: ink, caret: ink, selection: ink, marked_underline: ink,
        };
        ComposerEditor::new("Type".into(), style, EditorConstraints { width: gpui::px(100.), max_height: gpui::px(200.), zoom: 1. }, w, cx)
    }

    #[test]
    fn escape_closes_the_floating_card_even_with_the_composer_or_the_timeline_focused() {
        let mut app = TestAppContext::single();
        app.update(|cx| cx.bind_keys(crate::composer::editor::bindings()));
        let (helper, _wire) = Helper::piped();
        let shell = app.new(|cx| Shell::new(helper, cx));
        let taken = Rc::new(RefCell::new(Vec::new()));
        let seen = taken.clone();
        let (host, cx) = app.add_window_view(move |w, cx| Host { editor: cx.new(|cx| editor(w, cx)), timeline: cx.focus_handle(), taken: seen });
        let composer_took = taken.clone();
        cx.update(|_, cx| {
            let editor = host.read(cx).editor.clone();
            editor.update(cx, |_, cx| {
                cx.subscribe_self(move |_, event, _| if matches!(event, EditorEvent::Cancel) { composer_took.borrow_mut().push("composer") }).detach();
            });
        });
        shell.update(cx, |s, _| {
            s.current = Front::here("a").unwrap();
            (s.frame.width, s.frame.height, s.frame.rail, s.frame.sidebar_open) = (900., 700., false, true);
            assert!(s.summary_floats(&s.current), "a 580 pt column: the card floats");
        });
        for (who, focus) in [("composer", 0), ("timeline", 1)] {
            cx.update(|w, cx| {
                let h = host.read(cx);
                let handle = if focus == 0 { h.editor.read(cx).focus_handle(cx) } else { h.timeline.clone() };
                handle.focus(w);
            });
            // Closed: Escape is the focused field's, as ever.
            cx.simulate_keystrokes("escape");
            assert_eq!(taken.borrow().last().copied(), Some(who), "{who}: its own Escape without the card");
            let before = taken.borrow().len();
            shell.update(cx, |s, cx| s.press_summary(cx));
            shell.read_with(cx, |s, _| assert!(s.panel.summary.transient() && s.panel.summary.escape_held()));
            cx.simulate_keystrokes("escape");
            shell.read_with(cx, |s, _| assert!(!s.panel.summary.transient() && s.panel.summary.target().is_none(), "{who}: Escape closed the floating card"));
            assert_eq!(taken.borrow().len(), before, "{who}: that Escape was the card's alone");
            cx.run_until_parked();
            shell.read_with(cx, |s, _| assert!(!s.panel.summary.escape_held(), "{who}: the keys let go with the card"));
            // A layer over everything keeps its Escape order: the card waits.
            shell.update(cx, |s, cx| {
                s.press_summary(cx);
                s.settings = Some("models".into());
            });
            cx.simulate_keystrokes("escape");
            shell.update(cx, |s, cx| {
                assert!(s.panel.summary.transient(), "{who}: Settings first");
                s.settings = None;
                s.close_summary(cx);
            });
            cx.run_until_parked();
        }
    }
}
