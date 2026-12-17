//! The chat floating over a tool of the full view (FloatingChat.tsx, floatingGeometry.ts,
//! floating-chat.css), as Codex floats it. When a chat's panel covers the whole workspace with
//! a tab in front, the chat's own surface is placed small over the tab: a card on the room's
//! bottom edge (the panel's body), on the right or in the middle, 18 points from the edges.
//!
//! At rest the card shows the composer alone: the page is laid out as tall as the chat is
//! when open, and its top is cut off (`Place::cut`) down to where the composer begins, which
//! the page says (`composer`). Under the pointer the title row opens above it; a click on the
//! composer opens the chat above it; a click elsewhere or Escape closes it again; reduced, it
//! is a round button. The card is dragged by its title row and lands on the nearer place,
//! widened from either side, made taller from the top while the chat shows. All of it moves
//! natively, as layers; what is let go is one `floating.set` of the workspace, the core's.
use crate::kit::elements::paint_surface;
use crate::kit::icon;
use crate::kit::style::Corners;
use crate::kit::fonts::Tracking;
use crate::kit::text::Typeset;
use crate::layout::Regions;
use crate::model::{CHAT_TAB, ChatPlace, Panel};
use crate::motion::{EASE, Rect, bezier};
use crate::shell::Shell;
use crate::sidebar::menu::{Entry, Item, Side};
use crate::sidebar::placed;
use crate::sidebar::style::kind;
use crate::surfaces::Place;
use cadrega_core_client::FloatingAnchor;
use cocoa::base::id;
use gpui::{
    AnyElement, ClickEvent, Context, CursorStyle, DispatchPhase, Hsla, InteractiveElement, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, ParentElement, StatefulInteractiveElement, Styled, Window, canvas, div, px,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// floatingGeometry.ts's `FLOATING`: Codex's measures at 120 %, in points.
const MARGIN: f32 = 18.;
const WIDTH: f32 = 791.;
const MIN_WIDTH: f32 = 360.;
const HEIGHT: f32 = 547.;
const MIN_HEIGHT: f32 = 240.;
/// The title row over the composer.
const HEAD: f32 = 52.;
/// The round button of a reduced chat.
const BUBBLE: f32 = 42.;
const RADIUS: f32 = 25.;
/// The landing back on a place: CSS `ease`.
const LANDING: Duration = Duration::from_millis(250);
/// Distance from the bottom edge within which releasing a drag gently re-docks at the bottom.
const BOTTOM_SNAP: f32 = 36.;
/// Distance from the right/center horizontal anchors when docking at the bottom.
const ANCHOR_SNAP: f32 = 36.;
/// The composer's height before the page has said it.
const FOOT: f32 = 90.;
/// Immagini's door on the card: the floating composer's one line (`.chat-composer.is-compact`
/// on `.fc-card`, 51 px).
const IMAGINE_FOOT: f32 = 51.;
/// Closing, the chat goes at once and the card follows (`.fc-body-inner`'s 60 ms).
const CLOSING: Duration = Duration::from_millis(60);
/// Back from the Panoramica, a card its page laid out after the Panoramica had gone comes up
/// into its place over this.
const ARRIVE: Duration = Duration::from_millis(240);
/// How far past the room's bottom edge a card out of its place goes: out of sight, its shadow too.
const BELOW: f32 = 24.;
/// Reduced, the card's content is gone this far into its shrinking (`.fc-card[data-morph]`).
const GONE: f32 = 0.6;
/// `.fc-card`'s `box-shadow` in the stylesheet: `0 3px 10px rgba(0, 0, 0, 0.22)` under its ring.
const SHADOW: (f32, f32, f32, f32) = (0., 3., 10., 0.22);

/// How far a card's ring reaches outside it: the style's `0 0 0 1px` (Flat's), none where the
/// style draws its rim inside the card (Fumé's border-box rim).
fn ring(s: &crate::kit::theme::Surface) -> f32 {
    s.shadows.iter().filter(|sh| !sh.inset && sh.blur == 0. && sh.x == 0. && sh.y == 0.).map(|sh| sh.spread).fold(0., f32::max)
}

/// The line over the composer once something shows above it (`.fc-foot::before`'s `--fc-sep`,
/// FloatingChat.tsx): there as soon as the chat shows, else with the title row past half open.
fn separator(head: f32, body: f32) -> f32 {
    (if body > 1. { 1f32 } else { 0. }).max((head - 0.55) / 0.35).clamp(0., 1.)
}

/// The card's corners: 4 px rounder-in as it shrinks into its round button, never more than
/// half its side (CSS's own clamp).
fn corners(mini: f32, r: Rect) -> f32 {
    (RADIUS - 4. * mini).min(r.w / 2.).min(r.h / 2.).max(0.)
}

/// What of the floating composer stands above the card, as the card's height is taken from the
/// composer's (`full = head + shown - tray`): `tray`, and `lift`, the part of it that floats over
/// the card, transparent round it, its title row's gap aside. A native composer says where the
/// card's ground begins in it (`ground`, `gap` of title row included): what is above floats
/// while the chat is closed (FloatingChat.tsx: the tray and the approvals over `.fc-card-wrap`),
/// and goes into the card as it opens, over the composer under the chat as in the column. A
/// page says its tray itself (`page_tray`).
pub fn floating_above(native: bool, ground: f32, gap: f32, body: f32, foot: f32, page_tray: Option<f32>) -> (f32, f32) {
    if !native {
        let tray = page_tray.unwrap_or(0.).min(foot).max(0.);
        return (tray, tray);
    }
    let open = body.clamp(0., 1.);
    let lift = ((ground - gap).max(0.) * (1. - open)).min(foot);
    ((lift + gap).min(foot), lift)
}

/// Where the card rests and how big: the workspace's `floating`, or a drag's or a resize's
/// until it is let go.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geometry {
    pub anchor: FloatingAnchor,
    pub width: f32,
    pub height: f32,
    pub minimized: bool,
}

impl Default for Geometry {
    fn default() -> Self {
        Self { anchor: FloatingAnchor::Right, width: WIDTH, height: HEIGHT, minimized: false }
    }
}

/// The room the card floats in: the tool under the strip, its width and height.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Room {
    pub w: f32,
    pub h: f32,
}

fn clamp(value: f32, min: f32, max: f32) -> f32 {
    value.max(min).min(max.max(min))
}

/// As wide as asked, never wider than the room leaves between its margins.
pub fn fit_width(width: f32, room: Room) -> f32 {
    let most = room.w - 2. * MARGIN;
    clamp(width, MIN_WIDTH.min(most), most).round()
}

pub fn fit_height(height: f32, room: Room) -> f32 {
    let most = room.h - 2. * MARGIN;
    clamp(height, MIN_HEIGHT.min(most), most).round()
}

/// The card's right edge on its anchor, from the room's left.
pub fn anchored_right(anchor: FloatingAnchor, width: f32, room: Room) -> f32 {
    match anchor {
        FloatingAnchor::Right => room.w - MARGIN,
        FloatingAnchor::Center => (room.w + width) / 2.,
    }
}

pub fn anchored_bottom(room: Room) -> f32 {
    room.h - MARGIN
}

/// Where a released card lands: the nearer place, by its centre. There is none on the left:
/// dropped there, the card goes to the middle.
#[cfg(test)]
pub fn nearest_anchor(center_x: f32, width: f32, room: Room) -> FloatingAnchor {
    let (middle, right) = (room.w / 2., room.w - MARGIN - width / 2.);
    if (center_x - right).abs() < (center_x - middle).abs() { FloatingAnchor::Right } else { FloatingAnchor::Center }
}

/// Dragged by the pointer, inside the room's margins: how far the card's bottom-right corner is from its place.
pub fn drag_offset(start: (f32, f32), pointer: (f32, f32), anchor: FloatingAnchor, (width, height): (f32, f32), room: Room) -> (f32, f32) {
    let (right, bottom) = (anchored_right(anchor, width, room), anchored_bottom(room));
    (
        clamp(start.0 + pointer.0, MARGIN + width - right, room.w - MARGIN - right),
        clamp(start.1 + pointer.1, MARGIN + height - bottom, anchored_bottom(room) - bottom),
    )
}

/// Released: the place it lands on, and where it is now, measured from there.
#[cfg(test)]
pub fn release(offset: (f32, f32), anchor: FloatingAnchor, width: f32, room: Room) -> (FloatingAnchor, (f32, f32)) {
    let right = anchored_right(anchor, width, room) + offset.0;
    let landed = nearest_anchor(right - width / 2., width, room);
    (landed, (right - anchored_right(landed, width, room), offset.1))
}

