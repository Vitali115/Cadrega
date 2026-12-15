//! The deck drawn by the shell (spec-pip-overlay.md §2.6 PR 2, parity with PipDeck.tsx): the cards
//! of the agents' pages over the chat, in a window of their own (pip/window.rs), with their
//! pictures, «Tua», the started chat's mark, the held notice, «+N», the hover veil, the card's
//! tools (× and «Video in PiP»), the controls over the front card (hide for this chat, to the
//! pill), its four resize handles, and the agent's live pointer.
//!
//! The deck lives in points (`Scene`), as the helper's window did at 100 %: a window drawn at the
//! app's zoom divides by it, so the front card stands 24 points from the chat's edges and 18 from
//! what floats over it at every zoom. It moves on Codex's springs only while something moves
//! (`request_animation_frame`), and asks for nothing at rest. Entrance and exit are a scale of the
//! card's rectangle and its opacity: GPUI has no blur on elements (a declared difference). A card
//! whose picture is still being decoded is not drawn and does not start its entrance until the
//! picture is there (`AWAIT_MS` at most): the spring moves the page's picture from its first frame,
//! never an empty card. The picture covers the card (`object-fit: cover`), clipped to it.
use super::cursor::{CURSOR_TIP, CursorFrame, CursorMotion, cursor_glyph_scale, cursor_on_card};
use super::drag::{self, Drag, End, Gesture, Ground, Outcome, Resize};
use super::layout::{self, Body, Corner, Front, Point, Rect, Size, point};
use crate::protocol::{Held, PipCardMeta, PipChat, PipCursor, PipCursorKind};
use gpui::{
    App, BoxShadow, Context, CursorStyle, EventEmitter, Hsla, ImageSource, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ObjectFit,
    ParentElement, Render, RenderImage, SharedString, Styled, StyledImage, Transformation, Window, div, img, px, radians, rgba,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

/// A card leaves (and the whole deck) in this long (PipDeck.tsx's 260 ms).
pub const EXIT_MS: f64 = 260.;
/// The entrance: a spring of stiffness 185 and damping 18 on the scale, 800 ms; the fade 200 ms.
const ENTER_MS: f64 = 800.;
const ENTER_FADE_MS: f64 = 200.;
const LEAVE_SCALE_MS: f64 = 240.;
const LEAVE_FADE_MS: f64 = 220.;
const SMALL: f64 = 0.72;
/// The controls stand this far over the front card's top left (PipDeck.tsx `paint`).
const CONTROLS_DX: f64 = -4.5;
const CONTROLS_DY: f64 = -23.;
const CONTROL: f64 = 22.;
const HANDLE: f64 = 14.;
const TOOL: f64 = 22.;
/// A new card waits this long at most for its picture before it enters without one (a decoding
/// that failed, a picture that never came): never hidden, never holding the deck's frames longer.
pub const AWAIT_MS: f64 = 600.;
/// The agent's pointer (PipCursor.tsx, pip.css `.pip-cursor`): its 28-point glyph, drawn in layers
/// of one box padded for its glow (assets/inline/pip, viewBox -24 -24 76 76: the glyph's centre is
/// the box's), farthest first, each a mask in its ink (GPUI draws an SVG in one colour): the two
/// blue glows (#459cff at 48 % and 90 %, `drop-shadow(0 0 15px)` and `(0 0 6px)`), the shade
/// (`drop-shadow(0 1px 1.5px rgba(0,0,0,.35))`), the black fill, the white 1.6-point stroke.
const CURSOR_PAD: f64 = 24.;
const CURSOR_GLYPH: f64 = 28.;
const CURSOR_LAYERS: [(&str, u32); 5] = [
    ("icons/inline/pip/cursor-glow-far.svg", 0x459cff7a),
    ("icons/inline/pip/cursor-glow-near.svg", 0x459cffe6),
    ("icons/inline/pip/cursor-shadow.svg", 0x00000059),
    ("icons/inline/pip/cursor-fill.svg", 0x000000ff),
    ("icons/inline/pip/cursor-stroke.svg", 0xffffffff),
];
/// A card with no picture at all (none came, or none yet after `AWAIT_MS`): a dark neutral, never
/// the page's white flashing over a dark chat.
const BLANK: u32 = 0x262626ff;

/// A card as the shell hands it to the deck: its marks, its picture's texture once decoded, the
/// started chat it belongs to (its label), the agent's pointer on its page.
#[derive(Clone, Default)]
pub struct Card {
    pub meta: PipCardMeta,
    pub image: Option<Arc<RenderImage>>,
    pub label: Option<PipChat>,
    pub cursor: Option<PipCursor>,
}

impl Card {
    fn same(&self, other: &Card) -> bool {
        self.meta == other.meta
            && self.label == other.label
            && self.cursor == other.cursor
            && match (&self.image, &other.image) {
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                (None, None) => true,
                _ => false,
            }
    }
}

/// What the deck draws this frame, as the shell lays it (`Shell::pip_frame`), in points.
#[derive(Clone)]
pub struct Scene {
    /// Front first, five at most.
    pub cards: Vec<Card>,
    pub more: usize,
    pub area: Option<Rect>,
    pub obstacles: Vec<Rect>,
    pub corner: Corner,
    /// The cards' longest side.
    pub size: f64,
    /// The window's zoom: the deck's points over its logical pixels.
    pub zoom: f64,
    /// The chat in front: its corner, its «Nascondi», the place of its started chats' pages.
    pub owner: String,
    /// False while the deck leaves (nothing to show, Panoramica, Settings, a layer, the pill).
    pub shown: bool,
    pub reduce: bool,
}

impl Default for Scene {
    fn default() -> Self {
        Self { cards: Vec::new(), more: 0, area: None, obstacles: Vec::new(), corner: Corner::TopRight, size: layout::SIZE_INITIAL, zoom: 1., owner: String::new(), shown: false, reduce: false }
    }
}

impl Scene {
    fn same(&self, o: &Scene) -> bool {
        self.cards.len() == o.cards.len()
            && self.cards.iter().zip(&o.cards).all(|(a, b)| a.same(b))
            && (self.more, self.area, &self.obstacles, self.corner, self.size, self.zoom, &self.owner, self.shown, self.reduce)
                == (o.more, o.area, &o.obstacles, o.corner, o.size, o.zoom, &o.owner, o.shown, o.reduce)
    }

    fn sizes(&self) -> Vec<Size> {
        self.cards.iter().map(|c| layout::card_size(c.meta.width as f64, c.meta.height as f64, self.size)).collect()
    }
}

/// What the deck asks of the shell.
#[derive(Clone, Debug, PartialEq)]
pub enum DeckEvent {
    /// The front card pressed: its page in the panel (`Request::PageShow`); `owner` the chat in front.
    Open { card: PipCardMeta, owner: String },
    Promote(String),
    /// The corner a drag left the deck in, for this chat, for the session.
    Corner { chat: String, corner: Corner },
    Size(f64),
    /// «Nascondi per questa chat».
    Hide(String),
    /// «Invia il Picture-in-Picture alla pillola».
    Dock,
    /// × on a page the person put in the deck.
    Unpin(String),
    /// «Video in PiP».
    Video(String),
    /// The deck's window takes the pointer now, or lets it through (spec §2.2).
    Interactive(bool),
    /// The deck left: its window can go.
    Gone,
}

/// What lies under a point of the deck, the topmost first.
#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    /// 0: hide for this chat; 1: to the pill.
    Control(usize),
    Tool(String, Tool),
    /// A handle of the front card: a top one or a bottom one.
    Handle(bool),
    Card(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Video,
    Unpin,
}

/// A card leaving the five: drawn where it was, shrinking and fading, for `EXIT_MS`.
struct Exit {
    card: Card,
    index: usize,
    body: Body,
    since: f64,
}

pub struct PipDeck {
    locale_gen: u64,
    scene: Scene,
    bodies: HashMap<String, Body>,
    exits: Vec<Exit>,
    /// When each card came, for its entrance.
    entered: HashMap<String, f64>,
    /// New cards waiting for their picture's first frame, since when (`AWAIT_MS`): not drawn yet.
    awaiting: HashMap<String, f64>,
    leaving_since: Option<f64>,
    gone_said: bool,
    pub(crate) gesture: Option<Gesture>,
    /// The front's spring while dragged, or after the release.
    dragging_spring: bool,
    /// The control or tool pressed: it acts on its release over it.
    pressed: Option<Target>,
    hovered: Option<String>,
    over_controls: bool,
    /// The pointer as the deck last heard it (its own moves or the shell's), in points.
    pointer: Option<Point>,
    pub(crate) interactive: bool,
    last_tick: Option<f64>,
    cursors: HashMap<String, CursorMotion>,
    heard: HashMap<String, PipCursor>,
    /// Textures replaced or dropped, handed to `drop_image` once the deck no longer draws them.
    retired: Vec<Arc<RenderImage>>,
    /// A held page's countdown is said again in 250 ms (PipDeck.tsx `PipHeld`): only while one is held.
    ticking: bool,
    epoch: Instant,
}

impl EventEmitter<DeckEvent> for PipDeck {}

fn ease_in(x: f64) -> f64 {
    x * x
}
fn ease_out(x: f64) -> f64 {
    1. - (1. - x) * (1. - x)
}
/// The entrance spring (k 185, c 18, mass 1) from 0 to 1 at `t` seconds.
fn enter_spring(t: f64) -> f64 {
    let w0 = 185f64.sqrt();
    let zeta = 18. / (2. * w0);
    let wd = w0 * (1. - zeta * zeta).sqrt();
    1. - (-zeta * w0 * t).exp() * ((wd * t).cos() + (zeta * w0 / wd) * (wd * t).sin())
}

fn contains(r: Rect, p: Point) -> bool {
    p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height
}

impl PipDeck {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self {
            locale_gen: cadrega_i18n::locale_gen(),
            scene: Scene::default(),
            bodies: HashMap::new(),
            exits: Vec::new(),
            entered: HashMap::new(),
            awaiting: HashMap::new(),
            leaving_since: None,
            gone_said: false,
            gesture: None,
            dragging_spring: false,
            pressed: None,
            hovered: None,
            over_controls: false,
            pointer: None,
            interactive: false,
            last_tick: None,
            cursors: HashMap::new(),
            heard: HashMap::new(),
            retired: Vec::new(),
            ticking: false,
            epoch: cx.background_executor().now(),
        }
    }

    fn now(&self, cx: &App) -> f64 {
        cx.background_executor().now().saturating_duration_since(self.epoch).as_secs_f64() * 1000.
    }

    pub fn scene(&self) -> &Scene {
        &self.scene
    }

    /// The ids of the cards the deck draws now: those shown and those leaving.
    pub fn drawn(&self) -> Vec<String> {
        self.scene.cards.iter().map(|c| c.meta.id.clone()).chain(self.exits.iter().map(|e| e.card.meta.id.clone())).collect()
    }

    /// Textures the deck no longer needs: dropped at its next frame, or later while it still draws them.
    pub fn retire(&mut self, images: Vec<Arc<RenderImage>>) {
        self.retired.extend(images);
    }

    /// Textures waiting to be let go, for the checks.
    pub fn retired_len(&self) -> usize {
        self.retired.len()
    }

    /// The textures retired that nothing drawn uses any more: taken out of the queue.
    pub fn releasable(&mut self) -> Vec<Arc<RenderImage>> {
        let used: Vec<Arc<RenderImage>> = self.scene.cards.iter().filter_map(|c| c.image.clone()).chain(self.exits.iter().filter_map(|e| e.card.image.clone())).collect();
        let (free, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.retired).into_iter().partition(|r| !used.iter().any(|u| Arc::ptr_eq(u, r)));
        self.retired = kept;
        free
    }

    /// The deck as the shell lays it this frame. Cards that left the five stay for their exit;
    /// new ones come where they rest; the deck as a whole leaves when it is not shown.
    pub fn set_scene(&mut self, scene: Scene, cx: &mut Context<Self>) {
        if self.locale_gen != cadrega_i18n::locale_gen() {
            self.locale_gen = cadrega_i18n::locale_gen();
            cx.notify();
        }
        if self.scene.same(&scene) {
            return;
        }
        let now = self.now(cx);
        let was_shown = self.scene.shown;
        if scene.shown {
            self.leaving_since = None;
            self.gone_said = false;
            let ids: Vec<&str> = scene.cards.iter().map(|c| c.meta.id.as_str()).collect();
            for (index, card) in self.scene.cards.iter().enumerate() {
                if !ids.contains(&card.meta.id.as_str()) && !scene.reduce && was_shown {
                    let body = self.bodies.get(&card.meta.id).copied().unwrap_or_default();
                    self.exits.push(Exit { card: card.clone(), index, body, since: now });
                }
            }
            self.exits.retain(|e| !ids.contains(&e.card.meta.id.as_str()));
            for card in &scene.cards {
                if !was_shown || !self.scene.cards.iter().any(|c| c.meta.id == card.meta.id) {
                    if !scene.reduce {
                        // A picture on its way (a number, not decoded yet): the card waits for it.
                        if waits_for_picture(card) {
                            self.awaiting.insert(card.meta.id.clone(), now);
                            self.entered.remove(&card.meta.id);
                        } else {
                            self.entered.insert(card.meta.id.clone(), now);
                        }
                    }
                    // New cards come where they rest: no flight from the window's corner.
                    self.bodies.remove(&card.meta.id);
                } else if card.image.is_some() && self.awaiting.remove(&card.meta.id).is_some() {
                    // Its picture came: the entrance from now, the picture in it from its first frame.
                    self.entered.insert(card.meta.id.clone(), now);
                }
            }
            self.awaiting.retain(|id, _| ids.contains(&id.as_str()));
        } else if was_shown || self.leaving_since.is_none() {
            // Leaving: nothing it draws takes the pointer, a drag in course is let go.
            self.leaving_since = Some(now);
            // Nothing waits to enter a deck that leaves.
            self.awaiting.clear();
            self.end(End::Cancel, cx);
            self.hovered = None;
            self.over_controls = false;
            self.set_interactive(false, cx);
        }
        // The pointer of each page, as the helper said it last.
        for card in &scene.cards {
            let Some(c) = &card.cursor else { continue };
            if self.heard.get(&card.meta.id) == Some(c) {
                continue;
            }
            let fresh = !self.cursors.contains_key(&card.meta.id);
            let motion = self.cursors.entry(card.meta.id.clone()).or_insert_with(|| CursorMotion::live(scene.reduce));
            motion.size(c.frame.width as f64, c.frame.height as f64);
            match (c.kind, fresh) {
                (PipCursorKind::Hide, _) => motion.hide(c.animate),
                (PipCursorKind::Appear, false) => motion.appear(c.x as f64, c.y as f64),
                (_, true) => motion.go(c.x as f64, c.y as f64, false, None),
                (PipCursorKind::Move, false) => motion.go(c.x as f64, c.y as f64, c.flight || c.animate, None),
            }
            self.heard.insert(card.meta.id.clone(), c.clone());
        }
        let ids: Vec<String> = scene.cards.iter().map(|c| c.meta.id.clone()).collect();
        self.cursors.retain(|id, _| ids.contains(id));
        self.heard.retain(|id, _| ids.contains(id));
        if scene.shown {
            self.bodies.retain(|id, _| ids.contains(id));
        }
        self.scene = scene;
        if self.last_tick.is_none() {
            self.last_tick = Some(now - 1000. / 120.);
        }
        cx.notify();
    }

    /// Where each card should be now: from its corner, or from the dragged front.
    fn targets(&self) -> Vec<Point> {
        let Some(area) = self.scene.area else { return Vec::new() };
        let sizes = self.scene.sizes();
        match &self.gesture {
            Some(Gesture::Card(d)) if d.moved && !sizes.is_empty() => {
                let front = self.scene.cards[0].meta.id.as_str();
                let body = self.bodies.get(front).map_or(d.front(), |b| point(b.x, b.y));
                drag::dragged_targets(area, d.front(), body, &sizes)
            }
            _ => layout::resting_targets(area, self.scene.corner, &sizes, &self.scene.obstacles),
        }
    }

    /// The deck moved on by `now`: true while anything still moves (a card, an entrance, an exit,
    /// a pointer, the deck leaving), so the window asks for the next frame only then.
    pub fn step(&mut self, now: f64, cx: &mut Context<Self>) -> bool {
        let elapsed = self.last_tick.map_or(1. / 120., |t| ((now - t) / 1000.).max(0.));
        self.last_tick = Some(now);
        let reduce = self.scene.reduce;
        let targets = self.targets();
        let mut moving = false;
        for (i, (card, target)) in self.scene.cards.iter().zip(&targets).enumerate() {
            let body = self.bodies.entry(card.meta.id.clone()).or_insert(Body { x: target.x, y: target.y, vx: 0., vy: 0. });
            let dragged = matches!(&self.gesture, Some(Gesture::Card(d)) if d.moved);
            if reduce && !(dragged && i == 0) {
                *body = Body { x: target.x, y: target.y, vx: 0., vy: 0. };
                continue;
            }
            let spring = if self.dragging_spring { layout::spring::drag(i) } else { layout::spring::release(i) };
            if !layout::spring_to(body, *target, spring, elapsed) {
                moving = true;
            }
        }
        self.exits.retain(|e| !reduce && now - e.since < EXIT_MS);
        // A picture that did not come in time: the card enters without it (never hidden for good).
        let late: Vec<String> = self.awaiting.iter().filter(|(_, at)| reduce || now - **at >= AWAIT_MS).map(|(id, _)| id.clone()).collect();
        for id in late {
            self.awaiting.remove(&id);
            if !reduce {
                self.entered.insert(id, now);
            }
        }
        self.entered.retain(|_, at| !reduce && now - *at < ENTER_MS);
        let mut pointers = false;
        for motion in self.cursors.values_mut() {
            pointers |= motion.advance(elapsed);
        }
        let leaving = match self.leaving_since {
            Some(since) if reduce || now - since >= EXIT_MS => {
                if !self.gone_said {
                    self.gone_said = true;
                    cx.emit(DeckEvent::Gone);
                }
                false
            }
            Some(_) => true,
            None => false,
        };
        // A card that came under a pointer at rest takes it without a move (spec §2.2, 4).
        if self.scene.shown && !self.interactive && self.pointer.is_some_and(|p| self.hit_points(p)) {
            self.set_interactive(true, cx);
        }
        // Gone, nothing of it is drawn any more: no frame for what still moved.
        let busy = !self.gone_said && (moving || !self.exits.is_empty() || !self.entered.is_empty() || !self.awaiting.is_empty() || pointers || leaving);
        if !busy {
            self.last_tick = None;
        }
        busy
    }

    fn front_body(&self) -> Option<(Body, Size)> {
        let card = self.scene.cards.first()?;
        let size = *self.scene.sizes().first()?;
        Some((self.bodies.get(&card.meta.id).copied().or_else(|| self.targets().first().map(|t| Body { x: t.x, y: t.y, vx: 0., vy: 0. }))?, size))
    }

    fn controls_rect(&self) -> Option<Rect> {
        let (f, _) = self.front_body()?;
        // The controls and the backdrop round them (`.pip-controls::before`, 5 and 7 points out).
        Some(Rect::new(f.x + CONTROLS_DX - 7., f.y + CONTROLS_DY - 5., 2. * CONTROL + 1. + 14., CONTROL + 10.))
    }

    fn card_rects(&self) -> Vec<(String, Rect)> {
        let sizes = self.scene.sizes();
        let targets = self.targets();
        self.scene
            .cards
            .iter()
            .zip(sizes)
            .enumerate()
            .filter_map(|(i, (c, s))| {
                let b = self.bodies.get(&c.meta.id).map(|b| point(b.x, b.y)).or_else(|| targets.get(i).copied())?;
                Some((c.meta.id.clone(), Rect::new(b.x, b.y, s.w, s.h)))
            })
            .collect()
    }

    fn tools(card: &Card) -> Vec<Tool> {
        let mut out = Vec::new();
        if card.meta.video {
            out.push(Tool::Video);
        }
        if card.meta.pinned {
            out.push(Tool::Unpin);
        }
        out
    }

    fn tool_rects(rect: Rect, tools: &[Tool]) -> Vec<(Tool, Rect)> {
        let n = tools.len() as f64;
        tools.iter().enumerate().map(|(i, t)| (*t, Rect::new(rect.x + rect.width - 6. - (n - i as f64) * (TOOL + 2.) + 2., rect.y + 6., TOOL, TOOL))).collect()
    }

    /// What lies under `p` (points): the controls, a card's tools, the front's handles, a card.
    pub fn target_at(&self, p: Point) -> Option<Target> {
        if !self.scene.shown || self.scene.cards.is_empty() {
            return None;
        }
        if let Some(r) = self.controls_rect()
            && contains(r, p)
        {
            let x0 = r.x + 7.;
            return Some(Target::Control(if p.x < x0 + CONTROL + 0.5 { 0 } else { 1 }));
        }
        let rects = self.card_rects();
        if let Some((_, front)) = rects.first() {
            for (top, left) in [(true, true), (true, false), (false, true), (false, false)] {
                let hx = if left { front.x } else { front.x + front.width } - HANDLE / 2.;
                let hy = if top { front.y } else { front.y + front.height } - HANDLE / 2.;
                if contains(Rect::new(hx, hy, HANDLE, HANDLE), p) {
                    return Some(Target::Handle(top));
                }
            }
        }
        let (id, rect) = rects.iter().find(|(_, r)| contains(*r, p))?;
        let card = self.scene.cards.iter().find(|c| &c.meta.id == id)?;
        if self.hovered.as_deref() == Some(id.as_str()) {
            for (tool, r) in Self::tool_rects(*rect, &Self::tools(card)) {
                if contains(r, p) {
                    return Some(Target::Tool(id.clone(), tool));
                }
            }
        }
        Some(Target::Card(id.clone()))
    }

    fn hit_points(&self, p: Point) -> bool {
        self.target_at(p).is_some()
    }

    /// Whether the point (the window's logical pixels) is on a card or a control.
    pub fn hit(&self, at: (f32, f32)) -> bool {
        self.hit_points(self.to_points(at))
    }

    fn to_points(&self, at: (f32, f32)) -> Point {
        point(at.0 as f64 * self.scene.zoom, at.1 as f64 * self.scene.zoom)
    }

    pub(crate) fn set_interactive(&mut self, on: bool, cx: &mut Context<Self>) {
        if on != self.interactive {
            self.interactive = on;
            cx.emit(DeckEvent::Interactive(on));
        }
    }

    /// The shell heard the pointer at `at` (its logical pixels, the deck's too: the deck's window
    /// lies over it whole): on a card or a control the deck takes the pointer from now on.
    pub fn shell_pointer(&mut self, at: (f32, f32), cx: &mut Context<Self>) {
        let p = self.to_points(at);
        self.pointer = Some(p);
        if self.scene.shown && !self.interactive && self.hit_points(p) {
            self.hover_at(p, cx);
            self.set_interactive(true, cx);
        }
    }

    fn hover_at(&mut self, p: Point, cx: &mut Context<Self>) {
        let hovered = match self.target_at(p) {
            Some(Target::Card(id) | Target::Tool(id, _)) => Some(id),
            Some(Target::Handle(_)) => self.scene.cards.first().map(|c| c.meta.id.clone()),
            _ => None,
        };
        let over = matches!(self.target_at(p), Some(Target::Control(_)));
        // Dragged, the deck keeps the card's hover until the drag ends.
        let dragged = matches!(&self.gesture, Some(Gesture::Card(d)) if d.moved);
        if (!dragged && hovered != self.hovered) || over != self.over_controls {
            if !dragged {
                self.hovered = hovered;
            }
            self.over_controls = over;
            cx.notify();
        }
    }

    /// A move in the deck's window (logical pixels), with the button held or not.
    pub fn pointer_moved(&mut self, at: (f32, f32), held: bool, cx: &mut Context<Self>) {
        let p = self.to_points(at);
        self.pointer = Some(p);
        let now = self.now(cx);
        if self.gesture.is_some() && !held {
            // A move with no button held: the release was lost; it is taken where the drag last was.
            self.end(End::Release, cx);
        }
        match &mut self.gesture {
            Some(Gesture::Card(d)) => {
                if d.move_to(p, now) {
                    self.dragging_spring = true;
                    self.kick(cx);
                }
                return;
            }
            Some(Gesture::Resize(r)) => {
                let size = r.size_at(p.y);
                if size != self.scene.size {
                    self.scene.size = size;
                    cx.emit(DeckEvent::Size(size));
                    self.kick(cx);
                }
                return;
            }
            None => {}
        }
        self.hover_at(p, cx);
        // Off every card and control, with no gesture in course: the pointer goes through again.
        if !self.hit_points(p) {
            self.set_interactive(false, cx);
        } else if self.scene.shown {
            self.set_interactive(true, cx);
        }
    }

    /// A press in the deck's window (logical pixels).
    pub fn pointer_down(&mut self, at: (f32, f32), cx: &mut Context<Self>) {
        let p = self.to_points(at);
        self.pointer = Some(p);
        self.hover_at(p, cx);
        let now = self.now(cx);
        match self.target_at(p) {
            Some(target @ (Target::Control(_) | Target::Tool(..))) => self.pressed = Some(target),
            Some(Target::Handle(top)) => {
                self.gesture = Some(Gesture::Resize(Resize::new(p.y, self.scene.size, top)));
                self.set_interactive(true, cx);
            }
            Some(Target::Card(id)) => {
                let Some((front, _)) = self.front_body() else { return };
                self.gesture = Some(Gesture::Card(Drag::press(&id, p, point(front.x, front.y), now)));
                self.set_interactive(true, cx);
            }
            None => {}
        }
        cx.notify();
    }

    /// A release in the deck's window or out of it (logical pixels).
    pub fn pointer_up(&mut self, at: (f32, f32), cx: &mut Context<Self>) {
        let p = self.to_points(at);
        if let Some(Gesture::Card(d)) = &mut self.gesture {
            d.last = p;
        }
        if let Some(pressed) = self.pressed.take()
            && self.target_at(p) == Some(pressed.clone())
        {
            let owner = self.scene.owner.clone();
            match pressed {
                Target::Control(0) => cx.emit(DeckEvent::Hide(owner)),
                Target::Control(_) => cx.emit(DeckEvent::Dock),
                Target::Tool(id, Tool::Video) => cx.emit(DeckEvent::Video(id)),
                Target::Tool(id, Tool::Unpin) => cx.emit(DeckEvent::Unpin(id)),
                _ => {}
            }
        }
        self.pointer = Some(p);
        self.end(End::Release, cx);
    }

    /// The gesture in course ends: always reachable (a release, a cancel, a move with no button,
    /// the deck leaving or its window gone), never left hanging.
    pub fn end(&mut self, end: End, cx: &mut Context<Self>) {
        let Some(gesture) = self.gesture.take() else { return };
        let now = self.now(cx);
        self.dragging_spring = false;
        if let Gesture::Card(d) = gesture {
            let sizes = self.scene.sizes();
            let front = self.front_body().map(|(b, s)| Front { x: b.x, y: b.y, w: s.w, h: s.h });
            let front_id = self.scene.cards.first().map(|c| c.meta.id.clone());
            let ground = Ground { front_id: front_id.as_deref(), area: self.scene.area, front, corner: self.scene.corner, deck: layout::deck_box(&sizes), obstacles: &self.scene.obstacles };
            match drag::finish(&d, end, &ground, now) {
                Outcome::Open(_) => {
                    if let Some(card) = self.scene.cards.first() {
                        cx.emit(DeckEvent::Open { card: card.meta.clone(), owner: self.scene.owner.clone() });
                    }
                }
                Outcome::Promote(id) => cx.emit(DeckEvent::Promote(id)),
                Outcome::Land { corner, keep } => {
                    if let Some(id) = &front_id
                        && let Some(b) = self.bodies.get_mut(id)
                    {
                        b.vx = keep.x;
                        b.vy = keep.y;
                    }
                    self.scene.corner = corner;
                    cx.emit(DeckEvent::Corner { chat: self.scene.owner.clone(), corner });
                }
                Outcome::Back => {}
            }
        }
        // Under the pointer now, the card it is over, if any; off them, the pointer goes through.
        match self.pointer {
            Some(p) if self.scene.shown && self.hit_points(p) => self.hover_at(p, cx),
            _ => {
                self.hovered = None;
                self.over_controls = false;
                self.set_interactive(false, cx);
            }
        }
        self.kick(cx);
    }

    fn kick(&mut self, cx: &mut Context<Self>) {
        if self.last_tick.is_none() {
            self.last_tick = Some(self.now(cx) - 1000. / 120.);
        }
        cx.notify();
    }

    /// Whether anything of the deck moves or waits for its time (for the checks).
    pub fn at_rest(&self) -> bool {
        self.last_tick.is_none()
    }

    /// Whether a card is drawn now: not while it waits for its picture (for the checks).
    #[cfg(test)]
    pub fn drawn_now(&self, id: &str) -> bool {
        !self.awaiting.contains_key(id)
    }

    /// Each card's scale and opacity now: its entrance, its exit, or the whole deck leaving.
    fn look(&self, id: &str, exit_since: Option<f64>, now: f64) -> (f64, f64) {
        let leave = |since: f64| {
            let t = now - since;
            (1. - (1. - SMALL) * ease_in((t / LEAVE_SCALE_MS).clamp(0., 1.)), 1. - ease_in((t / LEAVE_FADE_MS).clamp(0., 1.)))
        };
        if let Some(since) = exit_since.or(self.leaving_since) {
            return leave(since);
        }
        match self.entered.get(id) {
            Some(at) => {
                let t = now - at;
                (SMALL + (1. - SMALL) * enter_spring(t / 1000.), ease_out((t / ENTER_FADE_MS).clamp(0., 1.)))
            }
            None => (1., 1.),
        }
    }
}

