//! The Panoramica (docs/moveset.md): the chat and every tab of its panel come apart as
//! windows, as Mission Control lays out an app's windows. Here every window is a surface, so
//! they are scaled, moved and faded by the window server: opening it costs no layout at all.
//! This module keeps its state and the moveset's ⌘ twice; shell.rs draws it.
use crate::layout::Frame;
use crate::motion::{Rect, Spring};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// The band its bar of chats keeps over the windows (Moveset.tsx `BAR`); how chats cross in
/// it (sideways, or rising and fanning out by row); ⌘ twice within 400 ms.
pub const BAR: f32 = 60.;
/// A crossing at 120 Hz, crisp and composed (the owner's recordings, 2026-12-03: at 240 and
/// 112 px a quick run of chips was a blur): the coming chat from 120 px, the last one 60 on,
/// rising 96 and fanning out by row up and down, on a snappy critically damped spring (ω 26).
pub const SIDE_IN: f32 = 120.;
pub const SIDE_OUT: f32 = 60.;
pub const RISE: f32 = 96.;
pub const FAN: f32 = 0.7;
pub const CROSS_W: f32 = 26.;
/// How long the two chats take to cross-fade (`motion::Fade`).
pub const CROSS_FADE: f32 = 0.14;
/// A chat chosen while the one before it is still coming, under this opacity (or still waiting
/// for its picture): the chat it was leaving stays the one going, never one nobody saw.
pub const SEEN: f32 = 0.40;
pub const TWICE: Duration = Duration::from_millis(400);
/// ⌘ held longer than this before it is let go is not a tap.
pub const TAP_HOLD: Duration = Duration::from_millis(300);
/// How fast it opens and closes: critically damped springs, as Mission Control moves in the
/// owner's recording (2026-11-08 15.00.33, frame by frame): opening most of the way in about
/// 300 ms and still by 400 (ω 18: 95 % at 263 ms, 99 % at 369), closing quicker, most of the
/// way in 200 ms and still by 300 (ω 24: 95 % at 198 ms, 99 % at 277).
pub const OPEN_W: f32 = 18.;
pub const CLOSE_W: f32 = 24.;

/// The round ✕ over a tab's window under the pointer (the owner's picture, 2026-11-08): its
/// diameter, centred this far in from the window's top right corner.
pub const X_SIZE: f32 = 22.;
pub const X_IN: f32 = 4.;
/// A tab closed from it: its window shrinks to 90 % and fades where it was, while the others
/// glide to where the room it leaves puts them; its page closes once it has gone.
pub const CLOSE: Duration = Duration::from_millis(200);
pub const GLIDE: Duration = Duration::from_millis(320);
/// A tab opened from its bar: its window grows from 90 % and fades in where the grid puts it,
/// from the frame it first shows in (the core's push brings it), while the others glide.
pub const ARRIVE: Duration = Duration::from_millis(240);
/// How long a tab asked for from the bar is waited for before its window shows (the core's
/// push is a few frames away): one that never comes is let go of.
pub const ARRIVE_WAIT: Duration = Duration::from_secs(1);

/// The tabs not in front come into the Panoramica one after the other: the first from
/// `STAGGER_FROM` of the way, each taking `STAGGER_IN` of it, `STAGGER_APART` after the one
/// before at most.
pub const STAGGER_FROM: f32 = 0.1;
pub const STAGGER_IN: f32 = 0.55;
pub const STAGGER_APART: f32 = 0.12;

/// Match place_home even when the chat is the full view's first tab. Only tool
/// tabs lose the panel edge. A point less can stack the reader under a side card.
pub(crate) fn chat_home(frame: Frame, panel_open: bool) -> Rect {
    let r = Frame { panel_open: panel_open && frame.panel_open, ..frame }.regions();
    r.chat.unwrap_or(r.workspace)
}

#[derive(Clone, Copy, PartialEq)]
struct Geometry {
    area: Rect,
    chat: (f32, f32),
    tab: (f32, f32),
    count: usize,
}

// A fractional row keeps the vertical fan continuous even when switching
// chats in the middle of a sidebar flight.
type Grid = Rc<[(Rect, f32)]>;

/// The optimal number of rows can change along the way. Solve only the
/// endpoints and glide the windows between them. The last eight solutions
/// cover both chats of a crossing, even if both chrome axes move at once.
#[derive(Default)]
pub(crate) struct Grids(Vec<(Geometry, Grid)>);

impl Grids {
    pub fn layout(&mut self, frame: Frame, panel_open: bool, tabs: usize) -> Grid {
        frame.between(|f| {
            let r = f.regions();
            let w = r.workspace;
            let body = r.body.unwrap_or(w);
            let chat = chat_home(f, panel_open);
            let area = Rect { x: w.x + 24., y: BAR, w: w.w - 48., h: w.y + w.h - BAR - 24. };
            let key = Geometry { area, chat: (chat.w, chat.y + chat.h), tab: (body.w, body.h), count: tabs };
            if let Some((_, grid)) = self.0.iter().find(|(k, _)| *k == key) {
                return grid.clone();
            }
            let mut sizes = vec![key.tab; tabs + 1];
            sizes[0] = key.chat;
            let grid: Grid = crate::motion::arrange(&sizes, area).into_iter().map(|(r, row)| (r, row as f32)).collect();
            if self.0.len() == 8 {
                self.0.remove(0);
            }
            self.0.push((key, grid.clone()));
            grid
        }, |mut a, b, t| {
            for ((rect, row), &(to, next)) in Rc::make_mut(&mut a).iter_mut().zip(b.iter()) {
                *rect = rect.lerp(to, t);
                *row += (next - *row) * t;
            }
            a
        })
    }
}

/// How far apart `others` tabs come in, so that the last one is whole at the way's end.
pub fn stagger(others: usize) -> f32 {
    let room = 1. - STAGGER_FROM - STAGGER_IN;
    STAGGER_APART.min(room / (others.saturating_sub(1)).max(1) as f32)
}

/// How far a window arriving since `at` has grown (0.9 to 1) and faded in (0 to 1).
pub fn arrival(at: Instant, now: Instant) -> (f32, f32) {
    let q = ease_out(part(at, ARRIVE, now));
    (0.9 + 0.1 * q, q)
}

fn ease_out(t: f32) -> f32 {
    1. - (1. - t.clamp(0., 1.)).powi(3)
}
fn part(at: Instant, of: Duration, now: Instant) -> f32 {
    (now.duration_since(at).as_secs_f32() / of.as_secs_f32()).min(1.)
}

/// A tab of the chat in front on its way out.
pub struct Closing {
    pub tab: String,
    pub owner: String,
    pub rect: Rect,
    pub at: Instant,
}

impl Closing {
    /// Its window this frame (shrunk round its centre), its opacity, and whether it has gone.
    pub fn step(&self, now: Instant) -> (Rect, f32, bool) {
        let t = part(self.at, CLOSE, now);
        let q = ease_out(t);
        let (r, k) = (self.rect, 1. - 0.1 * q);
        let (w, h) = (r.w * k, r.h * k);
        (Rect { x: r.x + (r.w - w) / 2., y: r.y + (r.h - h) / 2., w, h }, 1. - q, t >= 1.)
    }
}

/// The windows of the chat in front gliding from where they were when a tab closed.
pub struct Glide {
    pub from: HashMap<String, Rect>,
    pub at: Instant,
}