/// Released after a drag: stays freely where dropped when lifted above the bottom dock zone;
/// within `BOTTOM_SNAP` of the bottom edge, gently re-docks to the bottom (and snaps
/// horizontally to `Right` or `Center` when within `ANCHOR_SNAP` of either).
/// Returns `(next_anchor, current_offset_in_next_anchor, target_offset_in_next_anchor)`.
pub fn settle_release(offset: (f32, f32), anchor: FloatingAnchor, (width, height): (f32, f32), room: Room) -> (FloatingAnchor, (f32, f32), (f32, f32)) {
    let clamped = drag_offset(offset, (0., 0.), anchor, (width, height), room);
    if (-clamped.1) > BOTTOM_SNAP {
        return (anchor, clamped, clamped);
    }
    let right = anchored_right(anchor, width, room) + clamped.0;
    let d_right = (right - anchored_right(FloatingAnchor::Right, width, room)).abs();
    let d_center = (right - anchored_right(FloatingAnchor::Center, width, room)).abs();
    if d_right <= ANCHOR_SNAP && d_right <= d_center {
        let cur_dx = right - anchored_right(FloatingAnchor::Right, width, room);
        (FloatingAnchor::Right, (cur_dx, clamped.1), (0., 0.))
    } else if d_center <= ANCHOR_SNAP {
        let cur_dx = right - anchored_right(FloatingAnchor::Center, width, room);
        (FloatingAnchor::Center, (cur_dx, clamped.1), (0., 0.))
    } else {
        (anchor, clamped, (clamped.0, 0.))
    }
}

/// Widened or narrowed from one side: the other side stays where it was until let go.
pub fn resize_width(left: bool, width0: f32, offset0: (f32, f32), delta: f32, anchor: FloatingAnchor, room: Room) -> (f32, (f32, f32)) {
    let width = fit_width(width0 + if left { -delta } else { delta }, room);
    let right0 = anchored_right(anchor, width0, room) + offset0.0;
    let right = if left { right0 } else { right0 - width0 + width };
    (width, (right - anchored_right(anchor, width, room), offset0.1))
}

/// The page on the card: how tall it is laid out, and how much of it shows from its bottom
/// with the chat `body` of its way open (the composer alone at rest, `foot` tall as the page
/// says it). Laid out as tall as the card is open below its title row, from the card's
/// geometry alone, never from the composer measured in it: a report sized from the page would
/// size it again (a new chat's band was its whole box, and the card grew by 80 a generation).
pub fn laid_out(g: Geometry, foot: f32, body: f32) -> (f32, f32) {
    let page = (g.height - HEAD).max(FOOT);
    let foot = foot.min(page);
    (page, body * (page - foot) + foot)
}

/// A saved geometry made to fit the room it is shown in.
pub fn fit(g: Geometry, room: Room) -> Geometry {
    Geometry { width: fit_width(g.width, room), height: fit_height(g.height, room), ..g }
}

/// `CADREGA_FLOATING_AT=<k>` (the checks' pictures): each motion of the card held `k` of its
/// way (0 to 1), however long it has been.
fn held() -> Option<f32> {
    static HELD: std::sync::OnceLock<Option<f32>> = std::sync::OnceLock::new();
    *HELD.get_or_init(|| std::env::var("CADREGA_FLOATING_AT").ok().and_then(|v| v.parse::<f32>().ok()))
}

/// A critically damped spring (floatingGeometry.ts's): ω 32 rad/s, the chat opening at 43.
/// Retargeted while it moves, it keeps its speed.
#[derive(Clone, Copy, Debug)]
struct Spring {
    value: f32,
    from: f32,
    /// Per millisecond.
    velocity: f32,
    t0: Option<Instant>,
    /// Where it was when last given a target (for `held`).
    start: Option<f32>,
    target: f32,
    omega: f32,
}

impl Spring {
    fn new(value: f32) -> Self {
        Self { value, from: value, velocity: 0., t0: None, start: None, target: value, omega: 32. }
    }
    fn set(&mut self, target: f32, now: Instant, omega: f32) {
        if target == self.target {
            return;
        }
        self.step(now);
        self.from = self.value;
        self.t0 = Some(now);
        self.start = Some(self.value);
        self.target = target;
        self.omega = omega;
    }
    fn jump(&mut self, target: f32) {
        self.value = target;
        self.from = target;
        self.target = target;
        self.velocity = 0.;
    }
    fn step(&mut self, now: Instant) {
        let Some(t0) = self.t0 else { return };
        let w = self.omega / 1000.;
        let t = now.saturating_duration_since(t0).as_secs_f32() * 1000.;
        let (a, b) = (self.from - self.target, self.velocity + w * (self.from - self.target));
        let e = (-w * t).exp();
        self.value = self.target + (a + b * t) * e;
        let v = (self.velocity - w * b * t) * e;
        if t > 0. {
            self.from = self.value;
            self.velocity = v;
            self.t0 = Some(now);
        }
        if let (Some(start), Some(k)) = (self.start, held())
            && (self.target - start).abs() > 1e-6
            && (self.value - start) / (self.target - start) > k
        {
            self.value = start + k * (self.target - start);
            self.from = self.value;
            self.velocity = 0.;
            return;
        }
        if (self.value - self.target).abs() < 0.0005 && v.abs() < 0.00005 {
            self.jump(self.target);
        }
    }
    fn settled(&self) -> bool {
        self.value == self.target && self.velocity == 0.
    }
}

#[derive(Clone, Copy)]
enum Gesture {
    /// By the title row: where the pointer began, and the offset then.
    Drag { x0: f32, y0: f32, start: (f32, f32), height: f32 },
    /// From a side (true: the left) or the top: where the pointer began, the geometry and offset then.
    Width { left: bool, x0: f32, start: Geometry, offset: (f32, f32) },
    Height { y0: f32, start: Geometry },
}

/// The card of the chat in front, as last placed: for its chrome and the pointer.
#[derive(Clone, Copy)]
struct Card {
    /// The whole card in the window, title row included.
    rect: Rect,
    room: Rect,
    g: Geometry,
    head: f32,
    mini: f32,
    /// How far a switch has it off its place this frame: its chrome is drawn there.
    dx: f32,
    /// How much of the composer floats above the card (a new chat's tray, the chat's bands): the
    /// pointer over it is over the card, as over `.floating-chat`.
    lift: f32,
    /// Immagini's door rather than a composer (`imagine_door`).
    imagine: bool,
}

pub struct Floating {
    /// Where each floating page's composer begins, from its bottom, as it said, and how much of
    /// that stands above the card (a new chat's project bar, FloatingChat's tray).
    pub(crate) foot: HashMap<String, f32>,
    pub(crate) tray: HashMap<String, f32>,
    /// A resize's geometry, shown until it is let go.
    preview: Option<Geometry>,
    /// The card away from its place: freely positioned, dragged, or gently docking to a target.
    offset: (f32, f32),
    landing: Option<(Instant, (f32, f32), (f32, f32))>,
    gesture: Option<Gesture>,
    hover: bool,
    /// The chat shows above the composer.
    expanded: bool,
    /// The chat was open last frame; when it began to close (its timeline fades at once).
    body_open: bool,
    closed_at: Option<Instant>,
    head: Spring,
    body: Spring,
    mini: Spring,
    /// The chat the springs are for: another one opens closed, as a new card.
    of: crate::front::Front,
    card: Option<Card>,
    /// Every card placed this frame (two while a switch crosses): their grounds.
    grounds: Vec<Ground>,
    /// The card in front was asked back from the Panoramica and its page has not laid it out
    /// on the card yet: out of sight until it has; then when it began to come up.
    late: bool,
    arrive: Option<Instant>,
}

/// A card placed this frame: where it shows with the switch's offset, how far reduced, at its
/// fade, and where its composer begins with how much the line over it shows; it is drawn only
/// inside its room, which it leaves by the bottom.
#[derive(Clone, Copy)]
struct Ground {
    rect: Rect,
    room: Rect,
    mini: f32,
    opacity: f32,
    foot_top: f32,
    sep: f32,
}

impl Default for Floating {
    fn default() -> Self {
        Self {
            foot: HashMap::new(),
            tray: HashMap::new(),
            preview: None,
            offset: (0., 0.),
            landing: None,
            gesture: None,
            hover: false,
            expanded: false,
            body_open: false,
            closed_at: None,
            head: Spring::new(0.),
            body: Spring::new(0.),
            mini: Spring::new(0.),
            of: crate::front::Front::new_chat(),
            card: None,
            grounds: Vec::new(),
            late: false,
            arrive: None,
        }
    }
}

