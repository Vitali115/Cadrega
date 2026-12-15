//! The Orchestra mark: the person's own brand (Cadrega 1.0's `OrchestraIcon.tsx`, their site's).
//! On a 24 × 24 grid, a stroke only: at rest a squircle; working, one beat every three seconds,
//! in which the squircle breathes into a circle and back over 1.6 s (an ease-in-out each way)
//! while the whole mark turns half a turn, one way or the other, with a spring that overshoots
//! (`cubic-bezier(0.34, 1.56, 0.64, 1)`, 1.5 s). The fast variant beats every 0.5 s. Drawn in
//! the colour it is given, which is the text's round it: it is not an accent-coloured logo.
//!
//! How it is drawn: a stroked path each frame (`Window::paint_path`), not frames rendered once
//! and kept. The two shapes are the same four cubics with one number apart (how far each
//! control point stands from its end: 7.2 for the squircle, 4.97 for the circle), so a frame is
//! that number and an angle, tessellated in microseconds; a path lives in the frame's own
//! atlas and is gone with it, so nothing grows with sizes, colours or the frames of a beat, and
//! the mark at rest and in motion is the same geometry, with no step where a picture would give
//! way to a path.
//!
//! The rest rules (reports/review-porting-rust-2026-11-11.md): a mark asks its window for frames
//! only while a beat is in progress and it is in sight, 30 a second as the sidebar's run dots
//! (`sidebar/mod.rs`, `DOTS_EVERY`); between beats it asks for one wake at the next beat's start
//! and nothing repaints for it; still, or under Reduce Motion, it asks for nothing.
use gpui::{App, Bounds, Hsla, IntoElement, PathBuilder, Pixels, Styled, Window, canvas, point, px};
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// A beat's pace.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Speed {
    /// Every 3 s: 1.6 s of breath, 1.5 s of turn.
    Slow,
    /// Every 0.5 s: 0.35 s of breath, 0.5 s of turn.
    Fast,
}

impl Speed {
    /// (every, breath, turn), in seconds.
    fn times(self) -> (f32, f32, f32) {
        match self {
            Speed::Slow => (3., 1.6, 1.5),
            Speed::Fast => (0.5, 0.35, 0.5),
        }
    }
}

/// How often a beat in progress is drawn: as the run dots.
const FRAME: Duration = Duration::from_millis(33);
/// The control points' distance from their ends, at rest and at the height of a breath.
const SQUIRCLE: f32 = 7.2;
const CIRCLE: f32 = 4.97;

/// The mark, `size` points square, in `color`. `key` names it among the marks of the app, so
/// its beats keep their rhythm from frame to frame (one per row, one in the header…).
pub struct Mark {
    key: String,
    size: f32,
    color: Hsla,
    working: bool,
    speed: Speed,
}

pub fn mark(key: impl Into<String>, size: f32, color: Hsla) -> Mark {
    Mark { key: key.into(), size, color, working: false, speed: Speed::Slow }
}

impl Mark {
    pub fn working(mut self, working: bool) -> Self {
        self.working = working;
        self
    }
    pub fn speed(mut self, speed: Speed) -> Self {
        self.speed = speed;
        self
    }
}

impl IntoElement for Mark {
    type Element = gpui::Canvas<()>;

    fn into_element(self) -> Self::Element {
        let Mark { key, size, color, working, speed } = self;
        canvas(|_, _, _| (), move |bounds, _, window, cx| paint(&key, bounds, color, working, speed, window, cx)).size(px(size)).flex_none()
    }
}

/// A frame of the mark: how far into its breath (0 squircle, 1 circle) and its angle, in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub breath: f32,
    pub turn: f32,
}

impl Pose {
    pub const REST: Pose = Pose { breath: 0., turn: 0. };
}

/// The pose `t` seconds into a beat, turning `dir` (±1); None once the beat is over.
pub fn pose(t: f32, dir: f32, speed: Speed) -> Option<Pose> {
    let (_, breath, turn) = speed.times();
    if t >= breath.max(turn) || t < 0. {
        return None;
    }
    let half = breath / 2.;
    let ease = |x: f32| bezier(0.42, 0., 0.58, 1., x);
    let b = if t < half { ease(t / half) } else if t < breath { ease(1. - (t - half) / half) } else { 0. };
    let r = if t < turn { bezier(0.34, 1.56, 0.64, 1., t / turn) } else { 1. };
    Some(Pose { breath: b, turn: dir * 180. * r })
}