fn ink(color: u32) -> Hsla {
    rgba(color).into()
}

/// A card whose picture is on its way: it has a number (`rev`, 0 for none) and no texture yet.
fn waits_for_picture(card: &Card) -> bool {
    card.image.is_none() && card.meta.rev > 0
}

/// The pointer's turn and stretch around its tip (pip.css `transform-origin: 3.7px 3.7px`), for a
/// layer whose box is centred on the glyph's centre and placed with the tip at its point: GPUI
/// turns and scales an SVG round its box's centre (vendor/gpui svg.rs `into_matrix`, the point p
/// to centre + t + R·S·(p − centre)), so the box is moved by what that turn and stretch move the
/// tip: t = R·S·d − d, d the centre from the tip. `z` the window's zoom (the deck's points over
/// its logical pixels).
pub(crate) fn cursor_transform(rotate_deg: f64, scale_x: f64, scale_y: f64, z: f64) -> Transformation {
    let t = cursor_offset(rotate_deg, scale_x, scale_y, z);
    Transformation::rotate(radians(rotate_deg.to_radians() as f32))
        .with_scaling(gpui::size(scale_x as f32, scale_y as f32))
        .with_translation(gpui::point(px(t.0 as f32), px(t.1 as f32)))
}

/// `cursor_transform`'s move, in logical pixels: t = R·S·d − d.
fn cursor_offset(rotate_deg: f64, scale_x: f64, scale_y: f64, z: f64) -> (f64, f64) {
    let d = (CURSOR_GLYPH / 2. - CURSOR_TIP) / z.max(0.01);
    let (sin, cos) = rotate_deg.to_radians().sin_cos();
    let (sx, sy) = (scale_x * d, scale_y * d);
    (cos * sx - sin * sy - d, sin * sx + cos * sy - d)
}

