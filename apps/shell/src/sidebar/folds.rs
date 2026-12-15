//! A group opening and closing (r9-sidebar: «group opens / closes 220», «chevron 220»): its rows'
//! box grows from nothing to their height, the box and the rows fade in and the rows come down
//! 4 px, over 220 ms on the guideline's curve (motion.rs `EASE`); closing, the same back; its
//! chevron turns in the same time. A change of mind midway goes back from where it is. Under
//! Reduce Motion nothing moves: the box is at its height at once and fades in 150 ms. A group
//! seen for the first time, or after a change of view, is where it is.
use super::motion::{EASE, times};
use crate::motion::bezier;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::Instant;


thread_local! {
    static FOLDS: RefCell<Folds> = RefCell::new(Folds::default());
}

/// Where a group's fold is: `open`, its rows' box (0 closed, 1 open: the share of their height
/// shown, and 4 px up for what is left); `fade`, their opacity (as `open`, but under Reduce Motion
/// the only thing that moves); `turn`, its chevron's (0 right, 1 down).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fold {
    pub open: f32,
    pub fade: f32,
    pub turn: f32,
    pub moving: bool,
    /// When it started to move (for the checks' frame by frame).
    pub since: Option<Instant>,
}

/// A group's fold now, for its state; a group whose state changed starts moving.
pub fn fold(id: &str, expanded: bool) -> Fold {
    let reduced = crate::motion::reduced_cached();
    FOLDS.with(|f| f.borrow_mut().fold(id, expanded, reduced, Instant::now()))
}

/// Whether any fold is moving (the sidebar asks for its next frame).
pub fn moving() -> bool {
    FOLDS.with(|f| f.borrow_mut().any_moving(Instant::now()))
}

#[derive(Default)]
struct Folds {
    last: HashMap<String, bool>,
    moving: HashMap<String, Motion>,
}

/// One property's transition: from a value to another, from a moment, over a time.
#[derive(Clone, Copy)]
struct Transition {
    from: f32,
    to: f32,
    at: Instant,
    duration: f32,
    curve: [f32; 4],
}

impl Transition {
    fn value(&self, now: Instant) -> (f32, bool) {
        if self.duration <= 0. {
            return (self.to, false);
        }
        let t = now.saturating_duration_since(self.at).as_secs_f32() / self.duration;
        (self.from + (self.to - self.from) * bezier(self.curve, t.min(1.)), t < 1.)
    }
}

#[derive(Clone, Copy)]
struct Motion {
    open: Transition,
    fade: Transition,
    turn: Transition,
}

impl Folds {
    /// Whether any still moves. One that has ended is let go of here: `fold` does so only
    /// when its group is asked for again, and a group gone from the list midway (another
    /// view, a filter, its last chat) would count as moving for ever.
    fn any_moving(&mut self, now: Instant) -> bool {
        self.moving.retain(|_, m| m.open.value(now).1 || m.fade.value(now).1 || m.turn.value(now).1);
        !self.moving.is_empty()
    }

    fn fold(&mut self, id: &str, expanded: bool, reduced: bool, now: Instant) -> Fold {
        let target = if expanded { 1. } else { 0. };
        let before = self.last.insert(id.to_string(), expanded);
        if before.is_some_and(|b| b != expanded) {
            // From where it is: the transition under way's value, else the other end.
            let (open, fade, turn) = match self.moving.get(id) {
                Some(m) => (m.open.value(now).0, m.fade.value(now).0, m.turn.value(now).0),
                None => (1. - target, 1. - target, 1. - target),
            };
            let full = times::GROUP.as_secs_f32();
            // A transition turned back midway takes the part of its time it has to go; under
            // Reduce Motion only the fade moves, in its own time.
            let (open_for, fade_for, turn_for) = if reduced { (0., times::QUIET.as_secs_f32(), 0.) } else { (full * (target - open).abs(), full * (target - fade).abs(), full * (target - turn).abs()) };
            let open = Transition { from: open, to: target, at: now, duration: open_for, curve: EASE };
            let fade = Transition { from: fade, to: target, at: now, duration: fade_for, curve: EASE };
            let turn = Transition { from: turn, to: target, at: now, duration: turn_for, curve: EASE };
            self.moving.insert(id.to_string(), Motion { open, fade, turn });
        }
        let Some(m) = self.moving.get(id).copied() else {
            return Fold { open: target, fade: target, turn: target, moving: false, since: None };
        };
        let ((open, a), (fade, b), (turn, c)) = (m.open.value(now), m.fade.value(now), m.turn.value(now));
        if !a && !b && !c {
            self.moving.remove(id);
        }
        if a || b || c {
            crate::motion::dump(&format!("group:{id}"), m.open.at, open);
        }
        Fold { open, fade, turn, moving: a || b || c, since: Some(m.open.at) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn rest(open: f32) -> Fold {
        Fold { open, fade: open, turn: open, moving: false, since: None }
    }

    #[test]
    fn a_group_folds_over_220_ms_on_the_guideline_curve_and_turns_back_from_where_it_is() {
        let mut f = Folds::default();
        let t0 = Instant::now();
        // Seen for the first time: where it is.
        assert_eq!(f.fold("app", true, false, t0), rest(1.));
        // Closed: from 1 to 0 on cubic-bezier(.25, .8, .3, 1), the chevron in the same time.
        let a = f.fold("app", false, false, t0);
        assert!(a.moving && a.open == 1.);
        let mid = f.fold("app", false, false, t0 + Duration::from_millis(73));
        assert!((mid.open - (1. - bezier(EASE, 73. / 220.))).abs() < 1e-3 && (mid.turn - mid.open).abs() < 1e-4, "{mid:?}");
        // Opened again midway: back up from where it was, in the part of the time left to it.
        let back = f.fold("app", true, false, t0 + Duration::from_millis(73));
        assert!((back.open - mid.open).abs() < 1e-4, "{back:?} {mid:?}");
        let done = f.fold("app", true, false, t0 + Duration::from_millis(73 + 220));
        assert_eq!(Fold { since: None, ..done }, rest(1.));
        assert!(f.moving.is_empty());
    }

    #[test]
    fn under_reduce_motion_a_group_is_at_its_height_at_once_and_fades() {
        let mut f = Folds::default();
        let t0 = Instant::now();
        f.fold("app", true, true, t0);
        let a = f.fold("app", false, true, t0 + Duration::from_millis(1));
        assert!(a.open == 0. && a.turn == 0. && a.fade == 1. && a.moving, "{a:?}");
        let late = f.fold("app", false, true, t0 + Duration::from_millis(152));
        assert_eq!(Fold { since: None, ..late }, rest(0.));
    }

    #[test]
    fn a_fold_whose_group_left_the_list_stops_moving_when_it_ends() {
        let mut f = Folds::default();
        let t0 = Instant::now();
        f.fold("app", true, false, t0);
        f.fold("app", false, false, t0);
        // The group is not asked for again: still moving midway, done past its 220 ms.
        assert!(f.any_moving(t0 + Duration::from_millis(100)));
        assert!(!f.any_moving(t0 + Duration::from_millis(221)));
        assert!(f.moving.is_empty());
        // Shown again, it is where its state puts it.
        assert_eq!(f.fold("app", false, false, t0 + Duration::from_millis(300)), rest(0.));
    }
}