impl Shell {
    #[cfg(test)]
    pub(crate) fn set_floating_preview(&mut self, geometry: Geometry) {
        self.floating.preview = Some(geometry);
    }

    /// The geometry the person left, as the workspace keeps it.
    fn floating_saved(&self) -> Geometry {
        let saved = self.model.as_ref().and_then(|m| m.workspace.as_ref()).and_then(|w| w.floating.as_ref());
        saved.map_or_else(Geometry::default, |f| Geometry { anchor: f.anchor, width: f.width as f32, height: f.height as f32, minimized: f.minimized })
    }

    /// Whether the parent composer is visible in the requested layout. A full-view side chat
    /// supplies its own composer; a minimised parent card has no text field.
    /// Never taken from where things happen to be placed at this instant (a switch in flight
    /// leaves a composer that is meant to show placed nowhere for a frame).
    /// A paired Computer's chat has a composer while its Computer's page takes its keys
    /// (`keyboard_page_key`: coming and opened, as this Mac's), else none.
    pub(crate) fn composer_meant(&self, conversation: &crate::front::Front) -> bool {
        // A paired Computer's chat has a composer only while its Computer's page is there or coming (P1a).
        if !self.native_footer(conversation) && conversation.paired().is_some() && self.keyboard_page_key(conversation).is_none() {
            return false;
        }
        self.parent_composer_meant(self.panel_of(conversation).place_for(conversation)) && !self.remote_tab_covers(conversation)
    }

    pub(crate) fn parent_composer_meant(&self, place: ChatPlace<'_>) -> bool {
        match place {
            ChatPlace::Column => true,
            ChatPlace::Card => !self.floating.preview.unwrap_or_else(|| self.floating_saved()).minimized,
            ChatPlace::Side { .. } => false,
        }
    }

    /// The chat shows above the composer, as a press on the composer does.
    pub(crate) fn floating_open(&mut self, cx: &mut Context<Self>) {
        self.floating.of = self.current.clone();
        self.floating.expanded = true;
        cx.notify();
    }

    /// "Riduci a icona": the card becomes its round button.
    pub(crate) fn floating_reduce(&mut self, cx: &mut Context<Self>) {
        let Some(card) = self.floating.card else { return };
        self.sidebar.menu.close(cx);
        self.floating.expanded = false;
        self.floating_commit(Geometry { minimized: true, ..card.g }, cx);
    }

    /// The page says where its composer begins.
    pub(crate) fn floating_foot(&mut self, from: &str, height: f32, card: Option<f32>) {
        self.floating.foot.insert(from.to_string(), height);
        self.floating.tray.insert(from.to_string(), card.map_or(0., |c| (height - c).max(0.)));
    }

    pub(crate) fn floating_moving(&self) -> bool {
        let f = &self.floating;
        // A late composer reports its geometry by an event. Its card is still until then.
        (f.card.is_some() && (f.gesture.is_some() || f.landing.is_some() || !f.head.settled() || !f.body.settled() || !f.mini.settled())) || f.arrive.is_some()
    }

    /// Whether the chat in front floats now, at rest: the deck leaves it alone then.
    pub(crate) fn floating_now(&self) -> bool {
        self.floating.card.is_some()
    }

    /// Whether the floating card shows the chat in front above its composer: only then is it
    /// there to be read.
    pub(crate) fn floating_expanded(&self) -> bool {
        self.floating.expanded && self.floating.of == self.current
    }

    /// The card in the window as last drawn, title row included (for the checks' `say`).
    pub(crate) fn floating_rect(&self) -> Option<Rect> {
        self.floating.card.map(|c| Rect { x: c.rect.x + c.dx, ..c.rect })
    }

