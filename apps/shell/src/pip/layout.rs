//! The deck's geometry and springs (apps/renderer/src/pip/deck.ts, PipDeck.tsx): Codex's
//! picture-in-picture stack (sky.node PIPStackController, ChatGPT desktop 26.928), in points.
//! A port, number for number: the vectors of deck.test.ts hold here too (`tests`).

/// 24 pt from the chat's edges; each card behind 28 pt sideways and 22 pt up or down; five at most.
pub const MARGIN: f64 = 24.;
pub const FAN_X: f64 = 28.;
pub const FAN_Y: f64 = 22.;
pub const VISIBLE: usize = 5;
/// The deck's size, its cards' longest side (Codex: 100 to 400, 400 at first).
pub const SIZE_MIN: f64 = 100.;
pub const SIZE_MAX: f64 = 400.;
pub const SIZE_INITIAL: f64 = 400.;
/// Room kept between the deck and an obstacle (the activity panel): 18 pt (deck.ts `OBSTACLE_GAP`).
pub const OBSTACLE_GAP: f64 = 18.;
/// A pointer that has not moved for this long before its release was at rest (ms).
pub const STILL_MS: f64 = 100.;
/// A drag of the deck under the pill released this far from its rest brings it back over the chat.
pub const PILL_OUT: f64 = 64.;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self { x, y, width, height }
    }
}

impl From<crate::protocol::ShellRect> for Rect {
    fn from(r: crate::protocol::ShellRect) -> Self {
        Self { x: r.x as f64, y: r.y as f64, width: r.width as f64, height: r.height as f64 }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

pub const fn point(x: f64, y: f64) -> Point {
    Point { x, y }
}

/// A card's or a deck's size.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Size {
    pub w: f64,
    pub h: f64,
}

pub const fn size(w: f64, h: f64) -> Size {
    Size { w, h }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Corner {
    TopLeft,
    #[default]
    TopRight,
    BottomLeft,
    BottomRight,
}

pub const CORNERS: [Corner; 4] = [Corner::TopLeft, Corner::TopRight, Corner::BottomLeft, Corner::BottomRight];

impl Corner {
    pub fn is_left(self) -> bool {
        matches!(self, Corner::TopLeft | Corner::BottomLeft)
    }
    pub fn is_top(self) -> bool {
        matches!(self, Corner::TopLeft | Corner::TopRight)
    }
}

/// JavaScript's `Math.round`: halves go up, also below zero.
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// A card's size: the deck's size on its longest side, the picture's proportions.
pub fn card_size(width: f64, height: f64, deck: f64) -> Size {
    let r = deck / width.max(height).max(1.);
    size(js_round(width * r).max(1.), js_round(height * r).max(1.))
}

/// The point the deck hangs from in a corner of the chat.
pub fn corner_point(area: Rect, corner: Corner) -> Point {
    point(
        if corner.is_left() { area.x + MARGIN } else { area.x + area.width - MARGIN },
        if corner.is_top() { area.y + MARGIN } else { area.y + area.height - MARGIN },
    )
}

/// Where card `i` rests when the deck hangs from `at` in `corner`: always towards the inside.
pub fn rest(corner: Corner, at: Point, w: f64, h: f64, i: usize) -> Point {
    let i = i as f64;
    point(
        if corner.is_left() { at.x + i * FAN_X } else { at.x - w - i * FAN_X },
        if corner.is_top() { at.y + i * FAN_Y } else { at.y - h - i * FAN_Y },
    )
}

fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/// The point a deck hangs from in a corner, moved off what floats over the chat: a deck at the
/// top goes below an obstacle, one at the bottom above it, at most six times (Codex's passes).
/// `deck` is the whole deck: its front and the fan.
pub fn anchor(area: Rect, corner: Corner, deck: Size, obstacles: &[Rect]) -> Point {
    let mut at = corner_point(area, corner);
    let grown: Vec<Rect> = obstacles
        .iter()
        .filter(|o| o.width > 0. && o.height > 0.)
        .map(|o| Rect::new(o.x - OBSTACLE_GAP, o.y - OBSTACLE_GAP, o.width + 2. * OBSTACLE_GAP, o.height + 2. * OBSTACLE_GAP))
        .collect();
    for _ in 0..6 {
        let deck_rect = Rect::new(
            if corner.is_left() { at.x } else { at.x - deck.w },
            if corner.is_top() { at.y } else { at.y - deck.h },
            deck.w,
            deck.h,
        );
        let Some(hit) = grown.iter().find(|o| overlaps(deck_rect, **o)) else { break };
        at.y = if corner.is_top() { hit.y + hit.height } else { hit.y };
    }
    at
}

/// The velocity a release throws the deck with: the drag's last, or none from a pointer at rest.
pub fn release_velocity(velocity: Point, since_last_move: f64) -> Point {
    if since_last_move > STILL_MS { Point::default() } else { velocity }
}

/// A drag of the deck under the pill brings it back past `PILL_OUT` points in any direction.
pub fn out_of_pill(dx: f64, dy: f64) -> bool {
    dx.hypot(dy) >= PILL_OUT
}

/// A spring of mass 1: stiffness and damping.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spring {
    pub k: f64,
    pub c: f64,
}

/// Codex's springs (deck.ts `SPRING`): the front while dragged and after release; the cards behind
/// softer the further back they stand (`d`, their place in the deck).
pub mod spring {
    use super::Spring;
    pub fn drag(d: usize) -> Spring {
        if d == 0 {
            return Spring { k: 900., c: 55. };
        }
        let d = d as f64;
        Spring { k: 260. / (1. + 0.18 * d), c: 32. / (1. + 0.08 * d) }
    }
    pub fn release(d: usize) -> Spring {
        if d == 0 {
            return Spring { k: 320., c: 42. };
        }
        let d = d as f64;
        Spring { k: 150. / (1. + 0.18 * d), c: 30. / (1. + 0.08 * d) }
    }
}

/// A card's body: where it is and how fast it goes.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Body {
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
}