/// CSS's `cubic-bezier(x1, y1, x2, y2)` at `x`.
fn bezier(x1: f32, y1: f32, x2: f32, y2: f32, x: f32) -> f32 {
    let x = x.clamp(0., 1.);
    let at = |a: f32, b: f32, t: f32| 3. * a * t * (1. - t) * (1. - t) + 3. * b * t * t * (1. - t) + t * t * t;
    // x(t) grows with t: bisection, to well under a pixel's worth.
    let (mut lo, mut hi) = (0f32, 1f32);
    for _ in 0..24 {
        let mid = (lo + hi) / 2.;
        if at(x1, x2, mid) < x { lo = mid } else { hi = mid }
    }
    at(y1, y2, (lo + hi) / 2.)
}

/// The mark's outline at `pose`, on the 24-unit grid: the four cubics of
/// `M12 3c d 0 9 9-d 9 9s… ` (the squircle at d = 7.2, the circle at d = 4.97), turned round
/// the grid's centre.
pub fn outline(pose: Pose) -> [[(f32, f32); 3]; 4] {
    let d = SQUIRCLE + (CIRCLE - SQUIRCLE) * pose.breath;
    let quarter = |(x, y): (f32, f32), k: usize| -> (f32, f32) {
        // A quarter turn clockwise round (12, 12), k times.
        (0..k).fold((x, y), |(x, y), _| (24. - y, x))
    };
    let first = [(12. + d, 3.), (21., 12. - d), (21., 12.)];
    let (s, c) = pose.turn.to_radians().sin_cos();
    let turn = |(x, y): (f32, f32)| (12. + (x - 12.) * c - (y - 12.) * s, 12. + (x - 12.) * s + (y - 12.) * c);
    std::array::from_fn(|k| first.map(|p| turn(quarter(p, k))))
}

thread_local! {
    /// Each mark that works: when it started to, and when it was last drawn.
    static BEATS: RefCell<HashMap<String, (Instant, Instant)>> = RefCell::new(HashMap::new());
    /// Each window's next wake asked for already.
    static WAKES: RefCell<HashMap<gpui::WindowId, Instant>> = RefCell::new(HashMap::new());
    /// Frames drawn in a beat, for the checks (`take_frames`).
    static FRAMES: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// How many frames marks drew in a beat since last asked (a check's count).
#[allow(dead_code)]
pub fn take_frames() -> u64 {
    FRAMES.with(|f| f.replace(0))
}

pub(crate) fn paint(key: &str, bounds: Bounds<Pixels>, color: Hsla, working: bool, speed: Speed, window: &mut Window, cx: &mut App) {
    let now = Instant::now();
    let in_sight = window.content_mask().bounds.intersects(&bounds);
    let mut drawn = Pose::REST;
    let mut wake = None;
    // CADREGA_MARK_STILL=1: every mark still, for the checks' cost of its beats.
    static STILL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let still = *STILL.get_or_init(|| std::env::var_os("CADREGA_MARK_STILL").is_some());
    if working && in_sight && !still && !crate::motion::reduced_cached() {
        let (every, ..) = speed.times();
        let since = BEATS.with(|b| {
            let mut b = b.borrow_mut();
            // Marks not drawn for a while are forgotten: a row gone, a chat no longer working.
            if b.len() > 64 {
                b.retain(|_, (_, seen)| now.duration_since(*seen) < Duration::from_secs(10));
            }
            let entry = b.entry(key.to_string()).or_insert((now, now));
            if now.duration_since(entry.1) > Duration::from_secs(1) {
                // Back in sight, or working again, after a while: a beat at once.
                entry.0 = now;
            }
            entry.1 = now;
            entry.0
        });
        let elapsed = now.duration_since(since).as_secs_f32();
        let index = (elapsed / every).floor();
        let t = elapsed - index * every;
        // Which way this beat turns: the old mark tossed a coin; here the coin is the beat's
        // number and the mark's name, so a frame drawn twice is the same frame.
        let dir = if hash(key, index as u64) & 1 == 0 { 1. } else { -1. };
        match pose(t, dir, speed) {
            Some(p) => {
                drawn = p;
                FRAMES.with(|f| f.set(f.get() + 1));
                wake = Some(now + FRAME);
            }
            None => wake = Some(since + Duration::from_secs_f32((index + 1.) * every)),
        }
    } else if !working {
        BEATS.with(|b| b.borrow_mut().remove(key));
    }
    // CADREGA_MARK_LOG=1: a line a draw, for the checks' count of frames a beat asks.
    static LOG: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *LOG.get_or_init(|| std::env::var_os("CADREGA_MARK_LOG").is_some()) {
        eprintln!("mark {key} {:?} working={working} sight={in_sight} pose={drawn:?} wake={:?}", now, wake.map(|w| w.saturating_duration_since(now)));
    }
    if in_sight {
        draw(bounds, color, drawn, window);
    }
    if let Some(at) = wake {
        ask(window, cx, at, now);
    }
}

fn hash(key: &str, n: u64) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    n.hash(&mut h);
    h.finish()
}