    /// Puts a chat floating over its panel's tab, if it floats; tells its page so. `away` is how
    /// far it is on its way out of its place, down past the room's bottom edge (0 at home, 1 out
    /// of sight): the Panoramica's way as it opens or closes (shell.rs `pano_windows`).
    /// Studio's Media view has no floating chat card.
    pub(crate) fn place_floating(&mut self, view: id, conversation: &crate::front::Front, regions: &Regions, panel: &Panel, dx: f32, opacity: f32, away: f32, window:&mut Window,cx:&mut Context<Self>) {
        let surface = format!("chat:{}", conversation.text());
        let front = *conversation == self.current;
        let floats = panel.place_for(conversation) == ChatPlace::Card && regions.body.is_some();
        if conversation.local().is_some() {
            self.surfaces.context(&self.helper, &surface, serde_json::json!({ "floating": floats }));
        }
        if front && !floats {
            self.floating.card = None;
            // Nothing of it is under the pointer, and the pointer's moves no longer reach it.
            self.floating.hover = false;
            // No card is on its way back either, nor held: one waited for would keep the
            // window drawing.
            self.floating.late = false;
            self.floating.arrive = None;
            self.floating_let_be();
        }
        let Some(room_rect) = regions.body.filter(|_| floats) else { return };
        // On the way to the full view the card is laid out where it will rest, in the room the
        // full view gives it, never in the room the panel has so far (it was narrow, and the
        // composer in it wrapped letter by letter): it comes up from below there, at its size.
        let room_rect = if self.panel.moving_for(conversation, &self.current).is_some_and(|m| m.full) {
            let (mut frame, _) = self.frame_for(conversation);
            frame.moving = None;
            frame.regions().body.unwrap_or(room_rect)
        } else {
            room_rect
        };
        let room = Room { w: room_rect.w, h: room_rect.h };
        let saved = self.floating.preview.unwrap_or_else(|| self.floating_saved());
        let g = fit(saved, room);
        let active = !conversation.is_draft();
        // Immagini in front with a tool in the full view: its page is no composer the card can
        // show (it drew an empty card); the card is Immagini's own door instead (`imagine_door`).
        let imagine = self.imagine_floats(conversation) && !g.minimized;
        let (head, body, mini, offset, fade) = if front {
            self.floating_step(conversation, g, active, imagine)
        } else {
            (if active && !g.minimized && !imagine { 1. } else { 0. }, 0., if g.minimized { 1. } else { 0. }, (0., 0.), 0.)
        };
        let native = self.native_footer(conversation) && !g.minimized && !imagine;
        // Its title row opens under what floats above the card, the chat closed (`float_gap`).
        let gap = if native { head * HEAD * (1. - body) } else { 0. };
        let (foot, ground) = if native {
            self.measure_floating_footer(conversation, g.width, (g.height - HEAD).max(FOOT), gap, window, cx)
        } else if imagine {
            (IMAGINE_FOOT, 0.)
        } else {
            (self.floating.foot.get(&surface).copied().unwrap_or(FOOT), 0.)
        };
        let (page, shown) = laid_out(g, foot, body);
        let foot = foot.min(page);
        // Immagini's door has nothing over it; a native composer says it itself, and is kept for
        // the card reducing to its round button (no longer laid out then).
        let page_tray = if imagine { None } else { self.floating.tray.get(&surface).copied() };
        let (tray, lift) = floating_above(native, ground, gap, body, foot, page_tray);
        if native {
            self.floating.tray.insert(surface.clone(), tray);
        }
        let full = head * HEAD + shown - tray;
        // While what floated over the card goes into it as the chat opens, the chat coming in
        // under the title row is shown in proportion: the row never stands over its lines.
        let opening = shown - foot;
        let fade = if native && tray > 0. && opening > 0. { fade * ((opening - tray) / opening).clamp(0., 1.) } else { fade };
        let (w, h) = (g.width + (BUBBLE - g.width) * mini, full + (BUBBLE - full) * mini);
        // It slides rather than fades: the hole it cuts in the tab goes with it, and what it
        // uncovers is the tab's own.
        // Reduced to its round button it shows nothing of its page, which is not laid out on
        // the card then (below): there is nothing to wait for.
        let ready = imagine || self.native_footer(conversation) || !self.column_native(conversation) || g.minimized || conversation.local().is_some_and(|c| self.column_on_card(c));
        let away = if front { self.floating_arrival(away, ready) } else { away };
        // Inside the room at its size now, wherever it was dragged: dragged up while it showed
        // its composer alone, it opened taller than the room left above it, its top past the
        // window's.
        let top_lift = if mini == 0. { lift } else { 0. };
        let right = (room_rect.x + anchored_right(g.anchor, g.width, room) + offset.0).max(room_rect.x + MARGIN + w).min(room_rect.x + room.w - MARGIN);
        let rest = (room_rect.y + anchored_bottom(room) + offset.1).max(room_rect.y + MARGIN + h + top_lift).min(room_rect.y + anchored_bottom(room));
        let bottom = rest + (h + MARGIN + BELOW) * away;
        let rect = Rect { x: right - w, y: bottom - h, w, h };
        crate::motion::frame_log(|| format!("  floating {} at {:.1} {:.1} w {:.1} h {:.1} foot {foot:.1} page {page:.1} body {body:.3}", crate::shell::short(&conversation.text()), rect.x + dx, rect.y, rect.w, rect.h));
        let radius = corners(mini, rect);
        // The card and its ring are cut out of the tab under it: the window's own drawing of
        // them (its ground, ring and title row, under every page) shows there; its shadow is
        // cast on the tab by a layer over it.
        if let Some(tab) = panel.active.as_ref().map(|t| format!("tab:{t}")) {
            if let Some(under) = self.surfaces.placed(&tab) {
                let ring = ring(&self.theme.floating);
                let lift = if native { lift } else { 0. };
                let left = right - g.width + dx;
                let extra = if native && lift > 0. {
                    if mini > 0. {
                        // While shrinking to/growing from the round button, `within` clips the
                        // column to `rect`, so nothing is drawn above the card's top edge.
                        Some(Vec::new())
                    } else {
                        self.floating_above_holes(conversation, left, bottom - foot, rect.y)
                    }
                } else {
                    Some(Vec::new())
                };
                // Cut the exact floating pieces (inset tray ear, centred live-diff pill,
                // approvals) out of the tab underneath so margins beside them stay transparent;
                // fall back to their bounding box only if no native layout was measured.
                let (fallback_lift, extra) = match extra {
                    Some(holes) => (0., holes),
                    None => (lift, Vec::new()),
                };
                let hole = Some([rect.x + dx - ring, rect.y - fallback_lift - ring, rect.w + 2. * ring, rect.h + fallback_lift + 2. * ring, radius + ring]);
                self.surfaces.place(view, &self.helper, &tab, Place { hole, ..under });
                if !extra.is_empty() {
                    self.surfaces.set_extra_holes(&tab, extra);
                }
            }
        }
        // The line over the composer: at the top of the card's composer (under the title row),
        // what floats above the card going into it as the chat opens.
        let foot_top = bottom - foot + if native { tray } else { 0. };
        self.floating.grounds.push(Ground { rect: Rect { x: rect.x + dx, ..rect }, room: Rect { x: room_rect.x + dx, ..room_rect }, mini, opacity, foot_top, sep: separator(head, shown - foot) });
        if front {
            self.floating.card = Some(Card { rect, room: room_rect, g, head, mini, dx, lift, imagine });
            if !view.is_null() {
                self.surfaces.shadow(view, [rect.x + dx, rect.y, rect.w, rect.h, radius], SHADOW, 1., opacity);
            }
        }
        // Reducing, the content fades where it stays, gone before the round button comes; then
        // the page is out of the way of the pointer.
        let content = (1. - mini / GONE).clamp(0., 1.);
        if content <= 0. || imagine {
            return;
        }
        // Pinned to the card's bottom right, cut to the card while it shrinks.
        let left = right - g.width + dx;
        let within = (mini > 0.).then(|| Rect { x: rect.x + dx, y: rect.y + head * HEAD, w: rect.w, h: (rect.h - head * HEAD).max(0.) });
        // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1): the composer surface's footer at
        // the card's bottom, the timeline above it as the chat opens, laid out as tall as it is
        // open and showing its bottom first; the card is its ground.
        if self.column_native(conversation) {
            let at = (left, bottom - page);
            // The card's colour where the chat's fade is, just over the composer.
            let under = self.theme.floating.fill.at((bottom - foot - 30. - rect.y) / rect.h.max(1.));
            let column = crate::column::ColumnPlace {
                at,
                home: at,
                size: (g.width, page),
                scale: 1.,
                cut: page - shown,
                opacity: opacity * content,
                fade,
                radius,
                z: 2.,
                ground: false,
                under: Some(under),
                floating: true,
                card: true,
                within,
                footer: true,
                underlap: 0.,
            };
            return self.place_column(view, conversation, column);
        }
        let mut place = Place { opacity: opacity * content, radius, z: 2., cut: page - shown, ..Place::at_home(left, bottom - shown, g.width, page) };
        if let Some(card) = within {
            let part = Rect { x: left, y: bottom - shown, w: g.width, h: shown };
            let inside = crate::column::intersect(part, card);
            if inside.w <= 0. || inside.h <= 0. {
                return;
            }
            place.window = Some([inside.x - part.x, page - shown + inside.y - part.y, inside.w, inside.h]);
            place.at = (inside.x, inside.y);
        }
        if self.frame.chrome.is_some() && let Some(wide) = self.frame_for(conversation).0.page_frame().regions().body {
            place = place.reveal(fit_width(saved.width, Room { w: wide.w, ..room }), 0.5);
        }
        self.surfaces.place(view, &self.helper, &surface, place);
    }

    /// How far the card in front is out of its place: the Panoramica's way while it moves (out
    /// of sight while its page has not laid it out on the card); once home, a card laid out
    /// late comes up into its place over `ARRIVE`.
    fn floating_arrival(&mut self, away: f32, ready: bool) -> f32 {
        let f = &mut self.floating;
        if away > 0. {
            f.late = !ready;
            f.arrive = None;
            return if ready { away } else { 1. };
        }
        if f.late {
            if !ready {
                return 1.;
            }
            f.late = false;
            f.arrive = Some(Instant::now());
        }
        let Some(at) = f.arrive else { return 0. };
        let t = (at.elapsed().as_secs_f32() / ARRIVE.as_secs_f32()).min(held().unwrap_or(1.));
        if t >= 1. {
            f.arrive = None;
        }
        1. - crate::motion::smooth(t)
    }

    /// The card out of the room in the Panoramica: nothing of it under the pointer.
    pub(crate) fn floating_gone(&mut self) {
        self.floating.card = None;
        self.floating.arrive = None;
        // Without a card the pointer's moves no longer reach it: it would come back hovered.
        self.floating.hover = false;
    }

    /// The Panoramica opens over the card: it closes its chat, and comes back closed.
    pub(crate) fn floating_leave(&mut self) {
        let f = &mut self.floating;
        f.expanded = false;
        f.late = false;
        f.arrive = None;
    }

    /// One frame of the card in front's motion: its title row, its chat, its reduction, where
    /// it is away from its place, and its chat's fade (out at once as it closes).
    fn floating_step(&mut self, conversation: &crate::front::Front, g: Geometry, active: bool, imagine: bool) -> (f32, f32, f32, (f32, f32), f32) {
        let now = Instant::now();
        let f = &mut self.floating;
        let open_head = active && !g.minimized && !imagine;
        // Another chat comes in front: it opens closed, keeping where the person placed the card.
        if f.of != *conversation {
            f.of = conversation.clone();
            f.expanded = false;
            f.body_open = false;
            f.closed_at = None;
            f.head.jump(if open_head { 1. } else { 0. });
            f.body.jump(0.);
            f.mini.jump(if g.minimized { 1. } else { 0. });
            f.late = false;
            f.arrive = None;
            // What held the card before is not holding this one; keep its free position.
            (f.gesture, f.preview, f.landing) = (None, None, None);
        }
        let open_body = active && f.expanded && !g.minimized;
        // Reducing drops the title and the chat at once, as in Codex; the card shrinks.
        if g.minimized && f.mini.target == 0. {
            f.head.jump(0.);
            f.body.jump(0.);
        }
        f.mini.set(if g.minimized { 1. } else { 0. }, now, 32.);
        if !g.minimized && f.mini.value > 0.5 && open_head {
            f.head.jump(1.);
        } else {
            f.head.set(if open_head { 1. } else { 0. }, now, 32.);
        }
        f.body.set(if open_body { 1. } else { 0. }, now, if open_body { 43. } else { 32. });
        if f.body_open && !open_body {
            f.closed_at = Some(now);
        }
        f.body_open = open_body;
        let closing = |t: Instant| (now.duration_since(t).as_secs_f32() / CLOSING.as_secs_f32()).min(held().unwrap_or(1.));
        let fade = if open_body { 1. } else { f.closed_at.map_or(0., |t| 1. - closing(t)).clamp(0., 1.) };
        for spring in [&mut f.head, &mut f.body, &mut f.mini] {
            spring.step(now);
        }
        if let Some((at, from, to)) = f.landing {
            let p = bezier(EASE, now.duration_since(at).as_secs_f32() / LANDING.as_secs_f32());
            f.offset = (from.0 + (to.0 - from.0) * p, from.1 + (to.1 - from.1) * p);
            if p >= 1. {
                f.landing = None;
                f.offset = to;
            }
        }
        (f.head.value.max(0.), f.body.value.max(0.), f.mini.value.clamp(0., 1.), f.offset, fade)
    }

