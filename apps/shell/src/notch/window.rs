//! The island's own window: a panel that never takes the key, the shell's window's child, exactly
//! as large as the capsule it shows (popover.rs opens it and makes it the window's own).
//!
//! Why a window: a page's layers are composed over everything GPUI draws in the shell's window, so
//! what must lie over every page can only be another window. Why its child (`popover::attach`,
//! `addChildWindow:ordered:NSWindowAbove` at the windows' ordinary level): it stays just above its
//! window and no other, goes behind another app's windows with it, and moves, hides, minimises and
//! changes Space (a full-screen Space too) with it. Why as large as the capsule: nothing of it lies
//! beside what it draws, so everything beside the capsule stays the window's own: its pages take
//! their clicks and the titlebar keeps dragging. Its shade is the system's, which follows what is
//! drawn and takes no pointer.
//!
//! It never takes the keyboard: a non-activating panel that becomes key only if needed (popover.rs
//! `dress`), with nothing in it that needs the key; a press on it acts and leaves typing where it
//! was (keyboard.rs `no_keys`).
//!
//! Its cost: with nothing to show there is no window at all (closed, not hidden): no frames, no
//! layer, nothing composited. While it shows and rests, it draws only when what it shows changes.
use super::engine::Shown;
use super::view::{Inks, NotchView, MARK, RADIUS};
use crate::motion::{Rect, Spring};
use crate::popover::{self, Place};
use crate::shell::Shell;
use gpui::{AnyWindowHandle, App, AppContext as _, Entity, WeakEntity, Window};
use std::time::Instant;

/// The outline's spring: critically damped, so the capsule grows to its size and stops there
/// (spring.ts `criticallyDamped(500)`: ω = √500, ζ = 1).
const OMEGA: f32 = 22.360_68;
/// How long the capsule takes to come and to go (island.css: opacity 0.12 s).
const FADE_S: f32 = 0.12;
/// A motion nearer than this to its end is over.
const REST: f32 = 0.25;

/// Where the island sits in the shell's window, and how wide it may be.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seat {
    /// The centre of the column it sits on, and its top, in the window's logical pixels.
    pub centre: f32,
    pub top: f32,
    /// How wide the line may be, and the least the open card is.
    pub room: f32,
    pub card: f32,
}

/// The outline's motion towards a size: where it is, and how fast it moves. Pure.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Outline {
    pub size: (f32, f32),
    velocity: (f32, f32),
    pub alpha: f32,
}

impl Outline {
    pub fn at(size: (f32, f32), alpha: f32) -> Outline {
        Outline { size, velocity: (0., 0.), alpha }
    }

    /// One step of `dt` seconds towards `target`, showing or going; whether it still moves.
    pub fn step(&mut self, target: (f32, f32), showing: bool, dt: f32, reduced: bool) -> bool {
        let goal = if showing { 1. } else { 0. };
        if reduced {
            *self = Outline { size: target, velocity: (0., 0.), alpha: goal };
            return false;
        }
        let axis = |at: &mut f32, v: &mut f32, to: f32| {
            let mut spring = Spring::new(*at - to, *v, OMEGA, 1.);
            spring.step(dt);
            if spring.resting(REST) {
                (*at, *v) = (to, 0.);
                false
            } else {
                (*at, *v) = (to + spring.x, spring.v);
                true
            }
        };
        let wide = axis(&mut self.size.0, &mut self.velocity.0, target.0);
        let tall = axis(&mut self.size.1, &mut self.velocity.1, target.1);
        let step = dt / FADE_S;
        self.alpha = if showing { (self.alpha + step).min(1.) } else { (self.alpha - step).max(0.) };
        wide || tall || self.alpha != goal
    }
}

/// The window's place for an outline moving towards `target`: large enough for the whole motion
/// while it moves (the larger of where it is and where it goes: the spring never passes its
/// target), exactly the capsule once it lands. `[x, y, w, h]` in the shell's window, on whole pixels.
pub fn frame(seat: &Seat, size: (f32, f32), target: (f32, f32)) -> [f32; 4] {
    let (w, h) = (size.0.max(target.0).ceil().max(1.), size.1.max(target.1).ceil().max(1.));
    [(seat.centre - w / 2.).round(), seat.top.round(), w, h]
}

