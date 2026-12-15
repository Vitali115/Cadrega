//! The deck's gestures (PipDeck.tsx `down`, `move`, `up`, `resize`, deck.ts `dragEnd`): a card
//! pressed, dragged past 4 points, released towards the corner its speed points at; one of the
//! front card's four handles pulled up or down, one point to one point, 100 to 400. In the deck's
//! space: points (pip/view.rs), whatever the window's zoom. Pure, so every end is tested: a
//! release, a cancel, a move with no button held and a window put out of sight all finish it.
use super::layout::{self, Corner, Front, Point, Rect, Size, point};

/// A press becomes a drag past this many points (PipDeck.tsx `DRAG_START`).
pub const DRAG_START: f64 = 4.;
/// A release faster than this keeps a quarter of its speed on its way to the corner.
pub const KEEP_FROM: f64 = 120.;
pub const KEEP: f64 = 0.25;

/// A card pressed: where, the front's offset from the pointer, whether it moved yet, the last
/// sample and the velocity smoothed as Codex's (0.72 of the new sample, 0.28 of the old).
#[derive(Clone, Debug, PartialEq)]
pub struct Drag {
    pub grabbed: String,
    pub start: Point,
    offset: Point,
    pub moved: bool,
    pub last: Point,
    last_ms: f64,
    pub velocity: Point,
}

impl Drag {
    /// `front`: where the front card is now (its body), so the deck keeps its grip on it.
    pub fn press(grabbed: &str, at: Point, front: Point, now_ms: f64) -> Self {
        Self { grabbed: grabbed.to_string(), start: at, offset: point(at.x - front.x, at.y - front.y), moved: false, last: at, last_ms: now_ms, velocity: Point::default() }
    }

    /// The pointer moved, button held: true once the deck is dragged (from this move or before).
    pub fn move_to(&mut self, at: Point, now_ms: f64) -> bool {
        let dt = (now_ms - self.last_ms).max(1.) / 1000.;
        self.velocity = point(0.72 * ((at.x - self.last.x) / dt) + 0.28 * self.velocity.x, 0.72 * ((at.y - self.last.y) / dt) + 0.28 * self.velocity.y);
        self.last = at;
        self.last_ms = now_ms;
        if !self.moved && (at.x - self.start.x).hypot(at.y - self.start.y) > DRAG_START {
            self.moved = true;
        }
        self.moved
    }

    /// Where the front card goes while dragged: under the pointer, where it was grabbed.
    pub fn front(&self) -> Point {
        point(self.last.x - self.offset.x, self.last.y - self.offset.y)
    }
}

/// How a gesture ends: released (the button up, or a move found with no button held), or
/// cancelled (the window put out of sight, the deck gone from under it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Release,
    Cancel,
}

/// What a drag's end does.
#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    /// A press on the front card that did not move: its page opens in the panel.
    Open(String),
    /// A press on a card behind: it comes to the front.
    Promote(String),
    /// A drag let go: the deck goes to `corner`, with `keep` of its speed.
    Land { corner: Corner, keep: Point },
    /// Cancelled: the deck springs back where it rests.
    Back,
}

/// The deck at the end of a drag, for `finish`: the chat's area, the front card as it stands, the
/// corner it hung from, the whole deck's size and what floats over the chat.
pub struct Ground<'a> {
    pub front_id: Option<&'a str>,
    pub area: Option<Rect>,
    pub front: Option<Front>,
    pub corner: Corner,
    pub deck: Size,
    pub obstacles: &'a [Rect],
}