    /// Begins dragging the floating card from its title row or (on a new chat) its tray ear.
    pub(crate) fn floating_start_drag(&mut self, x: f32, y: f32, cx: &mut Context<Self>) {
        let Some(card) = self.floating.card else { return };
        self.floating.landing = None;
        self.floating.gesture = Some(Gesture::Drag {
            x0: x,
            y0: y,
            start: self.floating.offset,
            height: card.rect.h + card.lift,
        });
        cx.notify();
    }

    /// A held title row or edge let go, whatever said so (the release, or a move with the
    /// button no longer down): a drag stays freely where placed (re-docking smoothly only when
    /// brought close to the bottom edge), and a resize keeps the card in place.
    fn floating_let_go(&mut self, cx: &mut Context<Self>) {
        let Some(gesture) = self.floating.gesture.take() else { return };
        let Some(card) = self.floating.card else { return };
        let room = Room { w: card.room.w, h: card.room.h };
        match gesture {
            Gesture::Drag { height, .. } => {
                let (anchor, from, to) = settle_release(self.floating.offset, card.g.anchor, (card.g.width, height), room);
                self.floating.offset = from;
                if anchor != card.g.anchor {
                    self.floating_commit(Geometry { anchor, ..card.g }, cx);
                }
                self.floating_land_to(to);
            }
            Gesture::Width { .. } | Gesture::Height { .. } => {
                if let Some(next) = self.floating.preview.take() {
                    self.floating.offset = drag_offset(self.floating.offset, (0., 0.), next.anchor, (next.width, card.rect.h + card.lift), room);
                    self.floating_commit(next, cx);
                }
                self.floating.landing = None;
            }
        }
        cx.notify();
    }

    /// A hold on the card called off: under the Panoramica or Settings its chrome is not drawn
    /// (windows.rs) and the release would never be heard, the window drawing every frame for a
    /// hold long over. Preserves the card's free position.
    pub(crate) fn floating_let_be(&mut self) {
        let f = &mut self.floating;
        if f.gesture.take().is_some() {
            (f.preview, f.landing) = (None, None);
        }
    }

    /// Smoothly glides the card to `target` offset when docking; stays put when already there.
    fn floating_land_to(&mut self, target: (f32, f32)) {
        let f = &mut self.floating;
        let moved = (f.offset.0 - target.0).abs() > 0.5 || (f.offset.1 - target.1).abs() > 0.5;
        f.landing = moved.then(|| (Instant::now(), f.offset, target));
        if f.landing.is_none() {
            f.offset = target;
        }
    }

    /// What the person let go: shown at once, then the core's.
    fn floating_commit(&mut self, g: Geometry, cx: &mut Context<Self>) {
        let floating = cadrega_core_client::Floating { anchor: g.anchor, width: g.width.round() as f64, height: g.height.round() as f64, minimized: g.minimized };
        self.workspace_op(crate::workspace::WorkspaceOp::FloatingSet { floating }, cx);
        cx.notify();
    }

    /// The grounds of the cards placed this frame, painted as the style paints `.fc-card` (its
    /// fill, its rim or the ring outside it, the light inside), under their timelines (which the
    /// window draws too) and the pages over them, with the line over the composer once something
    /// shows above it (`.fc-foot::before`); the shadow is a layer of the surfaces'
    /// (`Surfaces::shadow`). None in the Panoramica or under Settings.
    pub(crate) fn floating_ground(&mut self) -> Vec<AnyElement> {
        let grounds = std::mem::take(&mut self.floating.grounds);
        if self.covered() {
            return Vec::new();
        }
        let theme = &self.theme;
        let hover = self.floating.hover;
        let (line, light) = (theme.divider.color, theme.divider.light);
        grounds
            .into_iter()
            .map(|Ground { rect: r, room, mini, opacity, foot_top, sep }| {
                let mut surface = if mini > 0. && hover { theme.floating_hover.clone() } else { theme.floating.clone() };
                surface.radius = corners(mini, r);
                // Its blurred shadows fall on the tab, from a layer over it: here only what the
                // hole cut in the tab shows, the ring and what is inside the card.
                surface.shadows.retain(|sh| sh.inset || (sh.blur == 0. && sh.x == 0. && sh.y == 0.));
                let ring = ring(&surface);
                div()
                    .absolute()
                    .left(px(r.x - ring))
                    .top(px(r.y - ring))
                    .w(px(r.w + 2. * ring))
                    .h(px(r.h + 2. * ring))
                    .opacity(opacity)
                    .child(
                        canvas(
                            |_, _, _| (),
                            move |bounds, _, window, _| {
                                let card = bounds.dilate(px(-ring));
                                let room = gpui::Bounds { origin: gpui::point(px(room.x), px(room.y)), size: gpui::size(px(room.w), px(room.h)) };
                                window.with_content_mask(Some(gpui::ContentMask { bounds: room }), |window| {
                                    paint_surface(card, &surface, Corners::Round, window);
                                    if sep > 0. {
                                        let at = |dy: f32| gpui::Bounds { origin: gpui::point(card.origin.x, px(foot_top + dy)), size: gpui::size(card.size.width, px(1.)) };
                                        window.paint_quad(gpui::fill(at(0.), line.opacity(sep)));
                                        if let Some(light) = light {
                                            window.paint_quad(gpui::fill(at(1.), light.opacity(sep)));
                                        }
                                    }
                                });
                            },
                        )
                        .absolute()
                        .size_full(),
                    )
                    .into_any_element()
            })
            .collect()
    }

