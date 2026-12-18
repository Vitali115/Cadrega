//! The panel's strip, its controls and the divider, as WorkspacePanel.tsx, design.css
//! (`.tools-header`, `.tool-tab`) and workspace-panel.css draw them:
//!
//! - the strip lies in the titlebar's row over the panel (over the whole workspace in the
//!   full view, where the chat's own tab and the arrow back beside the chat stand fixed at its
//!   left and only the panel's tabs scroll); its tabs take the room as Safari's tab bar does
//!   (strip_layout.rs): sharing it with their titles while there is room, then the ones not
//!   in front their icons alone and the one in front its whole title, then scrolling under
//!   "+" and a fade with the one in front kept in sight;
//! - the tab in front lies on a pill, which travels to the next one in front as the old
//!   closes to its icon and the new opens, the tabs between sliding (Safari's spring,
//!   measured: ω 26.25 rad/s, ζ 0.95, settled in about a quarter of a second); a tab
//!   come grows from nothing at its place, the others closing round a tab gone; a resize
//!   follows the pointer at once, only a title fading in or out as it crosses a threshold;
//! - the tab under the pointer in a box, hairlines between the others (gone under the pill
//!   and the box), "×" on those two when titled, a pinned tab's pin at its end; an icon tab
//!   is closed with the middle button or from its menu, and says its title in a tip when it
//!   has no card;
//! - a side chat's tab shows its chat: the Bot's face, or what it is doing (the sidebar's
//!   marks: at work, waiting for the person, ended unread), else its provider's mark;
//! - a tab is dragged to another place as the web build's `StripDrag` does it: it follows the
//!   pointer, the others make room on the Spaces spring, and the drop carries the pointer's
//!   speed into the same spring; the new order goes to the core as `tab.move`;
//! - a right click opens the tab's menu: pin, then three ways to close;
//! - the controls: the activity summary's switch (full view), full view in and out, the
//!   tabs hidden or shown beside the chat;
//! - the divider: a line the pointer grabs 4 points either side of, lit under the pointer,
//!   and the button that swaps the two sides on it, which floats over the pages.
use super::menu::{Anchor, Menu, Row};
use super::strip_layout::{ADD_AFTER, BUTTON, FADE, GAP, ICON_MIN, Laid, Place, SCROLL_END, TITLE_MIN, into_sight, lay_out};
use super::{tab_icon, tab_icon_size, tab_title};
use crate::popover::{self, Place as PopoverPlace};
use crate::sidebar::menu::{Entry, Item, Side};
use crate::sidebar::placed;
use crate::tips::{Side as TipSide, Tip, tipped};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::css::Paint;
use crate::kit::elements::{circle, paint_surface};
use crate::kit::fonts::UiFont;
use crate::kit::text::{Type, Typeset};
use crate::layout::{Regions, STRIP};
use crate::model::{CHAT_TAB, Panel};
use crate::motion::{Rect, Spring};
use crate::shell::{Resize, Shell, browser_page, tab_surface};
use super::controls::{Act, Caps, Control, new_tab_label, Spot, controls};
use crate::kit::theme::Surface;
use crate::remote_tab::Change;
use cadrega_core_client::{BotsPlace, TabKind};
use gpui::{
    AnyElement, AnyWindowHandle, Context, DispatchPhase, Div, ElementId, Hsla, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ParentElement,
    Render, ScrollDelta, ScrollWheelEvent, SharedString, Stateful, Styled, TextRun, WeakEntity, Window, canvas, div, linear_color_stop, linear_gradient, prelude::*,
    px,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// `.tools-header`: 9 in from its sides.
const PAD: f32 = 9.;

/// Where the strip's tabs begin in it (chrome.css): with the sidebar put away, a panel at the
/// column's left edge (over the whole workspace, or swapped) starts its tabs past the
/// titlebar's tools, 220 from the window's left (156 past the rail); else 9 in.
pub(crate) fn inset(sidebar_open: bool, rail: bool, full: bool, swapped: bool) -> f32 {
    match (sidebar_open, full || swapped) {
        (false, true) if rail => 156.,
        (false, true) => 220.,
        _ => PAD,
    }
}
/// Where a control `h` high stands in the strip: centred on the middle of the titlebar's row
/// (25 of its 50), the line the chat's header, the titlebar's tools and the window's lights are
/// on, so a circle of the strip and one of the header beside it begin and end at one height.
/// The rule under the strip takes nothing from it (its controls were centred in the 49 over the
/// rule, half a point above the header's).
pub(super) fn on_line(h: f32) -> f32 {
    (STRIP - h) / 2.
}

/// A tab (`.tool-tab`): a sheet of 36, the scale's control, on the strip's line (7 from its
/// top); 14 before its icon, 8 between its icon, title, "×" and pin. How wide is
/// strip_layout.rs's.
const TAB_H: f32 = 36.;
const TAB_Y: f32 = (STRIP - TAB_H) / 2.;
const TAB_LEFT: f32 = 14.;
const TAB_GAP: f32 = 8.;
/// "×": a circle of 24, the scale's button inside a row or a tab, 8 after the title; and a
/// pinned tab's pin (17 wide, 4 after "×").
const CLOSE: f32 = 24.;
const PIN: f32 = 17.;
/// After a tab's end: what leaves "×" as far from the sheet's end as from its top and its foot
/// (6), a circle in the sheet's corner rather than a box beside its edge.
const TAB_RIGHT: f32 = (TAB_H - CLOSE) / 2.;
/// A hairline of the strip, between two tabs and before its controls: 12 high, on its line.
const RULE: f32 = 12.;
/// A press on a tab becomes a drag past 4 points.
const DRAG_START: f32 = 4.;
/// How far above or below its tab the pointer pulls a tab out of the strip.
const TEAR: f32 = 24.;
/// The Spaces spring the tabs make room on (moveset/physics.ts `SPACES`), at rest within 0.2.
const SPACES: (f32, f32) = (15.8, 1.24);
/// The spring the tabs take their places on, the pill travels and the titles fade on:
/// Safari's, fitted to a recording of its bar frame by frame (a switch's travel within 0.5 %
/// at every frame; settled within a point in about a quarter of a second).
const TABS: (f32, f32) = (26.25, 0.95);
/// A tab come («+»): read off the reference's frames at 60 fps, its width against time is a
/// critically damped spring of ω ≈ 36 (48 % at the first frame, 78 % 50 ms on, whole in about
/// 150 ms). Its neighbours make room on the same spring, so its right edge and "+" hold still
/// while it widens leftward (.test-data/tab-engine-preview, `OPEN`).
const OPEN: (f32, f32) = (36., 1.);
/// The scroll that brings a tab come into sight once the tabs overflow: about 400 ms
/// (the reference's `SCROLL`).
const REVEAL: (f32, f32) = (14., 1.);
/// The divider is grabbed 4 points either side of its line; its swap button is 30 square
/// and goes 150 ms after the pointer has left both.
const GRAB: f32 = 4.;
const SWAP: f32 = 30.;
const SWAP_LINGER: Duration = Duration::from_millis(150);

impl StripState {
    /// The tab under the pointer, if one is.
    pub(crate) fn hovered(&self) -> Option<&str> {
        self.hovered.as_deref()
    }
}

/// What the strip keeps between frames.
#[derive(Default)]
pub struct StripState {
    /// How far each chat's strip is scrolled, as it rests (two show while chats cross).
    pub(crate) scroll: HashMap<String, f32>,
    /// What each strip last kept in sight (`rest_scroll`): a change scrolls the tab in front
    /// into sight.
    pub(crate) seen: HashMap<String, Seen>,
    /// Each chat's strip on its way to where its layout puts it.
    pub(crate) motion: HashMap<String, StripMotion>,
    /// The window's frames, counted: a strip not drawn in the last one starts where it rests.
    pub(crate) frame: u64,
    /// The tab under the pointer.
    hovered: Option<String>,
    press: Option<Press>,
    drag: Option<Drag>,
    /// Tabs moving to their places, by id: off where they belong by a spring.
    offsets: HashMap<String, Offset>,
    stepped: Option<Instant>,
    divider_hot: bool,
    swap_hot: bool,
    /// When the swap button goes, once the pointer has left the divider and the button.
    swap_until: Option<Instant>,
    /// Each tab's place in the chat in front's strip as it was last laid out, by id.
    places: Vec<(String, f32, f32)>,
    /// Where each title can be cut: its width to the end of each character (`cut`), by title,
    /// face and size; `CUTS` of them at most.
    cuts: RefCell<HashMap<CutKey, Rc<Cuts>>>,
    /// The tab a key last moved and when, for the checks' frame by frame.
    moved: Option<(String, Instant)>,
    /// Where the swap button was last asked to be, and for which side.
    swap_asked: Option<((f32, f32), bool)>,
    swap: Option<AnyWindowHandle>,
}

impl StripState {
    /// The drag springs of tabs that still are only (`Shell::prune`). A strip's own layout
    /// records are not touched here: `StripMotion::lay` keeps exactly the tabs it is handed
    /// each frame, including after a workspace echo.
    pub(crate) fn retain_tabs(&mut self, still: &dyn Fn(&str) -> bool) {
        self.offsets.retain(|id, _| still(id));
    }
}

/// What a panel's strip lays out (`Shell::strip`), whoever owns the panel: its scrolling tabs
/// (the panel's own, never the chat's), the one in front, the full view's fixed left zone (the
/// chat's tab and the arrow back beside it), the controls at its end (panel/controls.rs) and
/// whether the full view's way out is one of them.
pub(crate) struct Plan {
    pub ids: Vec<String>,
    pub front: Option<usize>,
    /// The full view's fixed left zone (`Spot::Lead`): the chat's tab, the arrow back beside it.
    pub lead: Vec<Control>,
    /// The chat in front of the full view: its tab, at the left, on the pill.
    pub chat_front: bool,
    pub end: Vec<Control>,
    pub exit: bool,
}

pub(crate) fn plan(panel: &Panel, caps: Caps) -> Plan {
    let all = controls(panel, caps);
    let end: Vec<Control> = all.iter().filter(|c| c.spot == Spot::End).cloned().collect();
    let lead: Vec<Control> = all.into_iter().filter(|c| c.spot == Spot::Lead).collect();
    let ids: Vec<String> = panel.tabs.iter().map(|t| t.id.clone()).collect();
    let front = panel.active.as_deref().and_then(|a| ids.iter().position(|id| id == a));
    let chat_front = panel.full && panel.active.as_deref().is_none_or(|a| a == CHAT_TAB);
    let exit = panel.full && end.iter().any(|c| c.act == Act::Fold);
    Plan { ids, front, lead, chat_front, end, exit }
}

/// The chat's tab at full view at its widest: its whole title up to here, then cut with "…".
const CHAT_MAX: f32 = 232.;
/// Its mark, the chat's bubble.
const CHAT_MARK: f32 = 18.;
/// After its title: it has no "×" to end on, and its title keeps 9 from its sheet's end.
const CHAT_RIGHT: f32 = 9.;
/// The most of the room the chat's tab takes, so the tabs between keep theirs.
const CHAT_SHARE: f32 = 0.4;
/// The arrow back beside the chat: a circle as the strip's other buttons are, its chevron.
const RESTORE: f32 = BUTTON;
const RESTORE_GLYPH: f32 = 15.;

/// The full view's fixed left zone, in the strip's points: never scrolled, whatever the tabs do.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Lead {
    /// The chat's tab: its left and width.
    pub chat: (f32, f32),
    /// Whether its title shows (else its bubble alone).
    pub titled: bool,
    /// Whether the title shows whole (else cut, and said in a tip).
    pub whole: bool,
    /// The arrow's left, when drawn.
    pub restore: Option<f32>,
    /// Where the scrolling tabs begin.
    pub end: f32,
}

/// The chat's tab with its whole title.
fn chat_natural(title_w: f32) -> f32 {
    (TAB_LEFT + CHAT_MARK + TAB_GAP + title_w + CHAT_RIGHT).ceil()
}

/// The fixed zone from `left`, out of `room` (what the tabs would have from there to the
/// controls): the chat's tab as wide as its title, up to `CHAT_MAX` and `CHAT_SHARE` of the room,
/// its title cut past that, its bubble alone in a narrow window; then the arrow, then the tabs.
pub(crate) fn lead_zone(left: f32, room: f32, title_w: f32, restore: bool) -> Lead {
    let natural = chat_natural(title_w);
    let most = CHAT_MAX.min((room * CHAT_SHARE).max(ICON_MIN)).floor();
    let (width, titled) = if natural <= most {
        (natural, true)
    } else if most >= TITLE_MIN {
        (most, true)
    } else {
        (ICON_MIN, false)
    };
    let after = left + width + GAP;
    let (restore, end) = if restore { (Some(after), after + RESTORE + 2. * GAP) } else { (None, after + GAP) };
    Lead { chat: (left, width), titled, whole: titled && natural <= width, restore, end }
}

/// One frame of a strip's geometry (`StripState::pose`), the same for every owner of a panel.
pub(crate) struct Pose {
    /// The tabs' viewport in the strip: what the controls at its end leave.
    view: Rect,
    /// Each tab's place, "+"'s, whether they overflow (strip_layout.rs).
    laid: Laid,
    /// Where each tab is drawn on its way this frame, the pill, the scroll.
    glided: Glided,
    /// Whether anything of it is still on its way: the next frame steps it on.
    moving: bool,
}

impl StripState {
    /// One frame of the strip `key`: the view its tabs lie in (what its `buttons` controls at the
    /// end leave, `exit` the width of the full view's way out), their places (strip_layout.rs),
    /// the tab in front kept in sight (`rest_scroll`) and where each tab is on its way
    /// (`StripMotion::lay`). Every owner's strip is laid out here, a local chat's and a paired
    /// Computer's alike: equal tabs and controls give equal geometry.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn pose(&mut self, key: &str, ids: &[String], front: Option<usize>, full: bool, strip_w: f32, buttons: usize, left: f32, exit: Option<f32>, natural: f32, edge_moving: bool, still: bool) -> Pose {
        let view = view_with(strip_w, buttons, left, exit.map_or(0., |w| w - BUTTON));
        let laid = lay_out(view.w, ids.len(), front, natural);
        let (scroll, jumped) = self.rest_scroll(key, front.map(|i| (ids[i].as_str(), laid.places[i])), ids.len(), view.w, &laid, edge_moving);
        let frame = self.frame;
        let motion = self.motion.entry(key.to_string()).or_default();
        let glided = motion.lay(frame, ids, front, full, &laid, scroll, jumped, still);
        let moving = motion.moving();
        Pose { view, laid, glided, moving }
    }
}

impl StripState {
    pub(crate) fn dragging(&self) -> bool {
        self.drag.is_some()
    }
    fn scroll(&self, owner: &str) -> f32 {
        self.scroll.get(owner).copied().unwrap_or(0.)
    }
    fn offset(&mut self, id: &str) -> &mut Offset {
        self.offsets.entry(id.to_string()).or_insert(Offset { target: 0., spring: Spring::new(0., 0., SPACES.0, SPACES.1) })
    }
    /// A tab's drag spring, where it is now.
    fn shift(&self, id: &str) -> f32 {
        self.offsets.get(id).map_or(0., Offset::at)
    }

    /// A title's widths, shaped once in the face it is drawn in and kept while it lasts.
    fn cuts(&self, window: &Window, title: &str, italic: bool, font: UiFont) -> Rc<Cuts> {
        self.cuts_with(title, italic, font, || Cuts::new(window, title, italic, font))
    }

    /// `cuts`, measured by `measure` when the title has not been in that face and size: a
    /// change of font (Settings › Appearance) measures again. At most `CUTS` titles are kept:
    /// past that the cache starts again.
    fn cuts_with(&self, title: &str, italic: bool, font: UiFont, measure: impl FnOnce() -> Cuts) -> Rc<Cuts> {
        let mut all = self.cuts.borrow_mut();
        let key = CutKey { title: title.to_string(), italic, font, size: Type::TAB.size.to_bits() };
        if let Some(cuts) = all.get(&key) {
            return cuts.clone();
        }
        if all.len() >= CUTS {
            all.clear();
        }
        let cuts = Rc::new(measure());
        all.insert(key, cuts.clone());
        cuts
    }

    /// A title's whole width.
    fn whole(&self, window: &Window, title: &str, italic: bool, font: UiFont) -> f32 {
        self.cuts(window, title, italic, font).whole
    }

    /// A title cut to `room` as Chromium's `text-overflow: ellipsis` cuts it: whole characters,
    /// then "…". The title is shaped once, so a tab whose width moves every frame costs a
    /// lookup, and a new line only where the cut moves.
    fn cut(&self, window: &Window, title: &str, room: f32, italic: bool, font: UiFont) -> String {
        let cuts = self.cuts(window, title, italic, font);
        if cuts.whole <= room {
            return title.to_string();
        }
        // The longest start that fits with the ellipsis after it.
        let fits = cuts.ends.partition_point(|&(_, x)| x + cuts.ellipsis <= room);
        let end = if fits == 0 { 0 } else { cuts.ends[fits - 1].0 };
        format!("{}…", &title[..end])
    }

    /// The scroll a chat's strip rests at, and whether it moved for another tab in front or a
    /// tab more or fewer (that moves on the tabs' spring; anything else at once, as a divider
    /// dragged). The tab in front is brought into sight when it changes, when the number of
    /// tabs does, and when the geometry does: the view's width (the divider, the window), the
    /// front tab's place or width (a page's title come as it loads). A scroll made by hand
    /// stays while the geometry does, and past that while the front tab stays in sight. Not
    /// while the panel's edge moves (`edge_moving`), the strip as narrow as the part shown.
    fn rest_scroll(&mut self, owner: &str, front: Option<(&str, Place)>, count: usize, view: f32, laid: &Laid, edge_moving: bool) -> (f32, bool) {
        let mut scroll = self.scroll(owner);
        let mut jumped = false;
        let hundredths = |v: f32| (v * 100.).round() as i64;
        let seen = Seen {
            front: front.map(|(id, _)| id.to_string()),
            count,
            geometry: [hundredths(view), front.map_or(0, |(_, p)| hundredths(p.left)), front.map_or(0, |(_, p)| hundredths(p.width))],
        };
        if !edge_moving && self.seen.get(owner) != Some(&seen) {
            let picked = self.seen.get(owner).is_none_or(|was| was.front != seen.front || was.count != seen.count);
            if let Some((_, place)) = front {
                let to = into_sight(scroll, place, view, SCROLL_END);
                jumped = picked && to != scroll;
                scroll = to;
            }
            self.seen.insert(owner.to_string(), seen);
        }
        scroll = scroll.clamp(0., laid.max_scroll(view));
        self.scroll.insert(owner.to_string(), scroll);
        (scroll, jumped)
    }

    /// The tabs' springs a step on, once a frame (`Shell::step_strip`); whether a frame more is
    /// wanted. Out of sight (`sight` false and no tab held or dragged) what moved is where it
    /// was going and no frame is asked.
    fn step(&mut self, now: Instant, sight: bool) -> bool {
        let in_sight = sight || self.press.is_some() || self.drag.is_some();
        let dt = self.stepped.map_or(0., |t| now.duration_since(t).as_secs_f32().min(0.05));
        if dt == 0. && self.stepped.is_some() {
            return false;
        }
        self.stepped = Some(now);
        for offset in self.offsets.values_mut() {
            offset.spring.step(dt);
        }
        let mut gliding = false;
        for motion in self.motion.values_mut() {
            gliding |= motion.step(dt);
            if !in_sight {
                motion.settle();
            }
        }
        if !in_sight {
            gliding = false;
            for offset in self.offsets.values_mut() {
                offset.spring.x = 0.;
                offset.spring.v = 0.;
            }
        }
        if let Some((id, since)) = &self.moved {
            match self.offsets.get(id) {
                Some(offset) => crate::motion::dump("tabmove", *since, offset.at()),
                None => self.moved = None,
            }
        }
        self.offsets.retain(|_, o| !(o.target == 0. && o.resting()));
        if (!self.offsets.is_empty() || self.drag.is_some() || gliding) && in_sight {
            true
        } else {
            self.stepped = None;
            false
        }
    }
}