/// The mark at `pose`, stroked into `bounds`: 2 units wide on the grid, 1.5 under 15 points.
fn draw(bounds: Bounds<Pixels>, color: Hsla, pose: Pose, window: &mut Window) {
    let size = f32::from(bounds.size.width.min(bounds.size.height));
    let k = size / 24.;
    let units = if size < 15. { 1.5 } else { 2. };
    let o = bounds.origin;
    let at = |(x, y): (f32, f32)| point(o.x + px(x * k), o.y + px(y * k));
    let segments = outline(pose);
    let mut path = PathBuilder::stroke(px(units * k));
    path.move_to(at(segments[3][2]));
    for [c1, c2, end] in segments {
        path.cubic_bezier_to(at(end), at(c1), at(c2));
    }
    path.close();
    if let Ok(path) = path.build() {
        window.paint_path(path, color);
    }
}

/// Asks `window` for a frame at `at`, unless one is asked for by then already.
fn ask(window: &mut Window, cx: &mut App, at: Instant, now: Instant) {
    let handle = window.window_handle();
    let id = handle.window_id();
    let asked = WAKES.with(|w| {
        let mut w = w.borrow_mut();
        match w.get(&id) {
            Some(when) if *when > now && *when <= at + Duration::from_millis(2) => true,
            _ => {
                w.insert(id, at);
                false
            }
        }
    });
    if asked {
        return;
    }
    let wait = at.saturating_duration_since(now);
    cx.spawn(async move |cx| {
        cx.background_executor().timer(wait).await;
        WAKES.with(|w| {
            let mut w = w.borrow_mut();
            if w.get(&id) == Some(&at) {
                w.remove(&id);
            }
        });
        let _ = handle.update(cx, |_, window, _| window.refresh());
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_rest_it_is_the_squircle_and_at_its_breath_the_circle() {
        let rest = outline(Pose::REST);
        // `M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9`
        let squircle = [[(19.2, 3.), (21., 4.8), (21., 12.)], [(21., 19.2), (19.2, 21.), (12., 21.)], [(4.8, 21.), (3., 19.2), (3., 12.)], [(3., 4.8), (4.8, 3.), (12., 3.)]];
        let close = |a: [[(f32, f32); 3]; 4], b: [[(f32, f32); 3]; 4]| a.iter().flatten().zip(b.iter().flatten()).all(|(p, q)| (p.0 - q.0).abs() < 1e-4 && (p.1 - q.1).abs() < 1e-4);
        assert!(close(rest, squircle), "{rest:?}");
        // `M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9`
        let circle = [[(16.97, 3.), (21., 7.03), (21., 12.)], [(21., 16.97), (16.97, 21.), (12., 21.)], [(7.03, 21.), (3., 16.97), (3., 12.)], [(3., 7.03), (7.03, 3.), (12., 3.)]];
        assert!(close(outline(Pose { breath: 1., turn: 0. }), circle));
        // Half a turn is the squircle again: it has four sides alike.
        let turned = outline(Pose { breath: 0., turn: 180. });
        let ends: Vec<(i32, i32)> = turned.iter().map(|s| (s[2].0.round() as i32, s[2].1.round() as i32)).collect();
        assert_eq!(ends, [(3, 12), (12, 3), (21, 12), (12, 21)]);
    }

    #[test]
    fn a_beat_breathes_out_and_back_and_turns_past_half_a_turn_before_settling() {
        let at = |t: f32| pose(t, 1., Speed::Slow).unwrap();
        assert!(at(0.).breath < 1e-4 && at(0.).turn.abs() < 1e-3);
        assert!((at(0.8).breath - 1.).abs() < 1e-3);
        assert!(at(1.59).breath < 0.01);
        // The spring overshoots, then comes back to 180.
        let peak = (0..150).map(|i| at(i as f32 / 100.).turn).fold(0f32, f32::max);
        assert!(peak > 190. && peak < 215., "{peak}");
        assert!((at(1.55).turn - 180.).abs() < 1e-3);
        assert_eq!(pose(1.6, 1., Speed::Slow), None);
        assert!(pose(0.3, -1., Speed::Slow).unwrap().turn < 0.);
        assert_eq!(pose(0.5, 1., Speed::Fast), None);
        // 30 frames a second over a beat's 1.6 s: 48 or so.
        assert_eq!((0..).take_while(|i| pose(*i as f32 * 0.033, 1., Speed::Slow).is_some()).count(), 49);
    }
}