    /// The card's title row, its edges and the round button, drawn around the page (its ground
    /// is `floating_ground`, under the timeline); and what the pointer does to it anywhere in
    /// the window.
    pub(crate) fn floating_chrome(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(card) = self.floating.card else { return Vec::new() };
        let theme = self.theme.clone();
        let r = Rect { x: card.rect.x + card.dx, ..card.rect };
        let mut out = Vec::new();
        if card.mini > 0. {
            out.push(self.floating_bubble(r, card.mini, cx));
            out.push(self.floating_pointer(window, cx));
            return out;
        }
        if card.imagine {
            out.push(self.imagine_door(r, cx));
        }
        if card.head > 0. {
            out.push(self.floating_head(r, card.head, cx));
        }
        let edge = |id: &'static str, x: f32, y: f32, w: f32, h: f32, cursor: CursorStyle| {
            div().id(id).occlude().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)).cursor(cursor).group(id)
        };
        let line = Hsla { a: 0.21, ..theme.text };
        for left in [true, false] {
            let x = if left { r.x - 6. } else { r.x + r.w - 6. };
            out.push(
                edge(if left { "fc-edge-left" } else { "fc-edge-right" }, x, r.y, 12., r.h, CursorStyle::ResizeLeftRight)
                    .child(div().absolute().left(px(6.)).top_0().w(px(1.)).h_full().invisible().group_hover(if left { "fc-edge-left" } else { "fc-edge-right" }, move |d| d.visible().bg(line)))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |shell, e: &MouseDownEvent, _, cx| {
                            let Some(card) = shell.floating.card else { return };
                            cx.stop_propagation();
                            shell.floating.landing = None;
                            shell.floating.gesture = Some(Gesture::Width { left, x0: f32::from(e.position.x), start: card.g, offset: shell.floating.offset });
                            cx.notify();
                        }),
                    )
                    .into_any_element(),
            );
        }
        if self.floating.expanded && !self.current.is_draft() {
            out.push(
                edge("fc-edge-top", r.x + 18., r.y - 6., r.w - 36., 12., CursorStyle::ResizeUpDown)
                    .child(div().absolute().top(px(6.)).left_0().h(px(1.)).w_full().invisible().group_hover("fc-edge-top", move |d| d.visible().bg(line)))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(|shell, e: &MouseDownEvent, _, cx| {
                            let Some(card) = shell.floating.card else { return };
                            cx.stop_propagation();
                            shell.floating.gesture = Some(Gesture::Height { y0: f32::from(e.position.y), start: card.g });
                            cx.notify();
                        }),
                    )
                    .into_any_element(),
            );
        }
        out.push(self.floating_pointer(window, cx));
        out
    }

    /// The title row (`.fc-head-row`): reduce, the chat's title with "Cambia chat", and "⋯".
    /// It opens from the card's top edge, its content pinned there; dragged, it moves the card.
    fn floating_head(&mut self, r: Rect, head: f32, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let title = self.model.as_ref().and_then(|m| m.state.conversation(self.current.here_chat()?)).map_or(cadrega_i18n::t("shell.sidebar.newChat").to_string(), |c| c.title.clone());
        let ink = theme.muted;
        let hover = theme.hover;
        let pad = if self.floating.expanded { 7.6 } else { 10. };
        let button = |id: &'static str, glyph: &'static str| {
            div()
                .id(id)
                .flex_none()
                .size(px(32.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .text_color(ink)
                .hover(move |d| d.bg(hover))
                .child(icon(glyph).size(px(16.)))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        };
        let placed_at = self.sidebar.placed.clone();
        let dragging = matches!(self.floating.gesture, Some(Gesture::Drag { .. }));
        div()
            .id("fc-head")
            .occlude()
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(px(HEAD * head))
            .cursor(if dragging { CursorStyle::ClosedHand } else { CursorStyle::OpenHand })
            .overflow_hidden()
            .child(
                div()
                    .h(px(HEAD))
                    .flex()
                    .items_center()
                    .pl(px(pad))
                    .pr(px(pad - 0.5))
                    .opacity(((head - 0.35) * 2.2).clamp(0., 1.))
                    .child(button("fc-minimize", "minus").on_click(cx.listener(|shell, _: &ClickEvent, _, cx| shell.floating_reduce(cx))))
                    .child(
                        div()
                            .id("fc-title")
                            .relative()
                            .min_w_0()
                            .h(px(31.))
                            .ml(px(6.))
                            .pl(px(8.6))
                            .pr(px(11.))
                            .flex()
                            .items_center()
                            .gap(px(8.6))
                            .rounded(px(10.))
                            .cursor_pointer()
                            .text_color(ink)
                            .typeset(kind(15., 20., 400., Tracking::Body), theme.font)
                            .hover(move |d| d.bg(hover))
                            .child(placed(&placed_at, "floating-title"))
                            .child(div().min_w_0().truncate().child(title))
                            .child(icon("down").size(px(14.)))
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(|shell, _: &ClickEvent, window, cx| shell.floating_chats_menu(window, cx))),
                    )
                    .child(div().flex_1())
                    .child(
                        div()
                            .relative()
                            .child(placed(&placed_at, "floating-more"))
                            .child(button("fc-more", "dots").on_click(cx.listener(|shell, _: &ClickEvent, window, cx| shell.floating_more_menu(window, cx)))),
                    ),
            )
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|shell, e: &MouseDownEvent, _, cx| {
                    shell.floating_start_drag(f32::from(e.position.x), f32::from(e.position.y), cx);
                }),
            )
            .into_any_element()
    }

    /// Whether Immagini is the new chat in front while its card floats: its page (ImaginePage)
    /// has no composer the card could show, and with the native composer its column is not
    /// native either (column.rs `column_native`).
    pub(crate) fn imagine_floats(&self, conversation: &crate::front::Front) -> bool {
        // Artefatti's page (Artefatti v3) has no composer either: the card is its door too.
        self.sidebar.elsewhere() && *conversation == crate::front::Front::new_chat() && crate::composer::host::enabled()
    }

    /// Immagini's door on the card over a tool of the full view: its prompt's look (the card's
    /// one line, Immagini's mark, «Digita per immaginare»), never an empty card; a press brings
    /// Immagini in front in its own view, as «Apri in visualizzazione completa» does.
    fn imagine_door(&mut self, r: Rect, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        // Artefatti's door says Artefatti's mark and words; its press is Immagini's.
        let (glyph, words) = if self.sidebar.artifacts { ("sidebar/artifacts", cadrega_i18n::t("shell.header.browseArtifacts")) } else { ("sidebar/imagine", cadrega_i18n::t("shell.header.typeToImagine")) };
        let (muted, text, hover) = (theme.composer.placeholder, theme.composer.text, theme.hover);
        div()
            .id("fc-imagine")
            .debug_selector(|| "fc-imagine".into())
            .occlude()
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(px(r.h))
            .flex()
            .items_center()
            .gap(px(10.))
            .px(px(10.))
            .cursor_pointer()
            .group("fc-imagine")
            .child(
                div()
                    .flex_none()
                    .size(px(30.))
                    .rounded_full()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_color(muted)
                    .group_hover("fc-imagine", move |d| d.bg(hover).text_color(text))
                    .child(icon(glyph).size(px(18.))),
            )
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .truncate()
                    .text_color(muted)
                    .typeset(kind(16., 22., 400., Tracking::Body), theme.font)
                    .group_hover("fc-imagine", move |d| d.text_color(text))
                    .child(words),
            )
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|shell, _: &ClickEvent, _, cx| shell.select_tab(CHAT_TAB, cx)))
            .into_any_element()
    }

    /// A reduced chat: the round button in the card's corner, which shows the chat again.
    fn floating_bubble(&mut self, r: Rect, mini: f32, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("fc-bubble")
            .occlude()
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(px(r.h))
            .flex()
            .items_center()
            .justify_center()
            .text_color(self.theme.muted)
            .opacity(((mini - 0.3) * 2.).clamp(0., 1.))
            .child(icon("chatBubble").size(px(18.)).strokes(1.9))
            .on_click(cx.listener(|shell, _: &ClickEvent, _, cx| {
                let Some(card) = shell.floating.card else { return };
                shell.floating_commit(Geometry { minimized: false, ..card.g }, cx);
            }))
            .into_any_element()
    }

    /// "Cambia chat": this chat and the side chats of its panel.
    fn floating_chats_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // A card is this Mac's: a chat of this Mac's or a draft only.
        let Some(current) = self.current.local().map(str::to_string) else { return };
        let mut chats: Vec<(String, String)> = Vec::new();
        if let Some(c) = self.model.as_ref().and_then(|m| m.state.conversation(&current)) {
            chats.push((c.id.clone(), c.title.clone()));
        } else if self.current.is_draft() {
            chats.push((current.clone(), cadrega_i18n::t("shell.sidebar.newChat").to_string()));
        }
        if let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) {
            for tab in crate::model::panel(doc, &current).tabs {
                let Some(side) = tab.chat.as_ref().map(|c| c.conversation_id.clone()) else { continue };
                if chats.iter().any(|(id, _)| *id == side) {
                    continue;
                }
                let title = self.model.as_ref().and_then(|m| m.state.conversation(&side)).map_or(tab.title.clone(), |c| c.title.clone());
                chats.push((side, title));
            }
        }
        let mut entries: Vec<Entry> = chats
            .into_iter()
            .map(|(id, title)| {
                let on = id == current;
                let to = crate::front::Front::here(&id);
                Item::new(title).glyph("chatBubble").checked(on).on(move |shell, _, cx| {
                    if let Some(to) = to.clone().filter(|_| !on) {
                        shell.go_to(to, 1., 0., cx)
                    }
                }).entry()
            })
            .collect();
        entries.push(Entry::Separator);
        // A side chat is made by the page's own code (WorkspaceTools.createSideChat): not yet here.
        entries.push(Item::new(cadrega_i18n::t("shell.header.newSideChat")).glyph("plus").disabled().entry());
        self.open_menu_wide("floating-title", entries, Side::Above, None, window, cx);
    }

    /// "⋯": the chat as the full view's tab, or beside the tabs on either side.
    fn floating_more_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let dock = |swapped: bool| {
            move |shell: &mut Shell, _: &mut Window, cx: &mut Context<Shell>| {
                let Some(owner) = shell.current.local().map(str::to_string) else { return };
                let id = crate::header::new_id();
                shell.apply(vec![serde_json::json!({ "type": "swapped.set", "swapped": swapped }), serde_json::json!({ "type": "tabs.show", "owner": owner, "id": id })], cx);
            }
        };
        let entries = vec![
            Item::new(cadrega_i18n::t("shell.header.openInFullView")).glyph("expand").on(|shell, _, cx| shell.select_tab(CHAT_TAB, cx)).entry(),
            Item::new(cadrega_i18n::t("shell.header.moveToLeftPane")).glyph("back").on(dock(false)).entry(),
            Item::new(cadrega_i18n::t("shell.header.moveToRightPane")).glyph("forward").on(dock(true)).entry(),
        ];
        self.open_menu_wide("floating-more", entries, Side::Above, Some(276.), window, cx);
    }

    /// What the pointer and keys do to the card, wherever they are: under the pointer its
    /// title row opens; a press on the composer opens the chat, one elsewhere or Escape closes
    /// it; a held title row or edge moves or resizes it until let go.
    fn floating_pointer(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let shell = cx.entity().downgrade();
        let (moved, pressed, released, keyed) = (shell.clone(), shell.clone(), shell.clone(), shell);
        canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                    let _ = moved.update(cx, |shell, cx| {
                        let Some(card) = shell.floating.card else { return };
                        let over = over_card(&card, x, y);
                        if over != shell.floating.hover {
                            shell.floating.hover = over;
                            cx.notify();
                        }
                        let Some(gesture) = shell.floating.gesture else { return };
                        cx.stop_propagation();
                        // A release the window never heard: let go here.
                        if crate::shell::let_go_unheard(e) {
                            return shell.floating_let_go(cx);
                        }
                        let room = Room { w: card.room.w, h: card.room.h };
                        match gesture {
                            Gesture::Drag { x0, y0, start, height } => {
                                shell.floating.offset = drag_offset(start, (x - x0, y - y0), card.g.anchor, (card.g.width, height), room);
                            }
                            Gesture::Width { left, x0, start, offset } => {
                                let (width, offset) = resize_width(left, start.width, offset, x - x0, start.anchor, room);
                                shell.floating.preview = Some(Geometry { width, ..start });
                                shell.floating.offset = offset;
                            }
                            Gesture::Height { y0, start } => {
                                shell.floating.preview = Some(Geometry { height: fit_height(start.height - (y - y0), room), ..start });
                            }
                        }
                        cx.notify();
                    });
                });
                window.on_mouse_event(move |e: &MouseDownEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                    let _ = pressed.update(cx, |shell, cx| {
                        let Some(card) = shell.floating.card else { return };
                        let r = card.rect;
                        let inside = r.x <= x && x < r.x + r.w && r.y <= y && y < r.y + r.h;
                        let on_page = inside && y >= r.y + card.head * HEAD;
                        // A press on an edge (half of it lies outside the card) resizes it: it is
                        // not a press beside the card, which would close its chat.
                        if shell.floating.expanded && !with_edges(r, x, y) {
                            shell.floating.expanded = false;
                            cx.notify();
                        } else if !shell.floating.expanded && on_page && card.mini == 0. && !shell.current.is_draft() {
                            // A press on the composer opens the chat above it, as in Codex.
                            shell.floating.expanded = true;
                            cx.notify();
                        }
                    });
                });
                window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    let _ = released.update(cx, |shell, cx| {
                        if shell.floating.gesture.is_some() {
                            cx.stop_propagation();
                            shell.floating_let_go(cx);
                        }
                    });
                });
                window.on_key_event(move |e: &KeyDownEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture || e.keystroke.key != "escape" {
                        return;
                    }
                    let _ = keyed.update(cx, |shell, cx| {
                        if shell.floating.expanded && shell.sidebar.menu.open_key().is_none() {
                            shell.floating.expanded = false;
                            cx.notify();
                        }
                    });
                });
            },
        )
        .absolute()
        .size_full()
        .into_any_element()
    }
}