/// Whether a tab drawn at `x` (in the view), `width` wide, shows in a view whose tabs end at
/// `end`: its width, or "+"'s left once "+" stands over the scrolling tabs.
fn in_view(x: f32, width: f32, end: f32) -> bool {
    x < end && x + width > 0.
}

/// Which tabs show: those in view and the one being dragged. Only those are built with their
/// marks: a mark out of sight must not ask for frames (a chat at work's dots, `run_dots`).
fn shown(xs: &[f32], widths: &[f32], end: f32, lifted: Option<usize>) -> Vec<bool> {
    xs.iter().zip(widths).enumerate().map(|(i, (&x, &w))| Some(i) == lifted || in_view(x, w, end)).collect()
}

/// The tabs a press on `id` drags among (the pinned ones, or the chat's own), and its place there.
fn drag_group(slots: &[Slot], id: &str) -> Option<(Vec<Slot>, usize)> {
    let me = slots.iter().find(|s| s.id == id)?;
    let group: Vec<Slot> = slots.iter().filter(|s| s.pinned == me.pinned).cloned().collect();
    let index = group.iter().position(|s| s.id == id)?;
    Some((group, index))
}

/// Where the tab at `index` of its group lands, dragged `dx` from its place: past each tab
/// whose middle its middle has passed.
fn drag_target(group: &[Slot], index: usize, dx: f32) -> usize {
    let me = &group[index];
    let centre = me.left + me.width / 2. + dx;
    group.iter().filter(|s| s.id != me.id && s.left + s.width / 2. < centre).count().min(group.len() - 1)
}

/// How far each other tab of the group moves to make room for the dragged one landing at
/// `target`: by the dragged tab's width, whatever its own (the one in front is wider).
fn room_shifts(group: &[Slot], index: usize, target: usize) -> Vec<(String, f32)> {
    let step = group[index].width + GAP;
    group
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != index)
        .map(|(i, s)| {
            let shift = if i > index && i <= target {
                -step
            } else if i < index && i >= target {
                step
            } else {
                0.
            };
            (s.id.clone(), shift)
        })
        .collect()
}

/// The group in its new order once the dragged tab lands, each tab with its new left: each as
/// wide as it was.
fn dropped(group: &[Slot], index: usize, target: usize) -> Vec<(Slot, f32)> {
    let mut order: Vec<Slot> = group.to_vec();
    let moved = order.remove(index);
    order.insert(target, moved);
    let mut left = group[0].left;
    order
        .into_iter()
        .map(|slot| {
            let at = left;
            left += slot.width + GAP;
            (slot, at)
        })
        .collect()
}

/// What a title's widths were measured in: its face and size.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CutKey {
    title: String,
    italic: bool,
    font: UiFont,
    size: u32,
}

/// The titles whose widths are kept.
const CUTS: usize = 512;

/// What a chat's strip last kept in sight: the tab in front, how many tabs, and the geometry
/// (the view's width, the front tab's left and width, in hundredths of a point).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Seen {
    front: Option<String>,
    count: usize,
    geometry: [i64; 3],
}

/// A title's width to the end of each of its characters, and the ellipsis's.
struct Cuts {
    ends: Vec<(usize, f32)>,
    whole: f32,
    ellipsis: f32,
}

impl Cuts {
    fn new(window: &Window, title: &str, italic: bool, font: UiFont) -> Cuts {
        let shape = |text: &str| {
            let mut f = gpui::font(font.family(Type::TAB.tracking));
            f.weight = Type::TAB.weight;
            f.fallbacks = font.fallbacks();
            if italic {
                f.style = gpui::FontStyle::Italic;
            }
            let run = TextRun { len: text.len(), font: f, color: Hsla::default(), background_color: None, underline: None, strikethrough: None };
            window.text_system().shape_line(text.to_string().into(), px(Type::TAB.size), &[run], None)
        };
        let line = shape(title);
        let ends = title.char_indices().map(|(i, c)| i + c.len_utf8()).map(|end| (end, f32::from(line.x_for_index(end)))).collect();
        Cuts { ends, whole: f32::from(line.width), ellipsis: f32::from(shape("…").width) }
    }
}

/// A tab's place along the strip, from the tabs' start, before scrolling.
#[derive(Clone, Debug)]
struct Slot {
    id: String,
    left: f32,
    width: f32,
    pinned: bool,
}

/// A press on a tab, until it is let go: where, and the strip as it was then.
struct Press {
    owner: String,
    id: String,
    x: f32,
    scroll: f32,
    slots: Vec<Slot>,
    /// The tab on screen, to tell a click from a press let go elsewhere.
    rect: Rect,
}

/// A tab being dragged: how far, the pointer's recent travel (for its speed), its place
/// among those it moves among (the pinned ones, or the chat's own), and where it would land.
struct Drag {
    id: String,
    dx: f32,
    samples: Vec<(Instant, f32)>,
    index: usize,
    target: usize,
    group: Vec<Slot>,
}

/// A spring towards a target.
#[derive(Clone, Copy)]
struct Offset {
    target: f32,
    spring: Spring,
}

impl Offset {
    fn at(&self) -> f32 {
        self.target + self.spring.x
    }
    fn to(&mut self, target: f32) {
        let at = self.at();
        self.target = target;
        self.spring.x = at - target;
    }
    fn resting(&self) -> bool {
        self.spring.resting(0.2)
    }
}

/// A value on the tabs' spring (`TABS`): drawn at `to` and what of the spring is left.
#[derive(Clone, Copy, Debug)]
struct Glide {
    to: f32,
    spring: Spring,
}

impl Glide {
    fn rest(at: f32) -> Glide {
        Glide { to: at, spring: Spring::new(0., 0., TABS.0, TABS.1) }
    }
    /// Set off from `at` to where it rests, on the spring `(ω, ζ)`.
    fn go_on_from(&mut self, at: f32, (w, z): (f32, f32)) {
        self.spring = Spring::new(at - self.to, 0., w, z);
    }
    fn at(&self) -> f32 {
        self.to + self.spring.x
    }
    /// To `to` from where it is now, at its speed.
    fn go(&mut self, to: f32) {
        let at = self.at();
        self.to = to;
        self.spring.x = at - to;
    }
    /// The same, on the spring `(ω, ζ)`.
    fn go_on(&mut self, to: f32, (w, z): (f32, f32)) {
        (self.spring.w, self.spring.z) = (w, z);
        self.go(to);
    }
    /// To `to` at once, whatever is still moving carried along with it: a place that follows
    /// the pointer.
    fn follow(&mut self, to: f32) {
        self.to = to;
    }
    fn step(&mut self, dt: f32, eps: f32) -> bool {
        if self.spring.x == 0. && self.spring.v == 0. {
            return false;
        }
        self.spring.step(dt);
        if self.spring.resting(eps) {
            (self.spring.x, self.spring.v) = (0., 0.);
            return false;
        }
        true
    }
    fn settle(&mut self) {
        (self.spring.x, self.spring.v) = (0., 0.);
    }
}

/// A tab on its way: its left and width (from the tabs' start) and how much of its title shows.
#[derive(Clone, Copy, Debug)]
pub(crate) struct TabGlide {
    left: Glide,
    width: Glide,
    title: Glide,
}

/// A chat's strip on its way to its layout: each tab, the pill under the one in front, the scroll.
#[derive(Default)]
pub(crate) struct StripMotion {
    tabs: HashMap<String, TabGlide>,
    scroll: Option<Glide>,
    /// What was last laid out: the tabs in order, the one in front, the view.
    order: Vec<String>,
    front: Option<String>,
    full: bool,
    /// The frame it was last drawn in.
    frame: u64,
}

/// Where a chat's strip draws its tabs this frame.
struct Glided {
    /// Each tab's left (from the tabs' start), width, and its title's share (0 to 1).
    tabs: Vec<(f32, f32, f32)>,
    /// The pill's left and right.
    pill: Option<(f32, f32)>,
    scroll: f32,
}

impl StripMotion {
    /// Each spring a step on; whether any still moves.
    fn step(&mut self, dt: f32) -> bool {
        let mut moving = false;
        // At rest within a quarter of a point (half a pixel on a Retina screen: the tabs are
        // drawn on its pixels, so nothing finer shows), a title within 1 % of its share, the
        // pill within a thousandth of its way.
        for g in self.tabs.values_mut() {
            moving |= g.left.step(dt, 0.25);
            moving |= g.width.step(dt, 0.25);
            moving |= g.title.step(dt, 0.01);
        }
        if let Some(s) = &mut self.scroll {
            moving |= s.step(dt, 0.25);
        }
        moving
    }
    /// Whether anything of it is still on its way.
    fn moving(&self) -> bool {
        let off = |g: &Glide| g.spring.x != 0. || g.spring.v != 0.;
        self.tabs.values().any(|g| off(&g.left) || off(&g.width) || off(&g.title)) || self.scroll.as_ref().is_some_and(off)
    }
    fn settle(&mut self) {
        for g in self.tabs.values_mut() {
            g.left.settle();
            g.width.settle();
            g.title.settle();
        }
        if let Some(s) = &mut self.scroll {
            s.settle();
        }
    }

    /// The strip laid out anew this frame: each spring to its new place. A tab come, gone or
    /// brought in front, or the view changed, moves everything there on the tabs' spring; a
    /// strip only narrower or wider (a divider or the window dragged), or reordered (the drag's
    /// own springs carry that), follows at once. Titles always fade. `still`: everything at
    /// once (Reduce Motion, a strip not drawn in the last frame).
    #[allow(clippy::too_many_arguments)]
    fn lay(&mut self, frame: u64, ids: &[String], front: Option<usize>, full: bool, laid: &Laid, scroll: f32, jumped: bool, still: bool) -> Glided {
        let still = still || self.frame + 1 < frame || self.order.is_empty();
        self.frame = frame;
        // A new panel tab: everything makes room on
        // its spring, and the scroll brings it into sight on the reveal's.
        let came = !still && ids.iter().any(|id| !self.tabs.contains_key(id));
        let spring = if came { OPEN } else { TABS };
        let front_id = front.map(|i| ids[i].clone());
        let same = self.order.len() == ids.len() && self.front == front_id && self.full == full && {
            let (mut a, mut b) = (self.order.clone(), ids.to_vec());
            a.sort();
            b.sort();
            a == b
        };
        // Where the tab before each one ends now, for a tab come to grow from.
        let mut before_end = -GAP;
        for (i, id) in ids.iter().enumerate() {
            let place = laid.places[i];
            let title = if place.titled { 1. } else { 0. };
            match self.tabs.get_mut(id) {
                Some(g) if !still => {
                    if same {
                        g.left.follow(place.left);
                        g.width.follow(place.width);
                    } else {
                        g.left.go_on(place.left, spring);
                        g.width.go_on(place.width, spring);
                    }
                    g.title.go(title);
                }
                Some(g) => *g = TabGlide { left: Glide::rest(place.left), width: Glide::rest(place.width), title: Glide::rest(title) },
                None if still => {
                    self.tabs.insert(id.clone(), TabGlide { left: Glide::rest(place.left), width: Glide::rest(place.width), title: Glide::rest(title) });
                }
                None => {
                    let at = before_end + GAP;
                    let mut left = Glide::rest(place.left);
                    left.go_on_from(at, OPEN);
                    let mut width = Glide::rest(place.width);
                    width.go_on_from(0., OPEN);
                    self.tabs.insert(id.clone(), TabGlide { left, width, title: Glide::rest(title) });
                }
            }
            let g = &self.tabs[id];
            before_end = g.left.at() + g.width.at();
        }
        self.tabs.retain(|id, _| ids.contains(id));
        self.order = ids.to_vec();
        self.front = front_id;
        self.full = full;
        let pill = self.pill_rect();
        match &mut self.scroll {
            Some(s) if came && (jumped || !same) => s.go_on(scroll, REVEAL),
            Some(s) if !still && (jumped || !same) => s.go_on(scroll, TABS),
            Some(s) if !still => s.follow(scroll),
            _ => self.scroll = Some(Glide::rest(scroll)),
        }
        Glided {
            tabs: ids.iter().map(|id| self.tabs[id]).map(|g| (g.left.at(), g.width.at().max(0.), g.title.at().clamp(0., 1.))).collect(),
            pill,
            scroll: self.scroll.map_or(scroll, |s| s.at()),
        }
    }

    /// The pill's left and right now: under the tab in front as it is. Another tab in front
    /// takes the ground at once, as the reference does (no pill dragged from the old one); the
    /// ground then goes with its tab wherever that tab goes on its own way.
    fn pill_rect(&self) -> Option<(f32, f32)> {
        let g = self.tabs.get(self.front.as_deref()?)?;
        let l = g.left.at();
        Some((l, l + g.width.at().max(0.)))
    }
}

/// The tabs' viewport, in the strip's points: what the controls at its end leave, from where
/// its tabs begin. The controls: 4 in, a hairline with 4 either side, then each button after 4.
#[cfg(test)]
fn view_of(strip_w: f32, buttons: usize, left: f32) -> Rect {
    view_with(strip_w, buttons, left, 0.)
}

/// The same with `wider` more for a control wider than a button: the full view's way out, whose
/// label normally shows in full. The tabs give it the room: they scroll first.
fn view_with(strip_w: f32, buttons: usize, left: f32, wider: f32) -> Rect {
    let controls = GAP + (GAP + 1. + GAP) + buttons as f32 * (GAP + BUTTON) + wider.max(0.);
    Rect { x: left, y: 0., w: (strip_w - left - PAD - controls).max(0.), h: STRIP - 1. }
}

/// The full view's way out. Its tooltip keeps the whole label at every width.
#[cfg(test)]
pub(crate) const EXIT_LABEL: &str = "Esci dalla visualizzazione completa";
pub(crate) fn exit_label() -> &'static str { cadrega_i18n::t("shell.panel.exitFullView") }
/// Its padding before its glyph and after its label, its glyph and the gap between.
const EXIT_LEFT: f32 = 13.;
const EXIT_RIGHT: f32 = 15.;
const EXIT_GLYPH: f32 = 18.;
const EXIT_GAP: f32 = 9.;

/// How wide the way out is for a label `label_w` wide: as high as the tab in front, its whole
/// label in it.
fn exit_width(label_w: f32) -> f32 {
    (EXIT_LEFT + EXIT_GLYPH + EXIT_GAP + label_w + EXIT_RIGHT).ceil()
}

/// The ground the way out takes under the pointer: the pill's own shape (its radius, cut to the
/// box as `paint_surface` cuts it, and its corners), filled with the hover's colour, so no
/// corner of another shape shows past the pill.
fn hover_ground(pill: &Surface, hover: Hsla) -> Surface {
    Surface { fill: Paint::Solid(hover), rim: None, border: None, edge: None, shadows: Vec::new(), radius: pill.radius }
}

/// The radius `paint_surface` draws a surface of `radius` with in a box `h` high (and wider
/// than high): the hover's, the pill's.
fn drawn_radius(radius: f32, h: f32) -> f32 {
    radius.min(h / 2.).max(0.)
}

/// The way out: the style's raised button (Fumé's rim and all, `bot_pill`), a capsule of 36 as
/// high as the tab in front, the collapsing corners and the label beside them. Under the pointer
/// its ground is the pill's own shape (`hover_ground`), never a box of another radius.
fn exit_button(id: impl Into<ElementId>, width: f32, theme: &Theme) -> Stateful<Div> {
    let (surface, corners) = (theme.bot_pill.clone(), theme.corners);
    let hover = hover_ground(&surface, theme.bot_pill_hover);
    let center = if width > TAB_H { EXIT_LEFT + EXIT_GLYPH / 2. } else { width / 2. };
    let corners_icon = icon("collapseCorners").size(px(EXIT_GLYPH)).strokes(1.45).in_button_at(width, TAB_H, center);
    div()
        .id(id)
        .group("exit-pill")
        .relative()
        .flex()
        .flex_none()
        .items_center()
        .when(width > TAB_H, |d| d.gap(px(EXIT_GAP)).pl(px(EXIT_LEFT)).pr(px(EXIT_RIGHT)))
        .when(width == TAB_H, |d| d.justify_center())
        .w(px(width))
        .h(px(TAB_H))
        .whitespace_nowrap()
        .typeset(Type::TAB, theme.font)
        .text_color(theme.tabs.active)
        .rounded(px(drawn_radius(surface.radius, TAB_H)))
        .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0())
        .child(
            div()
                .absolute()
                .inset_0()
                .invisible()
                .group_hover("exit-pill", |s| s.visible())
                .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &hover, corners, w)).absolute().inset_0()),
        )
        .child(div().relative().flex_none().child(corners_icon))
        .when(width > TAB_H, |d| d.child(div().relative().flex_none().child(exit_label())))
}

/// What a tab shows of itself, and what its whole title needs.
#[derive(Clone)]
struct Look {
    title: String,
    italic: bool,
    /// Its mark's side.
    mark: f32,
    pinned: bool,
    /// Its state, said in its tip with its title in icon form (a side chat's).
    state: Option<&'static str>,
}

impl Look {
    /// The tab with its icon, its whole title, "×" and its pin.
    fn natural(&self, title_w: f32) -> f32 {
        let end = TAB_GAP + CLOSE + if self.pinned { 4. + PIN } else { 0. };
        (TAB_LEFT + self.mark + TAB_GAP + title_w + end + TAB_RIGHT).ceil()
    }
}

/// Where a tab is drawn this frame and what it is: its left in the view, its width now and
/// at its place (`to`), its title's share (0 to 1) and whether its place shows the title, lit
/// (in front, under the pointer or dragged), in front (on the pill), dragged.
#[derive(Clone, Copy)]
struct Shape {
    x: f32,
    width: f32,
    share: f32,
    titled: bool,
    to: f32,
    lit: bool,
    front: bool,
    lifted: bool,
}

/// Where a tab's mark is: at its start beside its title, in its middle alone, and between the
/// two as its title comes and goes; on the display's pixels (`scale`), as the tab is. `width`
/// is the lesser of the tab's now and at its place: a tab closing to its icon moves its mark a
/// few points towards where it will be, never to the middle of the width it still has, and one
/// opening moves it from where its icon is, never from the middle of the width it will have.
fn mark_at(mark: f32, width: f32, share: f32, scale: f32) -> f32 {
    let alone = ((width - mark) / 2.).max(0.);
    ((alone + (TAB_LEFT - alone) * share) * scale).round() / scale
}

/// A tab's content over its box: its mark (the title, "×" and pin are added to it).
fn tab_body(mark: AnyElement, side: f32, width: f32, share: f32, scale: f32, ink: Hsla, theme: &Theme) -> Div {
    div()
        .absolute()
        .inset_0()
        .typeset(Type::TAB, theme.font)
        .text_color(ink)
        .child(div().absolute().left(px(mark_at(side, width, share, scale))).top_0().h(px(TAB_H)).flex().items_center().child(mark))
}

/// Where a tab's title goes: after its mark, as wide as the room it has now (its edge cuts it
/// as it opens), faded as its share comes and goes: in late as the tab opens, out early as it
/// closes to its icon (Safari takes it away at once).
fn title_box(mark: f32, width: f32, share: f32, titled: bool, room: f32, scale: f32) -> Div {
    div()
        .absolute()
        .left(px(mark_at(mark, width, share, scale) + mark + TAB_GAP))
        .top(px((TAB_H - Type::TAB.line) / 2.))
        .w(px(room.max(0.)))
        .h(px(Type::TAB.line))
        .overflow_hidden()
        .whitespace_nowrap()
        .opacity(if titled { share * share } else { share.powi(6) })
}