/// A dark pill over the picture: its text white, 11 points.
fn pill(text: impl Into<SharedString>, u: &impl Fn(f64) -> gpui::Pixels) -> gpui::Div {
    div()
        .flex()
        .items_center()
        .gap(u(4.))
        .h(u(18.))
        .px(u(7.))
        .rounded(u(9.))
        .bg(ink(0x181818a8))
        .text_color(ink(0xffffffff))
        .text_size(u(11.))
        .child(div().min_w_0().truncate().child(text.into()))
}

impl Render for PipDeck {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = self.now(cx);
        if self.step(now, cx) {
            window.request_animation_frame();
        }
        for image in self.releasable() {
            cx.drop_image(image, Some(window));
        }
        let counting = self.scene.shown && self.scene.cards.iter().any(|c| c.meta.notice.is_none() && c.meta.held.is_some_and(|h| !h.field));
        if counting && !self.ticking {
            self.ticking = true;
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(std::time::Duration::from_millis(250)).await;
                let _ = this.update(cx, |deck, cx| {
                    deck.ticking = false;
                    cx.notify();
                });
            })
            .detach();
        }
        let z = self.scene.zoom.max(0.01);
        let u = move |v: f64| px((v / z) as f32);
        let mut cards: Vec<(Card, usize, Body, Option<f64>)> = self
            .scene
            .cards
            .iter()
            .enumerate()
            .filter_map(|(i, c)| self.bodies.get(&c.meta.id).map(|b| (c.clone(), i, *b, None)))
            .chain(self.exits.iter().map(|e| (e.card.clone(), e.index, e.body, Some(e.since))))
            .collect();
        cards.sort_by_key(|c| std::cmp::Reverse(c.1));
        let shown = self.scene.cards.len();
        let low = self.scene.corner.is_top();
        let mut root = div().id("pip-deck").size_full().relative();
        for (card, index, body, exit) in cards {
            // Waiting for its picture's first frame: nothing of it yet (no empty card flashing).
            if exit.is_none() && self.awaiting.contains_key(&card.meta.id) {
                continue;
            }
            let s = layout::card_size(card.meta.width as f64, card.meta.height as f64, self.scene.size);
            let (scale, opacity) = self.look(&card.meta.id, exit, now);
            let (w, h) = (s.w * scale, s.h * scale);
            let (x, y) = (body.x + (s.w - w) / 2., body.y + (s.h - h) / 2.);
            let leaving = exit.is_some();
            let hovered = !leaving && self.hovered.as_deref() == Some(card.meta.id.as_str());
            let mut face = div()
                .absolute()
                .left(u(x))
                .top(u(y))
                .w(u(w))
                .h(u(h))
                .opacity(opacity as f32)
                .rounded(u(8.))
                // `.pip-face { overflow: hidden }`: the picture and the pointer kept to the card.
                .overflow_hidden()
                .shadow(vec![BoxShadow { color: ink(0x00000029), offset: gpui::point(px(0.), u(6.)), blur_radius: u(20.), spread_radius: px(0.) }]);
            match &card.image {
                // `object-fit: cover`: the picture fills the card whatever its rounding, no strip of
                // the card's ground at its sides (GPUI's own default is `contain`).
                Some(image) => face = face.child(img(ImageSource::Render(image.clone())).absolute().left_0().top_0().size_full().rounded(u(8.)).object_fit(ObjectFit::Cover)),
                None => face = face.bg(ink(BLANK)),
            }
            // The agent's pointer, live over the picture.
            if !leaving
                && let (Some(motion), Some(c)) = (self.cursors.get(&card.meta.id), &card.cursor)
            {
                let pose = motion.pose();
                let frame = card.meta.frame.unwrap_or(c.frame);
                let on = cursor_on_card((pose.x, pose.y), CursorFrame { width: frame.width as f64, height: frame.height as f64 }, (w, h));
                if on.inside && pose.opacity > 0.01 {
                    let glyph = cursor_glyph_scale(on.k);
                    let turn = cursor_transform(pose.rotate, pose.scale_x * glyph, pose.scale_y * glyph, z);
                    for (path, color) in CURSOR_LAYERS {
                        face = face.child(
                            gpui::svg()
                                .path(path)
                                .absolute()
                                .left(u(on.x - CURSOR_TIP - CURSOR_PAD))
                                .top(u(on.y - CURSOR_TIP - CURSOR_PAD))
                                .size(u(CURSOR_GLYPH + 2. * CURSOR_PAD))
                                .text_color(ink(color))
                                .opacity(pose.opacity as f32)
                                .with_transformation(turn),
                        );
                    }
                }
            }
            let mut top_row = div().absolute().left(u(6.)).top(u(6.)).right(u(6.)).flex().gap(u(4.));
            if card.meta.pinned {
                top_row = top_row.child(pill(cadrega_i18n::t("shell.panel.yours"), &u));
            }
            if !leaving && let Some(chat) = &card.label {
                top_row = top_row.child(pill(chat.title.clone(), &u).child(crate::sidebar::marks::mark(&chat.provider, ink(0xffffffff), (13. / z) as f32)).flex_row_reverse().justify_end());
            }
            face = face.child(top_row);
            let notice = card.meta.notice.clone().or_else(|| {
                if let Some(held) = card.meta.held {
                    Some(crate::panel::browser::held_notice(Held { until: held.until, field: held.field }, now_epoch_ms()))
                } else {
                    card.meta.taken_over.then(|| cadrega_i18n::t("shell.panel.youControlThePage").to_string())
                }
            });
            if let Some(notice) = notice {
                face = face.child(div().absolute().left(u(6.)).right(u(6.)).bottom(u(6.)).flex().justify_center().child(pill(notice, &u)));
            }
            let more = if !leaving && index + 1 == shown && index > 0 { self.scene.more } else { 0 };
            if more > 0 {
                let badge = div().absolute().right(u(6.)).h(u(15.)).px(u(6.)).rounded(u(8.)).bg(ink(0x18181880)).text_color(ink(0xffffffff)).text_size(u(10.)).flex().items_center().child(format!("+{more}"));
                face = face.child(if low { badge.bottom(u(3.5)) } else { badge.top(u(3.5)) });
            }
            if hovered {
                face = face.child(div().absolute().left_0().top_0().size_full().rounded(u(8.)).bg(ink(0x0000000f)));
                let tools = Self::tools(&card);
                for (tool, r) in Self::tool_rects(Rect::new(0., 0., w, h), &tools) {
                    let glyph = match tool {
                        Tool::Video => crate::kit::assets::icon("image").size(u(14.)).color(ink(0xffffffff)),
                        Tool::Unpin => crate::kit::assets::icon("close").size(u(13.)).color(ink(0xffffffff)),
                    };
                    face = face.child(
                        div().absolute().left(u(r.x)).top(u(r.y)).size(u(TOOL)).rounded(u(TOOL / 2.)).bg(ink(0x181818b8)).flex().items_center().justify_center().cursor_pointer().child(glyph),
                    );
                }
            }
            root = root.child(face);
            // The front card's four handles.
            if !leaving && index == 0 && self.leaving_since.is_none() {
                for (top, left) in [(true, true), (true, false), (false, true), (false, false)] {
                    let hx = if left { body.x } else { body.x + s.w } - HANDLE / 2.;
                    let hy = if top { body.y } else { body.y + s.h } - HANDLE / 2.;
                    root = root.child(div().absolute().left(u(hx)).top(u(hy)).size(u(HANDLE)).cursor(resize_cursor(top, left)));
                }
            }
        }
        // The controls over the front card: hide for this chat, to the pill.
        if self.leaving_since.is_none()
            && let Some(r) = self.controls_rect()
            && (self.over_controls || self.hovered.as_deref() == self.scene.cards.first().map(|c| c.meta.id.as_str()))
        {
            root = root.child(
                div()
                    .absolute()
                    .left(u(r.x))
                    .top(u(r.y))
                    .w(u(r.width))
                    .h(u(r.height))
                    .rounded(u(16.))
                    .bg(ink(0x18181899))
                    .flex()
                    .items_center()
                    .justify_center()
                    .gap(u(1.))
                    .child(div().size(u(CONTROL)).flex().items_center().justify_center().cursor_pointer().child(crate::kit::assets::icon("close").size(u(14.)).color(ink(0xffffffdd))))
                    .child(div().size(u(CONTROL)).flex().items_center().justify_center().cursor_pointer().child(crate::kit::assets::icon("minimize").size(u(16.)).color(ink(0xffffffdd)))),
            );
        }
        root.on_mouse_move(cx.listener(|this, e: &MouseMoveEvent, _, cx| this.pointer_moved((f32::from(e.position.x), f32::from(e.position.y)), e.pressed_button == Some(MouseButton::Left), cx)))
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &MouseDownEvent, _, cx| this.pointer_down((f32::from(e.position.x), f32::from(e.position.y)), cx)))
            .on_mouse_up(MouseButton::Left, cx.listener(|this, e: &MouseUpEvent, _, cx| this.pointer_up((f32::from(e.position.x), f32::from(e.position.y)), cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|this, e: &MouseUpEvent, _, cx| this.pointer_up((f32::from(e.position.x), f32::from(e.position.y)), cx)))
    }
}

