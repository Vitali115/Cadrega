//! The sidebar's motion (r9-sidebar's `activity.ts` `T` and its interruption rules): every value
//! that moves is a `Track` keyed by what it belongs to, and a new target always starts from where
//! the value is drawn now, in the part of the time its way back needs: nothing queues, nothing
//! jumps to its end first, a change of mind midway turns back where it is. One curve for all,
//! `cubic-bezier(0.25, 0.8, 0.3, 1)`. Under Reduce Motion (motion.rs `reduced`) a value is at its
//! target at once, as the guideline's `prefers-reduced-motion` rules have it for the deck.
use crate::motion::bezier;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// The guideline's one curve.
pub const EASE: [f32; 4] = [0.25, 0.8, 0.3, 1.];

/// The guideline's times (activity.ts `T`, mazzo.css `--t`).
pub mod times {
    use std::time::Duration;
    /// A deck opening or closing: its forks' slots, its edges, its height (`--t`).
    pub const DECK: Duration = Duration::from_millis(220);
    /// A group opening or closing, and its chevron turning (`T.group`).
    pub const GROUP: Duration = Duration::from_millis(220);
    /// A closed group's count coming and going.
    pub const COUNT: Duration = Duration::from_millis(180);
    /// A chat opened becomes the card (`T.card`); the old card loses its ground at once.
    pub const CARD: Duration = Duration::from_millis(120);
    /// Projects ⇄ Activity: the strip slides a list's width.
    pub const SLIDE: Duration = Duration::from_millis(220);
    /// A state mark born above (after `BORN_DELAY`), and one leaving.
    pub const BORN: Duration = Duration::from_millis(180);
    pub const BORN_DELAY: Duration = Duration::from_millis(60);
    pub const LEAVE: Duration = Duration::from_millis(150);
    /// A chat changing group: its state first, then (from `STATE`) lifted into a card (`LIFT`),
    /// the rows round it opening and closing (`TRAVEL`), its own trip starting `GAP` after, its
    /// landing (`LAND`), the counts changing on arrival.
    pub const STATE: Duration = Duration::from_millis(220);
    pub const LIFT: Duration = Duration::from_millis(120);
    pub const GAP: Duration = Duration::from_millis(40);
    pub const TRAVEL: Duration = Duration::from_millis(260);
    pub const LAND: Duration = Duration::from_millis(180);
    /// Reduce Motion's fades.
    pub const QUIET: Duration = Duration::from_millis(150);
}

/// A value going from where it was drawn to its target.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Track {
    from: f32,
    to: f32,
    at: Instant,
    /// How long it holds `from` before it moves (a phase of a timeline).
    delay: Duration,
    duration: Duration,
}

impl Track {
    fn value(&self, now: Instant) -> (f32, bool) {
        let gone = now.saturating_duration_since(self.at);
        if gone < self.delay {
            return (self.from, true);
        }
        if self.duration.is_zero() {
            return (self.to, false);
        }
        let t = (gone - self.delay).as_secs_f32() / self.duration.as_secs_f32();
        (self.from + (self.to - self.from) * bezier(EASE, t.min(1.)), t < 1.)
    }
}

#[derive(Default)]
struct Tracks {
    /// Each value's track, kept while it moves and after: its last target is its rest.
    all: HashMap<String, Track>,
}

thread_local! {
    static TRACKS: RefCell<Tracks> = RefCell::new(Tracks::default());
}

impl Tracks {
    /// The value of `key` now, for `target`: a value seen for the first time is at its target;
    /// a new target starts from the value drawn now, over `full` scaled by how much of `span`
    /// (the value's whole way) is left to go.
    fn at(&mut self, key: &str, target: f32, span: f32, full: Duration, reduced: bool, now: Instant) -> (f32, bool) {
        let drawn = self.track(key, target, span, full, reduced, now);
        // For the checks' frame by frame (motion.rs `dump`, CADREGA_MOTION_DUMP): each value while
        // it moves, from when its track began.
        if drawn.1 && let Some(track) = self.all.get(key) {
            crate::motion::dump(key, track.at, drawn.0);
        }
        drawn
    }

    fn track(&mut self, key: &str, target: f32, span: f32, full: Duration, reduced: bool, now: Instant) -> (f32, bool) {
        match self.all.get_mut(key) {
            None => {
                self.all.insert(key.to_string(), Track { from: target, to: target, at: now, delay: Duration::ZERO, duration: Duration::ZERO });
                (target, false)
            }
            Some(track) if track.to != target => {
                let (drawn, _) = track.value(now);
                let share = if span > 0. { ((target - drawn).abs() / span).min(1.) } else { 1. };
                let duration = if reduced { Duration::ZERO } else { full.mul_f32(share) };
                *track = Track { from: drawn, to: target, at: now, delay: Duration::ZERO, duration };
                track.value(now)
            }
            Some(track) => track.value(now),
        }
    }

    fn moving(&self, now: Instant) -> bool {
        self.all.values().any(|t| t.value(now).1)
    }
}

/// The value of `key` now on its way to `target` (its whole way `span`, over `full`).
pub fn value(key: &str, target: f32, span: f32, full: Duration) -> (f32, bool) {
    let reduced = crate::motion::reduced_cached();
    TRACKS.with(|t| t.borrow_mut().at(key, target, span, full, reduced, Instant::now()))
}