/// One of the strip's buttons (`.tools-header .icon-button`), a glyph alone: a circle of 32,
/// 1:1 (`kit::elements::circle`), as the header's actions beside it and the arrow back are. Its
/// glyph at rest and under the pointer, its ground then, the one that is on in the field's
/// surface, a circle too.
fn strip_button(id: impl Into<ElementId>, glyph: &'static str, size: f32, on: bool, theme: &Theme) -> Stateful<Div> {
    let ink = &theme.panel;
    let (rest, hover, ground) = (if on { ink.button_hover } else { ink.button }, ink.button_hover, ink.button_ground);
    let on_surface = round_surface(&ink.button_on, BUTTON);
    let corners = theme.corners;
    let glyph = match glyph {
        // The full view's corners at 22 with the 20 px glyphs' line (`.corners-glyph`).
        "expandCorners" | "collapseCorners" => icon(glyph).size(px(size)).strokes(1.45),
        _ => icon(glyph).size(px(size)),
    };
    circle(id, BUTTON)
        .relative()
        .text_color(rest)
        .when(on, |d| d.child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &on_surface, corners, w)).absolute().inset_0()))
        // An active split button still needs hover entry and exit for its glyph.
        .hover(move |s| if on { s } else { s.bg(ground).text_color(hover) })
        .child(glyph.in_button(BUTTON, BUTTON))
}

/// A surface of the strip as the ground of a circle `side` across: its corners the circle's.
pub(super) fn round_surface(surface: &Surface, side: f32) -> Surface {
    Surface { radius: side / 2., ..surface.clone() }
}

/// The arrow back beside the chat after the chat's tab at full view: the strip's circle, round
/// under the pointer, its chevron in the panel's ink.
fn restore_button(id: impl Into<ElementId>, theme: &Theme) -> Stateful<Div> {
    let ink = &theme.panel;
    let (rest, hover, ground) = (ink.button, ink.button_hover, ink.button_ground);
    circle(id, RESTORE)
        .relative()
        .text_color(rest)
        .hover(move |s| s.bg(ground).text_color(hover))
        .child(icon("chevronRight").size(px(RESTORE_GLYPH)))
}

/// The strip's ground under its tabs: the pill under the tab in front, and a hairline between
/// two tabs, 2 left of the second (`::before` at -3 of its padding box), gone where the pill or
/// a box is: the pill passes over them as it travels.
fn strip_ground(pill: Option<(f32, f32)>, xs: &[f32], boxes: &[(f32, f32)], theme: &Theme) -> Vec<AnyElement> {
    let mut out = Vec::new();
    if let Some((x, w)) = pill {
        let (surface, corners) = (theme.tab.clone(), theme.corners);
        out.push(
            div()
                .absolute()
                .left(px(x))
                .top(px(TAB_Y))
                .w(px(w))
                .h(px(TAB_H))
                .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0())
                .into_any_element(),
        );
    }
    let covered = |x: f32| pill.iter().chain(boxes.iter()).any(|&(l, w)| x >= l - 3. && x <= l + w + 3.);
    for x in xs.iter().skip(1).map(|x| x - 2.).filter(|x| !covered(*x)) {
        out.push(div().absolute().left(px(x)).top(px(on_line(RULE))).w(px(1.)).h(px(RULE)).bg(theme.panel.tab_rule).into_any_element());
    }
    out
}

/// Where "+" stands: after the last tab as it goes (`last`: its left, width and title's share),
/// or at the view's end over the strip's ground and a fade once the tabs scroll.
fn add_place(last: Option<(f32, f32, f32)>, laid: &Laid, scroll: f32, theme: &Theme, button: AnyElement) -> Div {
    let add_at = match last {
        Some((l, w, _)) if !laid.overflow => l + w + GAP + ADD_AFTER - scroll,
        _ => laid.add,
    };
    let page = theme.panel.page;
    div()
        .absolute()
        .left(px(add_at - if laid.overflow { FADE } else { 0. }))
        .top_0()
        // The strip's whole height, not the view's over its rule: "+" on the strip's line.
        .h(px(STRIP))
        .flex()
        .items_center()
        // The fade lets the pointer through to the tab under it (`pointer-events: none` on
        // `.tab-add-wrap::before`); only the "+"'s own ground keeps it.
        .when(laid.overflow, |d| {
            d.child(div().w(px(FADE)).h_full().bg(linear_gradient(90., linear_color_stop(page.opacity(0.), 0.), linear_color_stop(page, 1.))))
                .bg(gpui::transparent_black())
        })
        .child(div().h_full().flex().items_center().when(laid.overflow, |d| d.occlude().bg(page)).child(button))
}

/// A virgin tab's label: the idle tab's ink in front, fainter still behind (the prototype's
/// «non servita» tab, .test-data/tab-engine-preview).
fn virgin_ink(lit: bool, theme: &Theme) -> Hsla {
    let idle = theme.tabs.idle;
    if lit { idle } else { idle.opacity(0.7) }
}

/// The hairline before the strip's controls: 4 in from the tabs, with 4 either side.
fn controls_rule(theme: &Theme) -> AnyElement {
    div().w(px(1.)).h(px(RULE)).ml(px(2. * GAP)).mr(px(GAP)).bg(theme.panel.tab_rule).into_any_element()
}

/// A tab's "×": a circle of 24, 1:1, inside the tab's sheet, its ground under the pointer.
fn close_button(id: SharedString, theme: &Theme) -> Stateful<Div> {
    let (rest, hover_ink, ground) = (theme.panel.close, theme.panel.close_hover, theme.panel.close_ground);
    circle(id, CLOSE)
        .group("tab-close")
        .hover(move |s| s.bg(ground))
        .child(div().text_color(rest).group_hover("tab-close", move |s| s.text_color(hover_ink)).child(icon("close").size(px(14.)).strokes(2.).in_button(CLOSE, CLOSE)))
}

impl Shell {
    /// The panel's chrome for one chat: its strip, its divider, its browser row. `dx` and
    /// `opacity` are the chat's own while it crosses to or from another. One chrome for every
    /// owner of a panel: what a Computer panel (a paired chat's, or this Mac's chat with Job
    /// tabs) adds is its transport's alone, the row of its Computer's browser and the words
    /// said while its page opens.
    pub(crate) fn panel_chrome(&mut self, front: &crate::front::Front, regions: &Regions, panel: &Panel, dx: f32, opacity: f32, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        // A Computer panel's controls act on the tab they were drawn for, checked again as they
        // are pressed (remote_tab/panel.rs `remote_control`).
        let target = self.remote_target(front);
        if target.is_none() && front.local().is_none() {
            return Vec::new();
        }
        self.step_strip(window);
        let mut out = Vec::new();
        out.extend(self.strip(front, target.as_ref(), regions, panel, dx, opacity, window, cx));
        let Some(target) = target else {
            out.extend(self.divider(front, regions, panel, dx, opacity, cx));
            out.extend(self.browser_row(regions, panel, dx, opacity, window, cx));
            out.extend(self.away_notice(regions, panel, dx, opacity));
            if &self.current == front {
                self.sync_swap(regions, panel, dx, window, cx);
            }
            return out;
        };
        if let Some(body) = regions.body.filter(|_| panel.open)
            && let Some(page) = panel.active.as_deref().filter(|id| crate::remote_tab::is_browser(id)) {
            out.push(self.remote_browser_bar(front, page, body, dx, opacity, cx));
        }
        out.extend(self.divider(front, regions, panel, dx, opacity, cx));
        // Said while the tab in front's page is opening. A second Subagenti tab finds the first's
        // page ready: going from one to another says nothing.
        if let Some(body) = regions.body.filter(|_| panel.open && panel.active.as_deref() == Some(&target.tab))
            && (crate::remote_tab::is_page(&target.page) && !self.surfaces.is_ready(&target.page)
                || matches!(crate::remote_tab::parse(&target.tab), Some((crate::remote_tab::RemoteTab { kind: crate::remote_tab::Kind::Job(_), .. }, _))) && self.side_binding(front).is_none()) {
            let words = self.remote_words(front,&target.page);
            out.push(div().absolute().left(px(body.x + dx)).top(px(body.y)).w(px(body.w)).h(px(body.h))
                .flex().items_center().justify_center().opacity(opacity).text_color(self.theme.muted).child(words).into_any_element());
        }
        out
    }

    /// What a panel's owner can do beyond the panel (panel/controls.rs): a Computer panel's, or
    /// this Mac's chat's, which has a summary when it is a chat and not a Bot's.
    pub(crate) fn panel_caps(&self, front: &crate::front::Front, panel: &Panel) -> Caps {
        if self.native_panel_owner(front).is_some() {
            return Caps::native(panel);
        }
        Caps::local(self.local_chat(front).is_some_and(|c| c.bot.is_none()))
    }

    /// This Mac's chat a front is, if it is one (not a draft, not a Computer's).
    fn local_chat(&self, front: &crate::front::Front) -> Option<&cadrega_core_client::Conversation> {
        let owner = front.local().filter(|o| !crate::model::is_draft(o))?;
        self.model.as_ref()?.state.conversation(owner)
    }

    /// The chat's title as its tab at the full view's left says it: a paired chat's as its header does.
    fn chat_tab_title(&self, front: &crate::front::Front) -> String {
        if let Some((title, _)) = self.paired_header_words(front) {
            return title;
        }
        self.local_chat(front).map_or_else(|| cadrega_i18n::t("shell.sidebar.newChat").to_string(), |c| c.title.clone())
    }

