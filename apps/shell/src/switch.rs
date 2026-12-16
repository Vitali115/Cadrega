//! The switch between chats (docs/moveset.md, "The chat beside"), on surfaces: the next
//! chat comes in from 96 px on the Spaces spring, the last one goes 56 px on, cross-fading over
//! 100 ms with no hole between them (`motion::Fade`: the last one stays nearly whole until the
//! next covers it). Both are layers, so the crossing costs the window server only. A switch
//! asked for while one is still under way goes on from where that one is. And who two fingers
//! belong to: the page, or the moveset.
use crate::motion::{Fade, Spring};
use std::time::{Duration, Instant};

pub const ENTRY: f32 = 96.;
pub const LEAVE: f32 = 56.;
pub const CROSS: f32 = 0.1;
/// A switch asked for while the chat coming is under this opacity: that chat was never seen,
/// and the one going stays the one going (pano.rs `SEEN`).
pub const SEEN: f32 = 0.40;
/// Fingers: 15 px of nothing, then 1:1 towards a neighbour, or resistance at an edge.
pub const START: f32 = 15.;
pub const COMMIT: f32 = 120.;
pub const FLICK: f32 = 400.;
/// A chat that has not drawn yet, and has no picture kept, holds the motion this long at
/// most (the web's `whenDrawn`).
pub const HOLD: Duration = Duration::from_millis(300);

/// Signed distance past START. At an edge give half a point per point at first,
/// approaching 52 pt even if the fingers keep going across the whole trackpad.
pub fn drag_offset(raw: f32, neighbor: bool) -> f32 {
    const LIMIT: f32 = 52.;
    let travel = -raw.signum() * (raw.abs() - START).max(0.);
    if neighbor { travel } else { LIMIT * (travel / (2. * LIMIT + travel.abs())) }
}

/// A released drag returns from the last point drawn. In particular an outward
/// flick at an edge never carries its raw speed past the rubber band's limit.
pub struct Bounce {
    spring: Spring,
    last: Instant,
}

impl Bounce {
    pub fn new(offset: f32, now: Instant) -> Self {
        Self { spring: Spring::new(offset, 0., 24., 0.88), last: now }
    }

    pub fn offset(&self) -> f32 {
        self.spring.x
    }

    /// True on the landing frame, even when frames have been skipped.
    pub fn step(&mut self, now: Instant) -> bool {
        self.spring.step(now.saturating_duration_since(self.last).as_secs_f32());
        self.last = now;
        if self.spring.resting(0.3) {
            (self.spring.x, self.spring.v) = (0., 0.);
            return true;
        }
        false
    }
}

pub struct Switch {
    pub from: crate::front::Front,
    pub dir: f32,
    /// Where the last chat was when it went.
    from_x: f32,
    out: Spring,
    /// The next chat's offset from home.
    x: Spring,
    at: Instant,
    last: Instant,
    /// The opacities each began at.
    fade: Fade,
    /// Where both were drawn last (`step`), for a switch that takes this one over.
    seen: (f32, f32, f32, f32),
}

/// Where both chats are this frame: the last one's offset and opacity, the next one's.
pub struct Crossing {
    pub gone: f32,
    pub gone_opacity: f32,
    pub x: f32,
    pub opacity: f32,
    pub done: bool,
}

impl Switch {
    pub fn new(from: crate::front::Front, dir: f32, from_x: f32, v: f32, now: Instant) -> Self {
        Self {
            from,
            dir,
            from_x,
            out: Spring::new(-1., (v.abs() / LEAVE).min(24.), 38., 1.),
            x: Spring::new(dir * ENTRY, -dir * v.abs().min(4000.), 15.8, 1.24),
            at: now,
            last: now,
            fade: Fade::FRESH,
            seen: (from_x, 1., dir * ENTRY, 0.),
        }
    }