/// A card's body moved `elapsed` seconds towards `target` on a spring, in steps of at most 1/120 s
/// (a quarter of a second at most, as after a stall). The target is read each frame, so a deck whose
/// corner, area or obstacles change on the way goes where they are now. True once at rest there.
pub fn spring_to(body: &mut Body, target: Point, spring: Spring, elapsed: f64) -> bool {
    let time = elapsed.max(0.).min(0.25);
    let steps = (time * 120.).ceil().max(1.);
    let dt = time / steps;
    for _ in 0..steps as usize {
        body.vx += (-spring.k * (body.x - target.x) - spring.c * body.vx) * dt;
        body.vy += (-spring.k * (body.y - target.y) - spring.c * body.vy) * dt;
        body.x += body.vx * dt;
        body.y += body.vy * dt;
    }
    if (body.x - target.x).abs() <= 0.5 && (body.y - target.y).abs() <= 0.5 && body.vx.hypot(body.vy) <= 2. {
        *body = Body { x: target.x, y: target.y, vx: 0., vy: 0. };
        return true;
    }
    false
}

/// The size of a whole deck: its front and the cards fanned behind it.
pub fn deck_box(sizes: &[Size]) -> Size {
    let mut out = Size::default();
    for (i, s) in sizes.iter().enumerate() {
        out.w = out.w.max(s.w + i as f64 * FAN_X);
        out.h = out.h.max(s.h + i as f64 * FAN_Y);
    }
    out
}

/// Where each card of a deck at rest stands: hung from its corner, clear of the obstacles, fanned inwards.
pub fn resting_targets(area: Rect, corner: Corner, sizes: &[Size], obstacles: &[Rect]) -> Vec<Point> {
    let at = anchor(area, corner, deck_box(sizes), obstacles);
    sizes.iter().enumerate().map(|(i, s)| rest(corner, at, s.w, s.h, i)).collect()
}