impl Glide {
    pub fn rect(&self, id: &str, to: Rect, now: Instant) -> Rect {
        match self.from.get(id) {
            Some(from) if !self.done(now) => from.lerp(to, ease_out(part(self.at, GLIDE, now))),
            _ => to,
        }
    }
    pub fn done(&self, now: Instant) -> bool {
        part(self.at, GLIDE, now) >= 1.
    }
}

/// A window laid out in the Panoramica: where it is, its corners and opacity, what a click
/// on it brings home, the scale it is drawn at, and for the chat's, its conversation (its header).
pub struct Laid {
    pub rect: Rect,
    pub id: String,
    pub radius: f32,
    pub opacity: f32,
    pub scale: f32,
    pub header: Option<crate::front::Front>,
    /// A browser tab's window: its row, drawn as a picture over its page (the tab, and whether
    /// its chat's panel is in the full view, which lays the row out its own way).
    pub row: Option<(String, bool)>,
    /// On its way out: drawn, never chosen.
    pub closing: bool,
    /// Its ✕ is shown (the pointer is over it), and may be pressed.
    pub closable: bool,
    /// Where it rests at home and where the grid puts it, and whether it is drawn on its way
    /// between the two (the chat's and the tab in front's): what the chrome's morph glues a label
    /// to (pano_morph.rs).
    pub home: Rect,
    pub grid: Rect,
    pub travels: bool,
    /// Its row in the grid (`motion::arrange`): a tab's label rides only with the first's.
    pub grid_row: usize,
}

pub(crate) const POINTER_OPACITY: f32 = 0.60;

impl Laid {
    /// The last drawn window is the pointer target. During a crossing the incoming
    /// window must account for at least 60% of the image before a press can enter it.
    pub(crate) fn pointer_visible(&self, crossing: bool) -> bool {
        !crossing || self.opacity >= POINTER_OPACITY
    }
}


/// How open it is (0 to 1, a spring towards where it is going), and a chat crossing into
/// another inside it.
pub struct Pano {
    pub target: f32,
    pub spring: Spring,
    pub last: Instant,
    pub cross: Option<Cross>,
    /// Set only by a real browse or chip activation.
    pub chosen_space: Option<crate::front::Front>,
    /// The actual chip order published by the last bar frame. A broker batch may have
    /// updated the source before GPUI paints its new chips.
    pub drawn_spaces: Option<Vec<crate::front::Front>>,
    /// Held where it is until then (or until let go): the chat's native timeline is being
    /// pictured, so that it is never empty on its way (shell/timeline.rs).
    pub hold: Option<Instant>,
    /// The tab window under the pointer, and the one whose ✕ is (it may stand past the window).
    pub hover: Option<String>,
    pub over_x: Option<String>,
    /// Where the chat in front's windows were drawn last, by what choosing each brings home.
    pub rects: HashMap<String, Rect>,
    pub(crate) grids: Grids,
    pub closing: Option<Closing>,
    pub glide: Option<Glide>,
    /// A tab opened from the bar: when it was asked for, and when its window first showed.
    pub arriving: Option<(String, Instant, Option<Instant>)>,
    /// How far open the last frame drew it (`step`): what the chrome's morph and the Riepilogo
    /// held out of sight read before this frame steps it (pano_morph.rs).
    pub drawn: f32,
}

/// A repaint may change the set of spaces, never the relative order of surviving chips.
/// Use full front identities (including the Computer). New arrivals follow the existing
/// chips in catalogue order. A fresh opening starts from Activity again.
pub(crate) fn keep_order(drawn: &[crate::front::Front], spaces: &mut [crate::front::Front]) {
    if drawn == spaces { return }
    let positions: HashMap<_, _> = drawn.iter().enumerate().map(|(i, f)| (f, i)).collect();
    spaces.sort_by_key(|front| positions.get(front).copied().unwrap_or(usize::MAX));
}

/// Step in the frame's chip order, skipping destinations that have since become unavailable.
pub(crate) fn space_beside<'a, T: PartialEq>(drawn: &'a [T], current: &T, dir: f32, ready: impl Fn(&T) -> bool) -> Option<&'a T> {
    let at = drawn.iter().position(|item| item == current);
    if dir < 0. {
        drawn[..at.unwrap_or(drawn.len())].iter().rev().find(|item| ready(item))
    } else {
        drawn[at.map_or(0, |i| i + 1)..].iter().find(|item| ready(item))
    }
}

/// Displacement in units of horizontal travel and vertical row travel, respectively.
type Offset = (f32, f32);

/// Whether two fronts draw the same picture: two new chats' pages of one Computer ("new", and
/// the "new:<n>" the Panoramica's "+" makes), each that Computer's composer in an empty window.
/// Cross-faded `SIDE_IN` apart they are one composer drawn twice, the going one a ghost beside
/// the coming one (the owner's recording, 2026-12-07 20.40.51, at 41.7 s, 47.1 s and 48.8 s:
/// "+" on the new chat, and the last new chat closed back to it).
pub(crate) fn twins(a: &crate::front::Front, b: &crate::front::Front) -> bool {
    use crate::front::Front::Draft;
    matches!((a, b), (Draft(here, _), Draft(there, _)) if here == there)
}

/// The fade of a crossing between `twins`: the coming chat whole from its first frame and the
/// going one out of sight, so the picture is drawn once, coming in from its side.
const ALONE: crate::motion::Fade = crate::motion::Fade { from: 1., leave: 0. };

pub struct Cross {
    pub from: crate::front::Front,
    depart: Offset,
    /// The coming chat's way still to go, 1 to 0.
    pub c: Spring,
    pub at: Instant,
    pub last: Instant,
    /// The coming chat waits, out of sight, until then (or until let go): its timeline is
    /// being pictured. Meanwhile the chat going stays whole.
    pub hold: Option<Instant>,
    /// Where the chat going was when the crossing began, in the crossing's unit along its axis
    /// (`CrossStep::gone`): a chat caught half way in goes on from there, never from home.
    gone_from: Offset,
    coming_from: Offset,
    /// The opacities each began at.
    pub fade: crate::motion::Fade,
}

impl Cross {
    fn fresh(from: crate::front::Front, dir: f32, vertical: bool, now: Instant) -> Self {
        let (coming_from, depart) = if vertical {
            ((0., dir), (0., -dir * 0.5))
        } else {
            ((dir, 0.), (-dir * SIDE_OUT / SIDE_IN, 0.))
        };
        Self { from, depart, c: Spring::new(1., 0., CROSS_W, 1.), at: now, last: now, hold: None, gone_from: (0., 0.), coming_from, fade: crate::motion::Fade::FRESH }
    }

    /// The crossing it is, towards `to`: between two new chats' pages of one Computer the chat
    /// going gives way at once (`twins`), whatever it was taken from.
    fn towards(mut self, to: &crate::front::Front) -> Self {
        if twins(&self.from, to) {
            self.fade = ALONE;
        }
        self
    }

    pub fn hold_until(&mut self, deadline: Instant) {
        // After reversing, a visible destination already has a picture.
        if self.fade.from == 0. {
            self.fade = crate::motion::Fade::FRESH;
            self.hold = Some(deadline);
        }
    }

    /// How far its fade has gone at `now` (0 while the coming chat waits).
    fn t(&self, now: Instant) -> f32 {
        if self.hold.is_some_and(|h| now < h) {
            return 0.;
        }
        (now.saturating_duration_since(self.at).as_secs_f32() / CROSS_FADE).min(1.)
    }