    /// A switch from `from` to `to` asked for while `prev` is under way: taken from where it is,
    /// never with a frame where both chats are faded. Back to the chat that was going, each turns
    /// round from its place and opacity; the chat coming not yet seen (under `SEEN`), the one
    /// going goes on going; else the chat coming goes from where it is.
    pub fn then(prev: &Switch, from: crate::front::Front, to: &crate::front::Front, dir: f32, held: f32, v: f32, now: Instant) -> Self {
        let (gone, gone_opacity, x, opacity) = prev.seen;
        if &prev.from == to {
            let mut s = Self::new(from, dir, x + held, v, now);
            s.x.x = gone;
            s.fade = Fade::reversed(opacity, gone_opacity);
            s.seen = (s.from_x, s.fade.leave, gone, s.fade.from);
            s
        } else if opacity < SEEN {
            Self::new(prev.from.clone(), dir, gone, v, now)
        } else {
            Self::new(from, dir, x + held, v, now)
        }
    }

    /// Where both chats are at `now`, by the clock: a frame that comes late (the window out of
    /// sight, its frames thinned) finds the crossing where its time puts it, not one frame on.
    /// The frame it ends in has the chat at home, whole.
    pub fn step(&mut self, now: Instant) -> Crossing {
        let dt = now.saturating_duration_since(self.last).as_secs_f32();
        self.last = now;
        self.x.step(dt);
        self.out.step(dt);
        let t = (now.duration_since(self.at).as_secs_f32() / CROSS).min(1.);
        let (opacity, gone_opacity) = self.fade.at(t);
        let done = t >= 1. && self.x.resting(0.3) && self.out.resting(0.01);
        let crossing = Crossing {
            gone: self.from_x - self.dir * LEAVE * (1. + self.out.x),
            gone_opacity,
            x: if done { 0. } else { self.x.x },
            opacity,
            done,
        };
        self.seen = (crossing.gone, crossing.gone_opacity, crossing.x, crossing.opacity);
        crossing
    }

    /// Follow the last drawn frame, even when a reversal took over a previous crossing.
    pub fn placement(&self, outgoing: bool) -> (f32, f32) {
        if outgoing { (self.seen.0, self.seen.1) } else { (self.seen.2, self.seen.3) }
    }
}

/// A switch asked for whose chat has not drawn yet.
pub struct Pending {
    pub to: crate::front::Front,
    pub dir: f32,
    pub v: f32,
    pub at: Instant,
}

/// One scroll event, as GPUI gave it, in the window.
#[derive(Clone, Copy)]
pub struct Scroll {
    pub at: Instant,
    pub phase: gpui::TouchPhase,
    pub dx: f32,
    pub dy: f32,
    pub x: f32,
    pub y: f32,
}

/// Whose two fingers are: undecided for their first 10 px (held back), then the page's (all
/// of it goes on to the page, what was held first) or the moveset's (sideways, or with ⌘).
pub enum Owner {
    Undecided(Vec<Scroll>),
    Page,
    Moveset,
}

pub struct Gesture {
    pub owner: Owner,
    sum: (f32, f32),
    /// Sideways travel, in the moveset's sense (fingers left is positive).
    pub raw: f32,
    samples: Vec<(Instant, f32)>,
    pub switched: bool,
}

pub enum Decision {
    /// Still deciding: nothing goes anywhere yet.
    Wait,
    /// The page's: these go to it, in order.
    Page(Vec<Scroll>),
    /// The moveset's.
    Moveset,
}

impl Gesture {
    pub fn new(first: Scroll) -> Self {
        Self { owner: Owner::Undecided(vec![first]), sum: (0., 0.), raw: 0., samples: Vec::new(), switched: false }
    }

    /// Takes the next event of the gesture; `command` is ⌘ held, `sideways_ok` whether
    /// what is under the fingers lets a sideways move be the moveset's.
    pub fn feed(&mut self, event: Scroll, command: bool, sideways_ok: bool) -> Decision {
        match &mut self.owner {
            Owner::Page => Decision::Page(vec![event]),
            Owner::Moveset => {
                self.raw += -event.dx;
                let now = event.at;
                self.samples.push((now, self.raw));
                self.samples.retain(|(t, _)| now.duration_since(*t) < Duration::from_millis(80));
                Decision::Moveset
            }
            Owner::Undecided(held) => {
                held.push(event);
                self.sum.0 += event.dx.abs();
                self.sum.1 += event.dy.abs();
                if self.sum.0 + self.sum.1 < 10. && !matches!(event.phase, gpui::TouchPhase::Ended) {
                    return Decision::Wait;
                }
                let sideways = self.sum.0 > self.sum.1 * 2.;
                if sideways && (sideways_ok || command) {
                    self.raw = -held.iter().map(|e| e.dx).sum::<f32>();
                    self.owner = Owner::Moveset;
                    Decision::Moveset
                } else {
                    let held = std::mem::take(held);
                    self.owner = Owner::Page;
                    Decision::Page(held)
                }
            }
        }
    }

