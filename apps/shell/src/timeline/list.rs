//! The native timeline's list: blocks one under the other, each known by a key of its own
//! (an item's identity, never an index), placed by their heights, and the scroll over them
//! as the web timeline moves it (apps/renderer/src/Transcript.tsx, timelinePaging.tsx).
//!
//! - **Follow the tail.** The view is pinned to the end until the reader's own hand moves it
//!   up (a wheel, a key, a drag within 400 ms before); back within 100 px of the end it is
//!   pinned again. Pinned on a live window, new blocks land at the end at once; while a turn
//!   streams (and 700 ms after) the view glides there frame by frame at the stream's own
//!   pace (`follow`), as the web's rAF loop does. That glide is the list's own way, not the
//!   view being moved: what waits for the view to be still (the islands' pool) asks `stirred`,
//!   which leaves it out.
//! - **Hold still.** A block that changes height while wholly above the view moves the view
//!   by as much (tanstack's `shouldAdjustScrollPositionOnItemSizeChange`), and blocks coming
//!   or going above the view (a page prepended, a window slid) leave the block being read
//!   where it was (`replace` notes it by key before and finds it after): nothing read moves.
//! - **The end.** At the end within 24 px, or pinned while following, is "at the end": the
//!   fade into the composer and the button back to the latest are hidden.
//! - **Paging.** Within max(1,200 px, 1.5 views) of an end that has more, a page is asked for;
//!   earlier records further ahead, max(2,400 px, 3 views) and as far again as the reader's
//!   momentum will carry them, so a fling rarely reaches the top while they arrive; with both
//!   ends in reach, the way the reader is going wins.
//! - **The edge.** Two fingers past an end pull the content with a resistance (AppKit's
//!   rubber band), and it springs back once they let go or the momentum ends, as a page does.
//!   Momentum running into the top while earlier records are still to come stops there,
//!   without a bounce (the top is not the beginning): what arrives above holds what is read,
//!   and the momentum still coming carries on into it.
//!
//! Pure: no GPUI, time given as milliseconds, so it is tested here.
use std::collections::HashMap;

/// `.runtime-timeline`'s padding: 26 px above the rows, 18 below.
pub const PAD_TOP: f32 = 26.;
pub const PAD_BOTTOM: f32 = 18.;
/// `.history-edge`: 28 px over the rows while earlier records exist.
pub const HISTORY_EDGE: f32 = 28.;
/// At the end within this, the view is at its end (`measureEnd`).
pub const END: f32 = 24.;
/// Back within this of the end, the view follows the tail again (`onScroll`).
pub const REPIN: f32 = 100.;
/// The reader's hand counts this long after a wheel, a key or a touch.
pub const READING_MS: f64 = 400.;
/// No momentum for this long after the fingers let go: AppKit's has ended (it sends no end of
/// its own as a move).
const MOMENTUM_GONE_MS: f64 = 120.;
/// After a turn ends the view still follows this long: the work log folds, cards arrive.
pub const FOLLOW_AFTER_MS: f64 = 700.;
/// The view still counts as scrolled by the reader's hand this long after a key, a wheel of
/// lines or the scroll bar moved it (`scrolling`): its next step comes within it.
pub const SCROLLING_MS: f64 = 150.;

/// One block of the list.
#[derive(Clone, Debug)]
pub struct Item<T> {
    pub key: String,
    /// Space above it, from the block before (or the list's top).
    pub gap: f32,
    pub height: f32,
    /// Its top in the content, from the gaps and heights before it.
    pub y: f32,
    pub data: T,
}