/// What the end of a drag does (PipDeck.tsx `up`): only a real release acts; a press that did not
/// move opens the front card or brings one behind forward; a drag let go after resting a moment
/// is dropped, not thrown (`release_velocity`), into the corner it lands nearest.
pub fn finish(drag: &Drag, end: End, ground: &Ground<'_>, now_ms: f64) -> Outcome {
    if !drag.moved {
        if end == End::Cancel {
            return Outcome::Back;
        }
        return if ground.front_id == Some(drag.grabbed.as_str()) { Outcome::Open(drag.grabbed.clone()) } else { Outcome::Promote(drag.grabbed.clone()) };
    }
    let (Some(area), Some(front)) = (ground.area, ground.front) else { return Outcome::Back };
    let velocity = layout::release_velocity(drag.velocity, now_ms - drag.last_ms);
    let speed = velocity.x.hypot(velocity.y);
    let corner = layout::landing(area, front, velocity, ground.corner, Some(ground.deck), ground.obstacles);
    let keep = if speed >= KEEP_FROM { point(velocity.x * KEEP, velocity.y * KEEP) } else { Point::default() };
    Outcome::Land { corner, keep }
}

/// A handle of the front card pulled: only vertical movement counts, one point to one point.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Resize {
    start_y: f64,
    start: f64,
    top: bool,
}

impl Resize {
    pub fn new(y: f64, size: f64, top: bool) -> Self {
        Self { start_y: y, start: size, top }
    }

    /// The deck's size with the pointer at `y`, 100 to 400.
    pub fn size_at(&self, y: f64) -> f64 {
        let dy = y - self.start_y;
        (self.start + if self.top { -dy } else { dy }).clamp(layout::SIZE_MIN, layout::SIZE_MAX)
    }
}

/// A gesture in course: it holds the deck's window to the pointer until it ends.
#[derive(Clone, Debug, PartialEq)]
pub enum Gesture {
    Card(Drag),
    Resize(Resize),
}