/// Whether the pointer is over the card: on it, on its edges, or on what floats above it (a new
/// chat's tray, the chat's bands), all of it `.floating-chat`'s, whose hover opens the title row.
fn over_card(card: &Card, x: f32, y: f32) -> bool {
    with_edges(Rect { y: card.rect.y - card.lift, h: card.rect.h + card.lift, ..card.rect }, x, y)
}

/// Whether a point is on the card or on one of its edges, which reach 6 points past its sides
/// and its top (`floating_chrome`).
fn with_edges(r: Rect, x: f32, y: f32) -> bool {
    r.x - 6. <= x && x < r.x + r.w + 6. && r.y - 6. <= y && y < r.y + r.h
}

#[cfg(test)]
mod tests {
    use super::*;
    const ROOM: Room = Room { w: 1100., h: 850. };

    #[test]
    fn an_unplaced_floating_card_stops_asking_until_its_page_answers() {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let handle = cx.add_window(|window, cx| {
            gpui::frame_probe::start(Window::window_handle(window).window_id(), cx.entity_id());
            Shell::new(crate::helper::Helper::none().0, cx)
        });
        // The real placement sequence: a full-panel card leaving before its composer has
        // reported geometry, then the Panoramica passing the point where the card is drawn.
        handle.update(&mut cx, |shell, _, cx| {
            assert_eq!(shell.floating_arrival(0.5, false), 1.);
            shell.floating_gone();
            cx.notify();
        }).unwrap();
        cx.run_until_parked();
        gpui::frame_probe::take();
        for _ in 0..120 {
            cx.simulate_display_frame(handle.into());
            cx.run_until_parked();
        }
        let counts = gpui::frame_probe::take().unwrap();
        assert!(counts.iter().all(|(event, _, _)| *event == "tick"), "{counts:?}");
        handle.update(&mut cx, |shell, _, _| {
            assert_eq!(shell.floating_arrival(0., false), 1.);
            assert!(!shell.floating_moving());
            shell.floating_arrival(0., true);
            assert!(shell.floating_moving(), "its answer starts the visible arrival");
            shell.floating.arrive = Some(Instant::now() - ARRIVE);
            assert_eq!(shell.floating_arrival(0., true), 0.);
            assert!(!shell.floating_moving());
            shell.floating_arrival(0.5, false);
            shell.floating_arrival(0., true);
            shell.floating_gone();
            assert!(!shell.floating_moving(), "a removed card cannot finish its arrival on screen");
        }).unwrap();
        cx.quit();
    }

    #[test]
    fn what_floats_above_the_card_stands_over_it_and_goes_into_it_as_the_chat_opens() {
        // A new chat's tray (43) over its one-line composer (51): the card is the composer alone,
        // the tray over it, transparent round it.
        let (foot, composer) = (43. + 51., 51.);
        let (tray, lift) = floating_above(true, 43., 0., 0., foot, None);
        assert_eq!((tray, lift), (43., 43.));
        assert_eq!(laid_out(Geometry::default(), foot, 0.).1 - tray, composer, "the card's height");
        // A chat's pill (36 + 7) with its title row open under it: the row is the card's, the
        // pill floats on above it, where it stood.
        let foot = 43. + HEAD + 51.;
        let (tray, lift) = floating_above(true, 43. + HEAD, HEAD, 0., foot, None);
        assert_eq!((tray, lift), (43. + HEAD, 43.));
        assert_eq!(HEAD + laid_out(Geometry::default(), foot, 0.).1 - tray, HEAD + composer, "the row and the composer");
        // The chat open: everything is in the card, over the composer under the chat.
        assert_eq!(floating_above(true, 43., 0., 1., 43. + 51., None), (0., 0.));
        // On its way: what floats goes into the card with the chat.
        let (tray, lift) = floating_above(true, 43. + 26., 26., 0.5, 120., None);
        assert_eq!((tray, lift), (21.5 + 26., 21.5));
        // Never more than the composer.
        assert_eq!(floating_above(true, 500., 0., 0., 90., None), (90., 90.));
        // A page says its tray itself.
        assert_eq!(floating_above(false, 0., 0., 0., 90., Some(43.)), (43., 43.));
        assert_eq!(floating_above(false, 0., 0., 0., 30., Some(43.)), (30., 30.));
        assert_eq!(floating_above(false, 0., 0., 0., 90., None), (0., 0.));
    }

    #[test]
    fn immagini_on_the_floating_card_is_its_door_never_an_empty_card() {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let handle = cx.add_window(|_, cx| Shell::new(crate::helper::Helper::none().0, cx));
        handle
            .update(&mut cx, |shell, window, cx| {
                let new = crate::front::Front::new_chat();
                assert!(!shell.imagine_floats(&new), "the new chat, not Immagini");
                shell.sidebar.imagine = true;
                // With the native composer Immagini's column is its page's (column.rs), which
                // has no composer for the card: the card is its door. With the page's composer
                // the card is that page's, as before.
                assert_eq!(shell.imagine_floats(&new), crate::composer::host::enabled());
                assert!(!shell.imagine_floats(&crate::front::Front::here("c1").unwrap()), "a chat is never Immagini");
                let rect = Rect { x: 300., y: 600., w: 791., h: IMAGINE_FOOT };
                let card = |imagine| Card { rect, room: Rect { x: 0., y: 0., w: 1400., h: 900. }, g: Geometry::default(), head: 0., mini: 0., dx: 0., lift: 0., imagine };
                shell.floating.card = Some(card(false));
                let plain = shell.floating_chrome(window, cx).len();
                shell.floating.card = Some(card(true));
                assert_eq!(shell.floating_chrome(window, cx).len(), plain + 1, "the door over the card");
                // The pointer over what floats above a card is over the card (`.floating-chat`).
                let floated = Card { lift: 43., ..card(false) };
                assert!(over_card(&floated, 400., 600. - 20.) && !over_card(&card(false), 400., 600. - 20.));
                assert!(!over_card(&floated, 400., 600. - 43. - 7.), "above it, the tab's");
                shell.floating.card = None;
            })
            .unwrap();
        cx.quit();
    }