    /// The coming chat's opacity and the going one's at `now`.
    pub fn opacities(&self, now: Instant) -> (f32, f32) {
        self.fade.at(self.t(now))
    }

    /// Where the chat going is, in units of the crossing's travel (`SIDE_IN` sideways, `RISE`
    /// times its row's fan up and down): from where it began, `SIDE_OUT` (half the rise) on.
    pub fn gone(&self) -> Offset {
        let k = self.c.x;
        (self.gone_from.0 * k + self.depart.0 * (1. - k), self.gone_from.1 * k + self.depart.1 * (1. - k))
    }

    /// Where the coming chat is, in the same units.
    pub fn coming(&self) -> Offset {
        (self.coming_from.0 * self.c.x, self.coming_from.1 * self.c.x)
    }
}

/// This frame of the Panoramica: how far open, and the crossing if one is under way.
pub struct Step {
    pub p: f32,
    pub target: f32,
    pub rest: bool,
    pub cross: Option<CrossStep>,
}

pub struct CrossStep {
    pub from: crate::front::Front,
    pub c: f32,
    /// The coming chat's opacity and the going one's over 140 ms (`motion::Fade`: together they
    /// never let the ground through); 0 and 1 while the coming chat waits.
    pub coming: f32,
    pub leaving: f32,
    /// Where each is, in units of the travel along its axis (`Cross::gone`, `Cross::coming`).
    pub gone: Offset,
    pub offset: Offset,
}

impl CrossStep {
    /// Two grids have different gutters and row heights. A translucent grid makes
    /// whole lines of the previous chat readable through the next. Keep the same
    /// spring and fade clock but show only the dominant grid, with a small dip in
    /// contrast at the handoff. A reversal preserves the two visible contributions.
    pub(crate) fn grid_opacities(&self) -> (f32, f32) {
        let underneath = self.leaving * (1. - self.coming);
        if self.coming >= underneath { (self.coming.sqrt(), 0.) } else { (0., underneath.sqrt()) }
    }
}

impl Pano {
    /// Whether its windows' scale is changing at `now`: it opens, closes or crosses (its
    /// springs), a tab arrives (from the frame its window first shows in, for `ARRIVE`), the
    /// windows glide to new places, a tab shrinks away. By the clock, not by what is left set:
    /// false at rest whatever ended the motion, a window hidden through its end included. The
    /// one predicate the text drawn in it reads (shell.rs `pano_moving`, `moving_text`).
    pub fn scaling(&self, now: Instant) -> bool {
        !self.spring.resting(0.001)
            || self.cross.is_some()
            || self.arriving.as_ref().is_some_and(|(_, _, at)| at.is_some_and(|at| now.saturating_duration_since(at) < ARRIVE))
            || self.glide.as_ref().is_some_and(|g| !g.done(now))
            || self.closing.as_ref().is_some_and(|c| !c.step(now).2)
    }

    pub fn opening(now: Instant) -> Self {
        Self { target: 1., spring: Spring::new(-1., 0., OPEN_W, 1.), last: now, cross: None, chosen_space: None, drawn_spaces: None, hold: None, hover: None, over_x: None, rects: HashMap::new(), grids: Grids::default(), closing: None, glide: None, arriving: None, drawn: 0. }
    }

    pub fn progress(&self) -> f32 {
        self.target + self.spring.x
    }

    pub fn retarget(&mut self, target: f32, now: Instant) {
        let p = self.progress();
        self.target = target;
        self.spring.x = p - target;
        self.spring.w = if target > 0. { OPEN_W } else { CLOSE_W };
        self.last = now;
    }

    pub fn is_open(&self) -> bool {
        self.target > 0.
    }

    /// The chat in front changed from `from` to `to` inside it. A crossing already under way is
    /// taken from where it is, so that a quick run of chips (A → B → C within 100 ms) never has a
    /// frame with both chats faded: `to` the chat that was going turns the crossing back, each
    /// from its opacity and place; with the chat that was coming not yet seen (under `SEEN`, or
    /// still waiting), the chat that was going stays the one going. Between two new chats' pages
    /// nothing fades (`twins`): the same picture is never drawn twice.
    pub fn cross_to(&mut self, from: crate::front::Front, to: &crate::front::Front, dir: f32, vertical: bool, now: Instant) {
        self.last = now;
        let Some(prev) = self.cross.take() else {
            self.cross = Some(Cross::fresh(from, dir, vertical, now).towards(to));
            return;
        };
        let (coming, leaving) = prev.opacities(prev.last);
        let waiting = prev.hold.is_some_and(|h| now < h);
        let cross = if &prev.from == to {
            // Back: the chat that was going comes from where it is, the one coming goes from there.
            let mut c = Cross::fresh(from, dir, vertical, now);
            c.coming_from = prev.gone();
            c.gone_from = prev.coming();
            c.fade = crate::motion::Fade::reversed(coming, leaving);
            c
        } else if waiting || coming < SEEN {
            // The chat coming was never seen: the one going goes on going, from where it is.
            let mut c = Cross::fresh(prev.from.clone(), dir, vertical, now);
            c.gone_from = prev.gone();
            // Only this layer survives. Keep it opaque even across repeated retargets.
            c
        } else {
            let mut c = Cross::fresh(from, dir, vertical, now);
            c.gone_from = prev.coming();
            c
        };
        self.cross = Some(cross.towards(to));
    }

    /// Whether it, or a chat crossing in it, waits.
    pub fn holding(&self, now: Instant) -> bool {
        self.hold.is_some_and(|h| now < h) || self.cross.as_ref().is_some_and(|c| c.hold.is_some_and(|h| now < h))
    }

    /// What waited goes on, from where it is.
    pub fn release(&mut self, now: Instant) {
        self.release_held(true, true, now);
    }

    /// What waited goes on, from where it is: its opening (`opening`), a chat crossing in it
    /// (`crossing`), each for its own reason (the opening waits for what shows at home, a
    /// crossing only for a first picture).
    pub fn release_held(&mut self, opening: bool, crossing: bool, now: Instant) {
        if opening && self.hold.take().is_some() {
            self.last = now;
        }
        if crossing
            && let Some(c) = self.cross.as_mut()
            && c.hold.take().is_some()
        {
            c.last = now;
            c.at = now;
        }
    }