/// Where the cards go while the front is dragged (PipDeck.tsx `targets`): the front under the
/// pointer; the others fanned from where the front is now (`front_body`) towards the inside of the
/// half of the chat it is in.
pub fn dragged_targets(area: Rect, front_at: Point, front_body: Point, sizes: &[Size]) -> Vec<Point> {
    let Some(first) = sizes.first() else { return Vec::new() };
    let left = front_at.x + first.w / 2. < area.x + area.width / 2.;
    let top = front_at.y + first.h / 2. < area.y + area.height / 2.;
    let align = match (top, left) {
        (true, true) => Corner::TopLeft,
        (true, false) => Corner::TopRight,
        (false, true) => Corner::BottomLeft,
        (false, false) => Corner::BottomRight,
    };
    let at = point(if left { front_body.x } else { front_body.x + first.w }, if top { front_body.y } else { front_body.y + first.h });
    sizes.iter().enumerate().map(|(i, s)| if i == 0 { front_at } else { layout::rest(align, at, s.w, s.h, i) }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use layout::size;

    const AREA: Rect = Rect::new(100., 50., 1000., 800.);

    fn ground<'a>(front: Front) -> Ground<'a> {
        Ground { front_id: Some("a"), area: Some(AREA), front: Some(front), corner: Corner::TopRight, deck: size(front.w, front.h), obstacles: &[] }
    }

    #[test]
    fn a_press_becomes_a_drag_only_past_four_points() {
        let mut d = Drag::press("a", point(500., 300.), point(480., 290.), 0.);
        assert!(!d.move_to(point(503., 302.), 8.), "3.6 pt: still a press");
        assert!(!d.move_to(point(500., 304.), 16.), "4 pt exactly: still a press");
        assert!(d.move_to(point(504.1, 300.), 24.));
        assert!(d.move_to(point(500., 300.), 32.), "once dragged it stays a drag");
        // The front keeps its grip where it was taken.
        d.move_to(point(600., 400.), 40.);
        assert_eq!(d.front(), point(580., 390.));
    }

    #[test]
    fn the_velocity_is_smoothed_072_of_the_new_sample_028_of_the_old() {
        let mut d = Drag::press("a", point(0., 0.), point(0., 0.), 0.);
        d.move_to(point(10., 0.), 10.);
        assert!((d.velocity.x - 0.72 * 1000.).abs() < 1e-9);
        d.move_to(point(30., -10.), 20.);
        assert!((d.velocity.x - (0.72 * 2000. + 0.28 * 720.)).abs() < 1e-9);
        assert!((d.velocity.y - 0.72 * -1000.).abs() < 1e-9);
        // Two samples in the same millisecond: dt is one millisecond, never zero.
        d.move_to(point(31., -10.), 20.);
        assert!(d.velocity.x.is_finite());
    }

    #[test]
    fn a_press_that_did_not_move_opens_the_front_or_promotes_the_card_behind() {
        let front = Front { x: 676., y: 74., w: 400., h: 250. };
        let d = Drag::press("a", point(700., 100.), point(676., 74.), 0.);
        assert_eq!(finish(&d, End::Release, &ground(front), 50.), Outcome::Open("a".into()));
        let b = Drag::press("b", point(650., 120.), point(676., 74.), 0.);
        assert_eq!(finish(&b, End::Release, &ground(front), 50.), Outcome::Promote("b".into()));
        // Cancelled, a press does nothing.
        assert_eq!(finish(&d, End::Cancel, &ground(front), 50.), Outcome::Back);
    }

    #[test]
    fn a_drag_let_go_lands_in_the_corner_its_throw_points_at_and_keeps_a_quarter_of_a_fast_one() {
        let front = Front { x: 500., y: 300., w: 400., h: 250. };
        let mut d = Drag::press("a", point(600., 400.), point(500., 300.), 0.);
        d.move_to(point(560., 430.), 16.);
        d.move_to(point(500., 470.), 32.);
        match finish(&d, End::Release, &ground(front), 40.) {
            Outcome::Land { corner, keep } => {
                assert_eq!(corner, Corner::BottomLeft);
                assert!((keep.x - d.velocity.x * KEEP).abs() < 1e-9 && keep.x < 0.);
            }
            other => panic!("{other:?}"),
        }
        // Let go after resting: dropped, not thrown, into the nearest corner, with no speed kept.
        match finish(&d, End::Release, &ground(Front { x: 130., y: 60., ..front }), 32. + layout::STILL_MS + 1.) {
            Outcome::Land { corner, keep } => assert_eq!((corner, keep), (Corner::TopLeft, Point::default())),
            other => panic!("{other:?}"),
        }
        // A drag cancelled still goes to a corner: the deck is never left in the middle of the chat.
        assert!(matches!(finish(&d, End::Cancel, &ground(front), 40.), Outcome::Land { .. }));
        // With no chat under it any more (the deck went aside), it springs back.
        let none = Ground { area: None, ..ground(front) };
        assert_eq!(finish(&d, End::Release, &none, 40.), Outcome::Back);
    }

    #[test]
    fn a_handle_resizes_one_point_to_one_point_from_100_to_400() {
        let bottom = Resize::new(500., 300., false);
        assert_eq!(bottom.size_at(520.), 320.);
        assert_eq!(bottom.size_at(400.), 200.);
        assert_eq!(bottom.size_at(900.), 400.);
        let top = Resize::new(500., 300., true);
        assert_eq!(top.size_at(520.), 280.);
        assert_eq!(top.size_at(0.), 400.);
        assert_eq!(top.size_at(800.), 100.);
    }

    #[test]
    fn dragged_the_deck_fans_towards_the_inside_of_the_half_the_front_is_in() {
        let sizes = [size(400., 250.), size(400., 250.), size(400., 250.)];
        // In the top left half: fanned right and down from the front's top left.
        let t = dragged_targets(AREA, point(150., 80.), point(150., 80.), &sizes);
        assert_eq!(t, [point(150., 80.), point(178., 102.), point(206., 124.)]);
        // In the bottom right: fanned left and up from its bottom right.
        let t = dragged_targets(AREA, point(650., 550.), point(650., 550.), &sizes);
        assert_eq!(t[1], point(650. + 400. - 400. - 28., 550. + 250. - 250. - 22.));
        assert!(dragged_targets(AREA, point(0., 0.), point(0., 0.), &[]).is_empty());
    }
}