/// The capsule itself in the shell's window: centred in its window, at its top.
pub fn capsule(frame: [f32; 4], size: (f32, f32)) -> Rect {
    Rect { x: frame[0] + (frame[2] - size.0) / 2., y: frame[1], w: size.0, h: size.1 }
}

/// The glass under the capsule (Fumé), in points at `zoom`: the capsule's own size and corners
/// (view.rs draws it `RADIUS`, never more than half its height), not its window's, which is larger
/// while the capsule moves. glass.rs lays it centred at the top of the window, where the capsule is.
pub fn backdrop(size: (f32, f32), zoom: f32) -> ((f32, f32), f32) {
    ((size.0 * zoom, size.1 * zoom), RADIUS.min(size.1 / 2.) * zoom)
}

/// How much of the island's window shows: nothing until what it shows has been laid out once
/// (its glass and its shade would show as a blob of the size it opened at), then the outline's
/// own coming and going. Its window's opacity: the capsule, its glass and its shade as one.
pub fn shown_alpha(measured: bool, outline: f32) -> f32 {
    if measured { outline.clamp(0., 1.) } else { 0. }
}

/// Whether the island's window takes the pointer: once what it shows is laid out, and not while
/// it goes. Otherwise a press or the titlebar's drag goes through it to the window under it.
pub fn takes_pointer(measured: bool, leaving: bool) -> bool {
    measured && !leaving
}

/// What its glass was made with: the style's blur (none in Flat), its corners, the window's zoom.
/// Changed while the capsule shows, the glass is made again.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Styled {
    pub glass: Option<f32>,
    pub squircle: bool,
    pub zoom: f32,
}

#[derive(Default)]
pub struct Stage {
    handle: Option<AnyWindowHandle>,
    view: Option<Entity<NotchView>>,
    /// The content's natural size as its view laid it out, since this window opened.
    measured: Option<(f32, f32)>,
    outline: Option<Outline>,
    last: Option<Instant>,
    placed: Option<[f32; 4]>,
    /// What the view was last given, so it is told only what changed.
    told: Option<(Shown, Seat, Inks, (f32, f32))>,
    /// Its window's opacity as last set, whether it takes the pointer, what its glass was made
    /// with, and where its glass lies: each told to the window only when it changes.
    faded: Option<f32>,
    takes: Option<bool>,
    styled: Option<Styled>,
    glassed: Option<((f32, f32), f32)>,
}

impl Stage {
    pub fn is_open(&self) -> bool {
        self.handle.is_some()
    }

    /// For the checks: the content's natural size as its view laid it out.
    #[cfg(test)]
    pub fn natural(&self) -> Option<(f32, f32)> {
        self.measured
    }

    /// For the checks: its window's opacity as last set, and whether it takes the pointer.
    #[cfg(test)]
    pub fn seen(&self) -> (Option<f32>, Option<bool>) {
        (self.faded, self.takes)
    }

    /// What its view measured: the outline moves towards it from the next frame.
    pub fn measured(&mut self, size: (f32, f32)) {
        if size.0 > 0. && size.1 > 0. {
            self.measured = Some(size);
        }
    }

    /// Nothing shows: the window is gone at once (the shell's window closing, the island's page
    /// taking over).
    pub fn close(&mut self, cx: &mut App) {
        if let Some(handle) = self.handle.take() {
            popover::withdraw(handle, cx);
        }
        *self = Stage::default();
    }