    /// The fingers' speed at the end of the last 80 ms, px/s, along the move.
    pub fn speed(&self) -> f32 {
        match (self.samples.first(), self.samples.last()) {
            (Some(a), Some(b)) if b.0 > a.0 => (b.1 - a.1) / b.0.duration_since(a.0).as_secs_f32(),
            _ => 0.,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::TouchPhase::*;
    fn e(phase: gpui::TouchPhase, dx: f32, dy: f32) -> Scroll {
        Scroll { at: Instant::now(), phase, dx, dy, x: 0., y: 0. }
    }

    #[test]
    fn the_edge_gives_half_a_point_at_first_and_never_reaches_52() {
        assert_eq!(drag_offset(START, false), 0.);
        assert_eq!(drag_offset(-START, true), 0.);
        assert!((0.45..0.55).contains(&drag_offset(-START - 1., false)));
        let mut last = 0.;
        for i in 1..=5000 {
            let raw = START + i as f32;
            let x = drag_offset(-raw, false);
            assert!(x > last && x < 52.);
            assert_eq!(drag_offset(raw, false), -x);
            assert_eq!(drag_offset(raw, true), -(i as f32));
            last = x;
        }
    }

    #[test]
    fn a_released_drag_lands_exactly_at_home_at_both_refresh_rates() {
        let start = Instant::now();
        for x in [drag_offset(500., false), drag_offset(-500., false), COMMIT - START] {
            for hz in [60, 120] {
                let mut bounce = Bounce::new(x, start);
                assert_eq!(bounce.offset(), x);
                let mut landed = None;
                for frame in 1..=hz {
                    let elapsed = Duration::from_secs_f64(frame as f64 / hz as f64);
                    if bounce.step(start + elapsed) {
                        landed = Some(elapsed.as_millis());
                        break;
                    }
                    assert!(bounce.offset() * x.signum() > -0.5);
                }
                assert!(matches!(landed, Some(200..=400)), "{x} at {hz} Hz landed at {landed:?}");
                assert_eq!(bounce.offset(), 0.);
            }
        }
        let mut late = Bounce::new(-52., start);
        assert!(late.step(start + Duration::from_secs(2)));
        assert_eq!(late.offset(), 0.);
    }

    #[test]
    fn up_and_down_goes_to_the_page_with_what_was_held() {
        let mut g = Gesture::new(e(Started, 0., 0.));
        assert!(matches!(g.feed(e(Moved, 0., -4.), false, true), Decision::Wait));
        match g.feed(e(Moved, 1., -8.), false, true) {
            Decision::Page(held) => assert_eq!(held.len(), 3),
            _ => panic!("the page's"),
        }
        assert!(matches!(g.feed(e(Moved, 0., -8.), false, true), Decision::Page(_)));
    }
    #[test]
    fn sideways_is_the_moveset_s_unless_the_page_scrolls_sideways_there() {
        let mut g = Gesture::new(e(Started, 0., 0.));
        assert!(matches!(g.feed(e(Moved, -12., 1.), false, true), Decision::Moveset));
        assert_eq!(g.raw, 12.);
        let mut g = Gesture::new(e(Started, 0., 0.));
        assert!(matches!(g.feed(e(Moved, -12., 1.), false, false), Decision::Page(_)));
        let mut g = Gesture::new(e(Started, 0., 0.));
        assert!(matches!(g.feed(e(Moved, -12., 1.), true, false), Decision::Moveset));
    }
    #[test]
    fn a_crossing_whose_frames_come_late_ends_at_home_on_the_next() {
        // Two frames, then none for a second and a half (a window out of sight, its frames
        // thinned): the next one finds the crossing over, the chat where it lives.
        let start = Instant::now();
        let mut s = Switch::new(crate::front::Front::here("a").unwrap(), 1., 0., 0., start);
        s.step(start + Duration::from_millis(16));
        s.step(start + Duration::from_millis(32));
        let late = s.step(start + Duration::from_millis(1500));
        assert!(late.done, "still crossing at x {}", late.x);
        assert_eq!((late.x, late.opacity), (0., 1.));
    }

    fn chat(id: &str) -> crate::front::Front {
        crate::front::Front::here(id).unwrap()
    }

    #[test]
    fn a_switch_never_lets_the_ground_through() {
        let start = Instant::now();
        for hz in [60u32, 120] {
            let mut s = Switch::new(chat("a"), 1., 0., 0., start);
            for i in 0..=hz {
                let c = s.step(start + Duration::from_secs_f64(i as f64 / hz as f64));
                let covered = crate::motion::coverage(c.opacity, c.gone_opacity);
                assert!(covered >= 0.90, "{hz} Hz frame {i}: {covered:.3}");
                if c.done {
                    break;
                }
            }
        }
    }

    #[test]
    fn a_quick_switch_goes_on_from_where_the_last_one_is() {
        let start = Instant::now();
        let ms = |n: u64| start + Duration::from_millis(n);
        // A → B, then C 30 ms later: B barely in, A goes on going from its place and opacity.
        let mut s = Switch::new(chat("a"), 1., 0., 0., start);
        let mut last = s.step(ms(8));
        for n in [16, 24, 30] {
            last = s.step(ms(n));
        }
        assert!(last.opacity < SEEN);
        let mut next = Switch::then(&s, chat("b"), &chat("c"), 1., 0., 0., ms(30));
        assert_eq!(next.from, chat("a"));
        let c = next.step(ms(31));
        assert!((c.gone - last.gone).abs() < 1. && c.gone_opacity >= last.gone_opacity - 0.02, "{} {} after {} {}", c.gone, c.gone_opacity, last.gone, last.gone_opacity);
        // Back to A half way: each turns round from its own place and opacity.
        let mut s = Switch::new(chat("a"), 1., 0., 0., start);
        let mut last = s.step(ms(8));
        for n in [16, 24, 32, 40, 50] {
            last = s.step(ms(n));
        }
        let mut back = Switch::then(&s, chat("b"), &chat("a"), -1., 0., 0., ms(50));
        assert_eq!(back.from, chat("b"));
        let c = back.step(ms(50));
        assert_eq!(c.opacity, last.gone_opacity * (1. - last.opacity));
        assert!((c.gone_opacity * (1. - c.opacity) - last.opacity).abs() < 1e-6);
        assert!((c.x - last.gone).abs() < 2. && (c.gone - last.x).abs() < 2., "{} {} after {} {}", c.x, c.gone, last.gone, last.x);
        // A run of switches 25 ms apart: never a frame with both faded.
        let mut s = Switch::new(chat("a"), 1., 0., 0., start);
        let mut least: f32 = 1.;
        let chats = ["a", "b", "c", "d", "e", "f"];
        for (i, pair) in chats.windows(2).enumerate().skip(1) {
            let at = i as u64 * 25;
            for n in (at - 25..at).step_by(8) {
                let c = s.step(ms(n + 1));
                least = least.min(crate::motion::coverage(c.opacity, c.gone_opacity));
            }
            s = Switch::then(&s, chat(pair[0]), &chat(pair[1]), 1., 0., 0., ms(at));
        }
        for n in 0..30 {
            let c = s.step(ms(125 + n * 8));
            least = least.min(crate::motion::coverage(c.opacity, c.gone_opacity));
        }
        assert!(least >= 0.9, "a quick run left {least:.3}");
    }

    #[test]
    fn a_crossing_ends_at_rest() {
        let start = Instant::now();
        let mut s = Switch::new(crate::front::Front::here("a").unwrap(), 1., 0., 0., start);
        let mut t = start;
        let mut last = s.step(t);
        for _ in 0..240 {
            t += Duration::from_micros(8333);
            last = s.step(t);
            if last.done {
                break;
            }
        }
        assert!(last.done && last.opacity == 1. && last.x.abs() < 0.3);
    }
}