    pub fn step(&mut self, now: Instant) -> Step {
        let held = self.hold.is_some_and(|h| now < h);
        if !held {
            self.hold = None;
        }
        let dt = now.duration_since(self.last).as_secs_f32().min(0.05);
        self.last = now;
        if !held {
            self.spring.step(dt);
            // Reduce Motion: where it is going at once, no frame on the way (pano_morph.rs).
            if crate::motion::reduced_cached() {
                self.spring.x = 0.;
                self.spring.v = 0.;
            }
        }
        let mut done = false;
        let cross = self.cross.as_mut().map(|c| {
            if !c.hold.is_some_and(|h| now < h) {
                if let Some(deadline) = c.hold.take() {
                    c.at = deadline;
                    c.last = deadline;
                }
                let dt = now.duration_since(c.last).as_secs_f32().min(0.05);
                c.c.step(dt);
            }
            c.last = now;
            let t = c.t(now);
            let (coming, leaving) = c.fade.at(t);
            done = t >= 1. && c.c.resting(0.002);
            CrossStep { from: c.from.clone(), c: c.c.x, coming, leaving, gone: c.gone(), offset: c.coming() }
        });
        if done {
            self.cross = None;
        }
        let rest = self.spring.resting(0.001) && !held;
        let mut step = Step { p: if rest { self.target } else { self.progress() }, target: self.target, rest, cross };
        // CADREGA_PANO_AT=<p>[:<c>] (the checks' pictures): the way no further than p, opening
        // or closing, and a crossing no further than c (1 to 0), however long it has been.
        if let Some((p, c)) = pinned() {
            step.p = if self.target > 0. { step.p.min(p) } else { step.p.max(p) };
            step.rest = false;
            if let Some(cross) = self.cross.as_mut() {
                cross.c.x = cross.c.x.max(c.unwrap_or(0.));
            }
            if let (Some(drawn), Some(cross), Some(_)) = (step.cross.as_mut(), self.cross.as_ref(), c) {
                (drawn.c, drawn.gone, drawn.offset) = (cross.c.x, cross.gone(), cross.coming());
            }
        }
        self.drawn = step.p;
        step
    }
}

fn pinned() -> Option<(f32, Option<f32>)> {
    static PIN: std::sync::OnceLock<Option<(f32, Option<f32>)>> = std::sync::OnceLock::new();
    *PIN.get_or_init(|| {
        let v = std::env::var("CADREGA_PANO_AT").ok()?;
        let mut parts = v.split(':');
        let p = parts.next()?.parse().ok()?;
        Some((p, parts.next().and_then(|c| c.parse().ok())))
    })
}

/// ⌘ pressed and let go alone, twice within 400 ms; a key, a click or a scroll while it is
/// held cancels it. With the Panoramica open, once is enough.
#[derive(Default)]
pub struct Command {
    down: bool,
    clean: bool,
    pressed: Option<Instant>,
    tapped: Option<Instant>,
}

pub enum Tap {
    None,
    /// Once, alone: closes an open Panoramica.
    Once,
    /// Twice within 400 ms: opens it.
    Twice,
}

impl Command {
    pub fn modifiers(&mut self, m: &gpui::Modifiers, now: Instant) -> Tap {
        let alone = m.platform && !m.shift && !m.alt && !m.control && !m.function;
        if m.platform && !self.down {
            self.down = true;
            self.clean = alone;
            self.pressed = Some(now);
        } else if m.platform && !alone {
            self.clean = false;
        } else if !m.platform && self.down {
            self.down = false;
            let held = self.pressed.take().is_some_and(|p| now.duration_since(p) > TAP_HOLD);
            if !self.clean || held {
                self.tapped = None;
                return Tap::None;
            }
            if self.tapped.is_some_and(|t| now.duration_since(t) < TWICE) {
                self.tapped = None;
                return Tap::Twice;
            }
            self.tapped = Some(now);
            return Tap::Once;
        }
        Tap::None
    }

    /// Something else happened while ⌘ was held.
    pub fn spoil(&mut self) {
        self.clean = false;
    }

    /// A `Tap::Once` was spent (it closed the Panoramica): a second ⌘ soon after is a first
    /// tap again, not the second of a pair that would open it straight back.
    pub fn spend(&mut self) {
        self.tapped = None;
    }

    /// The window lost the focus (⌘-Tab): the release of ⌘ will never reach it, so nothing
    /// is held and nothing was tapped.
    pub fn reset(&mut self) {
        *self = Command::default();
    }
}

/// Two fingers in the Panoramica, or with ⌘ (shell.rs `pano_wheel`): their travel, the axis once
/// decided, whether this gesture has done its move, when it last moved, and whether fingers are
/// down on a trackpad (from `TouchPhase::Started` to `Ended`). A gesture is one move: a trackpad
/// says where each begins (`Started`), and its inertia comes on as moves until a new touch stops
/// it; a device that says no phases (a precise mouse wheel) begins a new gesture after
/// `WHEEL_GAP` without a delta, where its first move held for the whole Panoramica. Fingers held
/// still on the trackpad say nothing: a pause then is the same gesture, never a new one.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Wheel {
    pub sum: (f32, f32),
    pub axis: Option<bool>,
    pub done: bool,
    pub last: Option<Instant>,
    pub touching: bool,
}

/// Inertia comes every 8 to 16 ms: this long without a delta, the next one is a new gesture.
pub const WHEEL_GAP: Duration = Duration::from_millis(150);

impl Wheel {
    /// A delta comes at `now` in `phase`: a touch begun starts a new gesture from nothing, and
    /// so does a delta after `WHEEL_GAP` of silence, unless fingers are down (a trackpad's pause).
    pub fn begin(&mut self, phase: gpui::TouchPhase, now: Instant) {
        let started = matches!(phase, gpui::TouchPhase::Started);
        let gap = self.last.is_none_or(|t| now.saturating_duration_since(t) > WHEEL_GAP);
        if started || (gap && !self.touching) {
            *self = Wheel { touching: started, ..Wheel::default() };
        }
        if matches!(phase, gpui::TouchPhase::Ended) {
            self.touching = false;
        }
        self.last = Some(now);
    }