/// A corner handle's pointer: diagonal, as the corner it drags (`nwse-resize`, `nesw-resize`).
fn resize_cursor(top: bool, left: bool) -> CursorStyle {
    if top == left { CursorStyle::ResizeUpLeftDownRight } else { CursorStyle::ResizeUpRightDownLeft }
}

/// Milliseconds since the epoch: the helper's clock for a held page's `until`.
fn now_epoch_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_millis() as f64)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::pip::pictures::{Pictures, tests::jpeg};
    use gpui::{Entity, TestAppContext, VisualTestContext};
    use std::time::Duration;

    pub(crate) fn meta(id: &str, chat: &str) -> PipCardMeta {
        PipCardMeta { id: id.into(), conversation_id: chat.into(), title: id.into(), width: 1280., height: 800., ..Default::default() }
    }

    pub(crate) fn scene(ids: &[&str], area: Rect, zoom: f64) -> Scene {
        Scene {
            cards: ids.iter().map(|id| Card { meta: meta(id, "c"), ..Default::default() }).collect(),
            area: Some(area),
            zoom,
            owner: "c".into(),
            shown: true,
            reduce: true,
            ..Default::default()
        }
    }

    /// The deck alone in a window of its own, as its window over the shell's shows it, with what
    /// it asks of the shell, in order.
    fn deck_window(app: &mut TestAppContext) -> (Entity<PipDeck>, &mut VisualTestContext, std::rc::Rc<std::cell::RefCell<Vec<DeckEvent>>>) {
        app.update(crate::app::init_test);
        let (deck, cx) = app.add_window_view(|_, cx| PipDeck::new(cx));
        let asked: std::rc::Rc<std::cell::RefCell<Vec<DeckEvent>>> = Default::default();
        let heard = asked.clone();
        cx.update(|_, cx| cx.subscribe(&deck, move |_, e: &DeckEvent, _| heard.borrow_mut().push(e.clone())).detach());
        (deck, cx, asked)
    }

    fn frame(cx: &mut VisualTestContext, deck: &Entity<PipDeck>) {
        deck.update(cx, |_, cx| cx.notify());
        cx.executor().advance_clock(Duration::from_millis(16));
        cx.run_until_parked();
    }

    fn at(x: f64, y: f64) -> gpui::Point<gpui::Pixels> {
        gpui::point(px(x as f32), px(y as f32))
    }

    fn interactive(asked: &std::rc::Rc<std::cell::RefCell<Vec<DeckEvent>>>) -> Vec<bool> {
        asked.borrow().iter().filter_map(|e| if let DeckEvent::Interactive(on) = e { Some(*on) } else { None }).collect()
    }

    const AREA: Rect = Rect::new(200., 50., 800., 600.);

    #[test]
    fn pip_front_card_stands_24_points_from_the_edges_and_18_from_obstacles_at_every_zoom() {
        let mut app = TestAppContext::single();
        let (deck, cx, _) = deck_window(&mut app);
        for z in [1., 1.1, 1.25] {
            // The layout's area (logical pixels) in points, as `Shell::pip_scene` lays it.
            let points = Rect::new(AREA.x * z, AREA.y * z, AREA.width * z, AREA.height * z);
            deck.update(cx, |d, cx| d.set_scene(scene(&["a", "b"], points, z), cx));
            frame(cx, &deck);
            let (id, r) = deck.read_with(cx, |d, _| d.card_rects()[0].clone());
            assert_eq!(id, "a");
            // On screen, in points: 24 from the right and the top of the chat, whatever the zoom.
            assert!(((points.x + points.width) - (r.x + r.width) - 24.).abs() < 1e-9, "{z}: {r:?}");
            assert!((r.y - points.y - 24.).abs() < 1e-9, "{z}: {r:?}");
            // In the window's logical pixels the margin is 24 / zoom.
            assert!(((AREA.x + AREA.width) - (r.x + r.width) / z - 24. / z).abs() < 1e-9);
            // Under the activity panel: 18 points below it.
            let panel = Rect::new(points.x + points.width - 300., points.y + 8., 292., 120.);
            let mut s = scene(&["a", "b"], points, z);
            s.obstacles = vec![panel];
            deck.update(cx, |d, cx| d.set_scene(s, cx));
            frame(cx, &deck);
            let r = deck.read_with(cx, |d, _| d.card_rects()[0].1);
            assert!((r.y - (panel.y + panel.height) - 18.).abs() < 1e-9, "{z}: {r:?}");
        }
    }

    #[test]
    fn pip_interactive_on_entering_off_leaving_never_off_during_a_drag_or_a_resize() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        deck.update(cx, |d, cx| d.set_scene(scene(&["a", "b"], AREA, 1.), cx));
        frame(cx, &deck);
        let front = deck.read_with(cx, |d, _| d.card_rects()[0].1);
        let (inside, outside) = ((front.x + 100., front.y + 100.), (AREA.x + 20., AREA.y + 500.));
        // The shell hears the pointer reach a card: the deck's window takes it.
        deck.update(cx, |d, cx| d.shell_pointer((outside.0 as f32, outside.1 as f32), cx));
        assert!(interactive(&asked).is_empty(), "off a card: the pointer goes through");
        deck.update(cx, |d, cx| d.shell_pointer((inside.0 as f32, inside.1 as f32), cx));
        assert_eq!(interactive(&asked), [true]);
        // Off the cards in the deck's own window: through again.
        cx.simulate_mouse_move(at(outside.0, outside.1), None, Default::default());
        assert_eq!(interactive(&asked), [true, false]);
        // A drag: taken at the press, kept while dragged over nothing, given back at the release.
        cx.simulate_mouse_move(at(inside.0, inside.1), None, Default::default());
        cx.simulate_mouse_down(at(inside.0, inside.1), MouseButton::Left, Default::default());
        for step in 1..=10 {
            cx.simulate_mouse_move(at(inside.0 - 40. * step as f64, inside.1 + 30. * step as f64), Some(MouseButton::Left), Default::default());
        }
        assert_eq!(interactive(&asked), [true, false, true], "never off during a drag");
        assert!(deck.read_with(cx, |d, _| matches!(&d.gesture, Some(Gesture::Card(g)) if g.moved)));
        // Released outside the window (`on_mouse_up_out`): the drag ends, the deck lands in a corner.
        cx.simulate_mouse_up(at(-50., 900.), MouseButton::Left, Default::default());
        assert!(deck.read_with(cx, |d, _| d.gesture.is_none()));
        assert_eq!(interactive(&asked).last(), Some(&false));
        assert!(asked.borrow().iter().any(|e| matches!(e, DeckEvent::Corner { chat, .. } if chat == "c")));
        // A resize from the bottom right handle: one point to one point, kept on throughout.
        let front = deck.read_with(cx, |d, _| d.card_rects()[0].1);
        let handle = (front.x + front.width, front.y + front.height);
        asked.borrow_mut().clear();
        deck.update(cx, |d, cx| d.shell_pointer((handle.0 as f32, handle.1 as f32), cx));
        cx.simulate_mouse_down(at(handle.0, handle.1), MouseButton::Left, Default::default());
        cx.simulate_mouse_move(at(handle.0 + 300., handle.1 - 50.), Some(MouseButton::Left), Default::default());
        assert!(matches!(asked.borrow().last(), Some(DeckEvent::Size(s)) if *s == 350.));
        assert_eq!(interactive(&asked), [true], "never off during a resize");
        // A move with no button held ends it (the release was lost).
        cx.simulate_mouse_move(at(AREA.x + 10., AREA.y + 590.), None, Default::default());
        assert!(deck.read_with(cx, |d, _| d.gesture.is_none()));
        assert_eq!(interactive(&asked), [true, false]);
    }

    #[test]
    fn pip_a_card_arriving_under_a_still_pointer_takes_it_without_a_move() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        // The pointer rests over the chat's top right corner, where no card is yet.
        deck.update(cx, |d, cx| d.shell_pointer(((AREA.x + AREA.width - 100.) as f32, (AREA.y + 100.) as f32), cx));
        assert!(interactive(&asked).is_empty());
        deck.update(cx, |d, cx| d.set_scene(scene(&["a"], AREA, 1.), cx));
        frame(cx, &deck);
        assert_eq!(interactive(&asked), [true], "the card came under it: taken without a move");
    }

    #[test]
    fn pip_click_on_the_front_opens_on_a_card_behind_promotes_a_press_elsewhere_is_nobodys() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        let mut s = scene(&["a", "b"], AREA, 1.);
        s.cards[1].meta.conversation_id = "kid".into();
        deck.update(cx, |d, cx| d.set_scene(s, cx));
        frame(cx, &deck);
        let rects = deck.read_with(cx, |d, _| d.card_rects());
        let (front, behind) = (rects[0].1, rects[1].1);
        cx.simulate_click(at(front.x + 200., front.y + 120.), Default::default());
        assert!(matches!(asked.borrow().last(), Some(DeckEvent::Open { card, owner }) if card.id == "a" && owner == "c"));
        // The strip of the card behind that shows: below the front, fanned 28 left and 22 down.
        cx.simulate_click(at(behind.x + 5., behind.y + behind.height - 5.), Default::default());
        assert_eq!(asked.borrow().last(), Some(&DeckEvent::Promote("b".into())));
        asked.borrow_mut().clear();
        cx.simulate_click(at(AREA.x + 10., AREA.y + 590.), Default::default());
        assert!(asked.borrow().iter().all(|e| matches!(e, DeckEvent::Interactive(false))), "{:?}", asked.borrow());
        assert!(deck.read_with(cx, |d, _| d.gesture.is_none()));
    }

    #[test]
    fn pip_controls_and_tools_act_on_their_release() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        let mut s = scene(&["a"], AREA, 1.);
        s.cards[0].meta.pinned = true;
        s.cards[0].meta.video = true;
        deck.update(cx, |d, cx| d.set_scene(s, cx));
        frame(cx, &deck);
        let front = deck.read_with(cx, |d, _| d.card_rects()[0].1);
        // The controls stand over the front's top left: hide for this chat, then to the pill.
        let (cx0, cy) = (front.x + CONTROLS_DX + CONTROL / 2., front.y + CONTROLS_DY + CONTROL / 2.);
        cx.simulate_click(at(cx0, cy), Default::default());
        cx.simulate_click(at(cx0 + CONTROL + 1., cy), Default::default());
        // The card's tools show on hover, at its top right: «Video in PiP», then ×.
        cx.simulate_mouse_move(at(front.x + 50., front.y + 50.), None, Default::default());
        cx.simulate_click(at(front.x + front.width - 6. - TOOL / 2., front.y + 6. + TOOL / 2.), Default::default());
        cx.simulate_click(at(front.x + front.width - 6. - TOOL - 2. - TOOL / 2., front.y + 6. + TOOL / 2.), Default::default());
        let acts: Vec<DeckEvent> = asked.borrow().iter().filter(|e| !matches!(e, DeckEvent::Interactive(_))).cloned().collect();
        assert_eq!(acts, [DeckEvent::Hide("c".into()), DeckEvent::Dock, DeckEvent::Unpin("a".into()), DeckEvent::Video("a".into())]);
    }

    #[test]
    fn pip_leaving_lets_a_drag_go_takes_nothing_and_says_gone_after_its_exit() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        let mut s = scene(&["a"], AREA, 1.);
        s.reduce = false;
        deck.update(cx, |d, cx| d.set_scene(s.clone(), cx));
        for _ in 0..60 {
            frame(cx, &deck);
        }
        assert!(deck.read_with(cx, |d, _| d.at_rest()), "at rest: no frame asked");
        let front = deck.read_with(cx, |d, _| d.card_rects()[0].1);
        cx.simulate_mouse_move(at(front.x + 50., front.y + 50.), None, Default::default());
        cx.simulate_mouse_down(at(front.x + 50., front.y + 50.), MouseButton::Left, Default::default());
        cx.simulate_mouse_move(at(front.x - 100., front.y + 150.), Some(MouseButton::Left), Default::default());
        // The Panoramica opens (Settings, a layer, the floating card, a switch): the deck leaves.
        deck.update(cx, |d, cx| d.set_scene(Scene { shown: false, ..s.clone() }, cx));
        assert!(deck.read_with(cx, |d, _| d.gesture.is_none() && !d.interactive), "no drag left hanging");
        assert!(!deck.read_with(cx, |d, _| d.hit(((front.x + 50.) as f32, (front.y + 50.) as f32))), "nothing of it takes the pointer");
        // Its cards stay drawn while they leave: no flash of an empty deck.
        assert_eq!(deck.read_with(cx, |d, _| d.drawn()), ["a"]);
        assert!(!asked.borrow().contains(&DeckEvent::Gone));
        for _ in 0..20 {
            frame(cx, &deck);
        }
        assert!(asked.borrow().contains(&DeckEvent::Gone));
        assert!(deck.read_with(cx, |d, _| d.at_rest()));
    }

    /// 200 pictures in a row for five cards, the deck drawing each: the textures alive (the
    /// pictures' and those waiting to be let go) never pass the cards shown and those leaving.
    #[test]
    fn pip_two_hundred_cards_keep_textures_to_the_cards_shown_and_leaving() {
        let mut app = TestAppContext::single();
        let (deck, cx, _) = deck_window(&mut app);
        let mut pictures = Pictures::default();
        let ids = ["a", "b", "c", "d", "e", "f"];
        for n in 0..200u64 {
            let id = ids[n as usize % ids.len()];
            pictures.offer(id, n + 1, Some(&jpeg(8, 8, [(n % 255) as u8; 3])));
            // Five shown at a time; the sixth takes turns, so cards leave the five and come back.
            let shown: Vec<&str> = ids.iter().copied().filter(|i| *i != ids[(n as usize / 7) % ids.len()]).collect();
            let drawn = deck.read_with(cx, |d, _| d.drawn());
            pictures.keep_textures(shown.iter().copied().chain(drawn.iter().map(String::as_str)));
            for job in pictures.jobs(shown.iter().copied()) {
                let image = job.run();
                pictures.decoded(&job.id, job.rev, image);
            }
            let mut s = scene(&shown, AREA, 1.);
            s.reduce = false;
            for c in &mut s.cards {
                c.image = pictures.image(&c.meta.id).cloned();
            }
            let retired = pictures.take_retired();
            deck.update(cx, |d, cx| {
                d.retire(retired);
                d.set_scene(s, cx);
            });
            frame(cx, &deck);
            let (leaving, waiting) = deck.read_with(cx, |d, _| (d.exits.len(), d.retired_len()));
            assert!(pictures.textures() + waiting <= shown.len() + leaving + 1, "{n}: {} + {waiting} > {} + {leaving}", pictures.textures(), shown.len());
        }
        for _ in 0..30 {
            frame(cx, &deck);
        }
        assert_eq!(deck.read_with(cx, |d, _| d.retired_len()), 0, "every texture retired is let go once undrawn");
    }

    /// The pointer turns and stretches round its tip (pip.css `transform-origin: 3.7px 3.7px`), at
    /// every angle, glyph scale and zoom: through GPUI's own matrix for an SVG (vendor/gpui svg.rs
    /// `into_matrix`: translate(centre + t) · rotate · scale · translate(−centre), in device pixels),
    /// the tip stays on its point. Without the move the tip swung round the box's centre.
    #[test]
    fn pip_cursor_turns_and_stretches_round_its_tip() {
        use gpui::{ScaledPixels, TransformationMatrix, point};
        // Device pixels, as GPUI composes them (its `translate` takes them, `apply` reads raw numbers).
        let scaled = |p: (f64, f64), sf: f64| point(ScaledPixels::from((p.0 * sf) as f32), ScaledPixels::from((p.1 * sf) as f32));
        let raw = |p: (f64, f64), sf: f64| point(px((p.0 * sf) as f32), px((p.1 * sf) as f32));
        let back = |p: gpui::Point<gpui::Pixels>| (f32::from(p.x) as f64, f32::from(p.y) as f64);
        for z in [1., 1.1, 1.25] {
            for sf in [1., 2.] {
                let on = (300., 140.);
                // The layer's box in logical pixels, as `render` places it.
                let origin = ((on.0 - CURSOR_TIP - CURSOR_PAD) / z, (on.1 - CURSOR_TIP - CURSOR_PAD) / z);
                let side = (CURSOR_GLYPH + 2. * CURSOR_PAD) / z;
                let centre = (origin.0 + side / 2., origin.1 + side / 2.);
                let tip = (on.0 / z, on.1 / z);
                for angle in [-35., 0., 12., 45., 90., 180., 271.] {
                    for (sx, sy) in [(1., 1.), (0.6, 0.6), (1.2, 0.8), (0.42, 1.05)] {
                        let t = cursor_offset(angle, sx, sy, z);
                        let m = TransformationMatrix::unit()
                            .translate(scaled((centre.0 + t.0, centre.1 + t.1), sf))
                            .rotate(radians(f64::to_radians(angle) as f32))
                            .scale(gpui::size(sx as f32, sy as f32))
                            .translate(scaled((-centre.0, -centre.1), sf));
                        let got = back(m.apply(raw(tip, sf)));
                        let want = (tip.0 * sf, tip.1 * sf);
                        assert!((got.0 - want.0).abs() < 1e-3 && (got.1 - want.1).abs() < 1e-3, "z {z} sf {sf} {angle}° {sx}x{sy}: {got:?} not {want:?}");
                        // The box's far corner did move: the turn and the stretch are real.
                        if angle != 0. || (sx, sy) != (1., 1.) {
                            let far = (origin.0 + side, origin.1 + side);
                            let moved = back(m.apply(raw(far, sf)));
                            assert!((moved.0 - far.0 * sf).abs() > 0.01 || (moved.1 - far.1 * sf).abs() > 0.01, "{angle}° {sx}x{sy}");
                        }
                    }
                }
            }
        }
    }

    /// The pointer's layers as the browser draws it: the glyph black with a white rim inside its
    /// box, the glows reaching well beyond it in blue, each layer's ink from its own file's alpha.
    #[test]
    fn pip_cursor_layers_are_the_agents_pointer_glyph_rim_and_glow() {
        use resvg::{tiny_skia, usvg};
        let alpha = |path: &str, (x, y): (f64, f64)| {
            let file = path.strip_prefix("icons/inline/").expect("an inline glyph");
            let bytes = std::fs::read(format!("{}/assets/inline/{file}", env!("CARGO_MANIFEST_DIR"))).expect("the layer's file");
            let tree = usvg::Tree::from_data(&bytes, &usvg::Options::default()).expect("an SVG");
            let mut pixmap = tiny_skia::Pixmap::new(304, 304).unwrap();
            resvg::render(&tree, tiny_skia::Transform::from_scale(4., 4.), &mut pixmap.as_mut());
            // Glyph coordinates (the 28-point box) to the padded box's pixels.
            let at = |v: f64| ((v + CURSOR_PAD) * 4.) as u32;
            pixmap.pixel(at(x), at(y)).unwrap().alpha()
        };
        let [far, near, shade, fill, stroke] = CURSOR_LAYERS.map(|(path, _)| path);
        // Inside the arrow: filled; at its tip's edge, the rim; out by 9 points, only the glows.
        let inside = (8., 9.);
        assert_eq!(alpha(fill, inside), 255);
        assert_eq!(alpha(stroke, inside), 0, "the rim is a line round the glyph");
        assert!(alpha(stroke, (5.1, 3.3)) > 200, "the white rim on the glyph's edge");
        let out = (-5., 3.7);
        assert_eq!((alpha(fill, out), alpha(stroke, out), alpha(shade, out)), (0, 0, 0));
        assert!(alpha(near, (0., 3.7)) > 0 && alpha(far, out) > 0, "the glows reach past the glyph");
        assert!(alpha(far, (-12., 3.7)) > 0 && alpha(near, (-12., 3.7)) < alpha(far, (-12., 3.7)), "the far glow the widest");
        // The inks: blue glows, a dark shade, a black fill, a white rim.
        assert_eq!(CURSOR_LAYERS.map(|(_, ink)| ink >> 8), [0x459cff, 0x459cff, 0, 0, 0xffffff]);
    }

    /// A card whose picture is still being decoded waits, undrawn, and enters with its picture from
    /// the first frame; one whose picture never comes enters without it after `AWAIT_MS`, and the
    /// deck still rests; a deck that leaves while one waits still says it is gone.
    #[test]
    fn pip_a_card_enters_with_its_picture_never_as_an_empty_card() {
        let mut app = TestAppContext::single();
        let (deck, cx, asked) = deck_window(&mut app);
        let mut pictures = Pictures::default();
        pictures.offer("a", 1, Some(&jpeg(16, 10, [40, 80, 120])));
        let mut s = scene(&["a", "b"], AREA, 1.);
        s.reduce = false;
        for c in &mut s.cards {
            c.meta.rev = 1;
        }
        deck.update(cx, |d, cx| d.set_scene(s.clone(), cx));
        frame(cx, &deck);
        deck.read_with(cx, |d, _| {
            assert!(!d.drawn_now("a") && !d.drawn_now("b"), "nothing drawn before its picture");
            assert!(d.entered.is_empty(), "no entrance started");
        });
        // "a"'s picture decoded: it enters now, with it.
        for job in pictures.jobs(["a"]) {
            let image = job.run();
            pictures.decoded(&job.id, job.rev, image);
        }
        s.cards[0].image = pictures.image("a").cloned();
        deck.update(cx, |d, cx| d.set_scene(s.clone(), cx));
        frame(cx, &deck);
        deck.read_with(cx, |d, _| {
            assert!(d.drawn_now("a") && d.entered.contains_key("a"));
            assert!(!d.drawn_now("b"), "b still waits");
            let (scale, opacity) = d.look("a", None, d.entered["a"]);
            assert!((scale - SMALL).abs() < 1e-9 && opacity == 0., "the spring from its start, with the picture");
        });
        // "b"'s never comes: after `AWAIT_MS` it enters without it, and the deck rests.
        for _ in 0..((AWAIT_MS + ENTER_MS) / 16.) as usize + 10 {
            frame(cx, &deck);
        }
        deck.read_with(cx, |d, _| {
            assert!(d.drawn_now("b") && d.awaiting.is_empty());
            assert!(d.at_rest(), "nothing keeps the deck's frames going");
        });
        // A deck that leaves while a card waits: it says it is gone all the same.
        let mut c = scene(&["c"], AREA, 1.);
        c.reduce = false;
        c.cards[0].meta.rev = 3;
        deck.update(cx, |d, cx| d.set_scene(c.clone(), cx));
        frame(cx, &deck);
        assert!(!deck.read_with(cx, |d, _| d.drawn_now("c")));
        deck.update(cx, |d, cx| d.set_scene(Scene { shown: false, ..c }, cx));
        for _ in 0..20 {
            frame(cx, &deck);
        }
        assert!(asked.borrow().contains(&DeckEvent::Gone));
        assert!(deck.read_with(cx, |d, _| d.at_rest() && d.awaiting.is_empty()));
    }

    /// The front card's corners resize diagonally, as the corner each drags.
    #[test]
    fn pip_corner_handles_have_diagonal_resize_pointers() {
        assert_eq!(resize_cursor(true, true), CursorStyle::ResizeUpLeftDownRight);
        assert_eq!(resize_cursor(false, false), CursorStyle::ResizeUpLeftDownRight);
        assert_eq!(resize_cursor(true, false), CursorStyle::ResizeUpRightDownLeft);
        assert_eq!(resize_cursor(false, true), CursorStyle::ResizeUpRightDownLeft);
    }
}