    /// The tab strip of a chat's panel, whoever owns it: its tabs as their layout
    /// (strip_layout.rs) and their springs place them (`StripState::pose`), at full view after the
    /// fixed zone of the chat's tab and its arrow (`strip_lead`), "+" after the last, the controls
    /// (panel/controls.rs) at its end. This
    /// Mac's workspace's tabs are also dragged to another place, have their menu and their card;
    /// a Computer panel's (`target`) are pressed through its panel's target.
    #[allow(clippy::too_many_arguments)]
    fn strip(&mut self, front: &crate::front::Front, target: Option<&crate::remote_tab::Target>, regions: &Regions, panel: &Panel, dx: f32, opacity: f32, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        // The workspace owner whose tabs are dragged, have a menu and a card.
        let owner = front.local().filter(|_| target.is_none()).map(str::to_string);
        // Its springs and scroll: this Mac's by its owner, a paired chat's by its key.
        let key = front.local().map_or_else(|| front.text(), str::to_string);
        // The card under a hovered tab hears of the chat in front's strip only, and of none
        // while it is not drawn.
        let front_strip = &self.current == front;
        if front_strip {
            self.panel.preview.hovered = None;
        }
        let Some(strip) = regions.strip.filter(|_| panel.open) else {
            // No strip to hear the release (the panel closed under a held tab): the hold is over.
            if front_strip {
                self.strip_press_cancel(cx);
            }
            return None;
        };
        let theme = self.theme.clone();
        let visible = opacity >= crate::pano::POINTER_OPACITY;
        let caps = self.panel_caps(front, panel);
        let Plan { ids, front: front_at, lead: lead_controls, chat_front, end, exit } = plan(panel, caps);
        // Measure the exit pill before allocating the three zones.
        let exit = exit.then(|| self.strip_exit_width(panel, strip.w, end.len(), window));
        // The full view's fixed zone at the left (the chat's tab, the arrow back beside it); the
        // panel's tabs scroll in the view after it.
        let (left, lead, chat_title) = self.strip_lead(front, panel, &lead_controls, strip.w, end.len(), exit, window);
        let looks: Vec<Look> = panel.tabs.iter().map(|t| self.tab_look(t)).collect();
        // What the tab in front needs for the whole of its title.
        let natural = front_at.map_or(0., |i| looks[i].natural(self.panel.strip.whole(window, &looks[i].title, looks[i].italic, theme.font)));
        // Where the tabs are on their way to their places this frame (all at once with Reduce
        // Motion, or out of sight).
        let held = owner.is_some() && (self.panel.strip.press.is_some() || self.panel.strip.drag.is_some());
        let still = crate::motion::reduced_cached() || !(self.in_sight() || held);
        let pose = self.panel.strip.pose(&key, &ids, front_at, panel.full, strip.w, end.len(), left, exit, natural, regions.laid.is_some(), still);
        // Set off this frame: the next one steps it on.
        if pose.moving {
            window.request_animation_frame();
            self.panel.strip.stepped.get_or_insert_with(Instant::now);
        }
        let Pose { view, laid, glided, .. } = pose;
        let drawn_scroll = glided.scroll;
        if front_strip && owner.is_some() {
            self.panel.strip.places = ids.iter().zip(&laid.places).map(|(id, p)| (id.clone(), p.left, p.width)).collect();
        }

        let state = &self.panel.strip;
        let hovered = state.hovered.clone();
        let dragging = state.drag.as_ref().filter(|_| owner.is_some()).map(|d| (d.id.clone(), d.dx));
        let active = panel.active.clone();
        let front_lifted = dragging.as_ref().is_some_and(|(d, _)| active.as_deref() == Some(d.as_str()));
        // The tabs' places as a press finds them: those a drag moves among.
        let slots: Vec<Slot> = panel
            .tabs
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.id.starts_with(crate::remote_tab::PREFIX))
            .map(|(i, t)| Slot { id: t.id.clone(), left: laid.places[i].left, width: laid.places[i].width, pinned: t.pinned.unwrap_or(false) })
            .collect();
        // Where each tab is drawn in the view: on its way, scrolled, and moved by a drag; on
        // the display's pixels, so a title moving keeps its glyphs where the atlas has them.
        let scale = window.scale_factor();
        let snap = |v: f32| (v * scale).round() / scale;
        let xs: Vec<f32> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                snap(
                    glided.tabs[i].0 - drawn_scroll
                        + match &dragging {
                            Some((d, dx)) if d == id => *dx,
                            _ => state.shift(id),
                        },
                )
            })
            .collect();
        // The pill under the tab in front, moved as that tab is by a drag's room-making; the
        // dragged tab carries its own ground.
        let pill = glided.pill.filter(|_| !front_lifted).map(|(l, r)| (snap(l - drawn_scroll + active.as_deref().map_or(0., |a| state.shift(a))), r - l));
        // The pointer's tab, or the dragged one, in its box.
        let boxed = |id: &str| active.as_deref() != Some(id) && (dragging.as_ref().is_some_and(|(d, _)| d == id) || dragging.is_none() && hovered.as_deref() == Some(id));
        let boxes: Vec<(f32, f32)> = ids.iter().enumerate().filter(|(_, id)| boxed(id)).map(|(i, _)| (xs[i], glided.tabs[i].1)).collect();
        let mut tabs = strip_ground(pill, &xs, &boxes, &theme);
        let mut lifted: Option<AnyElement> = None;
        let mut hovered_rect = None;
        // What shows: the view's tabs end where "+" stands over them once they scroll.
        let widths: Vec<f32> = glided.tabs.iter().map(|t| t.1).collect();
        let lifted_at = dragging.as_ref().and_then(|(d, _)| ids.iter().position(|id| id == d));
        let shows = shown(&xs, &widths, if laid.overflow { laid.add } else { view.w }, lifted_at);
        for (i, id) in ids.iter().enumerate() {
            let (_, width, share) = glided.tabs[i];
            let x = xs[i];
            if !shows[i] {
                // Out of sight: only where a screen reader finds it, no mark nor title.
                let Some(ax) = self.strip_tab_ax(front, target, id) else { continue };
                tabs.push(div().id(SharedString::from(format!("tab-{id}"))).absolute().left(px(x)).top(px(TAB_Y)).w(px(width)).h(px(TAB_H)).child(self.accessibility.bounds(ax)).into_any_element());
                continue;
            }
            if hovered.as_deref() == Some(id.as_str()) && owner.is_some() {
                hovered_rect = Some(Rect { x: strip.x + dx + view.x + x, y: strip.y + TAB_Y, w: width, h: TAB_H });
            }
            let is_lifted = dragging.as_ref().is_some_and(|(d, _)| d == id);
            let in_front = active.as_deref() == Some(id.as_str());
            let shape = Shape { x, width, share, titled: laid.places[i].titled, to: laid.places[i].width, lit: in_front || is_lifted || boxed(id), front: in_front, lifted: is_lifted };
            let rect = Rect { x: strip.x + dx + view.x + x, y: strip.y + TAB_Y, w: width, h: TAB_H };
            let Some(element) = self.tab(front, target, &panel.tabs[i], &looks[i], shape, rect, &slots, visible, &theme, window, cx) else { continue };
            if is_lifted {
                lifted = Some(element);
            } else {
                tabs.push(element);
            }
        }

        if front_strip && owner.is_some() {
            // The card keeps inside the panel's frame, which runs to the workspace's end.
            let right = regions.workspace.x + regions.workspace.w + dx;
            self.panel.preview.room = Some(Rect { x: strip.x + dx, y: strip.y, w: right - (strip.x + dx), h: STRIP });
            self.panel.preview.hovered = hovered.clone().zip(hovered_rect).map(|(key, rect)| super::preview::Hovered { key, rect });
            // The card is placed before the strip is drawn: a frame more for it to hear of this.
            if self.panel.preview.unheard() {
                cx.notify();
            }
        }

        // "+": after the last tab as it goes, or at the view's end over the strip's ground and a
        // fade. What it opens is its owner's (`panel_press`): a new tab here, a Computer's chooser.
        let add = {
            let name = Act::Add.id(caps.names);
            let ax = target.map(|t| t.control_id(name));
            let (tip_key, anchor) = match target {
                None => (format!("tab-add:{key}"), format!("tip:tab-add:{key}")),
                Some(_) => (name.to_string(), name.to_string()),
            };
            let (f, t) = (front.clone(), target.cloned());
            let button = strip_button(ax.clone().map_or_else(|| SharedString::from(name), SharedString::from), "plus", 13., false, &theme)
                .when(target.is_some(), |d| d.child(placed(&self.sidebar.placed, name)))
                .when_some(ax, |d, ax| d.child(self.accessibility.bounds(ax)))
                .when(visible && front_strip && target.is_none(), |d| d.on_hover(cx.listener(|this, over: &bool, _, cx| {
                    if *over { this.prepare_new_tab(cx); }
                })))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(move |this, _, window, cx| {
                    if visible {
                        this.panel_press(&f, t.as_ref(), Change::Choose, &anchor, window, cx);
                    }
                }));
            tipped(button, tip_key, Tip::new(new_tab_label()), &self.sidebar.placed, cx).into_any_element()
        };
        let add = add_place(glided.tabs.last().copied(), &laid, drawn_scroll, &theme, add);

        let entity = cx.entity();
        let overflow = laid.overflow;
        if let (true, Some(since)) = (front_strip, self.chrome_since) {
            crate::motion::dump("strip", since, strip.x + dx + view.x);
        }
        // Each tab's left and width in the window, for the checks to find them (strip-scene.mjs).
        crate::motion::frame_log(|| {
            let at = strip.x + dx + view.x;
            let tabs: Vec<String> = xs.iter().zip(&glided.tabs).map(|(x, t)| format!("{:.1}+{:.1}", at + x, t.1)).collect();
            format!("  strip {} at {:.1} w {:.1} tabs {} {:?} opacity {:.2} places {}", crate::shell::short(&key), strip.x + dx, strip.w, ids.len(), laid.fit, opacity, tabs.join(" "))
        });
        // The tabs cut off where "+" stands over them once they scroll (its ground hid them
        // there): what is cut off paints nothing, and a chat at work's dots there ask for no
        // frame (`rows::dots_painted`).
        let tabs_clip = div().absolute().left_0().top_0().w(px(if laid.overflow { laid.add } else { view.w })).h(px(view.h)).overflow_hidden().children(tabs);
        let tabs_view = div()
            .id("strip-tabs")
            .absolute()
            .left(px(view.x))
            .top(px(view.y))
            .w(px(view.w))
            .h(px(view.h))
            .overflow_hidden()
            .child(tabs_clip)
            .children(lifted)
            .child(add)
            .on_scroll_wheel(cx.listener({
                let key = key.clone();
                move |this, e: &ScrollWheelEvent, _, cx| this.strip_wheel(&key, e, overflow, cx)
            }))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                if !hovered && this.panel.strip.hovered.take().is_some() {
                    cx.notify();
                }
            }));

        let controls = self.end_controls(front, target, panel, &end, exit, visible, &theme, cx);
        let lead = lead.map(|lead| self.lead_elements(front, target, &lead_controls, lead, &chat_title, chat_front, visible, &theme, window, cx)).unwrap_or_default();
        Some(
            self.strip_frame(strip, dx, opacity, &theme)
                .children(lead)
                .child(tabs_view)
                .child(div().absolute().left(px(view.x + view.w)).top_0().h(px(STRIP)).flex().items_center().children(controls))
                // A press on a tab is followed wherever the pointer goes, until it is let go
                // (listening always, so a click quicker than a frame is not lost).
                .when(front_strip && owner.is_some(), |d| {
                    d.child(
                        canvas(
                            |_, _, _| (),
                            move |_, _, window, _| {
                                let moved = entity.clone();
                                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                                    if phase == DispatchPhase::Capture {
                                        moved.update(cx, |this, cx| if crate::shell::let_go_unheard(e) { this.strip_press_cancel(cx) } else { this.strip_pointer_move(f32::from(e.position.x), f32::from(e.position.y), cx) });
                                    }
                                });
                                let up = entity.clone();
                                window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                                    if phase == DispatchPhase::Capture {
                                        up.update(cx, |this, cx| this.strip_pointer_up(f32::from(e.position.x), f32::from(e.position.y), cx));
                                    }
                                });
                            },
                        )
                        .absolute()
                        .size_0(),
                    )
                })
                .into_any_element(),
        )
    }

    /// Where a screen reader finds a tab of the strip: this Mac's by its id (shell/reading.rs), a
    /// Computer panel's by the target it is pressed through; none for a tab that panel does not have.
    fn strip_tab_ax(&self, front: &crate::front::Front, target: Option<&crate::remote_tab::Target>, id: &str) -> Option<String> {
        if front.local().is_some() {
            return if id.starts_with(crate::remote_tab::PREFIX) { self.tab_target(front, id).map(|t| t.control_id("panel-tab")) }
                else { Some(crate::shell::reading::strip_tab(id)) };
        }
        match target {
            None => Some(crate::shell::reading::strip_tab(id)),
            Some(t) if id == CHAT_TAB => Some(t.control_id("media-chat")),
            Some(_) => self.tab_target(front, id).map(|t| t.control_id("panel-tab")),
        }
    }

    /// The view's controls at the strip's end (panel/controls.rs, `Spot::End`), every owner's
    /// alike: a hairline, then beside the chat the full view and «Nascondi schede»; at full view
    /// the Riepilogo (the chat's pin with the chat in front, the switch for it with a tab) and the
    /// way out (`exit`: its width, its whole label in it), nothing after it.
    #[allow(clippy::too_many_arguments)]
    fn end_controls(&mut self, front: &crate::front::Front, target: Option<&crate::remote_tab::Target>, panel: &Panel, end: &[Control], exit: Option<f32>, visible: bool, theme: &Theme, cx: &mut Context<Self>) -> Vec<AnyElement> {
        // 4 in from the tabs, then the hairline with 4 either side.
        let mut out = vec![controls_rule(theme)];
        for c in end {
            // Where the card floats (a narrow full view of the chat) the pin is its switch.
            let c = &self.summary_control(front, c.clone());
            let ax = target.map(|t| t.control_id(c.id));
            let (size, on) = match c.act {
                Act::Summary => (15., if c.change == Change::PinSummary { self.summary_switch_on(front) } else { self.panel.summary.transient() }),
                Act::View => (22., false),
                _ => (20., !panel.full),
            };
            let id = ax.clone().map_or_else(|| SharedString::from(c.id), SharedString::from);
            let (f, t, change, anchor) = (front.clone(), target.cloned(), c.change.clone(), c.id);
            let button = match exit.filter(|_| c.act == Act::Fold) {
                Some(width) => exit_button(id, width, theme),
                None => strip_button(id, c.glyph, size, on, theme),
            }
            .ml(px(GAP))
            .occlude()
            .when(c.act == Act::Summary, |d| d.child(placed(&self.sidebar.placed, "tools-env")))
            .when_some(ax, |d, ax| d.child(self.accessibility.bounds(ax)))
            .on_click(cx.listener(move |this, _, window, cx| {
                if visible {
                    this.panel_press(&f, t.as_ref(), change.clone(), anchor, window, cx);
                }
            }));
            let tip = match c.keys {
                Some(keys) => Tip::new(c.label).keys(keys),
                None => Tip::new(c.label),
            };
            out.push(tipped(button, c.id, tip, &self.sidebar.placed, cx).into_any_element());
        }
        out
    }

    /// The strip's ground, as a local chat's: its tabs' bar, the rule under it (the island's
    /// edge stands in for it with the Bots in the rail).
    fn strip_frame(&self, strip: Rect, dx: f32, opacity: f32, theme: &Theme) -> Div {
        let p = self.frame.phase().p;
        div()
            .absolute()
            .left(px(strip.x + dx))
            .top(px(strip.y))
            .w(px(strip.w))
            .h(px(STRIP))
            .opacity(opacity)
            .border_b_1()
            .border_color(theme.tabs.rule.opacity(1. - p))
            .when_some(match &theme.tab_bar {
                Paint::Solid(c) if c.a > 0. => Some(*c),
                Paint::Vertical(stops) => Some(Paint::Vertical(stops.clone()).solid()),
                _ => None,
            }, |d, c| d.bg(c))
    }

    /// What a tab says of itself: its title (the page's own once it has one), its mark's side,
    /// and a side chat's state.
    fn tab_look(&self, tab: &cadrega_core_client::WorkspaceTab) -> Look {
        let title = browser_page(tab).and_then(|_| self.pages.get(&tab_surface(&tab.id))).map(|p| p.title.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| tab_title(tab));
        let state = self.side_chat_conversation(tab).and_then(|(c, attention, _)| (c.bot.is_none()).then(|| cadrega_sidebar::row_status(c, cadrega_sidebar::own_status(c, &attention, &cadrega_sidebar::HeldWithFront(&cadrega_sidebar::NothingHeld, self.current.local().unwrap_or_default()))).map(|s| s.label)).flatten());
        Look { title, italic: tab.file.as_ref().and_then(|f| f.preview).unwrap_or(false), mark: self.mark_side(tab), pinned: tab.pinned.unwrap_or(false), state }
    }

    /// A side chat's conversation, with the chats waiting for the person and the chats it is read
    /// among (a Bot's face is drawn from them): this Mac's, or for a Computer panel's child chat
    /// (`tab@…`) its Computer's, as that Computer's rows say them.
    fn side_chat_conversation(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<(&cadrega_core_client::Conversation, std::collections::HashSet<&str>, &[cadrega_core_client::Conversation])> {
        if tab.kind != TabKind::Chat {
            return None;
        }
        let id = &tab.chat.as_ref()?.conversation_id;
        if let Some((remote, _)) = crate::remote_tab::parse(&tab.id) {
            let entry = remote.owner.computer().pin().and_then(|pin| self.paired_entry(pin))?;
            let c = entry.rows.iter().find(|r| r.id == *id)?;
            return Some((c, entry.waiting.iter().map(String::as_str).collect(), entry.rows.as_slice()));
        }
        let model = self.model.as_ref()?;
        Some((model.state.conversation(id)?, model.attention(), model.state.conversations.as_slice()))
    }

    /// How wide a tab's mark is: a side chat's 16, the agent's arrow 14, a favicon 16, a glyph
    /// its own (`tab_icon_size`).
    fn mark_side(&self, tab: &cadrega_core_client::WorkspaceTab) -> f32 {
        if self.side_chat_conversation(tab).is_some() {
            return 16.;
        }
        let page = browser_page(tab).and_then(|_| self.pages.get(&tab_surface(&tab.id)));
        if browser_page(tab).is_some_and(|p| self.agent_pages.contains(&p)) {
            14.
        } else if page.is_some_and(|p| p.url != "about:blank" && p.favicon.is_some()) {
            16.
        } else {
            tab_icon_size(tab_icon(tab))
        }
    }

    /// A tab's mark: a side chat's chat (its Bot's face, else what it is doing as the sidebar's
    /// rows say it, else its provider's mark); a page's own favicon once it has one, and while
    /// the agent is using it, its glyph faded under Codex's arrow (WorkspacePanel's `TabGlyph`);
    /// else the tab's glyph.
    fn tab_mark(&self, tab: &cadrega_core_client::WorkspaceTab, lit: bool, scale: f32, theme: &Theme) -> AnyElement {
        let color = if lit { theme.tabs.active } else { theme.tabs.icon };
        if let Some((c, attention, all)) = self.side_chat_conversation(tab) {
            let mark: AnyElement = if c.bot.is_some() {
                crate::sidebar::bots::face(c, all, 16. * scale, theme.mode, None).into_any_element()
            } else {
                match cadrega_sidebar::row_status(c, cadrega_sidebar::own_status(c, &attention, &cadrega_sidebar::HeldWithFront(&cadrega_sidebar::NothingHeld, self.current.local().unwrap_or_default()))) {
                    Some(status) => crate::sidebar::rows::status_glyph_at(&status, &self.sidebar.marks, scale),
                    None => crate::sidebar::marks::mark(&format!("{:?}", c.running_provider.unwrap_or(c.provider)).to_lowercase(), color, 16. * scale),
                }
            };
            return div().flex().flex_none().items_center().justify_center().size(px(16. * scale)).child(mark).into_any_element();
        }
        let glyph = tab_icon(tab);
        let page = browser_page(tab).and_then(|_| self.pages.get(&tab_surface(&tab.id)));
        let favicon = page.filter(|p| p.url != "about:blank").and_then(|p| p.favicon.as_ref().map(|f| f.source.clone()));
        // Only on the page the agent is on now (`browser.agent`, packages/browser/src/
        // presence.ts): the page of its latest command in a turn still going, not since
        // gone on to another tool, not held or taken by the person.
        let agent = browser_page(tab).is_some_and(|p| self.agent_pages.contains(&p));
        let side = if agent { 14. } else if favicon.is_some() { 16. } else { tab_icon_size(glyph) };
        let mark: AnyElement = match favicon {
            Some(image) => gpui::img(image).size(px(side * scale)).rounded(px(3. * scale)).flex_none().into_any_element(),
            None => icon(glyph).size(px(side * scale)).color(color).into_any_element(),
        };
        if agent {
            div()
                .relative()
                .flex_none()
                .size(px(14. * scale))
                .child(div().opacity(0.3).child(mark))
                .child(div().absolute().inset_0().child(icon("inline/agent-arrow-halo").size(px(14. * scale)).color(theme.panel.tool_fill)))
                .child(div().absolute().inset_0().child(icon("inline/agent-arrow").size(px(14. * scale)).color(color)))
                .into_any_element()
        } else {
            mark
        }
    }

    /// One tab, whoever owns the panel: its box when the pointer's (the one in front lies on the
    /// pill), its mark, its title as far as its share and its width show it, "×" and pin. A tab of
    /// this Mac's workspace is pressed to be dragged (the strip's pointer selects it on release),
    /// has its menu and keeps a preview with a double click; a Computer panel's (`target`) is
    /// pressed through the target it was drawn for, a Job's brought in front with ⌘ or its menu.
    /// None for a tab that Computer panel does not have.
    #[allow(clippy::too_many_arguments)]
    fn tab(&self, front: &crate::front::Front, target: Option<&crate::remote_tab::Target>, tab: &cadrega_core_client::WorkspaceTab, look: &Look, shape: Shape, rect: Rect, slots: &[Slot], visible: bool, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let Shape { x, width, share, titled, to, lit, front: in_front, lifted } = shape;
        // This Mac's workspace owner, whose tabs are dragged and have their menu.
        let owner = front.local().filter(|_| !tab.id.starts_with(crate::remote_tab::PREFIX)).map(str::to_string);
        let drawn = if target.is_some() || tab.id.starts_with(crate::remote_tab::PREFIX) {
            self.tab_target(front, &tab.id)
        } else { None };
        let ax = self.strip_tab_ax(front, target, &tab.id)?;
        let ink = if lit { theme.tabs.active } else { theme.tabs.idle };
        let pinned = look.pinned;
        // Whose a pinned tab is, when another chat's (WorkspacePanel's `pinnedLabel`).
        let pin_label = match tab.owner.as_deref().filter(|o| Some(*o) != front.local()) {
            Some(o) => match self.model.as_ref().and_then(|m| m.state.conversations.iter().find(|c| c.id == o)) {
                Some(chat) => cadrega_i18n::tf("shell.panel.pinnedChat", &[("value", &(chat.title).to_string())]),
                None if crate::model::is_draft(o) => cadrega_i18n::t("shell.panel.pinnedNewChat").to_string(),
                None => cadrega_i18n::t("shell.panel.pinnedTab").to_string(),
            },
            None => cadrega_i18n::t("shell.panel.pinnedTab").to_string(),
        };
        // What fits (the stylesheet's container queries on the content box: the tab less its
        // padding): no "×" or pin under 52, a pinned tab's "×" under 81; neither on an icon.
        let parts = |width: f32| {
            let inner = width - TAB_LEFT - TAB_RIGHT;
            let close = lit && titled && inner > 51. && !(pinned && inner <= 80.);
            let pin = pinned && titled && inner > 51.;
            let end = if close { TAB_GAP + CLOSE } else { 0. } + if pin { if close { 4. + PIN } else { TAB_GAP + PIN } } else { 0. };
            (close, pin, inner - look.mark - TAB_GAP - end)
        };
        let (close, shows_pin, room) = parts(width);
        // A tab growing shows its title as it will be, cut by its edge as it opens; one
        // shrinking cuts it to what it has; one closing to its icon too, as it fades.
        let text_room = if titled { room.max(parts(to).2) } else { room };
        let surface = if lifted { Some(theme.panel.dragging.clone()) } else { (lit && !in_front).then(|| theme.tab.clone()) };
        let corners = theme.corners;
        let id = tab.id.clone();
        let (hover, middle) = (id.clone(), id.clone());
        let scroll = owner.as_deref().map_or(0., |o| self.panel.strip.scroll(o));
        let slots = slots.to_vec();
        // An icon says its title (and a side chat what it is doing) in a tip, unless its card does.
        let tip_key = format!("strip-tab:{id}");
        let tip = (!titled && !self.preview_has_card(&id)).then(|| Tip::new(match look.state {
            Some(state) => format!("{} · {state}", look.title),
            None => look.title.clone(),
        }));
        let (hover_tip, press_tip) = (tip_key.clone(), tip_key.clone());
        // Its "×": the one in front's is the panel's control (`tab-close`), the scenes' and
        // VoiceOver's; every one closes its own tab through the one door.
        let close_tip = if in_front { "tab-close".to_string() } else { format!("tab-close:{id}") };
        let close_ax = target.filter(|_| in_front).map(|t| t.control_id("tab-close"));
        let press = |change: Change| {
            let (front, target) = (front.clone(), target.cloned());
            move |this: &mut Shell, window: &mut Window, cx: &mut Context<Shell>| {
                if visible {
                    this.panel.strip.hovered = None;
                    this.panel_press(&front, target.as_ref(), change.clone(), "", window, cx);
                }
            }
        };
        let close_press = press(Change::CloseId(id.clone()));
        let middle_press = press(Change::CloseId(middle));
        let job = drawn.is_some() && crate::remote_tab::RemoteTab::for_owner(front, &id).is_some_and(|t| matches!(t.kind, crate::remote_tab::Kind::Job(_)));
        let side_chat = self.side_chat_of(tab);
        let menu_front = front.clone();
        let menu_target = drawn.clone();
        let menu_id = id.clone();
        Some(
            div()
                .id(SharedString::from(format!("tab-{id}")))
                .absolute()
                .left(px(x))
                .top(px(TAB_Y))
                .w(px(width))
                .h(px(TAB_H))
                // What it shows ends at its edges, as it opens and closes.
                .overflow_hidden()
                // Where a screen reader finds the tab (shell/reading.rs), and the scenes press it.
                .child(self.accessibility.bounds(ax))
                .child(placed(&self.sidebar.placed, &format!("panel.tab:{id}")))
                .child(placed(&self.sidebar.placed, &format!("tip:{tip_key}")))
                .when_some(surface, |d, s| d.child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &s, corners, w)).absolute().inset_0()))
                .child(
                    tab_body(self.tab_mark(tab, lit, 1., theme), look.mark, width.min(to), share, window.scale_factor(), ink, theme)
                        .when(share > 0.01 && room > 1., |d| {
                            let title = self.panel.strip.cut(window, &look.title, text_room.max(0.), look.italic, theme.font);
                            // A virgin tab's label is dimmer until it serves (its «+» says so too).
                            let virgin = crate::workspace::is_virgin(tab).then(|| virgin_ink(lit, theme));
                            d.child(title_box(look.mark, width.min(to), share, titled, room, window.scale_factor()).when(look.italic, |d| d.italic()).when_some(virgin, |d, ink| d.text_color(ink)).child(title))
                        })
                        .when(close || shows_pin, |d| {
                            d.child(
                                div()
                                    .absolute()
                                    .right(px(TAB_RIGHT))
                                    .top_0()
                                    .h(px(TAB_H))
                                    .flex()
                                    .items_center()
                                    .gap(px(TAB_GAP))
                                    .opacity(share * share)
                                    .when(close, |d| {
                                        let button = close_button(SharedString::from(format!("close-{id}")), theme)
                                            .when_some(close_ax, |d, ax| d.child(self.accessibility.bounds(ax)))
                                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                            .on_click(cx.listener(move |this, _, window, cx| close_press(this, window, cx)));
                                        d.child(tipped(button, close_tip, Tip::new(crate::panel::controls::close_label(&id)), &self.sidebar.placed, cx))
                                    })
                                    .when(shows_pin, |d| {
                                        d.child(tipped(
                                            div()
                                                .id(SharedString::from(format!("pin-{}", tab.id)))
                                                .relative()
                                                .flex()
                                                .flex_none()
                                                .items_center()
                                                .justify_center()
                                                .w(px(PIN))
                                                .h(px(CLOSE))
                                                .ml(px(if close { -4. } else { 0. }))
                                                .child(icon("cxPinFilled").size(px(17.)).color(if lit { theme.panel.pin_lit } else { theme.panel.pin })),
                                            format!("tab-pin:{}", tab.id),
                                            Tip::new(pin_label.clone()),
                                            &self.sidebar.placed,
                                            cx,
                                        ))
                                    }),
                            )
                        }),
                )
                .on_hover(cx.listener(move |this, hovered: &bool, window, cx| {
                    // An icon's tip, whatever the strip's hover does.
                    if let Some(tip) = &tip {
                        this.tip_hover(&hover_tip, tip, *hovered && this.panel.strip.drag.is_none(), window, cx);
                    }
                    let state = &mut this.panel.strip;
                    // Tabs moving under a dragged one are not under the pointer: it holds the tab.
                    if state.drag.is_some() {
                        return;
                    }
                    if *hovered && state.hovered.as_deref() != Some(hover.as_str()) {
                        state.hovered = Some(hover.clone());
                        cx.notify();
                    } else if !*hovered && state.hovered.as_deref() == Some(hover.as_str()) {
                        state.hovered = None;
                        cx.notify();
                    }
                }))
                .on_mouse_down(MouseButton::Left, {
                    let (id, owner) = (id.clone(), owner.clone());
                    cx.listener(move |this, e: &MouseDownEvent, _, cx| {
                        // A press hides its tip until the pointer leaves, as every control's (tips.rs):
                        // pressed, an icon comes in front with its title.
                        this.tip_pressed(&press_tip, cx);
                        // This Mac's tab is held: the strip's pointer drags it or selects it.
                        let Some(owner) = owner.clone() else { return };
                        if e.modifiers.platform && let Some(chat) = &side_chat {
                            this.open_started(chat, true, cx);
                            return;
                        }
                        // As in VS Code, a double click keeps a preview tab.
                        if e.click_count == 2 {
                            this.apply(vec![serde_json::json!({ "type": "file.keep", "tabId": id })], cx);
                            return;
                        }
                        this.panel.strip.press = Some(Press { owner, id: id.clone(), x: f32::from(e.position.x), scroll, slots: slots.clone(), rect });
                        cx.notify();
                    })
                })
                // The middle button closes a tab, as a browser's does: an icon's way, with its menu.
                .on_mouse_down(
                    MouseButton::Middle,
                    cx.listener(move |this, _: &MouseDownEvent, window, cx| {
                        cx.stop_propagation();
                        middle_press(this, window, cx);
                    }),
                )
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, e: &MouseDownEvent, window, cx| {
                        cx.stop_propagation();
                        this.panel.strip.hovered = None;
                        if visible {
                            this.open_tab_menu(&menu_front, menu_target.as_ref(), &menu_id, (f32::from(e.position.x), f32::from(e.position.y)), window, cx);
                        }
                    }),
                )
                // A Computer panel's tab comes in front through its target (a Job's chat with ⌘).
                .when_some(drawn, |d, pick| {
                    d.on_click(cx.listener(move |this, event: &gpui::ClickEvent, _, cx| {
                        if visible {
                            if job && event.modifiers().platform { this.bring_job_front(&pick, cx) } else { this.remote_strip_tab(&pick, cx) }
                        }
                    }))
                })
                .into_any_element(),
        )
    }

    // The inset participates in layout, so the viewport and its right
    // controls always share the same edge, including in the morph.
    fn strip_inset(&self, full: bool, swapped: bool) -> f32 {
        self.frame.between(|f| inset(f.sidebar_open, f.rail, full, swapped), |a, b, t| a + (b - a) * t)
    }

    fn strip_exit_width(&self, panel: &Panel, strip_w: f32, buttons: usize, window: &Window) -> f32 {
        let left = self.strip_inset(true, panel.swapped);
        let width = exit_width(self.panel.strip.whole(window, exit_label(), false, self.theme.font));
        let room = view_with(strip_w, buttons, left, width - BUTTON).w;
        // Reserve the fixed chat, arrow and "+" even with a wide sidebar.
        if room < ICON_MIN + RESTORE + BUTTON + 5. * GAP { TAB_H } else { width }
    }

    /// The full view's fixed left zone for `panel` (`lead_zone`), if it has one, and where the
    /// scrolling tabs begin either way; the chat's title as its tab says it.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn strip_lead(&self, front: &crate::front::Front, panel: &Panel, lead: &[Control], strip_w: f32, buttons: usize, exit: Option<f32>, window: &Window) -> (f32, Option<Lead>, String) {
        let left = self.strip_inset(panel.full, panel.swapped);
        if !lead.iter().any(|c| c.act == Act::Chat) {
            return (left, None, String::new());
        }
        let title = self.chat_tab_title(front);
        let room = view_with(strip_w, buttons, left, exit.map_or(0., |w| w - BUTTON)).w;
        let zone = lead_zone(left, room, self.panel.strip.whole(window, &title, false, self.theme.font), lead.iter().any(|c| c.act == Act::View));
        (zone.end, Some(zone), title)
    }

    /// The full view's fixed zone drawn (panel/controls.rs, `Spot::Lead`): the chat's tab, then
    /// the arrow back beside the chat, both in the strip's points, never scrolled.
    #[allow(clippy::too_many_arguments)]
    fn lead_elements(&self, front: &crate::front::Front, target: Option<&crate::remote_tab::Target>, lead: &[Control], zone: Lead, title: &str, chat_front: bool, visible: bool, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut out = Vec::new();
        for c in lead {
            match c.act {
                Act::Chat => {
                    let Some(ax) = self.strip_tab_ax(front, target, CHAT_TAB) else { continue };
                    let (f, t) = (front.clone(), target.cloned());
                    let press: Rc<dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>)> = Rc::new(move |this, window, cx| {
                        if visible {
                            this.panel_press(&f, t.as_ref(), Change::Chat, "", window, cx);
                        }
                    });
                    let menu = self.chat_tab_menu(front);
                    out.push(self.chat_tab(title, zone, chat_front, menu, ax, c.id, press, visible, theme, window, cx));
                }
                Act::View => {
                    let Some(x) = zone.restore else { continue };
                    let ax = target.map(|t| t.control_id(c.id));
                    let id = ax.clone().map_or_else(|| SharedString::from(c.id), SharedString::from);
                    let (f, t, change, anchor) = (front.clone(), target.cloned(), c.change.clone(), c.id);
                    let button = restore_button(id, theme)
                        .occlude()
                        .when_some(ax, |d, ax| d.child(self.accessibility.bounds(ax)))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            if visible {
                                this.panel_press(&f, t.as_ref(), change.clone(), anchor, window, cx);
                            }
                        }));
                    let tip = match c.keys {
                        Some(keys) => Tip::new(c.label).keys(keys),
                        None => Tip::new(c.label),
                    };
                    out.push(div().absolute().left(px(x)).top(px(on_line(RESTORE))).child(tipped(button, c.id, tip, &self.sidebar.placed, cx)).into_any_element());
                }
                _ => {}
            }
        }
        out
    }

    /// The chat's own tab at the full view's left: its bubble and its title (cut with "…" past
    /// its width, said whole in its tip), nothing else on it. On the pill while the chat is in
    /// front, in a box under the pointer. A right click opens the chat's menu (a chat that is not
    /// a Bot's: this Mac's ChatMenu, a paired chat's own rows), so nothing of its "⋯" is lost.
    /// `ax`: where a screen reader finds it; `tip_key`, its tip's; `press`, what a click does.
    #[allow(clippy::too_many_arguments)]
    fn chat_tab(&self, title: &str, zone: Lead, front: bool, menu: Option<crate::header::ChatTabMenu>, ax: String, tip_key: &'static str, press: Rc<dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>)>, visible: bool, theme: &Theme, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let (x, width) = zone.chat;
        let lit = front || self.panel.strip.hovered.as_deref() == Some(CHAT_TAB);
        let ink = if lit { theme.tabs.active } else { theme.tabs.idle };
        let (surface, corners) = (theme.tab.clone(), theme.corners);
        let room = width - TAB_LEFT - CHAT_RIGHT - CHAT_MARK - TAB_GAP;
        let share = if zone.titled { 1. } else { 0. };
        let tip = (!zone.whole).then(|| Tip::new(title.to_string()));
        let text = (zone.titled && room > 1.).then(|| self.panel.strip.cut(window, title, room, false, theme.font));
        let scale = window.scale_factor();
        div()
            .id("tab-chat")
            .child(self.accessibility.bounds(ax))
            .child(placed(&self.sidebar.placed, &format!("tip:{tip_key}")))
            .when(menu.is_some(), |d| d.child(placed(&self.sidebar.placed, "chat-menu")))
            .absolute()
            .left(px(x))
            .top(px(TAB_Y))
            .w(px(width))
            .h(px(TAB_H))
            .overflow_hidden()
            .occlude()
            .when(lit, |d| d.child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &surface, corners, w)).absolute().inset_0()))
            .child(
                tab_body(icon("chatBubble").size(px(CHAT_MARK)).color(if lit { theme.tabs.active } else { theme.tabs.icon }).into_any_element(), CHAT_MARK, width, share, scale, ink, theme)
                    .when_some(text, |d, text| d.child(title_box(CHAT_MARK, width, share, true, room, scale).child(text))),
            )
            .on_hover(cx.listener(move |this, hovered: &bool, window, cx| {
                if let Some(tip) = &tip {
                    this.tip_hover(tip_key, tip, *hovered, window, cx);
                }
                let state = &mut this.panel.strip;
                if *hovered {
                    state.hovered = Some(CHAT_TAB.to_string());
                } else if state.hovered.as_deref() == Some(CHAT_TAB) {
                    state.hovered = None;
                }
                cx.notify();
            }))
            .on_mouse_down(MouseButton::Left, cx.listener(move |this, _, _, cx| this.tip_pressed(tip_key, cx)))
            .when_some(menu, |d, menu| {
                d.on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, _: &MouseDownEvent, window, cx| {
                        cx.stop_propagation();
                        this.panel.strip.hovered = None;
                        if visible {
                            this.open_chat_tab_menu(&menu, window, cx);
                        }
                    }),
                )
            })
            .on_click(cx.listener(move |this, _, window, cx| press(this, window, cx)))
            .into_any_element()
    }

    // The strip's pointer.

    fn strip_wheel(&mut self, owner: &str, e: &ScrollWheelEvent, overflow: bool, cx: &mut Context<Self>) {
        // A strip that does not scroll is no sideways scroller: two fingers there are the
        // moveset's, as they are anywhere with ⌘.
        if e.modifiers.platform || !overflow {
            self.wheel(e, cx);
            return;
        }
        let dx = match e.delta {
            ScrollDelta::Pixels(p) => f32::from(p.x),
            ScrollDelta::Lines(l) => l.x * 40.,
        };
        cx.stop_propagation();
        if dx != 0. {
            let at = self.panel.strip.scroll(owner) - dx;
            // Clamped on the next frame, where the strip's size is known.
            self.panel.strip.scroll.insert(owner.to_string(), at.max(0.));
            cx.notify();
        }
    }

    fn strip_pointer_move(&mut self, x: f32, y: f32, cx: &mut Context<Self>) {
        let Some(press) = self.panel.strip.press.as_ref() else { return };
        // Pulled out of the strip, a browser tab goes on as a native drag of its page's
        // address (dnd.rs), back in its place here.
        let out = press.id != CHAT_TAB && (y < press.rect.y - TEAR || y > press.rect.y + press.rect.h + TEAR);
        if out {
            let id = press.id.clone();
            if self.tab_out(&id, (x, y), cx) {
                self.panel.strip.press = None;
                self.panel.strip.hovered = None;
                if let Some(drag) = self.panel.strip.drag.take() {
                    for slot in &drag.group {
                        self.panel.strip.offset(&slot.id).to(0.);
                    }
                }
                cx.notify();
                return;
            }
        }
        let Some(press) = self.panel.strip.press.as_ref() else { return };
        let dx = x - press.x + (self.panel.strip.scroll(&press.owner) - press.scroll);
        if self.panel.strip.drag.is_none() {
            if dx.abs() < DRAG_START {
                return;
            }
            // A pinned tab moves among the pinned ones, the chat's own among theirs.
            let Some((group, index)) = drag_group(&press.slots, &press.id) else { return };
            self.panel.strip.drag = Some(Drag { id: press.id.clone(), dx, samples: Vec::new(), index, target: index, group });
            self.panel.strip.hovered = None;
        }
        let state = &mut self.panel.strip;
        let drag = state.drag.as_mut().unwrap();
        drag.dx = dx;
        let now = Instant::now();
        drag.samples.push((now, dx));
        drag.samples.retain(|(t, _)| now.duration_since(*t) <= Duration::from_millis(80));
        let target = drag_target(&drag.group, drag.index, dx);
        if target != drag.target {
            drag.target = target;
            for (id, shift) in room_shifts(&drag.group, drag.index, target) {
                state.offset(&id).to(shift);
            }
        }
        cx.notify();
    }

    /// A press on a tab called off: its strip is no longer drawn, or the window never heard
    /// its release (the web's `pointercancel`, stripDrag.ts). The tab it dragged goes back to
    /// its place, those that made room too.
    fn strip_press_cancel(&mut self, cx: &mut Context<Self>) {
        let state = &mut self.panel.strip;
        let (press, drag) = (state.press.take(), state.drag.take());
        if let Some(drag) = &drag {
            let me = state.offset(&drag.id);
            me.target = 0.;
            me.spring = Spring::new(drag.dx, 0., SPACES.0, SPACES.1);
            for s in drag.group.iter().filter(|s| s.id != drag.id) {
                state.offset(&s.id).to(0.);
            }
        }
        if press.is_some() || drag.is_some() {
            cx.notify();
        }
    }

    fn strip_pointer_up(&mut self, x: f32, y: f32, cx: &mut Context<Self>) {
        let Some(press) = self.panel.strip.press.take() else { return };
        self.panel.strip.hovered = None;
        let Some(drag) = self.panel.strip.drag.take() else {
            // A click: the tab comes in front.
            let r = press.rect;
            if x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h {
                self.panel.strip.hovered = None;
                self.select_tab(&press.id, cx);
            }
            cx.notify();
            return;
        };
        let v = match (drag.samples.first(), drag.samples.last()) {
            (Some(a), Some(b)) if b.0.duration_since(a.0).as_secs_f32() > 0.004 => (b.1 - a.1) / b.0.duration_since(a.0).as_secs_f32(),
            _ => 0.,
        };
        let state = &mut self.panel.strip;
        if drag.target == drag.index {
            // Back to its place, with the pointer's speed; the others too.
            let me = state.offset(&drag.id);
            me.target = 0.;
            me.spring = Spring::new(drag.dx, v, SPACES.0, SPACES.1);
            for s in &drag.group {
                if s.id != drag.id {
                    state.offset(&s.id).to(0.);
                }
            }
            cx.notify();
            return;
        }
        // Each tab starts from where it is on screen and springs into its new place.
        let before: HashMap<String, f32> =
            drag.group.iter().map(|s| (s.id.clone(), s.left + if s.id == drag.id { drag.dx } else { state.offsets.get(&s.id).map_or(0., Offset::at) })).collect();
        // The new places, each tab as wide as it was (the one in front wider than the icons).
        for (slot, left) in dropped(&drag.group, drag.index, drag.target) {
            let offset = state.offset(&slot.id);
            offset.target = 0.;
            offset.spring = Spring::new(before[&slot.id] - left, if slot.id == drag.id { v } else { 0. }, SPACES.0, SPACES.1);
        }
        let to = drag.group[drag.target].id.clone();
        self.workspace_op(crate::workspace::WorkspaceOp::TabMove { owner: press.owner.clone(), from: drag.id.clone(), to }, cx);
        cx.notify();
    }

    /// ⌃⌥⌘← and →: the tab in front one place over (`step` -1 or 1), among the pinned ones or
    /// the chat's own, with a drop's motion: the two start where they were and spring into
    /// their new places (WorkspacePanel `remember` and `settle`).
    pub(crate) fn move_front_tab(&mut self, step: i32, cx: &mut Context<Self>) {
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        let panel = self.panel_of_owner(&owner);
        let Some(active) = panel.active.clone().filter(|_| panel.open) else { return };
        let Some(i) = panel.tabs.iter().position(|t| t.id == active) else { return };
        let Some(j) = i.checked_add_signed(step as isize).filter(|&j| j < panel.tabs.len()) else { return };
        let (me, other) = (&panel.tabs[i], &panel.tabs[j]);
        if me.id.starts_with(crate::remote_tab::PREFIX) || other.id.starts_with(crate::remote_tab::PREFIX) { return; }
        if me.pinned.unwrap_or(false) != other.pinned.unwrap_or(false) {
            return;
        }
        let other = other.id.clone();
        let state = &mut self.panel.strip;
        state.moved = Some((active.clone(), Instant::now()));
        // Each goes past the other: by the other's width (the one in front is wider than an icon).
        let width = |id: &str| state.places.iter().find(|(p, _, _)| p == id).map_or(0., |p| p.2);
        let sign = (j as f32 - i as f32).signum();
        let (mine, theirs) = (sign * (width(&other) + GAP), sign * (width(&active) + GAP));
        for (id, from) in [(active.clone(), -mine), (other.clone(), theirs)] {
            let offset = state.offset(&id);
            let at = offset.at();
            offset.target = 0.;
            offset.spring = Spring::new(at + from, offset.spring.v, SPACES.0, SPACES.1);
        }
        self.workspace_op(crate::workspace::WorkspaceOp::TabMove { owner, from: active, to: other }, cx);
        cx.notify();
    }

    /// The tabs' springs, once a frame (`StripState::step`): frames asked only while something
    /// moves, and none out of sight.
    fn step_strip(&mut self, window: &mut Window) {
        let sight = self.in_sight();
        if self.panel.strip.step(Instant::now(), sight) {
            window.request_animation_frame();
        }
    }

    // What the strip does.

    /// A new tab of the chat in front; its id.
    pub(crate) fn new_tab(&mut self, cx: &mut Context<Self>) -> String {
        let Some(owner) = self.current.local().map(str::to_string) else { return String::new() };
        let id = self.next_tab_id(&owner);
        self.apply(vec![serde_json::json!({ "type": "tab.new", "owner": owner, "id": id })], cx);
        // Panoramica and a full strip keep + under the pointer. Replace a
        // claimed reservation, never start a second window ahead of a cold click.
        if self.surfaces.has(&tab_surface(&id)) { self.prepare_new_tab(cx); }
        id
    }

    /// Closes tabs of the chat in front; a browser tab's page closes with it. At once here, as
    /// the core will (`tab.close`): until its push comes the window would still show the tab,
    /// find its page gone and open it again, and the browser's next sync would give that page
    /// a tab of its own: the page closed came back.
    pub(crate) fn close_tabs(&mut self, ids: Vec<String>, cx: &mut Context<Self>) {
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        self.close_tabs_of(&owner, ids, cx);
    }

    /// Closes tabs of a chat (the Panoramica's ✕ closes one once its window has gone).
    pub(crate) fn close_tabs_of(&mut self, owner: &str, ids: Vec<String>, cx: &mut Context<Self>) {
        let owner = owner.to_string();
        let (jobs, ids): (Vec<_>, Vec<_>) = ids.into_iter().partition(|id| id.starts_with(crate::remote_tab::PREFIX));
        if self.current.here_chat() == Some(&owner) {
            for id in jobs { self.apply_panel_op(&self.current.clone(), Change::CloseId(id), cx); }
        }
        if ids.is_empty() { return; }
        let panel = self.panel_of_owner(&owner);
        close_tabs_here(&mut self.surfaces, &self.helper, &mut self.panel.browser, &panel, &ids, crate::core::window().is_some());
        self.closing_tabs(owner, ids, cx);
    }

    /// The right click on a tab: pin, then Codex's three ways to close, 260 wide, its corner
    /// at the pointer (the sidebar's menus, sidebar/menu.rs).
    /// A tab's menu, at the pointer: this Mac's tab's (pin, then three ways to close); a Computer
    /// panel's Job tab's, «Porta davanti», under it (its chat brought in front).
    fn open_tab_menu(&mut self, front: &crate::front::Front, drawn: Option<&crate::remote_tab::Target>, id: &str, at: (f32, f32), window: &mut Window, cx: &mut Context<Self>) {
        if let Some(drawn) = drawn {
            if !crate::remote_tab::RemoteTab::for_owner(front, id).is_some_and(|t| matches!(t.kind, crate::remote_tab::Kind::Job(_))) {
                return;
            }
            let target = drawn.clone();
            let item = Item::new(cadrega_i18n::t("shell.orchestra.bringToFront")).on(move |shell, _, cx| shell.bring_job_front(&target, cx)).entry();
            self.open_menu(&format!("panel.tab:{id}"), vec![item], Side::Below, window, cx);
            return;
        }
        let Some(owner) = front.local().map(str::to_string) else { return };
        let owner = owner.as_str();
        let panel = self.panel_of_owner(owner);
        let Some(index) = panel.tabs.iter().position(|t| t.id == id) else { return };
        let pinned = panel.tabs[index].pinned.unwrap_or(false);
        // The other chats' pinned tabs are theirs: closing "the others" leaves them, as a
        // browser leaves its pinned tabs.
        let closable = |t: &&cadrega_core_client::WorkspaceTab| t.id != id && (!t.pinned.unwrap_or(false) || t.owner.as_deref() == Some(owner));
        let others: Vec<String> = panel.tabs.iter().filter(closable).map(|t| t.id.clone()).collect();
        let right: Vec<String> = panel.tabs[index + 1..].iter().filter(closable).map(|t| t.id.clone()).collect();
        let close = |label: &str, ids: Vec<String>| {
            let item = Item::new(label.to_string()).glyph("close");
            if ids.is_empty() { item.disabled() } else { item.on(move |shell, _, cx| shell.close_tabs(ids.clone(), cx)) }.entry()
        };
        let pin = id.to_string();
        let mut entries = Vec::new();
        if let Some(chat) = self.side_chat_of(&panel.tabs[index]) {
            if let Some(c) = self.model.as_ref().and_then(|m| m.state.conversation(&chat)) {
                entries.push(Item::new(cadrega_i18n::t("shell.orchestra.bringToFront")).glyph("cxBringFront").shortcut(cadrega_i18n::t("shell.panel.click"))
                    .on(move |s, _, cx| s.open_started(&chat, true, cx)).entry());
                entries.extend(crate::sidebar::orchestra::sidebar_entry(c));
                entries.push(Entry::Separator);
            }
        }
        entries.extend([
            Item::new(if pinned { cadrega_i18n::t("shell.panel.unpinTab") } else { cadrega_i18n::t("shell.panel.pinTab") })
                .glyph("cxPin")
                .on(move |shell, _, cx| shell.apply(vec![serde_json::json!({ "type": "tab.pin", "tabId": pin, "pinned": !pinned })], cx))
                .entry(),
            Entry::Separator,
            close(cadrega_i18n::t("common.close"), vec![id.to_string()]),
            close(cadrega_i18n::t("shell.panel.closeOtherTabs"), others),
            close(cadrega_i18n::t("shell.panel.closeTabsToTheRight"), right),
        ]);
        let anchor = gpui::Bounds::new(gpui::point(px(at.0), px(at.1)), gpui::size(px(0.), px(0.)));
        self.sidebar.placed.borrow_mut().insert("tab-menu".into(), anchor);
        self.open_menu_wide("tab-menu", entries, Side::At, Some(260.), window, cx);
    }

    /// Opens one of the panel's own menus (the browser's) over the window, in place of any open one.
    pub(crate) fn open_panel_menu(&mut self, anchor: Anchor, width: f32, words: bool, rows: Vec<Row>, window: &mut Window, cx: &mut Context<Self>) {
        self.close_panel_menu(cx);
        // One menu at a time: the sidebar's kind, the tabs box's.
        self.sidebar.menu.close(cx);
        if self.panel.tabs_menu.is_open() {
            self.close_tabs_menu(cx);
        }
        self.sidebar.cards.remove(cx);
        self.tips.hide(cx);
        let shell = cx.entity().downgrade();
        let theme = self.theme.clone();
        self.panel.menu = Menu::open(window, cx, anchor, width, words, rows, &theme, move |cx| {
            let _ = shell.update(cx, |this, cx| {
                this.panel.menu = None;
                cx.notify();
            });
        });
        cx.notify();
    }

    pub(crate) fn close_panel_menu(&mut self, cx: &mut Context<Self>) {
        if let Some(menu) = self.panel.menu.take() {
            popover::close(menu, cx);
            cx.notify();
        }
    }

    /// A key while the panel's menu is open: its arrows, Enter and Escape. True if it took it.
    pub(crate) fn panel_menu_key(&mut self, key: &str, cx: &mut Context<Self>) -> bool {
        let Some(handle) = self.panel.menu else { return false };
        let Some(menu) = popover::view::<Menu>(handle, cx) else { return false };
        handle.update(cx, |_, window, cx| menu.update(cx, |menu, cx| menu.key(key, window, cx))).unwrap_or(false)
    }

    // The divider.

    /// The line between the chat and the panel, the panel's edge beside it, and where the
    /// pointer grabs it: all of it with its chat, `dx` off and at its `opacity`, as its column
    /// and its pages are (two chats crossing each have theirs; the one going no longer drawn
    /// once it has faded, the one coming fading in), and grabbed only on the chat in front.
    fn divider(&mut self, owner: &crate::front::Front, regions: &Regions, panel: &Panel, dx: f32, opacity: f32, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let ink = &self.theme.panel;
        let Some(edge) = regions.edge.filter(|_| panel.open && opacity > 0.) else { return Vec::new() };
        let edge = div().absolute().left(px(edge.x + dx)).top(px(edge.y)).w(px(edge.w)).h(px(edge.h)).bg(ink.edge).opacity(opacity).into_any_element();
        let Some(line) = regions.divider.filter(|_| !panel.full) else { return vec![edge] };
        crate::motion::frame_log(|| format!("  divider at {:.1} opacity {:.2}", line.x + dx, opacity));
        let state = &self.panel.strip;
        let hot = state.divider_hot || state.swap_hot || matches!(self.resizing, Some(Resize::Panel { .. }));
        let swapped = panel.swapped;
        let line_element = div().absolute().left(px(line.x + dx)).top(px(line.y)).w(px(line.w)).h(px(line.h)).bg(if hot { ink.resizer_hot } else { ink.resizer }).opacity(opacity).into_any_element();
        if &self.current != owner || owner.paired().is_some() && opacity < crate::pano::POINTER_OPACITY {
            return vec![edge, line_element];
        }
        let remote = self.remote_owner(owner).cloned();
        vec![
            edge,
            line_element,
            div()
                .id("divider")
                .occlude()
                .absolute()
                .left(px(line.x - GRAB + dx))
                .top(px(line.y))
                .w(px(line.w + 2. * GRAB))
                .h(px(line.h))
                .cursor_col_resize()
                .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                    this.panel.strip.divider_hot = *hovered;
                    cx.notify();
                }))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, e: &MouseDownEvent, window, cx| {
                        // Its press is its own: not the timeline's or the page's beside it (shell.rs).
                        if let Some(owner) = &remote {
                            if !this.current.is(owner) { return; }
                            crate::shell::press_handle(window, cx);
                            let width = this.frame_for(&this.current).0.panel_beside();
                            this.resizing = Some(Resize::Remote { owner: owner.clone(), x0: e.position.x.into(), w0: width, width });
                            cx.notify();
                            return;
                        }
                        crate::shell::press_handle(window, cx);
                        // From the width shown, whatever was asked: one wider than the workspace
                        // leaves room for would have the divider stand still a long way.
                        let w0 = this.frame_for(&this.current.clone()).0.panel_beside();
                        this.panel_width = Some(w0);
                        this.resizing = Some(Resize::Panel { x0: f32::from(e.position.x), w0, swapped });
                        cx.notify();
                    }),
                )
                .into_any_element(),
        ]
    }

    /// The swap button over the divider's middle, while the pointer is on the divider or on
    /// the button, and a moment after; never while the chat moves. Windows are opened, moved
    /// and closed after the frame: one drawn meanwhile would take this frame's elements away.
    fn sync_swap(&mut self, regions: &Regions, panel: &Panel, dx: f32, window: &mut Window, cx: &mut Context<Self>) {
        let now = Instant::now();
        let line = regions.divider.filter(|_| panel.open && !panel.full && dx == 0.);
        let resizing = matches!(self.resizing, Some(Resize::Panel { .. }));
        let state = &mut self.panel.strip;
        let hot = state.divider_hot || state.swap_hot || resizing;
        if hot {
            state.swap_until = None;
        } else if state.swap_asked.is_some() && state.swap_until.is_none() {
            state.swap_until = Some(now + SWAP_LINGER);
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(SWAP_LINGER).await;
                let _ = this.update(cx, |_, cx| cx.notify());
            })
            .detach();
        }
        let lingering = state.swap_asked.is_some() && state.swap_until.is_some_and(|t| now < t);
        let want = line.filter(|_| hot || lingering).map(|line| ((line.x + line.w / 2. - SWAP / 2., line.y + line.h / 2. - SWAP / 2.), panel.swapped));
        if want != state.swap_asked {
            state.swap_asked = want;
            cx.defer_in(window, move |this, window, cx| this.place_swap(want, window, cx));
        }
    }

    fn place_swap(&mut self, want: Option<((f32, f32), bool)>, window: &mut Window, cx: &mut Context<Self>) {
        let place = |at: (f32, f32)| PopoverPlace { at, size: (SWAP, SWAP), interactive: true, glass: None };
        match (want, self.panel.strip.swap) {
            (Some((at, swapped)), Some(handle)) => {
                self.tips.anchor("swap", at, (SWAP, SWAP));
                popover::place(handle, window, place(at), cx);
                if let Some(button) = popover::view::<SwapButton>(handle, cx) {
                    button.update(cx, |button, cx| {
                        button.swapped = swapped;
                        cx.notify();
                    });
                }
            }
            (Some((at, swapped)), None) => {
                self.tips.anchor("swap", at, (SWAP, SWAP));
                let (theme, shell) = (self.theme.clone(), cx.entity().downgrade());
                let handle = popover::open(window, place(at), cx, move |_, cx| cx.new(|_| SwapButton { theme, shell, swapped, hovered: false }));
                if let Some(handle) = handle {
                    // It lies on the divider: no shadow round it.
                    popover::flat(handle, cx);
                }
                self.panel.strip.swap = handle;
            }
            (None, Some(handle)) => {
                popover::close(handle, cx);
                let state = &mut self.panel.strip;
                state.swap = None;
                state.swap_hot = false;
                state.swap_until = None;
            }
            (None, None) => {}
        }
    }

    /// The swap button closed and its hover forgotten, its tip with it: the chrome that has it
    /// is not drawn (the Panoramica, a window-wide layer).
    pub(crate) fn drop_swap(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let state = &mut self.panel.strip;
        let had = state.swap_asked.take().is_some() || state.swap.is_some() || state.swap_hot;
        state.divider_hot = false;
        state.swap_hot = false;
        state.swap_until = None;
        if had {
            self.tips.hide(cx);
            cx.defer_in(window, |this, window, cx| this.place_swap(None, window, cx));
        }
    }

    pub(crate) fn set_swapped(&mut self, swapped: bool, cx: &mut Context<Self>) {
        // A drag of the divider measured from the side it was on ends first, where it is.
        self.finish_resize(cx);
        self.workspace_op(crate::workspace::WorkspaceOp::SwappedSet { swapped }, cx);
        cx.notify();
    }
}