    /// A delta (`dx`, `dy`) at `now` in `phase`, as `pano_wheel` takes it: the gesture begun or
    /// gone on, its travel summed, its axis decided once it has gone 10 (sideways: twice as far
    /// across as up and down).
    pub fn delta(&mut self, phase: gpui::TouchPhase, dx: f32, dy: f32, now: Instant) {
        self.begin(phase, now);
        self.sum.0 -= dx;
        self.sum.1 -= dy;
        if self.axis.is_none() && self.sum.0.abs() + self.sum.1.abs() >= 10. {
            self.axis = Some(self.sum.0.abs() > self.sum.1.abs() * 2.);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::text::moving_text;
    use std::collections::BTreeSet;

    /// Opened and at rest.
    fn settled(at: Instant) -> Pano {
        let mut p = Pano::opening(at);
        for n in 1..=120 {
            p.step(at + Duration::from_millis(n * 16));
        }
        assert!(!p.scaling(at + Duration::from_secs(2)));
        p
    }

    #[test]
    fn painted_chat_accepts_the_pointer_after_sixty_percent_at_both_refresh_rates() {
        let start = Instant::now();
        for hz in [60, 120] {
            for wait in [Duration::ZERO, Duration::from_millis(300)] {
                let mut pano = Pano::opening(start);
                let from = crate::front::Front::here("a").unwrap();
                pano.cross_to(from, &crate::front::Front::here("b").unwrap(), 1., true, start);
                pano.cross.as_mut().unwrap().hold = (!wait.is_zero()).then_some(start + wait);
                let mut first = None;
                for i in 0..=hz {
                    let elapsed = Duration::from_secs_f64(i as f64 / hz as f64);
                    let Some(cross) = pano.step(start + elapsed).cross else { break };
                    let laid = Laid {id: "chat".into(), rect: Rect::default(), radius: 0., scale: 1.,
                        opacity: cross.coming, header: None, row: None, closing: false, closable: false,
                        home: Rect::default(), grid: Rect::default(), travels: false, grid_row: 0};
                    assert!(laid.pointer_visible(false));
                    if laid.pointer_visible(true) { first.get_or_insert(elapsed); }
                    else { assert!(first.is_none()); }
                }
                let first = first.unwrap();
                assert!(first >= wait + Duration::from_millis(60) && first <= wait + Duration::from_millis(101), "{hz} Hz after {wait:?}: {first:?}");
                if wait.is_zero() {
                    // `smooth` reaches 0.6 at 57 % of the 140 ms fade: 79 ms, the next frame at either rate.
                    assert_eq!(first.as_millis(), 83);
                }
            }
        }
    }

    // The second review of d33fdf22 (Astra, review-tests/run-edges-v2.py): a tab arriving and
    // the windows gliding change the windows' scale, so the text drawn at it is quantized while
    // they do (a handful of sizes in the glyph atlas, not one a frame). Adapted: the frames'
    // moments are given to `Pano::scaling` as `now`, where the harness asked `pano_moving` at
    // the clock's own now.
    #[test]
    fn arriving_tab_text_is_quantized_while_its_scale_changes() {
        let at = Instant::now();
        let mut p = settled(at);
        let at = at + Duration::from_secs(2);
        p.arriving = Some(("browser".into(), at, Some(at)));
        let mut sizes = BTreeSet::new();
        for n in 0..240 {
            let now = at + Duration::from_micros(n * 1000 + 137);
            let (grow, _) = arrival(at, now);
            sizes.insert(moving_text(14. * 0.4213 * grow, p.scaling(now)).to_bits());
        }
        assert!(sizes.len() <= 5, "{} distinct font sizes during a 10% arrival; every one remains in the atlas", sizes.len());
    }

    #[test]
    fn moving_text_remains_quantized_during_grid_glide() {
        let at = Instant::now();
        let mut p = settled(at);
        let at = at + Duration::from_secs(2);
        let from = Rect { x: 0., y: 0., w: 400., h: 300. };
        let to = Rect { w: 500., ..from };
        p.glide = Some(Glide { from: HashMap::from([("tab".into(), from)]), at });
        let mut sizes = BTreeSet::new();
        for n in 0..320 {
            let now = at + Duration::from_micros(n * 1000 + 137);
            let rect = p.glide.as_ref().unwrap().rect("tab", to, now);
            sizes.insert(moving_text(14. * rect.w / 1000., p.scaling(now)).to_bits());
        }
        assert!(sizes.len() <= 8, "{} distinct font sizes during grid glide", sizes.len());
    }

    #[test]
    fn the_scale_rests_once_each_motion_has_ended_whatever_is_left_set() {
        let at = Instant::now();
        let mut p = settled(at);
        let ms = |n: u64| at + Duration::from_millis(n);
        // A tab asked for whose window has not come: nothing moves yet.
        p.arriving = Some(("t".into(), at, None));
        assert!(!p.scaling(ms(100)));
        // Arriving, then past its end with nothing to clear it (the window hidden meanwhile).
        p.arriving = Some(("t".into(), at, Some(at)));
        assert!(p.scaling(ms(100)) && !p.scaling(at + ARRIVE));
        p.arriving = None;
        p.glide = Some(Glide { from: HashMap::new(), at });
        assert!(p.scaling(ms(100)) && !p.scaling(at + GLIDE));
        p.glide = None;
        // A tab closed: scaling while it shrinks, at rest once it has gone.
        p.closing = Some(Closing { tab: "t".into(), owner: "c".into(), rect: Rect { x: 0., y: 0., w: 10., h: 10. }, at });
        assert!(p.scaling(ms(100)) && !p.scaling(at + CLOSE));
        // At rest the text is exact.
        assert_eq!(moving_text(14. * 0.4213, p.scaling(at + CLOSE)).to_bits(), (14f32 * 0.4213).to_bits());
    }
    #[test]
    fn a_closed_window_shrinks_and_fades_where_it_was_while_the_others_glide() {
        let at = Instant::now();
        let rect = Rect { x: 100., y: 100., w: 200., h: 100. };
        let closing = Closing { tab: "t".into(), owner: "c".into(), rect, at };
        let (r, opacity, done) = closing.step(at);
        assert_eq!((r, opacity, done), (rect, 1., false));
        let (r, opacity, done) = closing.step(at + CLOSE);
        assert!(done && opacity == 0.);
        assert!((r.w - 180.).abs() < 0.01 && (r.x - 110.).abs() < 0.01, "90 % round its centre: {r:?}");
        let to = Rect { x: 0., y: 0., w: 100., h: 50. };
        let glide = Glide { from: HashMap::from([("a".to_string(), rect)]), at };
        assert_eq!(glide.rect("a", to, at), rect);
        assert_eq!(glide.rect("b", to, at), to, "a window it did not know is where it goes");
        assert_eq!(glide.rect("a", to, at + GLIDE), to);
        assert!(glide.done(at + GLIDE));
        // A window opened from the bar grows from 90 % and fades in.
        assert_eq!(arrival(at, at), (0.9, 0.));
        assert_eq!(arrival(at, at + ARRIVE), (1., 1.));
    }

    fn cmd(down: bool) -> gpui::Modifiers {
        gpui::Modifiers { platform: down, ..Default::default() }
    }
    #[test]
    fn twice_alone_within_400_ms() {
        let mut c = Command::default();
        let t = Instant::now();
        c.modifiers(&cmd(true), t);
        assert!(matches!(c.modifiers(&cmd(false), t), Tap::Once));
        c.modifiers(&cmd(true), t + Duration::from_millis(100));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(150)), Tap::Twice));
        // Spoilt by a key while held.
        c.modifiers(&cmd(true), t + Duration::from_millis(1000));
        c.spoil();
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(1050)), Tap::None));
    }
    #[test]
    fn a_tap_spent_closing_does_not_pair_with_the_next() {
        let mut c = Command::default();
        let t = Instant::now();
        c.modifiers(&cmd(true), t);
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(50)), Tap::Once));
        c.spend();
        c.modifiers(&cmd(true), t + Duration::from_millis(150));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(200)), Tap::Once));
        // Not spent, the same rhythm pairs.
        c.modifiers(&cmd(true), t + Duration::from_millis(300));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(350)), Tap::Twice));
    }
    #[test]
    fn a_long_hold_is_not_a_tap() {
        let mut c = Command::default();
        let t = Instant::now();
        c.modifiers(&cmd(true), t);
        assert!(matches!(c.modifiers(&cmd(false), t + TAP_HOLD + Duration::from_millis(1)), Tap::None));
        // Nor does it leave a tap behind to pair with.
        c.modifiers(&cmd(true), t + Duration::from_millis(350));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(400)), Tap::Once));
        // A tap after a tap, then held: neither opens.
        c.modifiers(&cmd(true), t + Duration::from_millis(450));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(800)), Tap::None));
        // Exactly at the limit it is still a tap.
        c.modifiers(&cmd(true), t + Duration::from_millis(2000));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(2000) + TAP_HOLD), Tap::Once));
    }
    #[test]
    fn losing_the_window_forgets_a_held_command() {
        let mut c = Command::default();
        let t = Instant::now();
        // ⌘ down, then ⌘-Tab takes the window away before the release arrives.
        c.modifiers(&cmd(true), t);
        c.reset();
        // Back: a fresh ⌘⌘ opens, the first press counted as a press.
        c.modifiers(&cmd(true), t + Duration::from_millis(500));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(550)), Tap::Once));
        c.modifiers(&cmd(true), t + Duration::from_millis(600));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(650)), Tap::Twice));
        // A tap before leaving does not pair with one after.
        c.modifiers(&cmd(true), t + Duration::from_millis(1000));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(1050)), Tap::Once));
        c.reset();
        c.modifiers(&cmd(true), t + Duration::from_millis(1100));
        assert!(matches!(c.modifiers(&cmd(false), t + Duration::from_millis(1150)), Tap::Once));
    }
    #[test]
    fn held_it_waits_where_it_is_then_goes_on() {
        let start = Instant::now();
        let mut p = Pano::opening(start);
        p.hold = Some(start + Duration::from_millis(300));
        let mut t = start;
        for _ in 0..10 {
            t += Duration::from_millis(16);
            let s = p.step(t);
            assert!(s.p == 0. && !s.rest && p.holding(t));
        }
        p.release(t);
        t += Duration::from_millis(16);
        assert!(!p.holding(t) && p.step(t).p > 0.);
        // A chat crossing in waits out of sight, its fade not begun, the chat going whole.
        p.cross_to(crate::front::Front::here("a").unwrap(), &crate::front::Front::here("b").unwrap(), 1., false, t);
        p.cross.as_mut().unwrap().hold = Some(t + Duration::from_millis(300));
        t += Duration::from_millis(100);
        let c = p.step(t).cross.unwrap();
        assert!(c.c == 1. && c.coming == 0. && c.leaving == 1.);
        // Past its wait it goes on by itself.
        t += Duration::from_millis(250);
        p.step(t);
        t += Duration::from_millis(70);
        let c = p.step(t).cross.unwrap();
        assert!(c.c < 1. && c.coming > 0.);
    }

    fn front(id: &str) -> crate::front::Front {
        crate::front::Front::here(id).unwrap()
    }

    /// A crossing stepped at `hz` until it ends, each frame's opacities and places.
    fn run(p: &mut Pano, from: Instant, hz: u32, frames: usize) -> Vec<CrossStep> {
        (1..=frames).filter_map(|i| p.step(from + Duration::from_secs_f64(i as f64 / hz as f64)).cross).collect()
    }

    #[test]
    fn a_grid_handoff_never_superimposes_two_transcripts_even_on_reversal() {
        let start = Instant::now();
        let at = start + Duration::from_secs(2);
        for hz in [60, 120] {
            for vertical in [true, false] {
                for ms in [20, 60, 80, 120] {
                    let mut p = settled(start);
                    p.cross_to(front("a"), &front("b"), 1., vertical, at);
                    let turn = at + Duration::from_millis(ms);
                    let before = p.step(turn).cross.unwrap().grid_opacities();
                    p.cross_to(front("b"), &front("a"), -1., vertical, turn);
                    let after = p.step(turn).cross.unwrap().grid_opacities();
                    assert!((before.0 - after.1).abs() < 0.001 && (before.1 - after.0).abs() < 0.001);
                    for frame in run(&mut p, turn, hz, hz as usize) {
                        let (coming, leaving) = frame.grid_opacities();
                        assert_eq!(coming * leaving, 0.);
                        assert!(coming + leaving > 0.6);
                    }
                }
            }
        }
    }

    #[test]
    fn a_crossing_never_lets_the_ground_through() {
        let start = Instant::now();
        for hz in [60, 120] {
            let mut p = settled(start);
            let at = start + Duration::from_secs(2);
            p.cross_to(front("a"), &front("b"), 1., false, at);
            let steps = run(&mut p, at, hz, 2 * hz as usize);
            assert!(steps.len() >= 8, "{hz} Hz: {} frames", steps.len());
            for c in &steps {
                let covered = crate::motion::coverage(c.coming, c.leaving);
                assert!(covered >= 0.90, "{hz} Hz: {covered:.3} at coming {:.3} leaving {:.3}", c.coming, c.leaving);
            }
            assert!(p.cross.is_none(), "it ends");
        }
        // Over every moment of the fade, not only those frames.
        for i in 0..=1000 {
            let (coming, leaving) = crate::motion::Fade::FRESH.at(i as f32 / 1000.);
            assert!(crate::motion::coverage(coming, leaving) >= 0.92);
        }
    }

    #[test]
    fn while_the_coming_chat_waits_the_going_one_stays_whole() {
        let start = Instant::now();
        let mut p = settled(start);
        let at = start + Duration::from_secs(2);
        p.cross_to(front("a"), &front("b"), 1., false, at);
        p.cross.as_mut().unwrap().hold = Some(at + Duration::from_millis(200));
        for c in run(&mut p, at, 120, 23) {
            assert_eq!((c.coming, c.leaving, c.gone), (0., 1., (0., 0.)), "nothing moves or fades while it waits");
        }
        p.release(at + Duration::from_millis(200));
        let c = p.step(at + Duration::from_millis(230)).cross.unwrap();
        assert!(c.coming > 0. && c.leaving < 1. && c.leaving > 0.9);
    }

    #[test]
    fn repeated_retargets_can_wait_without_dimming_the_retained_picture() {
        let start = Instant::now();
        let mut p = settled(start);
        let mut at = start + Duration::from_secs(2);
        let mut previous = front("a");
        for i in 0..100 {
            let next = front(if i % 2 == 0 { "b" } else { "c" });
            p.cross_to(previous, &next, 1., false, at);
            let deadline = at + Duration::from_millis(200);
            p.cross.as_mut().unwrap().hold_until(deadline);
            for t in [at, deadline - Duration::from_millis(1), deadline] {
                let frame = p.step(t).cross.unwrap();
                assert_eq!((frame.coming, frame.leaving), (0., 1.));
                assert_eq!(frame.from, front("a"));
            }
            at = deadline + Duration::from_millis(57);
            assert!(p.step(at).cross.unwrap().coming < SEEN);
            previous = next;
        }
    }

    #[test]
    fn a_quick_run_of_chips_never_crosses_from_a_chat_nobody_saw() {
        let start = Instant::now();
        let ms = |n: u64| start + Duration::from_secs(2) + Duration::from_millis(n);
        // A → B, then C 40 ms later: B was barely in. A stays the chat going, from where it is.
        let mut p = settled(start);
        p.cross_to(front("a"), &front("b"), 1., false, ms(0));
        let before = run(&mut p, ms(0), 1000, 40).pop().unwrap();
        assert!(before.coming < SEEN);
        p.cross_to(front("b"), &front("c"), 1., false, ms(40));
        let c = p.step(ms(41)).cross.unwrap();
        assert_eq!(c.from, front("a"), "the chat going is the one that was seen");
        assert!(c.leaving >= before.leaving - 0.02, "it goes on from its opacity: {} after {}", c.leaving, before.leaving);
        assert!((c.gone.0 - before.gone.0).abs() < 0.03, "and from its place: {:?} after {:?}", c.gone, before.gone);
        assert!(crate::motion::coverage(c.coming, c.leaving) >= 0.9);
        // Still waiting for its picture counts as not seen, whatever the time.
        let mut p = settled(start);
        p.cross_to(front("a"), &front("b"), 1., false, ms(0));
        p.cross.as_mut().unwrap().hold = Some(ms(500));
        run(&mut p, ms(0), 120, 12);
        p.cross_to(front("b"), &front("c"), 1., false, ms(100));
        let c = p.step(ms(108)).cross.unwrap();
        assert_eq!((c.from.clone(), c.leaving > 0.99), (front("a"), true));
        // B well in: B goes, from where it is.
        let mut p = settled(start);
        p.cross_to(front("a"), &front("b"), 1., false, ms(0));
        let before = run(&mut p, ms(0), 1000, 110).pop().unwrap();
        assert!(before.coming >= SEEN);
        p.cross_to(front("b"), &front("c"), 1., false, ms(110));
        let c = p.step(ms(111)).cross.unwrap();
        assert_eq!(c.from, front("b"));
        assert!((c.gone.0 - before.offset.0).abs() < 0.03, "B goes from where it was coming: {:?} after {:?}", c.gone, before.offset);
        assert!(c.leaving > 0.99);
        // A run of four within 150 ms: every frame of it covered.
        let mut p = settled(start);
        let mut covered: f32 = 1.;
        let chats = ["a", "b", "c", "d", "e"];
        for (i, pair) in chats.windows(2).enumerate() {
            let at = ms(i as u64 * 37);
            p.cross_to(front(pair[0]), &front(pair[1]), 1., false, at);
            for c in run(&mut p, at, 120, 4) {
                covered = covered.min(crate::motion::coverage(c.coming, c.leaving));
            }
        }
        assert!(covered >= 0.9, "a quick run left {covered:.3}");
    }

    #[test]
    fn back_to_the_chat_that_was_going_turns_round_from_where_each_is() {
        let start = Instant::now();
        let ms = |n: u64| start + Duration::from_secs(2) + Duration::from_millis(n);
        let mut p = settled(start);
        p.cross_to(front("a"), &front("b"), 1., false, ms(0));
        let before = run(&mut p, ms(0), 1000, 60).pop().unwrap();
        p.cross_to(front("b"), &front("a"), -1., true, ms(60));
        let c = p.step(ms(60)).cross.unwrap();
        assert_eq!(c.from, front("b"));
        assert_eq!(c.coming, before.leaving * (1. - before.coming));
        assert!((c.leaving * (1. - c.coming) - before.coming).abs() < 1e-6);
        assert_eq!((c.offset, c.gone), (before.gone, before.offset), "each from its place");
        let rest = run(&mut p, ms(61), 120, 120);
        assert!(rest.iter().all(|c| crate::motion::coverage(c.coming, c.leaving) >= 0.9));
        assert!(p.cross.is_none());
    }

    #[test]
    fn every_tab_is_whole_when_it_is_open_however_many_they_are() {
        // Few: 0.12 apart, as before.
        assert_eq!(stagger(1), STAGGER_APART);
        assert_eq!(stagger(3), STAGGER_APART);
        // Many: closer, the last one in by the end. At 0.12 the eighth of ten never showed.
        for others in [4usize, 5, 8, 10, 16, 24] {
            let apart = stagger(others);
            let last = (1. - STAGGER_FROM - apart * (others - 1) as f32) / STAGGER_IN;
            assert!(last >= 0.999, "{others} tabs: the last is {last} of the way in at the end");
            assert!(apart > 0. && apart <= STAGGER_APART);
        }
    }

    #[test]
    fn it_opens_and_rests_open() {
        let start = Instant::now();
        let mut p = Pano::opening(start);
        let mut t = start;
        let mut s = p.step(t);
        for _ in 0..240 {
            t += Duration::from_micros(8333);
            s = p.step(t);
            if s.rest {
                break;
            }
        }
        assert!(s.rest && s.p == 1.);
    }

    /// The owner's recording of 2026-12-07 (20.40.51, at 41.7 s, 47.1 s and 48.8 s): "+" on the
    /// new chat, a second "+", and the last new chat closed back to it each drew the new chat's
    /// composer twice, `SIDE_IN` apart, for the 140 ms of the fade. Between two new chats' pages
    /// of one Computer no frame draws both: the coming one is whole from its first frame, still
    /// coming in from its side, and the going one is out of sight; turned back half way too.
    #[test]
    fn two_new_chats_never_draw_the_composer_twice() {
        let start = Instant::now();
        let ms = |n: u64| start + Duration::from_secs(2) + Duration::from_millis(n);
        let both = |c: &CrossStep| c.coming > 0. && c.leaving > 0.;
        assert!(twins(&front("new"), &front("new:1")) && twins(&front("new:2"), &front("new:1")));
        for hz in [60, 120] {
            // "+" on the new chat, "+" again, the last one closed, the one before closed back to "new".
            for (from, to, dir) in [("new", "new:1", 1.), ("new:1", "new:2", 1.), ("new:2", "new:1", -1.), ("new:1", "new", 1.)] {
                for vertical in [false, true] {
                    let mut p = settled(start);
                    p.cross_to(front(from), &front(to), dir, vertical, ms(0));
                    assert!(p.cross.as_ref().unwrap().hold.is_none());
                    let steps = run(&mut p, ms(0), hz, 2 * hz as usize);
                    assert!(steps.len() >= 8, "{from} → {to} at {hz} Hz: {} frames", steps.len());
                    for c in &steps {
                        assert!(!both(c), "{from} → {to} at {hz} Hz: both drawn, coming {} leaving {}", c.coming, c.leaving);
                        assert_eq!((c.coming, c.leaving), (1., 0.), "the coming one whole, never the ground");
                    }
                    // It still comes in from its side, and ends at home.
                    let travel = |c: &CrossStep| if vertical { c.offset.1 } else { c.offset.0 };
                    assert!(travel(&steps[0]) * dir > 0.5, "{from} → {to}: from its side, {:?}", steps[0].offset);
                    assert!(travel(steps.last().unwrap()).abs() < 0.01 && p.cross.is_none(), "it ends at home");
                }
            }
        }
        // Turned back half way, and on to a third: still one picture a frame.
        let mut p = settled(start);
        p.cross_to(front("new"), &front("new:1"), 1., false, ms(0));
        let before = run(&mut p, ms(0), 1000, 60).pop().unwrap();
        p.cross_to(front("new:1"), &front("new"), -1., false, ms(60));
        let c = p.step(ms(60)).cross.unwrap();
        assert_eq!((c.from.clone(), c.coming, c.leaving), (front("new:1"), 1., 0.));
        assert_eq!(c.offset, before.gone, "the one coming back from where it was");
        p.cross_to(front("new"), &front("new:2"), 1., false, ms(90));
        assert!(run(&mut p, ms(90), 120, 120).iter().all(|c| !both(c)));
        assert!(p.cross.is_none());
        // A chat and a new chat are two pictures: they cross-fade as ever, never the ground.
        for (from, to) in [("a", "new:1"), ("new:1", "a"), ("a", "b")] {
            assert!(!twins(&front(from), &front(to)));
            let mut p = settled(start);
            p.cross_to(front(from), &front(to), 1., false, ms(0));
            let steps = run(&mut p, ms(0), 120, 240);
            assert!(steps.iter().any(both), "{from} → {to} cross-fades");
            assert!(steps.iter().all(|c| crate::motion::coverage(c.coming, c.leaving) >= 0.9));
        }
        // A chat left for a new chat nobody saw yet, then another new chat: the chat is still the
        // one going (`SEEN`), so it fades as a chat does, under the new chat coming.
        let mut p = settled(start);
        p.cross_to(front("a"), &front("new:1"), 1., false, ms(0));
        run(&mut p, ms(0), 1000, 30);
        p.cross_to(front("new:1"), &front("new:2"), 1., false, ms(30));
        let c = p.step(ms(38)).cross.unwrap();
        assert_eq!(c.from, front("a"));
        assert!(c.leaving > 0.9 && c.coming < 1.);
        // Another Computer's new chat is that Computer's composer: another picture.
        let pin = crate::front::Pin::new("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ").unwrap();
        let there = crate::front::Front::new_chat_on(pin);
        assert!(!twins(&front("new"), &there) && twins(&there, &there));
    }

    /// T-A5: up and down steps in the bar's drawn order, two before any repaint; a chat not in
    /// it (a space just made) goes to the first or the last.
    #[test]
    fn steps_up_and_down_walk_the_drawn_spaces_without_a_repaint() {
        let drawn = [front("a"), front("b"), front("c"), front("d")];
        let all = |_: &crate::front::Front| true;
        // `current` moves at once (`set_current`), the drawn list stays the last frame's.
        let first = space_beside(&drawn, &front("a"), 1., all).cloned().unwrap();
        assert_eq!(first, front("b"));
        let second = space_beside(&drawn, &first, 1., all).cloned().unwrap();
        assert_eq!(second, front("c"));
        // One gone since the frame is skipped, never a stall.
        assert_eq!(space_beside(&drawn, &first, 1., |f| *f != front("c")), Some(&front("d")));
        // Not drawn yet: the first going down, the last going up.
        assert_eq!(space_beside(&drawn, &front("z"), 1., all), Some(&front("a")));
        assert_eq!(space_beside(&drawn, &front("z"), -1., all), Some(&front("d")));
        assert_eq!(space_beside(&drawn, &front("a"), -1., all), None);
    }

    /// T-A5: a quick run of three vertical crossings 40 ms apart with no hold: the chat that was
    /// going stays the one going, the ground never shows, the coming chat is in from its first
    /// frame; turned back half way, each goes on from its opacity and place.
    #[test]
    fn a_quick_run_of_vertical_crossings_without_hold_keeps_the_picture_whole() {
        let start = Instant::now();
        let ms = |n: u64| start + Duration::from_secs(2) + Duration::from_millis(n);
        let mut p = settled(start);
        let mut at = 0;
        for (from, to) in [("a", "b"), ("b", "c"), ("c", "d")] {
            p.cross_to(front(from), &front(to), 1., true, ms(at));
            assert!(p.cross.as_ref().unwrap().hold.is_none());
            let first = p.step(ms(at + 8)).cross.unwrap();
            assert!(first.coming > 0. && first.c < 1., "{to}: in motion from its first frame");
            assert_eq!(first.from, front("a"), "the chat going stays the one nobody left");
            for n in (16..40).step_by(8) {
                let c = p.step(ms(at + n)).cross.unwrap();
                assert!(crate::motion::coverage(c.coming, c.leaving) >= 0.9, "{to} at {n} ms");
            }
            at += 40;
        }
        // d → back up to c at 60 ms into its crossing, no hold: from where each is.
        let mut p = settled(start);
        p.cross_to(front("c"), &front("d"), 1., true, ms(0));
        let before = run(&mut p, ms(0), 1000, 60).pop().unwrap();
        p.cross_to(front("d"), &front("c"), -1., true, ms(60));
        let c = p.step(ms(60)).cross.unwrap();
        assert_eq!(c.from, front("d"));
        assert_eq!((c.offset, c.gone), (before.gone, before.offset), "each from its place");
        assert!((crate::motion::coverage(c.coming, c.leaving) - crate::motion::coverage(before.coming, before.leaving)).abs() < 1e-5);
        assert!(run(&mut p, ms(61), 120, 120).iter().all(|c| crate::motion::coverage(c.coming, c.leaving) >= 0.9));
    }

    /// T-A7: one move per gesture. A trackpad begins each gesture (`Started`) and its inertia
    /// comes on as moves; fingers held still on it are the same gesture however long; a device
    /// with no phases begins one after `WHEEL_GAP` of silence.
    #[test]
    fn a_wheel_makes_one_move_per_gesture_with_or_without_phases() {
        use gpui::TouchPhase::{Ended, Moved, Started};
        // What `pano_wheel` does with a delta in the open Panoramica: the move made once the
        // travel reaches 60.
        fn feed(w: &mut Wheel, phase: gpui::TouchPhase, dy: f32, now: Instant) -> bool {
            w.delta(phase, 0., dy, now);
            if w.done || w.axis.is_none() || w.sum.1.abs() < 60. {
                return false;
            }
            w.done = true;
            true
        }
        let t = Instant::now();
        let ms = |n: u64| t + Duration::from_millis(n);
        // Trackpad: a touch, 60 px: a move; the rest of it and its inertia: nothing.
        let mut w = Wheel::default();
        assert!(!feed(&mut w, Started, -30., ms(0)));
        assert!(feed(&mut w, Moved, -30., ms(8)));
        for n in 2..6 {
            assert!(!feed(&mut w, Moved, -40., ms(n * 8)), "fingers on at {} ms", n * 8);
        }
        assert!(!feed(&mut w, Ended, 0., ms(48)));
        for n in 7..12 {
            assert!(!feed(&mut w, Moved, -40., ms(n * 8)), "inertia at {} ms", n * 8);
        }
        // A new touch 90 ms later stops the inertia and is a gesture of its own.
        assert!(!feed(&mut w, Started, -30., ms(90 + 88)));
        assert!(feed(&mut w, Moved, -40., ms(90 + 96)));
        // Fingers held still past `WHEEL_GAP` (no event meanwhile), then moved again 80 px:
        // the same gesture, no second move; nor once they lift and its inertia comes.
        assert!(!feed(&mut w, Moved, -80., ms(90 + 96 + 300)));
        assert!(!feed(&mut w, Moved, -80., ms(90 + 96 + 700)));
        assert!(!feed(&mut w, Ended, 0., ms(90 + 96 + 708)));
        assert!(!feed(&mut w, Moved, -80., ms(90 + 96 + 716)));
        // Fingers down, a slow drag with a pause under the threshold keeps its travel: 50, a
        // pause of 300 ms, 20 more: a move.
        let mut w = Wheel::default();
        assert!(!feed(&mut w, Started, -50., ms(0)));
        assert!(feed(&mut w, Moved, -20., ms(300)));
        // No phases: a move, then a steady stream (every 10 ms) does nothing more...
        let mut w = Wheel::default();
        assert!(!feed(&mut w, Moved, -30., ms(0)));
        assert!(feed(&mut w, Moved, -40., ms(10)));
        for n in 2..30 {
            assert!(!feed(&mut w, Moved, -40., ms(n * 10)), "stream at {} ms", n * 10);
        }
        // ...and after a 200 ms pause, the next scroll is a gesture again (it held forever).
        assert!(!feed(&mut w, Moved, -30., ms(290 + 200)));
        assert!(feed(&mut w, Moved, -40., ms(290 + 210)));
        // A pause shorter than `WHEEL_GAP` is the same gesture.
        assert!(!feed(&mut w, Moved, -80., ms(290 + 210 + 140)));
        // A trackpad's gesture ended, then a mouse with no phases after `WHEEL_GAP`: a new one.
        let mut w = Wheel::default();
        assert!(!feed(&mut w, Started, -30., ms(0)));
        assert!(feed(&mut w, Moved, -40., ms(8)));
        assert!(!feed(&mut w, Ended, 0., ms(16)));
        assert!(!feed(&mut w, Moved, -30., ms(400)));
        assert!(feed(&mut w, Moved, -40., ms(410)));
    }
}
