//! Vetro's native window. A single reveal clips the full-sized list and its
//! backdrop together. The edge next to the composer stays fixed throughout.
use super::*;
use std::time::{Duration, Instant};

pub const VETRO_PAD: [f32; 4] = [44., 36., 44., 8.];
const RESIZE: f32 = 0.155;

pub(super) struct Vetro {
    goal: Place,
    below: bool,
    resize: Option<(Instant, f32)>,
    shown: f32,
    closing: bool,
}

impl Vetro {
    fn frame(&mut self, now: Instant) -> Place {
        let mut frame = self.goal;
        if let Some((at, from)) = self.resize {
            let t = now.duration_since(at).as_secs_f32() / RESIZE;
            if t >= 1. {
                self.resize = None;
            } else {
                let k = crate::motion::smooth(t);
                let height = (from + (frame.size.1 - from) * k).round();
                if !self.below { frame.at.1 += frame.size.1 - height; }
                frame.size.1 = height;
            }
        }
        frame
    }
}

fn animate() -> bool {
    !cfg!(test) && !crate::motion::reduced_cached()
}

/// During a reveal lay out the destination once. Measuring intermediate
/// heights as short windows would scroll the range out of sight.
pub fn vetro_layout(window: &Window) -> (f32, f32, bool) {
    OPEN.with(|open| {
        let open = open.borrow();
        if let Some(v) = open.iter().find(|o| o.handle == window.window_handle()).and_then(|o| o.vetro.as_ref()) {
            (v.goal.size.0, v.goal.size.1, v.below)
        } else {
            let vp = window.viewport_size();
            (vp.width.into(), vp.height.into(), false)
        }
    })
}

pub fn open_vetro<V: Render + 'static>(
    parent: &Window, place: Place, light: bool, below: bool, cx: &mut App, view: impl FnOnce(&mut Window, &mut App) -> Entity<V>,
) -> Option<AnyWindowHandle> {
    let owner = parent.window_handle();
    let previous = OPEN.with(|open| open.borrow().iter()
        .find(|o| o.owner == owner && o.vetro.as_ref().is_some_and(|v| v.closing)).map(|o| o.handle));
    if let Some(previous) = previous { withdraw(previous, cx); }

    let pad = vetro_pad(&place, parent.viewport_size(), below, parent.zoom());
    let shown = if animate() { 0. } else { 1. };
    let handle = open_with(parent, place, Some(Shape::Vetro { light }), pad, shown, true, cx, view)?;
    OPEN.with(|open| {
        if let Some(o) = open.borrow_mut().iter_mut().find(|o| o.handle == handle) {
            o.vetro = Some(Vetro { goal: place, below, resize: None, shown, closing: false });
        }
    });
    if shown < 1. { dissolve(handle, shown, false, cx); }
    Some(handle)
}

pub fn close_vetro(handle: AnyWindowHandle, cx: &mut App) {
    let shown = OPEN.with(|open| {
        let mut open = open.borrow_mut();
        let v = open.iter_mut().find(|o| o.handle == handle)?.vetro.as_mut()?;
        v.closing = true;
        v.resize = None;
        Some(v.shown)
    });
    if let Some(shown) = shown.filter(|s| *s > 0. && animate()) {
        // Release input immediately, including when closing from a panel click.
        cx.defer(move |cx| interactive(handle, false, cx));
        dissolve(handle, shown, true, cx);
    } else {
        withdraw(handle, cx);
    }
}

/// Fade the NSWindow so the text, tint and blur always have the same opacity.
/// The timer also completes when a non-key window stops getting display ticks.
fn dissolve(handle: AnyWindowHandle, from: f32, closing: bool, cx: &mut App) {
    let start = Instant::now();
    let (to, seconds) = if closing { (0., 0.100) } else { (1., 0.135) };
    cx.spawn(async move |cx| {
        loop {
            cx.background_executor().timer(Duration::from_millis(10)).await;
            let t = start.elapsed().as_secs_f32() / seconds;
            let alpha = from + (to - from) * crate::motion::smooth(t);
            let current = OPEN.with(|open| {
                let mut open = open.borrow_mut();
                let Some(v) = open.iter_mut().find(|o| o.handle == handle).and_then(|o| o.vetro.as_mut()) else { return false };
                if v.closing != closing { return false }
                v.shown = alpha;
                true
            });
            if !current { break }
            let _ = cx.update(|cx| {
                if closing && t >= 1. { withdraw(handle, cx); }
                else { fade(handle, alpha, cx); }
            });
            if t >= 1. { break }
        }
    }).detach();
}

pub fn place_vetro(handle: AnyWindowHandle, parent: &Window, next: Place, below: bool, moved: bool, cx: &mut App) {
    let immediate = OPEN.with(|open| {
        let mut open = open.borrow_mut();
        let o = open.iter_mut().find(|o| o.handle == handle)?;
        let v = o.vetro.as_mut()?;
        if v.closing { return None }
        let edge = |p: Place| if below { p.at.1 } else { p.at.1 + p.size.1 };
        let anchored = v.below == below && v.goal.at.0 == next.at.0 && v.goal.size.0 == next.size.0
            && (edge(v.goal) - edge(next)).abs() < 0.5;
        let running = v.resize.is_some();
        if !anchored || !animate() {
            v.resize = None;
        } else if v.goal.size.1 != next.size.1 {
            // A second keystroke can reverse a resize before the previous one
            // has finished. Start from the last frame actually placed.
            v.resize = Some((Instant::now(), o.rect[3]));
        }
        v.goal = next;
        v.below = below;
        if !running && v.resize.is_some() { schedule(handle, parent); }
        v.resize.is_none().then_some(moved || running)
    });
    if let Some(changed) = immediate { vetro_frame(handle, parent, next, below, changed, cx); }
}

fn schedule(handle: AnyWindowHandle, parent: &Window) {
    parent.on_next_frame(move |parent, cx| {
        let frame = OPEN.with(|open| {
            let mut open = open.borrow_mut();
            let o = open.iter_mut().find(|o| o.handle == handle)?;
            let v = o.vetro.as_mut()?;
            v.resize?;
            let frame = v.frame(Instant::now());
            if v.resize.is_some() { schedule(handle, parent); }
            Some((frame, v.below, o.rect[3] != frame.size.1))
        });
        if let Some((frame, below, moved)) = frame {
            vetro_frame(handle, parent, frame, below, moved, cx);
        }
    });
}

#[test]
fn vetro_reverses_a_reveal_at_the_last_visible_height_on_either_side() {
    for below in [false, true] {
        let at = Instant::now();
        let goal = |h| Place { at: (60., if below { 420. } else { 420. - h }),
            size: (422., h), interactive: true, glass: Some(34.) };
        let mut v = Vetro { goal: goal(382.), below, resize: Some((at, 110.)), shown: 1., closing: false };
        let middle = at + Duration::from_millis(73);
        let visible = v.frame(middle);
        assert!((111.0..382.0).contains(&visible.size.1));
        assert_eq!(visible.at, goal(visible.size.1).at);
        v.goal = goal(167.);
        v.resize = Some((middle, visible.size.1));
        assert_eq!(v.frame(middle).at, visible.at);
        let last = v.frame(middle + Duration::from_millis(160));
        assert_eq!((last.at, last.size), (v.goal.at, v.goal.size));
        assert!(v.resize.is_none());
    }
}