    /// Each frame: the capsule drawn where it sits, moved towards what it shows; with nothing to
    /// show it fades and its window closes. The capsule's place in the shell's window while it
    /// takes the pointer, and whether another frame is wanted (it still moves).
    #[allow(clippy::too_many_arguments)]
    pub fn place(&mut self, shown: Option<Shown>, seat: Seat, inks: &Inks, glass: Option<f32>, squircle: bool, reduced: bool, shell: WeakEntity<Shell>, parent: &mut Window, cx: &mut App) -> (Option<Rect>, bool) {
        let now = Instant::now();
        let dt = self.last.replace(now).map_or(0., |last| now.duration_since(last).as_secs_f32().min(0.1));
        // With nothing to show, the one shown before fades where it is, then its window closes.
        let leaving = shown.is_none();
        let shown = match shown {
            Some(shown) => shown,
            None => match self.told.as_ref().filter(|_| self.handle.is_some() && !reduced && self.outline.is_some_and(|o| o.alpha > 0.)) {
                Some(told) => told.0.clone(),
                None => {
                    self.close(cx);
                    return (None, false);
                }
            },
        };
        let styled = Styled { glass, squircle, zoom: parent.zoom() };
        if self.handle.is_none() {
            let start = (MARK + 2., MARK + 2.);
            let at = frame(&seat, start, start);
            // Unseen and letting the pointer through until what it shows is laid out: its view
            // is given it now, so the window's first drawing (as it opens) measures it.
            let place = Place { at: (at[0], at[1]), size: (at[2], at[3]), interactive: false, glass };
            let mut made = None;
            let first = shown.clone();
            self.handle = popover::open_shaped_unseen(parent, place, RADIUS, squircle, cx, |_, cx| {
                let view = cx.new(|_| {
                    let mut view = NotchView::new(shell, inks.clone());
                    (view.shown, view.size, view.room, view.card) = (Some(first), start, seat.room, seat.card);
                    view
                });
                made = Some(view.clone());
                view
            });
            let Some(handle) = self.handle else { return (None, false) };
            popover::attach(handle, parent, cx);
            self.view = made;
            self.measured = None;
            self.outline = Some(Outline::at(start, 0.));
            self.placed = Some(at);
            (self.faded, self.takes, self.styled, self.glassed) = (Some(0.), Some(false), Some(styled), None);
        }
        let Some(handle) = self.handle else { return (None, false) };
        let mut outline = self.outline.unwrap_or(Outline::at((MARK + 2., MARK + 2.), 0.));
        // Until it has been laid out once it is drawn unseen, where it is: an entrance waits for
        // the size of what enters.
        let target = self.measured.unwrap_or(outline.size);
        let moving = match self.measured {
            Some(_) => outline.step(target, !leaving, dt, reduced),
            None => true,
        };
        self.outline = Some(outline);
        if leaving && outline.alpha <= 0. {
            self.close(cx);
            return (None, false);
        }
        let at = if moving { frame(&seat, outline.size, target) } else { frame(&seat, target, target) };
        if self.placed != Some(at) {
            self.placed = Some(at);
            popover::place(handle, parent, Place { at: (at[0], at[1]), size: (at[2], at[3]), interactive: true, glass }, cx);
        }
        let telling = (shown.clone(), seat, inks.clone(), outline.size);
        if self.told.as_ref() != Some(&telling) {
            if let Some(view) = &self.view {
                view.update(cx, |view, cx| {
                    view.shown = Some(shown);
                    view.inks = inks.clone();
                    view.size = outline.size;
                    view.room = seat.room;
                    view.card = seat.card;
                    cx.notify();
                });
            }
            self.told = Some(telling);
            // The system's shade follows what is drawn: told when the outline changes.
            popover::reshadow(handle, cx);
        }
        let measured = self.measured.is_some();
        // Its window's opacity is what fades: the capsule, its glass and its shade together.
        let alpha = shown_alpha(measured, outline.alpha);
        if self.faded != Some(alpha) {
            self.faded = Some(alpha);
            popover::fade(handle, alpha, cx);
        }
        let takes = takes_pointer(measured, leaving);
        if self.takes != Some(takes) {
            self.takes = Some(takes);
            popover::interactive(handle, takes, cx);
        }
        // The style or the zoom changed while it shows (Flat and Fumé, its corners): its glass
        // is made again, and laid where the capsule is.
        if self.styled != Some(styled) {
            self.styled = Some(styled);
            self.glassed = None;
            popover::restyle(handle, glass, RADIUS, squircle, cx);
        }
        // Its glass lies under the capsule alone, as it grows and shrinks, not over its window.
        if glass.is_some() {
            let shape = backdrop(outline.size, styled.zoom);
            if self.glassed != Some(shape) {
                self.glassed = Some(shape);
                popover::backdrop_onto(handle, shape.0, shape.1, squircle, cx);
            }
        }
        (Some(capsule(at, outline.size)).filter(|_| !leaving && outline.alpha > 0.), moving)
    }
}