/// The button on the divider that swaps the two sides (`.swap-panes`), floating over the
/// pages beside it.
pub struct SwapButton {
    theme: Theme,
    shell: WeakEntity<Shell>,
    swapped: bool,
    hovered: bool,
}

impl Render for SwapButton {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let ink = &self.theme.panel;
        let mut ground = ink.swap.clone();
        if self.hovered {
            ground.fill = Paint::Solid(ink.swap_hover);
        }
        let corners = self.theme.corners;
        let glyph: Hsla = if self.hovered { ink.swap_ink_hover } else { ink.swap_ink };
        div()
            .id("swap-panes")
            .size_full()
            .relative()
            .flex()
            .items_center()
            .justify_center()
            .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
            .child(icon("swapPanes").size(px(14.)).color(glyph))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                this.hovered = *hovered;
                let hovered = *hovered;
                let _ = this.shell.update(cx, |shell, cx| {
                    shell.panel.strip.swap_hot = hovered;
                    shell.tips.ask("swap", Tip::new(cadrega_i18n::t("shell.panel.swapLeftAndRightPanes")).side(TipSide::Above), hovered);
                    cx.notify();
                });
                cx.notify();
            }))
            .on_click(cx.listener(|this, _, _, cx| {
                let swapped = !this.swapped;
                let _ = this.shell.update(cx, |shell, cx| shell.set_swapped(swapped, cx));
            }))
    }
}