    #[test]
    fn a_press_on_an_edge_is_not_beside_the_card() {
        let r = Rect { x: 100., y: 200., w: 400., h: 300. };
        // The outer halves of the side and top edges, which lie outside the card.
        assert!(with_edges(r, 95., 350.) && with_edges(r, 505., 350.) && with_edges(r, 300., 195.));
        // Beside them: outside.
        assert!(!with_edges(r, 93., 350.) && !with_edges(r, 507., 350.) && !with_edges(r, 300., 193.) && !with_edges(r, 300., 500.));
    }

    #[test]
    fn a_card_fits_its_room() {
        assert_eq!(fit_width(5000., ROOM), 1100. - 36.);
        assert_eq!(fit_width(100., ROOM), MIN_WIDTH);
        // A room narrower than the least width: as wide as it leaves.
        assert_eq!(fit_width(800., Room { w: 300., h: 400. }), 264.);
        assert_eq!(fit_height(5000., ROOM), 850. - 36.);
    }

    #[test]
    fn released_it_lands_on_the_nearer_place() {
        let width = 600.;
        // Dragged left past the middle: the middle.
        let (anchor, offset) = release((-500., -40.), FloatingAnchor::Right, width, ROOM);
        assert_eq!(anchor, FloatingAnchor::Center);
        let right = anchored_right(FloatingAnchor::Right, width, ROOM) - 500.;
        assert_eq!(offset, (right - anchored_right(FloatingAnchor::Center, width, ROOM), -40.));
        // A little: back on the right.
        assert_eq!(release((-30., 0.), FloatingAnchor::Right, width, ROOM).0, FloatingAnchor::Right);
    }

    #[test]
    fn a_drag_stays_in_the_room() {
        let (dx, dy) = drag_offset((0., 0.), (-5000., -5000.), FloatingAnchor::Right, (600., 120.), ROOM);
        let right = anchored_right(FloatingAnchor::Right, 600., ROOM);
        assert_eq!((dx, dy), (MARGIN + 600. - right, MARGIN + 120. - anchored_bottom(ROOM)));
    }

    #[test]
    fn drag_release_keeps_free_position_and_redocks_near_bottom() {
        let width = 600.;
        let height = 103.;
        // Dragged freely up and left: stays right where placed (no snap-back to bottom).
        let (anchor, from, to) = settle_release((-280., -240.), FloatingAnchor::Right, (width, height), ROOM);
        assert_eq!(anchor, FloatingAnchor::Right);
        assert_eq!(from, (-280., -240.));
        assert_eq!(to, (-280., -240.));
        // Brought back within BOTTOM_SNAP of the bottom edge near right: gently snaps back to Right bottom.
        let (anchor, from, to) = settle_release((-18., -20.), FloatingAnchor::Right, (width, height), ROOM);
        assert_eq!(anchor, FloatingAnchor::Right);
        assert_eq!(from, (-18., -20.));
        assert_eq!(to, (0., 0.));
        // Brought back near bottom-center: gently snaps to Center bottom.
        let dx_to_center = anchored_right(FloatingAnchor::Center, width, ROOM) - anchored_right(FloatingAnchor::Right, width, ROOM);
        let (anchor, _, to) = settle_release((dx_to_center + 10., -15.), FloatingAnchor::Right, (width, height), ROOM);
        assert_eq!(anchor, FloatingAnchor::Center);
        assert_eq!(to, (0., 0.));
        // Brought back near bottom-left (far from Right and Center): docks vertically at bottom, keeps x.
        let (anchor, _, to) = settle_release((-440., -12.), FloatingAnchor::Right, (width, height), ROOM);
        assert_eq!(anchor, FloatingAnchor::Right);
        assert_eq!(to, (-440., 0.));
    }

    #[test]
    fn floating_header_shows_only_on_started_chats_and_new_chat_drags_via_tray() {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let handle = cx.add_window(|_, cx| Shell::new(crate::helper::Helper::none().0, cx));
        handle.update(&mut cx, |shell, _, cx| {
            let new_chat = crate::front::Front::new_chat();
            let (head, body, mini, _, _) = shell.floating_step(&new_chat, Geometry::default(), false, false);
            assert_eq!(head, 0., "Nuova chat keeps its clean tray ear with no overlapping header");
            assert_eq!((body, mini), (0., 0.));
            // Dragging the tray ear starts a drag gesture on Nuova chat.
            shell.floating.card = Some(Card {
                rect: Rect { x: 300., y: 720., w: 600., h: 90. },
                room: Rect { x: 0., y: 0., w: 1100., h: 850. },
                g: Geometry::default(),
                head: 0.,
                mini: 0.,
                dx: 0.,
                lift: 43.,
                imagine: false,
            });
            shell.floating_start_drag(500., 700., cx);
            assert!(matches!(shell.floating.gesture, Some(Gesture::Drag { .. })), "tray drag starts card drag");
            shell.floating.card = None;
            shell.floating.gesture = None;

            let active = crate::front::Front::here("c1").unwrap();
            let (head, body, mini, _, _) = shell.floating_step(&active, Geometry::default(), true, false);
            assert_eq!(head, 1., "Started chat keeps its header visible without hover");
            assert_eq!((body, mini), (0., 0.));
            let (head_min, _, _, _, _) = shell.floating_step(&active, Geometry { minimized: true, ..Geometry::default() }, true, false);
            assert_eq!(head_min, 0., "Minimized bubble hides the header");
        }).unwrap();
        cx.quit();
    }

    #[test]
    fn widened_from_the_left_its_right_edge_stays() {
        let (width, (dx, _)) = resize_width(true, 600., (0., 0.), -100., FloatingAnchor::Right, ROOM);
        assert_eq!(width, 700.);
        assert_eq!(anchored_right(FloatingAnchor::Right, width, ROOM) + dx, anchored_right(FloatingAnchor::Right, 600., ROOM));
    }

    #[test]
    fn its_height_is_its_geometry_whatever_the_page_says() {
        let g = Geometry::default();
        // A band as tall as the box it was measured in (a new chat's page), said again for
        // each layout: the box stays the card's.
        let (mut page, mut foot) = (0., FOOT);
        for _ in 0..20 {
            (page, _) = laid_out(g, foot, 0.);
            foot = page;
        }
        assert_eq!(page, HEIGHT - HEAD);
        assert_eq!(laid_out(g, foot, 0.).1, HEIGHT - HEAD);
        // A composer that grows with its text: the card open stays as tall, the chat gives way.
        for foot in [78., 160., 400.] {
            assert_eq!(laid_out(g, foot, 0.), (HEIGHT - HEAD, foot));
            assert_eq!(HEAD + laid_out(g, foot, 1.).1, HEIGHT);
        }
    }

    #[test]
    fn its_corners_round_in_as_it_shrinks() {
        let card = Rect { x: 0., y: 0., w: 791., h: 78. };
        assert_eq!(corners(0., card), RADIUS);
        assert_eq!(corners(0.5, card), RADIUS - 2.);
        // The round button: half its side.
        assert_eq!(corners(1., Rect { w: BUBBLE, h: BUBBLE, ..card }), BUBBLE / 2.);
    }

    #[test]
    fn the_line_over_the_composer_comes_with_what_shows_above_it() {
        // At rest, the composer alone: no line; the chat showing: all of it at once.
        assert_eq!(separator(0., 0.), 0.);
        assert_eq!(separator(0., 2.), 1.);
        // The title row alone: from past half open, all of it once open.
        assert_eq!(separator(0.5, 0.), 0.);
        assert!((separator(0.725, 0.) - 0.5).abs() < 1e-4);
        assert_eq!(separator(1., 0.), 1.);
    }

    #[test]
    fn the_spring_settles_on_its_target() {
        let t0 = Instant::now();
        let mut s = Spring::new(0.);
        s.set(1., t0, 32.);
        s.step(t0 + Duration::from_millis(100));
        assert!(s.value > 0.5 && s.value < 1.);
        s.step(t0 + Duration::from_secs(2));
        assert!(s.settled() && s.value == 1.);
    }
}