impl<T> Item<T> {
    pub fn new(key: impl Into<String>, gap: f32, height: f32, data: T) -> Self {
        Item { key: key.into(), gap, height, y: 0., data }
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Older,
    Newer,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Touch {
    /// No two fingers on the trackpad.
    Off,
    /// Fingers down.
    Touching,
    /// Let go: AppKit's momentum is still arriving.
    Coasting,
}

pub struct List<T> {
    pub items: Vec<Item<T>>,
    index: HashMap<String, usize>,
    /// Space above the first block (the timeline's padding and the history's edge).
    pub top_pad: f32,
    pub content: f32,
    pub viewport: f32,
    /// The content's y at the view's top, within [0, max].
    pub scroll: f32,
    /// Pulled past an end: negative above the top, positive past the end.
    pub over: f32,
    over_speed: f32,
    pub pinned: bool,
    /// A turn streams (or did, 700 ms ago): the view glides to the end.
    pub following: bool,
    /// The window holds the live tail.
    pub live: bool,
    /// When the reader's hand last moved the view.
    reading: f64,
    /// The way the reader last went: up is true.
    up: bool,
    touch: Touch,
    /// When two fingers last moved it, their momentum included.
    last_wheel: f64,
    /// How far up the fingers have taken the view since they touched (slow fingers move it
    /// by less than a point an event).
    climb: f32,
    /// The follow loop's own: the content's height at its last frame, its speed (px/s), when.
    follow_height: f32,
    follow_speed: f32,
    last_frame: Option<f64>,
    /// Where the view was when `stirred` last found it moved; the follow's steps carry it along.
    rest: f32,
    /// The view moved since this was last read (for paging and the bookkeeping that follows).
    pub moved: bool,
    /// Earlier records are still to come above the first block: the top is not the beginning.
    pub more_above: bool,
    /// The view's recent places under the reader's hand (ms, scroll), for its speed.
    samples: Vec<(f64, f32)>,
    /// How far the view's top moved by the reader's hand and the list's own motions (its edge's
    /// spring, the follow) since this was last taken: what moved besides is drift (the checks).
    pub input: f32,
    /// Moves each time the blocks are replaced (`replace`): what was read of each block by its
    /// place in the list holds only while it has not.
    pub revision: u64,
}

impl<T> Default for List<T> {
    fn default() -> Self {
        List {
            items: Vec::new(),
            index: HashMap::new(),
            top_pad: PAD_TOP,
            content: PAD_TOP + PAD_BOTTOM,
            viewport: 0.,
            scroll: 0.,
            over: 0.,
            over_speed: 0.,
            pinned: true,
            following: false,
            live: true,
            reading: f64::NEG_INFINITY,
            up: false,
            touch: Touch::Off,
            last_wheel: f64::NEG_INFINITY,
            climb: 0.,
            follow_height: -1.,
            follow_speed: 0.,
            last_frame: None,
            rest: 0.,
            moved: false,
            more_above: false,
            samples: Vec::new(),
            input: 0.,
            revision: 0,
        }
    }
}

/// AppKit's rubber band: how far content pulled `x` past its edge shows, in a view `d` tall.
pub fn rubber(x: f32, d: f32) -> f32 {
    let d = d.max(1.);
    let c = 0.55;
    x.signum() * (1. - 1. / (x.abs() * c / d + 1.)) * d
}

/// Its inverse: the pull that shows `y`.
fn unrubber(y: f32, d: f32) -> f32 {
    let d = d.max(1.);
    let c = 0.55;
    let k = (y.abs() / d).min(0.999);
    y.signum() * (1. / (1. - k) - 1.) * d / c
}

impl<T> List<T> {
    pub fn max(&self) -> f32 {
        (self.content - self.viewport).max(0.)
    }

    pub fn get(&self, key: &str) -> Option<&Item<T>> {
        self.index.get(key).map(|&i| &self.items[i])
    }

    pub fn position(&self, key: &str) -> Option<usize> {
        self.index.get(key).copied()
    }

    /// Places every block from the gaps and heights; the content's height follows.
    pub fn place(&mut self) {
        let mut y = self.top_pad;
        for item in &mut self.items {
            y += item.gap;
            item.y = y;
            y += item.height;
        }
        self.content = y + PAD_BOTTOM;
    }

    fn reindex(&mut self) {
        self.index = self.items.iter().enumerate().map(|(i, item)| (item.key.clone(), i)).collect();
    }

    /// The first block at least partly in view, and how far its top is above the view's top.
    pub fn anchor(&self) -> Option<(String, f32)> {
        let i = self.items.partition_point(|item| item.bottom() <= self.scroll);
        let item = self.items.get(i)?;
        Some((item.key.clone(), self.scroll - item.y))
    }

    /// Whether the view holds a block still rather than the tail.
    /// What is read stays where it is: off the live tail, or with the reader's hand on it (the
    /// fingers or their momentum: nothing moves under them).
    pub fn holds_position(&self) -> bool {
        !(self.pinned && self.live) || self.touch != Touch::Off
    }

    /// New blocks for the list. What the reader is looking at stays where it was, unless the
    /// view follows the live tail; then the end stays the end.
    pub fn replace(&mut self, items: Vec<Item<T>>, top_pad: f32) {
        let held = self.holds_position().then(|| self.anchor()).flatten();
        self.items = items;
        self.revision += 1;
        self.top_pad = top_pad;
        self.reindex();
        self.place();
        match held.and_then(|(key, offset)| self.get(&key).map(|item| item.y + offset)) {
            Some(scroll) => self.scroll = scroll.clamp(0., self.max()),
            // Following a stream, the loop glides there; otherwise new blocks land at once.
            None if !self.holds_position() && !self.following => self.scroll = self.max(),
            None => self.scroll = self.scroll.clamp(0., self.max()),
        }
    }

    /// A block's height is known now (laid out) or changed (it grew while streaming). The view
    /// moves with it only if it is wholly above the view.
    pub fn set_height(&mut self, i: usize, height: f32) {
        let item = &mut self.items[i];
        let delta = height - item.height;
        if delta == 0. {
            return;
        }
        let above = item.bottom() <= self.scroll && self.scroll > 0.;
        item.height = height;
        let mut y = item.bottom();
        for item in &mut self.items[i + 1..] {
            y += item.gap;
            item.y = y;
            y += item.height;
        }
        self.content = self.items.last().map_or(self.top_pad, |l| l.bottom()) + PAD_BOTTOM;
        if above {
            self.scroll += delta;
        }
        if self.pinned && self.live && !self.following && self.touch == Touch::Off {
            self.scroll = self.max();
        }
        self.scroll = self.scroll.clamp(0., self.max());
    }

    /// The gap above a block changed (margins collapsing between an answer's pieces).
    pub fn set_gap(&mut self, i: usize, gap: f32) {
        if self.items[i].gap == gap {
            return;
        }
        let above = self.items[i].y <= self.scroll && self.scroll > 0.;
        let delta = gap - self.items[i].gap;
        self.items[i].gap = gap;
        self.place();
        if above {
            self.scroll += delta;
        }
        self.scroll = self.scroll.clamp(0., self.max());
    }

    /// The view's height changed (the composer grew or shrank under it): as Composer.tsx keeps
    /// the timeline, at its end if it was within 100 px of it, else where it was read from.
    pub fn set_viewport(&mut self, height: f32) {
        if self.viewport == height {
            return;
        }
        let near = self.viewport > 0. && self.content - self.scroll - self.viewport < REPIN;
        let at_end = (self.pinned && self.live) || near;
        self.viewport = height;
        self.scroll = if at_end { self.max() } else { self.scroll.clamp(0., self.max()) };
        // Put at its end, it follows the tail again, as the page's scroll event pins it there
        // (`onScroll`): left unpinned, the view sat at the end and did not follow the answer.
        if near {
            self.pinned = true;
        }
    }

    /// Blocks within `[from, to)` of the content, as a range of indices.
    pub fn visible(&self, from: f32, to: f32) -> std::ops::Range<usize> {
        let a = self.items.partition_point(|item| item.bottom() < from);
        let b = self.items.partition_point(|item| item.y < to);
        a..b.max(a)
    }

    /// Where the view's top is drawn, the rubber band included.
    pub fn shown(&self) -> f32 {
        self.scroll + self.over
    }

    /// At the end, or following a stream there.
    pub fn at_end(&self) -> bool {
        // Not placed yet, or shorter than the view: nothing to go back to.
        self.viewport <= 0. || self.content - self.scroll - self.viewport < END || (self.pinned && self.following)
    }

    /// The reader's hand: a key or a drag counts as reading for a moment.
    pub fn read(&mut self, now: f64) {
        self.reading = now;
    }

    /// When the reader's hand last moved the view (fingers, a wheel, a key, a drag).
    pub fn read_at(&self) -> f64 {
        self.reading
    }

    /// Whether the reader's hand moves the view now: fingers on the trackpad or their momentum,
    /// or a key, a wheel of lines, the scroll bar or a drag within `SCROLLING_MS`. The blocks it
    /// brings near the view are then laid out within a frame's share (native.rs `step_front`).
    pub fn scrolling(&self, now: f64) -> bool {
        self.touch != Touch::Off || now - self.reading < SCROLLING_MS
    }

    /// The way the reader last moved the view: up (towards the beginning) is true.
    pub fn heading_up(&self) -> bool {
        self.up
    }

    /// Moves the view by `dy` (positive: towards the end) as the reader's hand does.
    fn moved_by(&mut self, before: f32, now: f64) {
        let moved = self.note_move(before);
        // Only the reader scrolls up, and going up lets the tail go at once, even near the end (a
        // stream would pull the reader back); growth below the view never unpins it. Back near
        // the end, the tail again.
        if moved < -1. && now - self.reading < READING_MS {
            self.pinned = false;
        } else if self.content - self.scroll - self.viewport < REPIN {
            self.pinned = true;
        }
    }

    /// How far the view moved since `before`, noted: the way it went, that it moved.
    fn note_move(&mut self, before: f32) -> f32 {
        let moved = self.scroll - before;
        if moved.abs() > 1. {
            self.up = moved < 0.;
        }
        if moved != 0. {
            self.moved = true;
        }
        moved
    }

    /// Scrolls by the reader's hand (a key, the scroll bar, a wheel of lines): no rubber band.
    pub fn scroll_by(&mut self, dy: f32, now: f64) {
        self.reading = now;
        let before = self.scroll;
        let shown = self.shown();
        self.scroll = (self.scroll + dy).clamp(0., self.max());
        self.over = 0.;
        self.input += self.shown() - shown;
        self.moved_by(before, now);
    }

    /// Scrolls to a place, as code does (the button, a restored position).
    pub fn scroll_to(&mut self, y: f32) {
        let shown = self.shown();
        self.scroll = y.clamp(0., self.max());
        self.over = 0.;
        self.moved = true;
        self.input += self.shown() - shown;
    }

    /// Scrolls to a place a search found (find.rs), as `scroll_to`: away from the end the tail is
    /// let go, as when the reader goes up (a stream would pull the view back from what was
    /// found); at the end it is kept.
    pub fn reveal(&mut self, y: f32) {
        self.scroll_to(y);
        self.pinned = self.content - self.scroll - self.viewport < REPIN;
    }

    /// Two fingers on the trackpad: `phase` as GPUI gives it (momentum arrives as moves after
    /// the end), `dy` towards the end.
    pub fn wheel(&mut self, phase: gpui::TouchPhase, dy: f32, now: f64) {
        self.reading = now;
        self.last_wheel = now;
        match phase {
            gpui::TouchPhase::Started => {
                self.touch = Touch::Touching;
                self.over_speed = 0.;
                self.climb = 0.;
            }
            gpui::TouchPhase::Ended => {
                self.touch = Touch::Coasting;
                return;
            }
            gpui::TouchPhase::Moved => {}
        }
        let before = self.scroll;
        let shown = self.shown();
        let max = self.max();
        let d = self.viewport;
        // Where the fingers would have it, the pull past the edge undone first.
        let pulled = if self.over != 0. { unrubber(self.over, d) } else { 0. };
        let raw = self.scroll + pulled + dy;
        if self.touch == Touch::Coasting && self.over == 0. && raw < 0. && self.more_above {
            // Momentum at a top that is not the beginning: it stops there, no bounce; the
            // records on their way land above and what is still coming carries on into them.
            self.scroll = 0.;
        } else if self.touch == Touch::Coasting && self.over == 0. && (raw < 0. || raw > max) {
            // Momentum running into an end: a short bounce, then back.
            let past = if raw < 0. { raw } else { raw - max };
            self.scroll = raw.clamp(0., max);
            self.over = rubber(past, d).clamp(-d * 0.12, d * 0.12);
        } else if self.touch == Touch::Coasting && self.over != 0. {
            // Momentum past the edge pulls a little further, much damped; the spring wins.
            self.over = (self.over + dy * 0.1).clamp(-d * 0.12, d * 0.12);
        } else if raw < 0. {
            self.scroll = 0.;
            self.over = rubber(raw, d);
        } else if raw > max {
            self.scroll = max;
            self.over = rubber(raw - max, d);
        } else {
            self.scroll = raw;
            self.over = 0.;
        }
        self.samples.push((now, self.scroll));
        self.samples.retain(|(t, _)| now - *t <= 80.);
        self.input += self.shown() - shown;
        // Two fingers are the reader's deliberate hand: going up lets the tail go at once, even
        // near the end (a stream would pull the reader back otherwise); going down to near the
        // end takes it again. Pulled past the end, the view does not move: nothing changes.
        let moved = self.note_move(before);
        self.climb = (self.climb - moved).max(0.);
        if self.climb > 1. {
            self.pinned = false;
        } else if moved > 0. && self.content - self.scroll - self.viewport < REPIN {
            self.pinned = true;
        }
    }

    /// How fast the reader's hand moves the view now, px/ms (negative: towards the top); none
    /// once it has been still for 80 ms.
    pub fn speed(&self, now: f64) -> f32 {
        let recent: Vec<&(f64, f32)> = self.samples.iter().filter(|(t, _)| now - *t <= 80.).collect();
        match (recent.first(), recent.last()) {
            (Some(a), Some(b)) if b.0 - a.0 >= 8. => (b.1 - a.1) / (b.0 - a.0) as f32,
            _ => 0.,
        }
    }

    /// Whether a frame is wanted: the edge springing back, or the view gliding to the end.
    pub fn animating(&self) -> bool {
        (self.over != 0. && self.touch != Touch::Touching)
            || self.touch == Touch::Coasting
            || (self.following && self.live && self.pinned && self.touch == Touch::Off && self.max() - self.scroll > 0.5)
    }

    /// One display frame at `now`.
    pub fn frame(&mut self, now: f64) {
        let shown = self.shown();
        self.frame_motion(now);
        self.input += self.shown() - shown;
    }

    fn frame_motion(&mut self, now: f64) {
        let elapsed = self.last_frame.map_or(16., |t| (now - t).clamp(0., 64.)) as f32;
        self.last_frame = Some(now);
        // The momentum has stopped coming: the hand is off.
        if self.touch == Touch::Coasting && self.over == 0. && now - self.last_wheel > MOMENTUM_GONE_MS {
            self.touch = Touch::Off;
        }
        // The edge springs back once the fingers are off (critically damped, about 0.3 s).
        if self.over != 0. && self.touch != Touch::Touching {
            let k: f32 = 180.;
            let c = 2. * k.sqrt();
            let dt = elapsed / 1000.;
            let mut x = self.over;
            let mut v = self.over_speed;
            // Small steps keep the spring stable over a long frame.
            let steps = (dt / 0.004).ceil().max(1.) as usize;
            let h = dt / steps as f32;
            for _ in 0..steps {
                let a = -k * x - c * v;
                v += a * h;
                x += v * h;
            }
            if x.abs() < 0.3 && v.abs() < 20. {
                x = 0.;
                v = 0.;
                if self.touch == Touch::Coasting {
                    self.touch = Touch::Off;
                }
            }
            self.over = x;
            self.over_speed = v;
        }
        // Following a stream: at the stream's pace, gliding only through what lands at once; never
        // while the reader's hand (fingers or momentum) moves the view: it governs then.
        if self.following && self.live && self.pinned && self.touch == Touch::Off {
            let grown = if self.follow_height < 0. { 0. } else { (self.content - self.follow_height).max(0.) };
            self.follow_height = self.content;
            self.follow_speed += (grown * 1000. / elapsed.max(1.) - self.follow_speed) * (1. - (-elapsed / 250.).exp());
            let gap = self.max() - self.scroll;
            if gap > 0.5 {
                let step = if gap > self.viewport { gap } else { gap.min(self.follow_speed * elapsed / 1000. + (gap * (1. - (-elapsed / 90.).exp())).max(elapsed * 0.06)) };
                self.scroll += step;
                // The list's own way to the end, not the view being moved (`stirred`).
                self.rest += step;
                self.moved = true;
            }
        } else {
            self.follow_height = -1.;
        }
    }

    /// Whether the view moved since this was last asked (once a frame), the follow's own steps
    /// left out: the reader's hand (two fingers and their momentum, a key, the scroll bar), the
    /// edge pulled or springing back, a jump, content landing at once. What waits for the view
    /// to be still asks this: a stream followed to its end is not the view being moved, however
    /// long the turn runs.
    pub fn stirred(&mut self) -> bool {
        let moved = (self.scroll - self.rest).abs() > 0.5 || self.over != 0.;
        if moved {
            self.rest = self.scroll;
        }
        moved
    }

    /// The end the view should read next, if any: within reach of an end that has more.
    /// Earlier records are read further ahead, and as far again as the momentum the view has
    /// now would carry it (AppKit's: about its speed times 325 ms).
    pub fn wants(&self, older: bool, newer: bool, now: f64) -> Option<Page> {
        if self.viewport <= 0. {
            return None;
        }
        let reach = (1200f32).max(self.viewport * 1.5);
        let coast = (-self.speed(now)).max(0.) * 325.;
        let near_top = self.scroll < (2400f32).max(self.viewport * 3.) + coast;
        let near_end = self.content - self.scroll - self.viewport < reach;
        let can_older = near_top && older;
        let can_newer = near_end && newer;
        if can_older && (!can_newer || self.up) {
            Some(Page::Older)
        } else if can_newer {
            Some(Page::Newer)
        } else {
            None
        }
    }

    /// Back to the end, pinned.
    pub fn jump_to_end(&mut self) {
        self.pinned = true;
        self.scroll_to(self.max());
    }

    /// The approximate bytes the list holds beyond its data, for the budget.
    pub fn bytes(&self) -> usize {
        self.items.iter().map(|i| i.key.len() + 64).sum()
    }
}

/// With no fingers known to be down, a wheel still for this long has ended its gesture: the
/// next move begins another (a wheel that tells no touch). With fingers down a gesture goes on
/// through their pauses, but not for longer than `WHEEL_HELD_MS` without a move: their letting
/// go may never have been told (the pointer left the list meanwhile).
const WHEEL_PAUSE_MS: f64 = 200.;
const WHEEL_HELD_MS: f64 = 2000.;

/// Whose a gesture of two fingers is, between the list and a scroller inside one of its rows
/// (a group's list, an output), as a page latches a scroll: its first move says, by whether the
/// row's scroller can go that way, and that holds until the fingers and their momentum are
/// done. A scroller that reaches its end under the fingers does not hand the rest to the list.
#[derive(Clone, Copy, Debug, Default)]
pub struct Latch {
    /// Said by the gesture's first move: the row's scroller (true), or the list.
    row: Option<bool>,
    touching: bool,
    last: f64,
}

impl Latch {
    /// One event of the fingers at `now`, moving `dy`. `scroll_row` moves the scroller under
    /// them by it and says whether it could. True when the event is the row's: taken by its
    /// scroller, or let fall at its end. False when it is the list's.
    pub fn row(&mut self, phase: gpui::TouchPhase, dy: f32, now: f64, scroll_row: impl FnOnce() -> bool) -> bool {
        let pause = if self.touching { WHEEL_HELD_MS } else { WHEEL_PAUSE_MS };
        if matches!(phase, gpui::TouchPhase::Started) || now - self.last > pause {
            self.row = None;
        }
        match phase {
            gpui::TouchPhase::Started => self.touching = true,
            gpui::TouchPhase::Ended => self.touching = false,
            gpui::TouchPhase::Moved => {}
        }
        self.last = now;
        let moves = dy != 0. && !matches!(phase, gpui::TouchPhase::Ended);
        match self.row {
            None if moves => {
                let took = scroll_row();
                self.row = Some(took);
                took
            }
            Some(true) => {
                if moves {
                    scroll_row();
                }
                true
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(heights: &[f32]) -> List<()> {
        let mut l = List::default();
        l.viewport = 300.;
        let items = heights.iter().enumerate().map(|(i, h)| Item::new(format!("b{i}"), 0., *h, ())).collect();
        l.replace(items, PAD_TOP);
        l
    }

    #[test]
    fn a_pinned_list_stays_at_its_end() {
        let mut l = list(&[200., 200., 200.]);
        assert_eq!(l.content, 26. + 600. + 18.);
        assert_eq!(l.scroll, l.max());
        let n = l.items.len();
        l.set_height(n - 1, 400.);
        assert_eq!(l.scroll, l.max());
        assert!(l.at_end());
    }

    #[test]
    fn growth_above_the_view_does_not_move_what_is_read() {
        let mut l = list(&[200., 200., 200., 200.]);
        l.read(0.);
        l.scroll_by(-500., 0.);
        assert!(!l.pinned);
        let (key, offset) = l.anchor().unwrap();
        l.set_height(0, 260.);
        let (key2, offset2) = l.anchor().unwrap();
        assert_eq!((key, offset), (key2, offset2));
        // Growth below the view moves nothing.
        let before = l.scroll;
        l.set_height(3, 300.);
        assert_eq!(l.scroll, before);
    }

    /// The reader's hand moving the view (what lays out the blocks near it within a frame's
    /// share): two fingers and their momentum, or a step of a key or the scroll bar a moment ago;
    /// the follow's own glide is not it. Each replacement of the blocks moves `revision`.
    #[test]
    fn the_view_is_scrolled_while_the_hand_moves_it_and_a_moment_after() {
        let mut l = list(&[400., 400., 400., 400.]);
        let blocks = l.revision;
        assert!(!l.scrolling(10_000.));
        l.wheel(gpui::TouchPhase::Started, 0., 10_000.);
        l.wheel(gpui::TouchPhase::Moved, -40., 10_008.);
        assert!(l.scrolling(10_500.) && l.heading_up(), "fingers on it, going up");
        l.wheel(gpui::TouchPhase::Ended, 0., 10_016.);
        assert!(l.scrolling(10_100.), "their momentum");
        l.frame(10_200.);
        assert!(!l.scrolling(10_200.), "the momentum gone");
        l.scroll_by(120., 20_000.);
        assert!(l.scrolling(20_000. + SCROLLING_MS - 1.) && !l.heading_up());
        assert!(!l.scrolling(20_000. + SCROLLING_MS));
        assert_eq!(l.revision, blocks);
        l.replace((0..2).map(|i| Item::new(format!("b{i}"), 0., 400., ())).collect(), PAD_TOP);
        assert_eq!(l.revision, blocks + 1);
    }

    #[test]
    fn a_page_prepended_keeps_the_block_being_read() {
        let mut l = list(&[200., 200., 200., 200.]);
        l.read(0.);
        l.scroll_by(-400., 0.);
        let (key, offset) = l.anchor().unwrap();
        let mut items: Vec<Item<()>> = (0..3).map(|i| Item::new(format!("old{i}"), 0., 150., ())).collect();
        items.extend((0..4).map(|i| Item::new(format!("b{i}"), 0., 200., ())));
        l.replace(items, PAD_TOP + HISTORY_EDGE);
        assert_eq!(l.anchor().unwrap(), (key, offset));
    }

    #[test]
    fn the_reader_unpins_by_scrolling_up_and_pins_back_near_the_end() {
        let mut l = list(&[400., 400., 400.]);
        l.read(0.);
        // Up by hand lets the tail go at once, within 100 px of the end too.
        l.scroll_by(-30., 0.);
        assert!(!l.pinned);
        l.scroll_by(-200., 10.);
        assert!(!l.pinned);
        assert!(!l.at_end());
        l.scroll_by(180., 20.);
        assert!(l.pinned);
        // Moved up by code with no hand on it: still pinned.
        let mut l = list(&[400., 400., 400.]);
        l.scroll_to(0.);
        l.moved_by(l.max(), 10_000.);
        assert!(l.pinned);
    }

    #[test]
    fn following_glides_at_the_streams_pace() {
        let mut l = list(&[400., 400.]);
        l.following = true;
        let mut t = 0.;
        for _ in 0..30 {
            t += 16.;
            let n = l.items.len();
            let h = l.items[n - 1].height + 8.;
            // Growth while following does not jump: the loop glides.
            l.following = true;
            l.set_height(n - 1, h);
            l.frame(t);
        }
        assert!(l.max() - l.scroll < 30., "{} behind", l.max() - l.scroll);
        assert!(l.at_end());
    }

    #[test]
    fn the_edge_pulls_and_springs_back() {
        let mut l = list(&[400., 400.]);
        l.scroll_to(0.);
        l.wheel(gpui::TouchPhase::Started, 0., 0.);
        l.wheel(gpui::TouchPhase::Moved, -100., 1.);
        assert!(l.over < 0. && l.over > -100.);
        assert_eq!(l.scroll, 0.);
        l.wheel(gpui::TouchPhase::Ended, 0., 2.);
        let mut t = 2.;
        for _ in 0..60 {
            t += 16.;
            l.frame(t);
        }
        assert_eq!(l.over, 0.);
    }

    #[test]
    fn pages_are_asked_near_an_end() {
        let mut l = list(&[1000.; 6]);
        assert_eq!(l.wants(true, false, 0.), None);
        l.read(0.);
        l.scroll_by(-3500., 0.);
        // 2,244 px from the top: within 2,400.
        assert_eq!(l.wants(true, false, 0.), Some(Page::Older));
        assert_eq!(l.wants(false, true, 0.), None);
    }

    #[test]
    fn a_fling_reads_as_far_ahead_as_it_will_carry() {
        let mut l = list(&[1000.; 12]);
        l.read(0.);
        l.scroll_by(-5000., 0.);
        // 7,000 px from the top, still: nothing yet.
        assert!(l.scroll > 6000.);
        assert_eq!(l.wants(true, false, 0.), None);
        // Flung up at 20 px/ms: it will carry 6,500 px further.
        l.wheel(gpui::TouchPhase::Started, 0., 100.);
        let mut t = 100.;
        for _ in 0..8 {
            t += 8.;
            l.wheel(gpui::TouchPhase::Moved, -160., t);
        }
        assert!(l.speed(t) < -15.);
        assert_eq!(l.wants(true, false, t), Some(Page::Older));
    }

    #[test]
    fn momentum_stops_at_a_top_still_loading_and_carries_on_into_what_lands() {
        let mut l = list(&[200., 200., 200., 200.]);
        l.more_above = true;
        l.read(0.);
        l.scroll_by(-300., 0.);
        l.wheel(gpui::TouchPhase::Started, 0., 1.);
        l.wheel(gpui::TouchPhase::Moved, -100., 2.);
        l.wheel(gpui::TouchPhase::Ended, 0., 3.);
        // The momentum reaches the top: it stops there, no bounce.
        l.wheel(gpui::TouchPhase::Moved, -200., 10.);
        assert_eq!((l.scroll, l.over), (0., 0.));
        let at = |l: &List<()>| l.get("b0").unwrap().y - l.shown();
        let read = at(&l);
        // A page lands above: what was read stays where it shows, the scroll grows by what came.
        let mut items: Vec<Item<()>> = (0..5).map(|i| Item::new(format!("old{i}"), 0., 300., ())).collect();
        items.extend((0..4).map(|i| Item::new(format!("b{i}"), 0., 200., ())));
        l.replace(items, PAD_TOP + HISTORY_EDGE);
        assert_eq!(at(&l), read);
        let landed = l.scroll;
        assert!(landed >= 1500.);
        // The momentum still coming carries on into it.
        l.wheel(gpui::TouchPhase::Moved, -40., 18.);
        assert_eq!(l.scroll, landed - 40.);
        assert_eq!(l.over, 0.);
        // At the real beginning it bounces.
        l.more_above = false;
        l.scroll_to(0.);
        l.wheel(gpui::TouchPhase::Moved, -40., 26.);
        assert!(l.over < 0.);
    }

    /// A stream growing the last block by 8 px a frame for `frames` frames from `t`.
    fn stream(l: &mut List<()>, t: &mut f64, frames: usize) {
        for _ in 0..frames {
            *t += 16.;
            let n = l.items.len();
            let h = l.items[n - 1].height + 8.;
            l.set_height(n - 1, h);
            l.frame(*t);
        }
    }

    #[test]
    fn the_hand_governs_while_it_is_on_the_trackpad_and_the_follow_waits_for_it() {
        let mut l = list(&[400., 400., 400.]);
        l.following = true;
        let mut t = 0.;
        stream(&mut l, &mut t, 10);
        assert!(l.pinned && l.max() - l.scroll < 40.);
        // Fingers down at the end, still: what streams in waits below, nothing moves under them.
        l.wheel(gpui::TouchPhase::Started, 0., t);
        let held = l.scroll;
        stream(&mut l, &mut t, 10);
        assert_eq!(l.scroll, held);
        // Let go at the end, the momentum over: the follow takes the view to the end again.
        l.wheel(gpui::TouchPhase::Ended, 0., t);
        stream(&mut l, &mut t, 40);
        assert!(l.pinned);
        assert!(l.max() - l.scroll < 40., "{} behind", l.max() - l.scroll);
    }

    #[test]
    fn pulling_up_during_a_stream_lets_the_tail_go_at_once_and_coming_back_takes_it_again() {
        let mut l = list(&[400., 400., 400.]);
        l.following = true;
        let mut t = 0.;
        stream(&mut l, &mut t, 10);
        l.wheel(gpui::TouchPhase::Started, 0., t);
        t += 16.;
        l.wheel(gpui::TouchPhase::Moved, -30., t);
        assert!(!l.pinned, "30 px up by hand reads, it does not stay on the tail");
        l.wheel(gpui::TouchPhase::Ended, 0., t);
        let read = l.scroll;
        stream(&mut l, &mut t, 40);
        assert_eq!(l.scroll, read, "the stream does not pull the reader back");
        // Down again by hand to near the end: the tail again.
        l.wheel(gpui::TouchPhase::Started, 0., t);
        t += 16.;
        l.wheel(gpui::TouchPhase::Moved, l.max() - l.scroll - 20., t);
        assert!(l.pinned);
        l.wheel(gpui::TouchPhase::Ended, 0., t);
        stream(&mut l, &mut t, 40);
        assert!(l.max() - l.scroll < 40.);
    }

    #[test]
    fn the_edge_pulled_during_a_stream_springs_back_without_the_follow_pulling_against_it() {
        let mut l = list(&[400., 400., 400.]);
        l.following = true;
        let mut t = 0.;
        stream(&mut l, &mut t, 10);
        l.wheel(gpui::TouchPhase::Started, 0., t);
        t += 16.;
        l.wheel(gpui::TouchPhase::Moved, 120., t);
        assert!(l.over > 0.);
        let shown = l.shown();
        stream(&mut l, &mut t, 5);
        assert_eq!(l.shown(), shown, "under the fingers the view stays where they hold it");
        l.wheel(gpui::TouchPhase::Ended, 0., t);
        // Let go: the spring takes the edge back and the follow then the end, never back up.
        let mut last = l.shown();
        let mut down = 0;
        for _ in 0..60 {
            stream(&mut l, &mut t, 1);
            if l.shown() < last - 0.5 {
                down += 1;
            }
            last = l.shown();
        }
        assert!(down <= 25, "the view went back up {down} frames (only the spring's way back)");
        assert_eq!(l.over, 0.);
        assert!(l.max() - l.scroll < 40.);
    }

    #[test]
    fn a_stream_followed_is_not_the_view_moved_and_the_hand_is() {
        let mut l = list(&[400., 400., 400.]);
        assert!(l.stirred(), "the blocks landed: the view went to its end");
        assert!(!l.stirred());
        // A turn streams and the view glides after it, frame after frame: never moved.
        l.following = true;
        let mut t = 0.;
        let from = l.scroll;
        for _ in 0..60 {
            stream(&mut l, &mut t, 1);
            assert!(!l.stirred(), "at {t} ms the follow counted as a move");
        }
        assert!(l.scroll > from + 400., "it did follow: {} px", l.scroll - from);
        // Two fingers up while it streams: the reader's hand moves the view.
        l.wheel(gpui::TouchPhase::Started, 0., t);
        l.wheel(gpui::TouchPhase::Moved, -40., t + 8.);
        assert!(l.stirred());
        l.wheel(gpui::TouchPhase::Ended, 0., t + 16.);
        stream(&mut l, &mut t, 20);
        assert!(!l.stirred(), "let go and read from there: still, the stream going on below");
        // A key towards the end takes the tail again: the key's move counts, the follow after it not.
        l.scroll_by(l.max() - l.scroll - 20., t);
        assert!(l.pinned && l.stirred());
        stream(&mut l, &mut t, 20);
        assert!(!l.stirred());
    }

    #[test]
    fn the_edge_springing_back_and_content_landing_at_once_move_the_view() {
        let mut l = list(&[400., 400.]);
        l.stirred();
        // Pulled past the end and let go: moved for as long as the spring runs.
        l.wheel(gpui::TouchPhase::Started, 0., 0.);
        l.wheel(gpui::TouchPhase::Moved, 120., 1.);
        assert!(l.over > 0. && l.stirred());
        l.wheel(gpui::TouchPhase::Ended, 0., 2.);
        let mut t = 2.;
        let mut frames = 0;
        loop {
            t += 16.;
            l.frame(t);
            if l.over == 0. {
                break;
            }
            assert!(l.stirred());
            frames += 1;
            assert!(frames < 120);
        }
        assert!(frames > 5, "the spring took {frames} frames");
        l.frame(t + 200.);
        assert!(!l.stirred(), "back at the end, where it was pulled from");
        // No turn streaming: a block that grows at the end lands at once, the view with it.
        let n = l.items.len();
        l.set_height(n - 1, 700.);
        assert!(l.stirred());
        assert!(!l.stirred());
    }

    #[test]
    fn slow_fingers_up_let_the_tail_go_too() {
        // Sixty moves of half a point: no single one moves the view a point.
        let mut l = list(&[1200.]);
        l.set_viewport(400.);
        l.following = true;
        l.wheel(gpui::TouchPhase::Started, 0., 0.);
        for i in 1..=60 {
            l.wheel(gpui::TouchPhase::Moved, -0.5, i as f64 * 8.);
        }
        assert!(!l.pinned);
    }

    #[test]
    fn the_composer_growing_near_the_end_puts_the_view_there_following_again() {
        let mut l = list(&[400., 400., 400.]);
        // 30 px up by two fingers: read from there, the tail let go though the end is near.
        l.wheel(gpui::TouchPhase::Started, 0., 0.);
        l.wheel(gpui::TouchPhase::Moved, -30., 8.);
        l.wheel(gpui::TouchPhase::Ended, 0., 16.);
        assert!(!l.pinned);
        // The composer grows by a line: the view goes to its end, and follows the tail again.
        l.set_viewport(280.);
        assert_eq!(l.scroll, l.max());
        assert!(l.pinned);
        // Read from further up, it stays where it was read from, the tail still let go.
        l.scroll_by(-400., 100.);
        let read = l.scroll;
        l.set_viewport(260.);
        assert_eq!(l.scroll, read);
        assert!(!l.pinned);
    }

    #[test]
    fn a_gesture_stays_with_whoever_took_its_first_move() {
        use gpui::TouchPhase::{Ended, Moved, Started};
        // A row's scroller that goes from 0 to 30.
        let at = std::cell::Cell::new(0f32);
        let turn = |latch: &mut Latch, phase, dy: f32, now: f64| {
            latch.row(phase, dy, now, || {
                let to = (at.get() + dy).clamp(0., 30.);
                let moved = to != at.get();
                at.set(to);
                moved
            })
        };
        let mut latch = Latch::default();
        // Fingers down, still: nobody's yet, the list hears it.
        assert!(!turn(&mut latch, Started, 0., 0.));
        // Their first move goes where the scroller can: the row's from then on.
        assert!(turn(&mut latch, Moved, 20., 8.));
        assert!(turn(&mut latch, Moved, 20., 16.));
        assert_eq!(at.get(), 30.);
        // At its end the rest falls: more of the same move, a pause with the fingers still
        // down, their letting go, the momentum after.
        assert!(turn(&mut latch, Moved, 20., 24.));
        assert!(turn(&mut latch, Moved, 20., 900.));
        assert!(turn(&mut latch, Ended, 0., 908.));
        assert!(turn(&mut latch, Moved, 12., 916.));
        assert_eq!(at.get(), 30.);
        // Fingers down again with the scroller at its end that way: the list's, and it stays
        // the list's when they turn back, though the scroller could go then.
        assert!(!turn(&mut latch, Started, 0., 2000.));
        assert!(!turn(&mut latch, Moved, 20., 2008.));
        assert!(!turn(&mut latch, Moved, -20., 2016.));
        assert!(!turn(&mut latch, Ended, 0., 2024.));
        assert_eq!(at.get(), 30.);
        // A wheel that tells no touch: a pause begins its next gesture.
        assert!(!turn(&mut latch, Moved, -10., 2100.));
        assert!(turn(&mut latch, Moved, -10., 2400.));
        assert_eq!(at.get(), 20.);
        // Fingers whose letting go was never told: a move long after begins another.
        assert!(!turn(&mut latch, Started, 0., 5000.));
        assert!(turn(&mut latch, Moved, 20., 5008.));
        assert!(!turn(&mut latch, Moved, 20., 8000.));
    }
}