/// The part of `Shell::close_tabs_of` that is the window's own, before the workspace is told:
/// for each tab, its page closed in this Mac's browser (the one the workspace names, or the one
/// its row is opening under the tab's id: no sync has named it yet), its row's memory of an
/// address forgotten, and its surface closed. `panel`: the tabs of the chat they close in.
pub(crate) fn close_tabs_here(surfaces: &mut crate::surfaces::Surfaces, helper: &crate::helper::Helper, browser: &mut crate::panel::browser::BrowserState, panel: &Panel, ids: &[String], away: bool) {
    for id in ids {
        if let Some(tab) = panel.tabs.iter().find(|t| &t.id == id) {
            browser.close_page(helper, tab, away);
        }
        browser.opened(id);
        surfaces.close_tab(helper, &tab_surface(id));
    }
}

/// The strip as the Panoramica's morph draws it (pano_morph.rs): pictures glued to the windows.
mod morph;

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::strip_layout::Fit;

    #[test]
    fn the_view_is_what_the_controls_leave() {
        // Beside the chat, 474 wide less its edge: 370 of tabs; four of them are icons but the
        // one in front, which keeps its title.
        let view = view_of(473., 2, PAD);
        assert_eq!((view.x, view.w), (9., 370.));
        let l = lay_out(view.w, 4, Some(1), 150.);
        assert_eq!(l.fit, Fit::Tight);
        assert_eq!(view_of(1069., 3, PAD).w, 1069. - 9. - 9. - (4. + 9. + 3. * 36.));
    }

    #[test]
    fn with_the_sidebar_away_a_panel_at_the_left_edge_starts_its_tabs_past_the_titlebar() {
        // chrome.css: `.tools-header`'s padding-left 220 (156 past the rail's 64), over the whole
        // workspace or swapped; beside the chat on its right, or with the sidebar shown, 9.
        assert_eq!(inset(false, false, true, false), 220.);
        assert_eq!(inset(false, true, false, true), 156.);
        assert_eq!(inset(false, false, false, false), PAD);
        assert_eq!(inset(true, false, true, true), PAD);
        // The tabs give the controls none of their room: the view shrinks by the inset.
        let (a, b) = (view_of(1069., 3, PAD), view_of(1069., 3, 220.));
        assert_eq!((b.x, b.w, b.x + b.w), (220., a.w - (220. - PAD), a.x + a.w));
    }

    fn ids(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("t{i}")).collect()
    }

    /// Steps a motion for `ms` at 120 frames a second; whether it still moves after.
    fn run(m: &mut StripMotion, ms: u32) -> bool {
        let mut moving = true;
        for _ in 0..(ms * 120 / 1000) {
            moving = m.step(1. / 120.);
        }
        moving
    }

    #[test]
    fn a_switch_glides_and_the_ground_switches_at_once() {
        let tabs = ids(6);
        let mut m = StripMotion::default();
        let a = lay_out(370., 6, Some(5), 180.);
        let at_rest = m.lay(1, &tabs, Some(5), false, &a, 0., false, false);
        // A strip new to the window starts where it rests.
        assert!(!m.moving());
        assert_eq!(at_rest.pill, Some((a.places[5].left, a.places[5].left + a.places[5].width)));
        // Another tab in front: everything sets off from where it was.
        let b = lay_out(370., 6, Some(1), 180.);
        let first = m.lay(2, &tabs, Some(1), false, &b, 0., false, false);
        assert!(m.moving());
        assert_eq!(first.tabs[1].1, a.places[1].width);
        // The ground is under the new tab at once (the reference's instant switch), not dragged
        // from the old one: it then goes with its tab as that tab opens.
        assert_eq!(first.pill, Some((first.tabs[1].0, first.tabs[1].0 + first.tabs[1].1)));
        assert_ne!(first.pill, at_rest.pill);
        assert_eq!((first.tabs[5].2, first.tabs[1].2), (1., 0.));
        // A quarter of a second on, within a point of their places; the pill on the new tab.
        run(&mut m, 260);
        let g = m.lay(3, &tabs, Some(1), false, &b, 0., false, false);
        for (i, p) in b.places.iter().enumerate() {
            assert!((g.tabs[i].0 - p.left).abs() < 1. && (g.tabs[i].1 - p.width).abs() < 1., "tab {i}: {:?} for {p:?}", g.tabs[i]);
        }
        let (l, r) = g.pill.unwrap();
        assert!((l - b.places[1].left).abs() < 1. && (r - (b.places[1].left + b.places[1].width)).abs() < 1.);
        assert!(g.tabs[1].2 > 0.97 && g.tabs[5].2 < 0.03);
        assert!(!run(&mut m, 300));
    }

    #[test]
    fn a_resize_follows_at_once_and_only_titles_fade() {
        let tabs = ids(4);
        let mut m = StripMotion::default();
        let wide = lay_out(800., 4, Some(0), 180.);
        m.lay(1, &tabs, Some(0), false, &wide, 0., false, false);
        // Narrower, past the threshold: the places are the layout's at once.
        let tight = lay_out(500., 4, Some(0), 180.);
        assert_eq!((wide.fit, tight.fit), (Fit::Wide, Fit::Tight));
        let g = m.lay(2, &tabs, Some(0), false, &tight, 0., false, false);
        for (i, p) in tight.places.iter().enumerate() {
            assert_eq!((g.tabs[i].0, g.tabs[i].1), (p.left, p.width));
        }
        // The titles of the others fade out, the one in front's stays.
        assert_eq!((g.tabs[0].2, g.tabs[1].2), (1., 1.));
        run(&mut m, 60);
        let g = m.lay(3, &tabs, Some(0), false, &tight, 0., false, false);
        assert!(g.tabs[1].2 < 1. && g.tabs[1].2 > 0. && g.tabs[0].2 == 1.);
        // A switch caught mid-way by a resize goes on from where it is, to where the resize puts it.
        let b = lay_out(500., 4, Some(3), 180.);
        m.lay(4, &tabs, Some(3), false, &b, 0., false, false);
        run(&mut m, 50);
        let before = m.lay(5, &tabs, Some(3), false, &b, 0., false, false);
        let narrower = lay_out(450., 4, Some(3), 180.);
        let after = m.lay(6, &tabs, Some(3), false, &narrower, 0., false, false);
        let off = |g: &Glided, l: &Laid, i: usize| g.tabs[i].1 - l.places[i].width;
        assert!((off(&before, &b, 3) - off(&after, &narrower, 3)).abs() < 0.01);
    }

    #[test]
    fn a_tab_come_grows_from_nothing_after_the_last() {
        let mut m = StripMotion::default();
        let a = lay_out(800., 2, Some(1), 150.);
        m.lay(1, &ids(2), Some(1), false, &a, 0., false, false);
        let b = lay_out(800., 3, Some(2), 150.);
        let g = m.lay(2, &ids(3), Some(2), false, &b, 0., false, false);
        assert_eq!(g.tabs[2].1, 0.);
        assert!((g.tabs[2].0 - (a.places[1].left + a.places[1].width + GAP)).abs() < 0.01);
        // The tab that was in front loses its ground at once: it is under the tab come.
        assert_eq!(g.pill, Some((g.tabs[2].0, g.tabs[2].0)));
        run(&mut m, 400);
        let g = m.lay(3, &ids(3), Some(2), false, &b, 0., false, false);
        assert!((g.tabs[2].1 - b.places[2].width).abs() < 0.5);
        // One gone: the others close round its place.
        let c = lay_out(800., 2, Some(1), 150.);
        let tabs = vec!["t0".to_string(), "t2".to_string()];
        let g = m.lay(4, &tabs, Some(1), false, &c, 0., false, false);
        assert!(m.moving() && g.tabs[1].0 > c.places[1].left);
    }

    /// «+» as the reference opens it: the tab come widens on a critically damped ω 36 (whole in
    /// about 150 ms, where the tabs' own spring is still a tenth away), its neighbours make room
    /// on the same spring, so in a full strip its right edge, and "+" after it, hold still.
    #[test]
    fn a_tab_come_opens_on_its_spring_with_its_right_edge_still() {
        // A full strip: the tabs share all the room (tight), so "+" stands at the same place.
        let (view, natural) = (420., 150.);
        let mut m = StripMotion::default();
        let a = lay_out(view, 5, Some(4), natural);
        m.lay(1, &ids(5), Some(4), false, &a, 0., false, false);
        let b = lay_out(view, 6, Some(5), natural);
        assert_eq!(b.fit, Fit::Tight);
        let end = b.places[5].left + b.places[5].width;
        let mut g = m.lay(2, &ids(6), Some(5), false, &b, 0., false, false);
        assert_eq!(g.tabs[5].1, 0.);
        let mut frame = 2;
        let mut at_150 = 0.;
        for step in 1..=60 {
            m.step(1. / 120.);
            frame += 1;
            g = m.lay(frame, &ids(6), Some(5), false, &b, 0., false, false);
            let right = g.tabs[5].0 + g.tabs[5].1;
            // Its right edge moves no more than the gap it starts after.
            assert!((right - end).abs() <= GAP + 0.01, "frame {step}: right {right} for {end}");
            if step == 18 {
                at_150 = g.tabs[5].1 / b.places[5].width;
            }
        }
        assert!(at_150 > 0.95, "{at_150} of its width at 150 ms");
        assert!((g.tabs[5].1 - b.places[5].width).abs() < 0.25 && !m.moving());
        // The tabs' own spring would not be there yet: that is the difference.
        let mut slow = Glide::rest(100.);
        slow.go_on_from(0., TABS);
        for _ in 0..18 {
            slow.step(1. / 120., 0.25);
        }
        assert!(slow.at() < 95., "{}", slow.at());
    }

    /// Past the view, the strip scrolls the tab come into sight in about 400 ms (the reference's
    /// reveal), not at the tabs' quicker pace.
    #[test]
    fn a_tab_come_past_the_view_is_brought_into_sight_on_the_reveal() {
        let view = 300.;
        let mut m = StripMotion::default();
        let a = lay_out(view, 8, Some(7), 150.);
        assert!(a.overflow);
        let rest = into_sight(0., a.places[7], view, SCROLL_END);
        m.lay(1, &ids(8), Some(7), false, &a, rest, false, false);
        let b = lay_out(view, 9, Some(8), 150.);
        let to = into_sight(rest, b.places[8], view, SCROLL_END);
        assert!(to > rest + 20.);
        let g = m.lay(2, &ids(9), Some(8), false, &b, to, true, false);
        assert_eq!(g.scroll, rest);
        // 150 ms on: still on its way (laid every frame, as drawn).
        let mut frame = 2;
        let mut g = g;
        for _ in 0..18 {
            m.step(1. / 120.);
            frame += 1;
            g = m.lay(frame, &ids(9), Some(8), false, &b, to, false, false);
        }
        assert!((to - g.scroll) / (to - rest) > 0.1, "{} of {}", g.scroll, to);
        // 700 ms on: there.
        for _ in 0..66 {
            m.step(1. / 120.);
            frame += 1;
            m.lay(frame, &ids(9), Some(8), false, &b, to, false, false);
        }
        let g = m.lay(frame + 1, &ids(9), Some(8), false, &b, to, false, false);
        assert!((g.scroll - to).abs() < 0.5, "{} for {to}", g.scroll);
    }

    /// The full view's way out keeps its whole label at every width: its room is taken first, and
    /// the tabs are what give way (they scroll). Its words are Cadrega's, for a local chat and a
    /// paired one alike.
    #[test]
    fn the_way_out_of_the_full_view_keeps_its_whole_label() {
        let label = 248.;
        let exit = exit_width(label);
        assert_eq!(exit, (EXIT_LEFT + EXIT_GLYPH + EXIT_GAP + label + EXIT_RIGHT).ceil());
        for strip_w in [1400., 900., 640., 420.] {
            let with = view_with(strip_w, 3, PAD, exit - BUTTON);
            let without = view_of(strip_w, 3, PAD);
            // Whatever the width, the controls take the whole way out; only the tabs' view shrinks.
            assert!((without.w - with.w - (exit - BUTTON)).abs() < 0.01 || with.w == 0., "{strip_w}");
            // The tabs past it scroll rather than squeeze it: a narrow view overflows.
            let laid = lay_out(with.w, 8, Some(1), 180.);
            if strip_w <= 640. {
                assert!(laid.overflow, "{strip_w}");
            }
        }
        assert_eq!(EXIT_LABEL, "Esci dalla visualizzazione completa");
        // As high as the tab in front: a capsule of 36, the scale's control.
        assert_eq!(TAB_H, 36.);
    }

    /// The strip's forms follow the grammar (a sheet holds, a capsule groups or acts with words,
    /// a circle acts with a glyph alone). Its buttons were 32 square with corners of 8 beside an
    /// arrow back that was round, and a tab's "×" 22 square with corners of 6: each is a circle
    /// now, 1:1, the strip's buttons one size.
    #[test]
    fn the_strips_buttons_and_a_tabs_close_are_circles() {
        use crate::kit::elements::shapes::is_circle;
        let theme = Theme::flat_dark();
        for (glyph, size, on) in [("plus", 13., false), ("expandCorners", 22., false), ("collapseCorners", 22., false), ("panelSplit", 20., true), ("panelSplit", 20., false), ("environmentList", 15., true)] {
            assert!(is_circle(&mut strip_button("button", glyph, size, on, &theme), BUTTON), "{glyph} {on}");
        }
        assert!(is_circle(&mut restore_button("restore", &theme), BUTTON));
        assert_eq!(RESTORE, BUTTON, "the arrow back is the strip's circle, not one of its own size");
        assert!(is_circle(&mut close_button("close".into(), &theme), CLOSE));
        // The ground of the button that is on is the circle too, in every certified style and
        // mode, whatever corners the style gives the surface it is drawn in.
        let appearance = crate::kit::theme::Appearance::default();
        for style in crate::kit::style::StyleDoc::certified() {
            for mode in [crate::kit::Mode::Dark, crate::kit::Mode::Light] {
                let t = Theme::new(&appearance, &style, mode);
                assert_eq!(round_surface(&t.panel.button_on, BUTTON).radius, BUTTON / 2., "{} {mode:?}", style.id);
            }
        }
    }

    /// The top band is one line. The chat's header, the titlebar's tools and the window's
    /// lights are centred on the middle of the row (25 of 50); the strip's controls were centred
    /// in the 49 over its rule, half a point above the header's circles beside them. Every
    /// control of the strip stands on that line now, on whole points.
    #[test]
    fn the_strips_controls_stand_on_the_headers_line() {
        use crate::layout::HEADER;
        assert_eq!(STRIP, HEADER);
        let line = HEADER / 2.;
        // A circle of the strip: 9 from the row's top and foot, as the header's and the titlebar's.
        assert_eq!((BUTTON, on_line(BUTTON)), (crate::header::ACTION, (HEADER - crate::header::ACTION) / 2.));
        assert_eq!((BUTTON, on_line(BUTTON)), (crate::titlebar::TOOL, crate::titlebar::TOOL_TOP));
        // A tab: the scale's 36, from 7 to 43; the way out and the chat's tab are as high.
        assert_eq!((TAB_Y, TAB_H, TAB_Y + TAB_H / 2.), (7., 36., line));
        // The hairlines between the tabs and before the controls: 12, from 19 to 31.
        assert_eq!((on_line(RULE), on_line(RULE) + RULE / 2.), (19., line));
        // "×": the scale's 24, as far from the tab's end as from its top and its foot.
        assert_eq!((CLOSE, TAB_RIGHT, (TAB_H - CLOSE) / 2.), (24., 6., 6.));
        assert_eq!(TAB_Y + (TAB_H - CLOSE) / 2. + CLOSE / 2., line);
        // What a tab needs for its whole title: its icon, its title, "×" and their gaps.
        let look = Look { title: String::new(), italic: false, mark: 16., pinned: false, state: None };
        assert_eq!(look.natural(100.), 14. + 16. + 8. + 100. + 8. + 24. + 6.);
        // The chat's tab has no "×": its title keeps 9 from its sheet's end.
        assert_eq!(chat_natural(100.), 14. + CHAT_MARK + 8. + 100. + 9.);
        // Its last circle ends 9 from the strip's end, as the header's last ends in its column.
        assert_eq!(PAD, 9.);
        // The tabs' view is still what is over the rule: the rule is never drawn over.
        assert_eq!(view_of(474., 2, PAD).h, STRIP - 1.);
        assert!(TAB_Y + TAB_H <= STRIP - 1. && on_line(BUTTON) + BUTTON <= STRIP - 1.);
    }

    #[test]
    fn reordered_or_unseen_it_is_where_it_rests() {
        let mut m = StripMotion::default();
        let a = lay_out(800., 3, Some(0), 150.);
        m.lay(1, &ids(3), Some(0), false, &a, 0., false, false);
        // The drag's own springs carry a reorder: the places follow at once.
        let order = vec!["t1".to_string(), "t0".to_string(), "t2".to_string()];
        let b = lay_out(800., 3, Some(1), 150.);
        m.lay(2, &order, Some(1), false, &b, 0., false, false);
        assert!(!m.moving());
        // Not drawn in the last frame (another chat in front, the panel closed): no motion.
        let c = lay_out(800., 3, Some(2), 150.);
        m.lay(9, &order, Some(2), false, &c, 0., false, false);
        assert!(!m.moving());
        // Reduce Motion: at once.
        let d = lay_out(800., 3, Some(0), 150.);
        m.lay(10, &order, Some(0), false, &d, 0., false, true);
        assert!(!m.moving());
    }

    /// A paired chat's tab name, as its strip has it (remote_tab.rs).
    fn paired_tab(chat: &str) -> String {
        use crate::front::{ChatKey, Computer, Pin};
        let key = ChatKey::new(Computer::Paired(Pin::new(&"K".repeat(43)).unwrap()), chat).unwrap();
        crate::remote_tab::Kind::Media.name(&key).unwrap()
    }

    /// `Shell::prune`'s own test of a tab still there: a workspace tab, or a paired chat's by
    /// name.
    fn prune(state: &mut StripState, workspace: &[&str]) {
        state.retain_tabs(&|id: &str| workspace.contains(&id) || crate::remote_tab::parse(id).is_some());
    }

    #[test]
    fn a_prune_never_makes_panel_tabs_grow_again_local_or_paired() {
        let mut state = StripState::default();
        let local: Vec<String> = ["t2", "t0", "t1"].map(String::from).to_vec();
        let paired: Vec<String> = vec![paired_tab("c1"), paired_tab("c2"), paired_tab("c3")];
        assert!(crate::remote_tab::parse(&paired[1]).is_some());
        let strips = [("c1", &local), ("paired:c2", &paired)];
        let l = lay_out(800., 3, Some(1), 150.);
        for (owner, ids) in strips {
            state.motion.entry(owner.into()).or_default().lay(1, ids, Some(1), true, &l, 0., false, false);
        }
        // Three seconds of a streaming turn: a frame each 120th of a second, a prune each 0.3 s
        // (the workspace's echoes) and one every frame for good measure at the end.
        for frame in 2..=360u64 {
            if frame % 36 == 0 || frame > 340 {
                prune(&mut state, &["t0", "t1"]);
            }
            for (owner, ids) in strips {
                let m = state.motion.get_mut(owner).unwrap();
                m.step(1. / 120.);
                let g = m.lay(frame, ids, Some(1), true, &l, 0., false, false);
                assert_eq!((g.tabs[0].0, g.tabs[0].1), (l.places[0].left, l.places[0].width), "{owner} at frame {frame}");
                assert!(!m.moving(), "{owner} at frame {frame}");
            }
        }
        // Even a prune that keeps nothing leaves the layouts to the strips.
        state.retain_tabs(&|_| false);
        for (owner, ids) in strips {
            let g = state.motion.get_mut(owner).unwrap().lay(361, ids, Some(1), true, &l, 0., false, false);
            assert_eq!(g.tabs[0].1, l.places[0].width, "{owner}");
        }
    }

    #[test]
    fn a_prune_lets_go_of_the_drag_springs_of_tabs_gone_only() {
        let mut state = StripState::default();
        let remote = paired_tab("c2");
        for id in ["t0", "gone", remote.as_str()] {
            state.offset(id).target = 5.;
        }
        prune(&mut state, &["t0"]);
        let mut kept: Vec<&str> = state.offsets.keys().map(String::as_str).collect();
        kept.sort();
        let mut want = vec!["t0", remote.as_str()];
        want.sort();
        assert_eq!(kept, want);
    }

    #[test]
    fn a_switch_or_an_echo_keeps_the_first_panel_tab_at_its_width() {
        let ids: Vec<String> = ["t2", "t0", "t1"].map(String::from).to_vec();
        // Room for every title: the widths are the same whoever is in front.
        let mut m = StripMotion::default();
        let a = lay_out(800., 3, Some(0), 150.);
        m.lay(1, &ids, Some(0), true, &a, 0., false, false);
        let b = lay_out(800., 3, Some(2), 150.);
        assert_eq!(a.places[0].width, b.places[0].width);
        for frame in 2..60 {
            // The switch, then echoes of it: the same layout again, a prune between.
            let mut state = StripState::default();
            prune(&mut state, &["t0", "t1"]);
            let g = m.lay(frame, &ids, Some(2), true, &b, 0., false, false);
            assert_eq!(g.tabs[0].1, b.places[0].width, "frame {frame}");
            m.step(1. / 120.);
        }
        // Tight: the first panel tab goes from its old width to its new one.
        let mut m = StripMotion::default();
        let a = lay_out(300., 3, Some(0), 180.);
        m.lay(1, &ids, Some(0), true, &a, 0., false, false);
        let b = lay_out(300., 3, Some(1), 180.);
        let (from, to) = (a.places[0].width, b.places[0].width);
        assert!(from > to && to > 0.);
        let g = m.lay(2, &ids, Some(1), true, &b, 0., false, false);
        assert_eq!(g.tabs[0].1, from);
        for frame in 3..80 {
            m.step(1. / 120.);
            let g = m.lay(frame, &ids, Some(1), true, &b, 0., false, false);
            assert!(g.tabs[0].1 >= to - 1. && g.tabs[0].1 <= from + 0.01, "frame {frame}: {}", g.tabs[0].1);
        }
        let g = m.lay(80, &ids, Some(1), true, &b, 0., false, false);
        assert!((g.tabs[0].1 - to).abs() < 0.5);
    }

    #[test]
    fn a_new_panel_tab_grows_in_the_full_view() {
        let mut m = StripMotion::default();
        let tabs = ["t0", "t1"].map(String::from);
        let initial = lay_out(800., 2, None, 150.);
        m.lay(1, &tabs, None, true, &initial, 0., false, false);
        let more = ["t0", "t1", "t2"].map(String::from);
        let layout = lay_out(800., 3, Some(2), 150.);
        let first = m.lay(2, &more, Some(2), true, &layout, 0., false, false);
        assert_eq!(first.tabs[2].1, 0.);
        run(&mut m, 500);
        let last = m.lay(3, &more, Some(2), true, &layout, 0., false, false);
        assert!((last.tabs[2].1 - layout.places[2].width).abs() < 0.5);
    }

    // From GPT-6 Astra's review of 589ccb6b (review-tests/), adapted where its harness ran code
    // cut out of this file: the scroll's block is `StripState::rest_scroll`, the drag's
    // decisions `drag_group`, `drag_target` and `dropped`, the stepping `StripState::step`,
    // which tabs are built `shown`, the shaper a measure handed to `cuts_with`.

    fn view(w: f32) -> f32 {
        w
    }

    #[test]
    fn switching_again_and_closing_in_flight_settle_exactly() {
        let mut m = StripMotion::default();
        let ids = ids(12);
        let mut frame = 0;
        for f in [0, 11, 3, 7, 2, 9] {
            frame += 1;
            let l = lay_out(370., 12, Some(f), 272.);
            m.lay(frame, &ids, Some(f), false, &l, into_sight(0., l.places[f], 370., 56.), false, false);
            for _ in 0..5 {
                m.step(1. / 120.);
            }
        }
        let ids = ids[..9].to_vec();
        frame += 1;
        let l = lay_out(370., 9, Some(8), 272.);
        m.lay(frame, &ids, Some(8), false, &l, 0., false, false);
        for _ in 0..240 {
            frame += 1;
            m.step(1. / 120.);
            m.lay(frame, &ids, Some(8), false, &l, 0., false, false);
        }
        assert!(!m.moving());
        let g = m.lay(frame + 1, &ids, Some(8), false, &l, 0., false, false);
        for (i, p) in l.places.iter().enumerate() {
            assert_eq!((g.tabs[i].0, g.tabs[i].1), (p.left, p.width));
        }
    }

    #[test]
    fn resize_keeps_the_front_tab_in_sight() {
        let mut state = StripState::default();
        let wide = lay_out(1000., 8, Some(7), 200.);
        state.rest_scroll("A", Some(("t7", wide.places[7])), 8, view(1000.), &wide, false);
        let narrow = lay_out(300., 8, Some(7), 200.);
        let (sc, _) = state.rest_scroll("A", Some(("t7", narrow.places[7])), 8, view(300.), &narrow, false);
        let p = narrow.places[7];
        assert!(p.left >= sc - 0.01 && p.left + p.width <= sc + 300. - SCROLL_END + 0.01, "front {p:?}, scroll {sc}, visible end {}", sc + 300. - SCROLL_END);
    }

    #[test]
    fn active_browser_title_growth_keeps_its_right_edge_in_view() {
        let mut state = StripState::default();
        let a = lay_out(300., 8, Some(7), 128.);
        let (before, _) = state.rest_scroll("A", Some(("t7", a.places[7])), 8, view(300.), &a, false);
        assert!(a.places[7].left + a.places[7].width <= before + 244.01);
        // The page loads and replaces its short loading title. Same front id, same count, same view.
        let b = lay_out(300., 8, Some(7), 272.);
        let (after, jumped) = state.rest_scroll("A", Some(("t7", b.places[7])), 8, view(300.), &b, false);
        assert!(b.places[7].left + b.places[7].width <= after + 244.01, "new right {}, visible end {}; scroll unchanged at {after}", b.places[7].left + b.places[7].width, after + 244.);
        // A change of geometry is followed at once, as a divider dragged is.
        assert!(!jumped);
    }

    #[test]
    fn a_scroll_by_hand_stays_until_the_front_tab_would_leave_the_view() {
        let mut state = StripState::default();
        let l = lay_out(300., 20, Some(0), 200.);
        assert_eq!(state.rest_scroll("A", Some(("t0", l.places[0])), 20, 300., &l, false).0, 0.);
        // Scrolled by hand to the end: the front tab out of sight, and the geometry as it was.
        state.scroll.insert("A".into(), 400.);
        assert_eq!(state.rest_scroll("A", Some(("t0", l.places[0])), 20, 300., &l, false).0, 400.);
        // Its title grows: the geometry changes, and the front tab comes back into sight.
        let m = lay_out(300., 20, Some(0), 230.);
        assert_eq!(state.rest_scroll("A", Some(("t0", m.places[0])), 20, 300., &m, false).0, 0.);
        // A scroll by hand that keeps the front tab in sight stays through a change of width.
        let wide = lay_out(600., 20, Some(5), 200.);
        state.rest_scroll("A", Some(("t5", wide.places[5])), 20, 600., &wide, false);
        state.scroll.insert("A".into(), 100.);
        let wider = lay_out(610., 20, Some(5), 200.);
        assert_eq!(state.rest_scroll("A", Some(("t5", wider.places[5])), 20, 610., &wider, false).0, 100.);
        // While the panel's edge moves nothing is brought into sight.
        let narrow = lay_out(250., 20, Some(19), 200.);
        assert_eq!(state.rest_scroll("A", Some(("t19", narrow.places[19])), 20, 250., &narrow, true).0, 100.);
    }

    #[test]
    fn hidden_window_settles_and_requests_no_animation_frame() {
        let mut state = StripState::default();
        let mut m = StripMotion::default();
        let ids = ids(4);
        m.lay(1, &ids, Some(0), false, &lay_out(370., 4, Some(0), 200.), 0., false, false);
        m.lay(2, &ids, Some(3), false, &lay_out(370., 4, Some(3), 200.), 0., false, false);
        assert!(m.moving());
        state.motion.insert("A".into(), m);
        assert!(!state.step(Instant::now(), false));
        assert!(!state.motion["A"].moving());
        assert!(state.stepped.is_none());
    }

    #[test]
    fn reorder_with_unequal_widths_and_scroll_keeps_the_order() {
        for scroll in [0., 120.] {
            let l = lay_out(370., 4, Some(1), 200.);
            let slots: Vec<Slot> = l.places.iter().enumerate().map(|(i, p)| Slot { id: format!("t{i}"), left: p.left, width: p.width, pinned: false }).collect();
            // Pressed in t0's middle and moved 300 on, the strip scrolled as when pressed.
            let x = slots[0].left + slots[0].width / 2. - scroll;
            let dx = (x + 300.) - x + (scroll - scroll);
            let (group, index) = drag_group(&slots, "t0").unwrap();
            let target = drag_target(&group, index, dx);
            assert_eq!(target, 3);
            assert_eq!(group[target].id, "t3");
            // Landed: t1 t2 t3 t0, each as wide as it was, one gap apart.
            let order = dropped(&group, index, target);
            assert_eq!(order.iter().map(|(s, _)| s.id.as_str()).collect::<Vec<_>>(), ["t1", "t2", "t3", "t0"]);
            let mut left = 0.;
            for (slot, at) in &order {
                assert_eq!(*at, left);
                left += slot.width + GAP;
            }
        }
    }

    #[test]
    fn pinned_tabs_reorder_only_with_pinned_tabs() {
        let l = lay_out(370., 4, Some(0), 221.);
        let slots: Vec<Slot> = l.places.iter().enumerate().map(|(i, p)| Slot { id: format!("t{i}"), left: p.left, width: p.width, pinned: i < 2 }).collect();
        let (group, index) = drag_group(&slots, "t0").unwrap();
        assert_eq!(group.len(), 2);
        let target = drag_target(&group, index, 800. - 20.);
        assert_eq!(target, 1);
        assert_eq!(group[target].id, "t1");
        // The one between makes room by the dragged tab's width.
        assert_eq!(room_shifts(&group, index, target), vec![("t1".to_string(), -(slots[0].width + GAP))]);
    }

    /// The strip's frame over eight tabs `width` wide, scrolled by `scroll`, the first in front
    /// (200 wide): each tab built if `shown`, the running one's dots placed where `tab_mark`
    /// puts them (`mark_at`, its 16 box with the 12.5 dots in its middle) and painted through the
    /// real `rows::dots_painted`, with the clip the strip sets (the view, ended at "+" once the
    /// tabs scroll). What a window's paint would do, without a window.
    fn paint_marks(width: f32, running: usize, scroll: f32) {
        use gpui::{Bounds, point, px, size};
        let l = lay_out(width, 8, Some(0), 200.);
        let xs: Vec<f32> = l.places.iter().map(|p| p.left - scroll).collect();
        let widths: Vec<f32> = l.places.iter().map(|p| p.width).collect();
        let end = if l.overflow { l.add } else { width };
        let clip = Bounds { origin: point(px(0.), px(0.)), size: size(px(end), px(STRIP - 1.)) };
        let shows = shown(&xs, &widths, end, None);
        for (i, show) in shows.into_iter().enumerate() {
            if show && i == running {
                let p = l.places[i];
                let mark = xs[i] + mark_at(16., p.width, if p.titled { 1. } else { 0. }, 2.);
                let dots = Bounds { origin: point(px(mark + 1.75), px(TAB_Y + (TAB_H - 12.5) / 2.)), size: size(px(12.5), px(12.5)) };
                crate::sidebar::rows::dots_painted(dots, clip);
            }
        }
    }

    #[test]
    fn a_running_tab_outside_the_view_must_not_schedule_frames() {
        let l = lay_out(300., 8, Some(0), 200.);
        assert!(l.places[7].left > 300.);
        let _ = crate::sidebar::rows::take_dots_drawn();
        for _ in 0..60 {
            paint_marks(300., 7, 0.);
            assert!(!crate::sidebar::rows::take_dots_drawn(), "clipped running tab armed the sidebar's 33ms frame timer");
        }
    }

    #[test]
    fn a_visible_title_with_its_run_glyph_clipped_out_must_not_schedule_frames() {
        // Astra's second reading (review-tests/visibility-second-build.py), the same scenario:
        // first, active tab: width 200 and title fully shown, so tab_mark puts the 16px mark
        // at TAB_LEFT=14. Hand scroll by 40: mark [-26,-10] is entirely outside the viewport,
        // but tab box [-40,160] intersects and the `shown` gate accepts it.
        assert!(-40. + mark_at(16., 200., 1., 2.) + 16. < 0.);
        assert!(shown(&[-40.], &[200.], 268., None)[0]);
        let _ = crate::sidebar::rows::take_dots_drawn();
        for _ in 0..60 {
            paint_marks(300., 0, 40.);
            assert!(!crate::sidebar::rows::take_dots_drawn(), "no pixel of the run glyph is visible, but the 33ms timer remains armed");
        }
    }

    #[test]
    fn a_running_icon_under_plus_must_not_schedule_frames() {
        // The tabs scroll: an icon reaching under "+" shows its left edge, its dots are under
        // "+"'s ground, where the strip's clip ends.
        let l = lay_out(300., 8, Some(0), 200.);
        assert!(l.overflow);
        let at = l.add - 10.;
        let scroll = l.places[3].left - at;
        assert!(shown(&[at], &[l.places[3].width], l.add, None)[0]);
        let _ = crate::sidebar::rows::take_dots_drawn();
        paint_marks(300., 3, scroll);
        assert!(!crate::sidebar::rows::take_dots_drawn());
    }

    #[test]
    fn a_visible_running_tab_does_schedule_its_dots() {
        let _ = crate::sidebar::rows::take_dots_drawn();
        paint_marks(300., 0, 0.);
        assert!(crate::sidebar::rows::take_dots_drawn());
    }

    #[test]
    fn a_tab_under_plus_or_past_the_view_is_not_built() {
        // Under "+" (its left at `end`), wholly: not shown; half out at either side: shown.
        assert!(!in_view(300., 40., 268.) && !in_view(268., 40., 268.) && !in_view(-40., 40., 268.));
        assert!(in_view(250., 40., 268.) && in_view(-39., 40., 268.));
        // The tab being dragged shows wherever it is.
        assert_eq!(shown(&[0., 500.], &[40., 40.], 268., Some(1)), vec![true, true]);
    }

    fn measured(whole: f32) -> Cuts {
        Cuts { ends: Vec::new(), whole, ellipsis: 10. }
    }

    #[test]
    fn changing_the_font_remeasures_the_same_title() {
        // Stand-in shaper: two real families have different metrics; no CoreText/window is launched.
        let state = StripState::default();
        assert_eq!(state.cuts_with("Widget", false, UiFont::Inter, || measured(100.)).whole, 100.);
        assert_eq!(state.cuts_with("Widget", false, UiFont::System, || measured(125.)).whole, 125., "cache must not reuse the other font's width");
    }

    #[test]
    fn same_font_reuses_its_measure() {
        let state = StripState::default();
        let a = state.cuts_with("Widget", false, UiFont::Inter, || measured(100.));
        let b = state.cuts_with("Widget", false, UiFont::Inter, || panic!("measured again"));
        assert!(Rc::ptr_eq(&a, &b));
    }

    #[test]
    fn the_titles_kept_are_bounded() {
        let state = StripState::default();
        for i in 0..3 * CUTS {
            state.cuts_with(&format!("Pagina {i}"), i % 2 == 0, if i % 3 == 0 { UiFont::Inter } else { UiFont::System }, || measured(i as f32));
            assert!(state.cuts.borrow().len() <= CUTS);
        }
    }

    /// A paired Computer's chat key, and its layout as the window shows it.
    fn paired() -> crate::front::ChatKey {
        crate::front::ChatKey::new(crate::front::Computer::Paired(crate::front::Pin::new(&"K".repeat(43)).unwrap()), "same").unwrap()
    }

    /// This Mac's chat `c` in the state a paired chat's panel is shown in, as this Mac's workspace
    /// projects it (`model::panel`): as many tabs, open or not, full or not, the same one in front.
    fn local_twin(remote: &Panel) -> Panel {
        let tabs: Vec<serde_json::Value> = (0..remote.tabs.len()).map(|i| serde_json::json!({ "id": format!("t{i}"), "title": format!("Scheda {i}"), "type": "media", "owner": "c" })).collect();
        let active = remote.active.as_deref().map(|a| if a == CHAT_TAB { CHAT_TAB.to_string() } else { format!("t{}", remote.tabs.iter().position(|t| t.id == a).unwrap()) });
        let doc: cadrega_core_client::WorkspaceState = serde_json::from_value(serde_json::json!({
            "width": remote.width, "tabs": tabs,
            "layouts": { "c": { "open": remote.open, "view": if remote.full { "full" } else { "side" }, "active": active } },
        }))
        .unwrap();
        crate::model::panel(&doc, "c")
    }

    /// What a control is and does, its name aside (the scenes' names follow the owner).
    fn acts(end: &[Control]) -> Vec<(Act, &'static str, &'static str, Option<&'static str>)> {
        end.iter().map(|c| (c.act, c.glyph, c.label, c.keys)).collect()
    }

    /// The same command sequence on a paired Computer's chat and on this Mac's chat gives the same
    /// strip, frame by frame: the same tabs in the same places on the same springs, the same pill,
    /// the same one in front, the same controls at its end and the same targets for the pointer
    /// and VoiceOver (each tab's box in the strip). Every owner's strip is laid out by one
    /// function (`plan`, `StripState::pose`); only the names the scenes press differ.
    #[test]
    fn a_local_and_a_paired_owner_lay_out_one_strip_for_one_command_sequence() {
        use crate::remote_tab::{Change, Kind, RemotePanel};
        let key = paired();
        let lane = |id: &str| Kind::agent(id).unwrap();
        let steps = [
            Change::Select(Kind::Media),
            Change::Select(Kind::Agents(None)),
            Change::Select(lane("e1")),
            Change::Select(lane("e2")),
            Change::Select(Kind::Media),
            Change::Full,
            Change::Chat,
            Change::Select(lane("e1")),
            Change::Side,
            Change::Close(lane("e2")),
            Change::Fold,
            Change::Open,
            Change::Full,
            Change::Close(lane("e1")),
            Change::Side,
        ];
        let mut layout = RemotePanel::default();
        let (mut here, mut there) = (StripState::default(), StripState::default());
        let natural = 160.;
        for (n, change) in steps.into_iter().enumerate() {
            layout.change(change.clone());
            let remote = Panel::remote_view(&key, &layout);
            let local = local_twin(&remote);
            assert_eq!((local.open, local.full, local.tabs.len()), (remote.open, remote.full, remote.tabs.len()), "step {n}: {change:?}");
            let (a, b) = (plan(&local, Caps::local(true)), plan(&remote, Caps::native(&remote)));
            // The same one in front, the same controls at the end, the same way out.
            assert_eq!((a.front, a.ids.len(), a.exit), (b.front, b.ids.len(), b.exit), "step {n}: {change:?}");
            assert_eq!(acts(&a.end), acts(&b.end), "step {n}: {change:?}");
            if !remote.open {
                continue;
            }
            let left = inset(true, false, remote.full, false);
            let exit = a.exit.then_some(268.);
            // A few frames of it, the springs on their way: the same at every one.
            for frame in 0..12 {
                for state in [&mut here, &mut there] {
                    state.frame += 1;
                    for motion in state.motion.values_mut() {
                        motion.step(1. / 120.);
                    }
                }
                let p = here.pose("c", &a.ids, a.front, local.full, 900., a.end.len(), left, exit, natural, false, false);
                let q = there.pose(&crate::front::Front::Chat(key.clone()).text(), &b.ids, b.front, remote.full, 900., b.end.len(), left, exit, natural, false, false);
                let at = format!("step {n} {change:?}, frame {frame}");
                assert_eq!((p.view.x, p.view.w, p.view.h), (q.view.x, q.view.w, q.view.h), "{at}");
                assert_eq!(p.laid, q.laid, "{at}");
                assert_eq!(p.glided.tabs, q.glided.tabs, "{at}");
                assert_eq!((p.glided.pill, p.glided.scroll, p.moving), (q.glided.pill, q.glided.scroll, q.moving), "{at}");
                // Each tab's box, where the pointer and VoiceOver find it, the i-th tab of each.
                let boxes = |p: &Pose| p.glided.tabs.iter().map(|t| (t.0 - p.glided.scroll, t.1)).collect::<Vec<_>>();
                assert_eq!(boxes(&p), boxes(&q), "{at}");
            }
        }
    }

    /// The full view's left zone: the chat's tab as wide as its title up to its most, cut past
    /// that, its bubble alone in a narrow window; the arrow right after it; the tabs after both.
    #[test]
    fn the_full_views_left_zone_is_the_chats_tab_then_its_arrow_then_the_tabs() {
        // A short title: whole, as wide as it needs.
        let z = lead_zone(PAD, 900., 60., true);
        assert_eq!(z.chat, (PAD, chat_natural(60.)));
        assert!(z.titled && z.whole);
        assert_eq!(z.restore, Some(PAD + chat_natural(60.) + GAP));
        assert_eq!(z.end, PAD + chat_natural(60.) + GAP + RESTORE + 2. * GAP);
        // A long one: no wider than its most, its title cut (and said in a tip).
        let z = lead_zone(PAD, 900., 600., true);
        assert_eq!(z.chat.1, CHAT_MAX);
        assert!(z.titled && !z.whole);
        // A narrow window: no more than its share of the room, then its bubble alone.
        let z = lead_zone(PAD, 300., 600., true);
        assert_eq!(z.chat.1, (300. * CHAT_SHARE).floor());
        assert!(z.titled && !z.whole);
        let z = lead_zone(PAD, 150., 600., true);
        assert_eq!((z.chat.1, z.titled), (ICON_MIN, false));
        // No arrow (a tab only beside the chat): the tabs right after the chat's tab.
        let z = lead_zone(220., 900., 60., false);
        assert_eq!((z.restore, z.end), (None, 220. + chat_natural(60.) + 2. * GAP));
    }

    /// The full view's tabs scroll on their own: the chat's tab and its arrow never are among
    /// them, the end controls never move, and the pill is the chat's (at the left) or a tab's (in
    /// the middle), never both. For a local chat and a paired one alike.
    #[test]
    fn at_full_view_only_the_panels_tabs_scroll_between_the_fixed_zones() {
        use crate::remote_tab::{Change, Kind, RemotePanel};
        let key = paired();
        let mut layout = RemotePanel::default();
        for i in 0..12 {
            layout.change(Change::Select(Kind::agent(&format!("e{i}")).unwrap()));
        }
        layout.change(Change::Full);
        for chat in [false, true] {
            if chat {
                layout.change(Change::Chat);
            }
            let remote = Panel::remote_view(&key, &layout);
            let local = local_twin(&remote);
            let mut state = StripState::default();
            for (owner, panel, caps) in [("c", &local, Caps::local(true)), ("p", &remote, Caps::native(&remote))] {
                let plan = plan(panel, caps);
                assert_eq!(plan.ids.len(), 12, "only the panel's tabs scroll");
                assert!(plan.ids.iter().all(|id| id != CHAT_TAB));
                assert_eq!(plan.chat_front, chat);
                assert_eq!(plan.front.is_none(), chat, "the pill is the chat's or a tab's, never both");
                assert_eq!(plan.lead.iter().map(|c| c.act).collect::<Vec<_>>(), [Act::Chat, Act::View]);
                assert_eq!(plan.end.iter().map(|c| c.act).collect::<Vec<_>>(), [Act::Summary, Act::Fold]);
                let exit = plan.exit.then_some(268.);
                let strip_w = 900.;
                let left = inset(true, false, true, false);
                let room = view_with(strip_w, plan.end.len(), left, 268. - BUTTON).w;
                let zone = lead_zone(left, room, 120., true);
                let pose = state.pose(owner, &plan.ids, plan.front, true, strip_w, plan.end.len(), zone.end, exit, 160., false, true);
                // The tabs' view begins after the arrow and ends where the end controls begin.
                assert_eq!(pose.view.x, zone.end);
                assert!(zone.restore.unwrap() + RESTORE <= pose.view.x);
                assert_eq!(pose.view.x + pose.view.w, view_with(strip_w, plan.end.len(), left, 268. - BUTTON).x + room);
                assert!(pose.laid.overflow, "twelve tabs scroll");
                assert_eq!(pose.glided.pill.is_some(), !chat);
                // Scrolled as far as they go: the zones stay where they are, only the tabs move.
                state.scroll.insert(owner.to_string(), 10_000.);
                let far = state.pose(owner, &plan.ids, plan.front, true, strip_w, plan.end.len(), zone.end, exit, 160., false, true);
                assert_eq!((far.view.x, far.view.w), (pose.view.x, pose.view.w));
                assert_eq!(far.glided.scroll, far.laid.max_scroll(far.view.w));
                assert!(far.glided.scroll > 0.);
            }
        }
    }

    /// «Esci»'s ground under the pointer has the pill's own radius, as `paint_surface` draws the
    /// pill in its 36-high box: never a box of another radius past the pill's corners.
    #[test]
    fn the_way_outs_hover_has_the_pills_own_shape() {
        let pill = Surface { fill: Paint::Solid(gpui::black()), rim: None, border: None, edge: None, shadows: Vec::new(), radius: 999. };
        let hover = hover_ground(&pill, gpui::white());
        assert_eq!(hover.radius, pill.radius);
        assert_eq!(drawn_radius(hover.radius, TAB_H), TAB_H / 2.);
        assert_eq!(drawn_radius(10., TAB_H), 10.);
        assert!(hover.rim.is_none() && hover.shadows.is_empty());
    }

    /// A window of paired Computers only (no chat of this Mac's): each chat's strip is laid out by
    /// its own key, and two of them at once (one crossing to the other) keep their own springs.
    #[test]
    fn a_window_of_paired_chats_only_lays_out_each_strip_on_its_own() {
        use crate::remote_tab::{Change, Kind, RemotePanel};
        let one = paired();
        let two = crate::front::ChatKey::new(one.computer().clone(), "other").unwrap();
        let mut state = StripState::default();
        let mut laid = Vec::new();
        for (key, tabs) in [(&one, 2usize), (&two, 4)] {
            let mut layout = RemotePanel::default();
            for kind in [Kind::Media, Kind::Agents(None), Kind::agent("e1").unwrap(), Kind::agent("e2").unwrap()].into_iter().take(tabs) {
                layout.change(Change::Select(kind));
            }
            let panel = Panel::remote_view(key, &layout);
            let plan = plan(&panel, Caps::native(&panel));
            let name = crate::front::Front::Chat(key.clone()).text();
            let pose = state.pose(&name, &plan.ids, plan.front, panel.full, 900., plan.end.len(), PAD, None, 160., false, true);
            laid.push((name, pose.glided.tabs.len()));
        }
        assert_eq!(laid.iter().map(|(_, n)| *n).collect::<Vec<_>>(), [2, 4]);
        assert!(laid.iter().all(|(name, _)| state.motion.contains_key(name)));
        assert_ne!(laid[0].0, laid[1].0);
    }
}