/// The front card as it stands: where and how large.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Front {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The corner a released deck goes to: where the throw would land (velocity × 0.55 × 0.18–0.45 s),
/// less a bonus for corners the throw points at. `deck`: the whole deck, the front's size if none.
pub fn landing(area: Rect, front: Front, velocity: Point, fallback: Corner, deck: Option<Size>, obstacles: &[Rect]) -> Corner {
    let deck = deck.unwrap_or(size(front.w, front.h));
    let speed = velocity.x.hypot(velocity.y);
    let t = 0.55 * (0.18 + speed / 5000.).min(0.45);
    let (px, py) = (front.x + velocity.x * t, front.y + velocity.y * t);
    let (mut best, mut score) = (fallback, f64::INFINITY);
    for c in CORNERS {
        let r = rest(c, anchor(area, c, deck, obstacles), front.w, front.h, 0);
        let toward = if speed != 0. {
            let d = (r.x - front.x).hypot(r.y - front.y);
            ((r.x - front.x) * velocity.x + (r.y - front.y) * velocity.y) / if d != 0. { d } else { 1. } / speed
        } else {
            0.
        };
        let s = (r.x - px).hypot(r.y - py) - speed * toward * 0.12;
        if s < score {
            score = s;
            best = c;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    //! deck.test.ts, case by case.
    use super::*;

    const AREA: Rect = Rect::new(100., 50., 1000., 800.);

    #[test]
    fn sizes_a_card_by_its_longest_side_in_the_pictures_proportions() {
        assert_eq!(card_size(1280., 800., 400.), size(400., 250.));
        assert_eq!(card_size(600., 900., 300.), size(200., 300.));
        // Rounded as JavaScript does: a half goes up.
        assert_eq!(card_size(800., 401., 400.), size(400., 201.));
        assert_eq!(card_size(0., 0., 400.), size(1., 1.));
    }

    #[test]
    fn hangs_the_deck_24_pt_from_a_corner_and_fans_the_cards_behind_towards_the_inside() {
        let tr = corner_point(AREA, Corner::TopRight);
        assert_eq!(tr, point(1076., 74.));
        assert_eq!(rest(Corner::TopRight, tr, 400., 250., 0), point(676., 74.));
        assert_eq!(rest(Corner::TopRight, tr, 400., 250., 2), point(620., 118.));
        let bl = corner_point(AREA, Corner::BottomLeft);
        assert_eq!(rest(Corner::BottomLeft, bl, 400., 250., 0), point(124., 576.));
        assert_eq!(rest(Corner::BottomLeft, bl, 400., 200., 1), point(152., 604.));
    }

    #[test]
    fn sends_a_released_deck_to_the_corner_the_throw_points_at_or_the_nearest_when_dropped() {
        let front = Front { x: 500., y: 300., w: 400., h: 250. };
        assert_eq!(landing(AREA, front, point(-1400., 900.), Corner::TopRight, None, &[]), Corner::BottomLeft);
        assert_eq!(landing(AREA, front, point(1400., -900.), Corner::BottomLeft, None, &[]), Corner::TopRight);
        assert_eq!(landing(AREA, Front { x: 130., y: 60., ..front }, point(0., 0.), Corner::BottomRight, None, &[]), Corner::TopLeft);
    }

    #[test]
    fn keeps_the_deck_clear_of_what_floats_over_the_chat() {
        let deck = deck_box(&[size(400., 250.), size(400., 250.)]);
        assert_eq!(deck, size(428., 272.));
        assert_eq!(anchor(AREA, Corner::TopRight, deck, &[]), corner_point(AREA, Corner::TopRight));
        let panel = Rect::new(700., 58., 392., 300.);
        assert_eq!(anchor(AREA, Corner::TopRight, deck, &[panel]), point(1076., 358. + OBSTACLE_GAP));
        assert_eq!(anchor(AREA, Corner::TopLeft, deck, &[panel]), corner_point(AREA, Corner::TopLeft));
        let low = Rect::new(900., 700., 180., 80.);
        assert_eq!(anchor(AREA, Corner::BottomRight, deck, &[low]), point(1076., 700. - OBSTACLE_GAP));
        // Obstacles with no extent are nothing.
        assert_eq!(anchor(AREA, Corner::TopRight, deck, &[Rect::new(700., 58., 392., 0.)]), corner_point(AREA, Corner::TopRight));
        assert_eq!(deck_box(&[]), size(0., 0.));
    }

    #[test]
    fn brings_the_deck_back_from_the_pill_past_pill_out() {
        assert!(out_of_pill(0., PILL_OUT));
        assert!(out_of_pill(-50., 45.));
        assert!(!out_of_pill(0., PILL_OUT - 1.));
        assert!(!out_of_pill(30., 20.));
    }

    #[test]
    fn lets_a_deck_go_after_the_pointer_rested() {
        let fast = point(-2400., 900.);
        assert_eq!(release_velocity(fast, 12.), fast);
        assert_eq!(release_velocity(fast, STILL_MS + 1.), point(0., 0.));
        let front = Front { x: 140., y: 120., w: 400., h: 250. };
        assert_eq!(landing(AREA, front, point(0., 3600.), Corner::TopRight, None, &[]), Corner::BottomLeft);
        assert_eq!(landing(AREA, front, release_velocity(point(0., 3600.), 400.), Corner::TopRight, None, &[]), Corner::TopLeft);
    }

    mod under_the_activity_panel {
        use super::*;
        const SIZES: [Size; 3] = [size(400., 250.), size(400., 250.), size(400., 250.)];
        fn panel(height: f64, x: f64) -> Rect {
            Rect::new(x, AREA.y + 8., 392., height)
        }
        fn front(obstacles: &[Rect]) -> Point {
            resting_targets(AREA, Corner::TopRight, &SIZES, obstacles)[0]
        }
        fn under(o: Rect) -> f64 {
            o.y + o.height + OBSTACLE_GAP
        }

        #[test]
        fn passes_under_it_at_18_pt_and_back_to_the_corner_when_it_closes() {
            assert_eq!(front(&[]), point(676., 74.));
            assert_eq!(front(&[panel(42., 700.)]).y, under(panel(42., 700.)));
            assert_eq!(front(&[]).y, 74.);
        }

        #[test]
        fn follows_it_as_it_grows_or_shrinks() {
            for h in [42., 110., 300., 64.] {
                assert_eq!(front(&[panel(h, 700.)]).y, under(panel(h, 700.)));
            }
            let all = resting_targets(AREA, Corner::TopRight, &SIZES, &[panel(110., 700.)]);
            let u = under(panel(110., 700.));
            assert_eq!(all.iter().map(|t| t.y).collect::<Vec<_>>(), [u, u + 22., u + 44.]);
        }

        #[test]
        fn stays_in_the_corner_while_the_panel_sliding_in_does_not_reach_it_yet() {
            let deck_left = AREA.x + AREA.width - 24. - deck_box(&SIZES).w;
            assert_eq!(front(&[panel(42., AREA.x + AREA.width + 40.)]).y, 74.);
            assert_eq!(front(&[panel(42., deck_left + deck_box(&SIZES).w + OBSTACLE_GAP - 1.)]).y, under(panel(42., 700.)));
        }

        #[test]
        fn ends_18_pt_under_it_after_changes_made_while_it_is_on_its_spring() {
            let mut body = Body { x: 200., y: 600., vx: 900., vy: -1400. };
            let panel_at = |i: usize| -> Vec<Rect> {
                match i {
                    0..20 => vec![panel(42., AREA.x + AREA.width + 40. - i as f64 * 20.)],
                    20..50 => vec![panel(42., 700.)],
                    50..70 => vec![panel(42. + (i - 50) as f64 * 4., 700.)],
                    70..80 => vec![],
                    _ => vec![panel(120., 700.)],
                }
            };
            let mut rested = false;
            for i in 0..180 {
                rested = spring_to(&mut body, front(&panel_at(i)), spring::release(0), 1. / 60.);
            }
            assert!(rested);
            let t = front(&[panel(120., 700.)]);
            assert_eq!(body, Body { x: t.x, y: t.y, vx: 0., vy: 0. });
            assert_eq!(body.y, under(panel(120., 700.)));
        }

        #[test]
        fn keeps_the_deck_above_what_floats_at_the_bottom() {
            let low = Rect::new(800., 700., 250., 80.);
            let t = resting_targets(AREA, Corner::BottomRight, &SIZES, &[low])[0];
            assert_eq!(t.y + SIZES[0].h, low.y - OBSTACLE_GAP);
        }
    }

    #[test]
    fn springs_bring_a_card_to_its_target_and_say_when_it_rests() {
        let mut b = Body::default();
        let mut frames = 0;
        while !spring_to(&mut b, point(300., -120.), spring::release(0), 1. / 120.) && frames < 600 {
            frames += 1;
        }
        assert_eq!(b, Body { x: 300., y: -120., vx: 0., vy: 0. });
        assert!(frames < 120, "{frames}");
    }

    #[test]
    fn springs_move_in_steps_of_at_most_1_120_s_a_quarter_second_at_most() {
        let (mut a, mut b) = (Body::default(), Body::default());
        spring_to(&mut a, point(100., 0.), spring::drag(0), 1. / 30.);
        for _ in 0..4 {
            spring_to(&mut b, point(100., 0.), spring::drag(0), 1. / 120.);
        }
        assert!((a.x - b.x).abs() < 1e-6, "{} {}", a.x, b.x);
        let (mut c, mut d) = (Body::default(), Body::default());
        spring_to(&mut c, point(100., 0.), spring::drag(0), 5.);
        spring_to(&mut d, point(100., 0.), spring::drag(0), 0.25);
        assert_eq!(c, d);
    }

    #[test]
    fn the_cards_behind_are_softer_the_further_back() {
        assert_eq!(spring::drag(0), Spring { k: 900., c: 55. });
        assert_eq!(spring::release(0), Spring { k: 320., c: 42. });
        assert_eq!(spring::drag(2), Spring { k: 260. / (1. + 0.18 * 2.), c: 32. / (1. + 0.08 * 2.) });
        assert_eq!(spring::release(1), Spring { k: 150. / (1. + 0.18), c: 30. / (1. + 0.08) });
        assert!(spring::drag(3).k < spring::drag(1).k && spring::release(3).c < spring::release(1).c);
    }

    /// The vectors the TypeScript computes (apps/renderer/src/pip/native-golden.test.ts writes them):
    /// the same numbers here, to the last place the two languages' arithmetic shares.
    #[test]
    fn the_typescripts_vectors_hold() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("golden/deck.json")).unwrap();
        let rect = |v: &serde_json::Value| Rect::new(v["x"].as_f64().unwrap(), v["y"].as_f64().unwrap(), v["width"].as_f64().unwrap(), v["height"].as_f64().unwrap());
        let corner = |v: &serde_json::Value| match v.as_str().unwrap() {
            "top-left" => Corner::TopLeft,
            "top-right" => Corner::TopRight,
            "bottom-left" => Corner::BottomLeft,
            _ => Corner::BottomRight,
        };
        let sizes = |v: &serde_json::Value| v.as_array().unwrap().iter().map(|s| size(s["w"].as_f64().unwrap(), s["h"].as_f64().unwrap())).collect::<Vec<_>>();
        let rects = |v: &serde_json::Value| v.as_array().unwrap().iter().map(rect).collect::<Vec<_>>();
        let near = |a: f64, b: f64| (a - b).abs() <= 1e-9 * (1. + b.abs());
        for case in doc["resting"].as_array().unwrap() {
            let got = resting_targets(rect(&case["area"]), corner(&case["corner"]), &sizes(&case["sizes"]), &rects(&case["obstacles"]));
            let want = case["targets"].as_array().unwrap();
            assert_eq!(got.len(), want.len());
            for (g, w) in got.iter().zip(want) {
                assert!(near(g.x, w["x"].as_f64().unwrap()) && near(g.y, w["y"].as_f64().unwrap()), "{case}: {g:?}");
            }
        }
        for case in doc["landing"].as_array().unwrap() {
            let f = &case["front"];
            let front = Front { x: f["x"].as_f64().unwrap(), y: f["y"].as_f64().unwrap(), w: f["w"].as_f64().unwrap(), h: f["h"].as_f64().unwrap() };
            let v = point(case["velocity"]["x"].as_f64().unwrap(), case["velocity"]["y"].as_f64().unwrap());
            let deck = sizes(&serde_json::json!([case["deck"]]))[0];
            let got = landing(rect(&case["area"]), front, v, corner(&case["fallback"]), Some(deck), &rects(&case["obstacles"]));
            assert_eq!(got, corner(&case["corner"]), "{case}");
        }
        for case in doc["sizes"].as_array().unwrap() {
            let got = card_size(case["width"].as_f64().unwrap(), case["height"].as_f64().unwrap(), case["size"].as_f64().unwrap());
            assert_eq!((got.w, got.h), (case["w"].as_f64().unwrap(), case["h"].as_f64().unwrap()), "{case}");
        }
        for case in doc["springs"].as_array().unwrap() {
            let s = &case["spring"];
            let spring = Spring { k: s["k"].as_f64().unwrap(), c: s["c"].as_f64().unwrap() };
            let target = point(case["target"]["x"].as_f64().unwrap(), case["target"]["y"].as_f64().unwrap());
            let b = &case["from"];
            let mut body = Body { x: b["x"].as_f64().unwrap(), y: b["y"].as_f64().unwrap(), vx: b["vx"].as_f64().unwrap(), vy: b["vy"].as_f64().unwrap() };
            for (i, frame) in case["frames"].as_array().unwrap().iter().enumerate() {
                let rested = spring_to(&mut body, target, spring, case["dt"].as_f64().unwrap());
                assert_eq!(rested, frame["rested"].as_bool().unwrap(), "{i}");
                for (got, key) in [(body.x, "x"), (body.y, "y"), (body.vx, "vx"), (body.vy, "vy")] {
                    assert!((got - frame[key].as_f64().unwrap()).abs() <= 1e-6, "frame {i} {key}: {got} {}", frame[key]);
                }
            }
        }
    }
}