/// `key` from `from` to `to`, held `delay` first, over `duration` (at once under Reduce Motion):
/// a value whose start the caller knows (where a row was drawn before it moved).
pub fn start(key: &str, from: f32, to: f32, delay: Duration, duration: Duration) {
    let (delay, duration) = if crate::motion::reduced_cached() { (Duration::ZERO, Duration::ZERO) } else { (delay, duration) };
    TRACKS.with(|t| _ = t.borrow_mut().all.insert(key.to_string(), Track { from, to, at: Instant::now(), delay, duration }));
}

/// `start` that Reduce Motion keeps: the fades the guideline's «quiet» mode still draws (a state
/// born or leaving, a moved row coming in where it goes, 150 ms).
pub fn start_quiet(key: &str, from: f32, to: f32, delay: Duration, duration: Duration) {
    TRACKS.with(|t| _ = t.borrow_mut().all.insert(key.to_string(), Track { from, to, at: Instant::now(), delay, duration }));
}

/// The tracks of rows no longer listed go once they rest (a row's are named `…chat:<key>`):
/// what `moving` reads each frame stays as long as the list.
pub fn forget_rows(listed: &std::collections::HashSet<&str>) {
    let now = Instant::now();
    TRACKS.with(|t| t.borrow_mut().all.retain(|k, track| k.find("chat:").is_none_or(|at| listed.contains(&k[at..])) || track.value(now).1));
}

/// `key` at `to` now, whatever it was doing (the old card loses its ground at once).
pub fn jump(key: &str, to: f32) {
    TRACKS.with(|t| _ = t.borrow_mut().all.insert(key.to_string(), Track { from: to, to, at: Instant::now(), delay: Duration::ZERO, duration: Duration::ZERO }));
}

/// Where `key` is drawn now and whether it moves, if it has a track.
pub fn drawn(key: &str) -> Option<(f32, bool)> {
    TRACKS.with(|t| {
        let all = t.borrow();
        let track = all.all.get(key)?;
        let drawn = track.value(Instant::now());
        if drawn.1 {
            crate::motion::dump(key, track.at, drawn.0);
        }
        Some(drawn)
    })
}

/// `key`'s track forgotten: seen again, it is where it belongs.
pub fn remove(key: &str) {
    TRACKS.with(|t| _ = t.borrow_mut().all.remove(key));
}

/// When `key`'s track ends, if it has one: for the tests.
#[cfg(test)]
pub fn ends(key: &str) -> Option<Instant> {
    TRACKS.with(|t| t.borrow().all.get(key).map(|track| track.at + track.delay + track.duration))
}

/// Whether any of the sidebar's values still moves: the sidebar asks for its next frame, and a
/// long list draws every row meanwhile.
pub fn moving() -> bool {
    TRACKS.with(|t| t.borrow().moving(Instant::now()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL: Duration = times::DECK;

    #[test]
    fn a_value_seen_first_is_where_it_belongs_and_does_not_move() {
        let mut t = Tracks::default();
        let now = Instant::now();
        assert_eq!(t.at("a", 1., 1., FULL, false, now), (1., false));
        assert!(!t.moving(now));
    }

    #[test]
    fn a_new_target_moves_on_the_guideline_curve_and_turns_back_from_where_it_is_drawn() {
        let mut t = Tracks::default();
        let t0 = Instant::now();
        t.at("a", 0., 1., FULL, false, t0);
        // Opened: from 0 to 1 over 220 ms on cubic-bezier(.25, .8, .3, 1).
        assert_eq!(t.at("a", 1., 1., FULL, false, t0), (0., true));
        let mid = t0 + Duration::from_millis(66);
        let (drawn, moving) = t.at("a", 1., 1., FULL, false, mid);
        assert!(moving && (drawn - bezier(EASE, 66. / 220.)).abs() < 1e-4, "{drawn}");
        // Closed midway: it starts from where it is, in the part of the time its way back needs.
        let (back, _) = t.at("a", 0., 1., FULL, false, mid);
        assert!((back - drawn).abs() < 1e-5);
        let done = mid + FULL.mul_f32(drawn) + Duration::from_millis(1);
        assert_eq!(t.at("a", 0., 1., FULL, false, done), (0., false));
        assert!(!t.moving(done));
    }

    #[test]
    fn a_phase_holds_its_start_through_its_delay_then_moves() {
        let t0 = Instant::now();
        let track = Track { from: 10., to: 0., at: t0, delay: Duration::from_millis(380), duration: times::TRAVEL };
        assert_eq!(track.value(t0 + Duration::from_millis(379)), (10., true));
        let (mid, moving) = track.value(t0 + Duration::from_millis(380 + 130));
        assert!(moving && mid < 10. && mid > 0.);
        assert_eq!(track.value(t0 + Duration::from_millis(380 + 261)), (0., false));
    }

    #[test]
    fn under_reduce_motion_a_value_is_at_its_target_at_once() {
        let mut t = Tracks::default();
        let now = Instant::now();
        t.at("a", 0., 1., FULL, true, now);
        assert_eq!(t.at("a", 1., 1., FULL, true, now), (1., false));
        assert!(!t.moving(now));
    }
}
