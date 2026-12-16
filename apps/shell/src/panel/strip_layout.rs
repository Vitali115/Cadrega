//! Where the strip's tabs go, as a function of the room there is (docs/moveset.md, "Strip"),
//! the rule Safari's tab bar follows, measured from a recording of it:
//!
//! - **Wide:** the tabs share the room equally, each with its icon and its title, up to 272
//!   each ("+" then follows the last). Once an equal share would cut the tab in front's title,
//!   that tab keeps what its whole title needs (128 to 272) and the others share the rest.
//! - **Tight:** once that rest would leave the others under 96 each (an icon and about four
//!   letters), they are their icons alone, still sharing the rest (down to 40 each), and the
//!   tab in front keeps its title.
//! - **Scroll:** past that, the icons keep 40, the tab in front its title (no wider than the
//!   view holds short of "+" and its fade), and the tabs scroll under "+" and a fade, the tab
//!   in front kept in sight (as Safari's bar scrolls once its tabs are at their least). The
//!   tab in front never gives its title's width to the icons: that is the rule's point.
//!
//! Every change of room is continuous: at each threshold the slots are the same on either
//! side, and only what a tab shows changes (its title, or its icon alone). So a resize can
//! follow the pointer directly, and only a tab's title fades (strip.rs).

/// Between two tabs.
pub const GAP: f32 = 4.;
/// A tab at its widest (`.tool-tab` max-width).
pub const TAB_MAX: f32 = 272.;
/// Under this share the tabs not in front are their icons alone: 44 of a tab's chrome
/// (14 + icon 16 + 8 … 6) and a title of 52, about four letters and "…" at 15 px. Safari
/// drops its titles at 95 points ("Pagi…").
pub const TITLE_MIN: f32 = 96.;
/// The tab in front with its title, at its least.
pub const FRONT_MIN: f32 = 128.;
/// What the tab in front leaves of a scrolling view: "+" and its fade (56), and a gap.
pub const FRONT_ROOM: f32 = GAP + FADE + BUTTON;
/// An icon tab at its least: about as wide as the tab is high (36), the icon's hover box.
pub const ICON_MIN: f32 = 40.;
/// "+" (a circle of 32, as every button of the strip and of the chat's header beside it) 7
/// after the last tab's gap; once the tabs scroll, over a fade of 24.
pub const BUTTON: f32 = 32.;
pub const ADD_AFTER: f32 = 7.;
pub const FADE: f32 = 24.;
/// The tab in front is scrolled into sight short of "+" and its fade (`scroll-padding`).
pub const SCROLL_END: f32 = FADE + BUTTON;

/// Which of the three states the room gives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fit {
    Wide,
    Tight,
    Scroll,
}

/// One tab's place along the strip (from the tabs' start, before scrolling) and whether it
/// shows its title.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub left: f32,
    pub width: f32,
    pub titled: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Laid {
    pub fit: Fit,
    pub places: Vec<Place>,
    /// From the tabs' start to "+"'s end: what scrolls.
    pub content: f32,
    pub overflow: bool,
    /// "+"'s left, before scrolling (with `overflow`, its left in the view).
    pub add: f32,
}

impl Laid {
    pub fn max_scroll(&self, view: f32) -> f32 {
        if self.overflow { (self.content - view).max(0.) } else { 0. }
    }
}

/// Lays out `count` tabs in a view `view` wide. `front` is the tab in front, `natural` what
/// its whole title needs (its icon, title, "×", pin and padding).
pub fn lay_out(view: f32, count: usize, front: Option<usize>, natural: f32) -> Laid {
    if count == 0 {
        return Laid { fit: Fit::Wide, places: Vec::new(), content: BUTTON, overflow: false, add: ADD_AFTER.min(view - BUTTON).max(0.) };
    }
    let n = count as f32;
    let gaps = (n - 1.) * GAP;
    // The tabs' widths together, with "+" after the last (its lead gap, 7, then 32).
    let room = (view - gaps - GAP - ADD_AFTER - BUTTON).max(0.);
    let share = room / n;
    let front = front.filter(|&f| f < count);
    // Each tab's width and whether it shows its title: the one in front, the others.
    let (fit, front_w, other_w, others_titled) = match front {
        None if share >= TITLE_MIN => (Fit::Wide, 0., share.min(TAB_MAX), true),
        None if share >= ICON_MIN => (Fit::Tight, 0., share, false),
        None => (Fit::Scroll, 0., ICON_MIN, false),
        Some(_) => {
            let natural = natural.clamp(FRONT_MIN, TAB_MAX);
            if share >= natural {
                (Fit::Wide, share.min(TAB_MAX), share.min(TAB_MAX), true)
            } else if count == 1 {
                // One tab narrower than its title: what there is, down to its least.
                if room >= FRONT_MIN { (Fit::Wide, room, 0., true) } else { (Fit::Scroll, FRONT_MIN, 0., true) }
            } else {
                let rest = (room - natural) / (n - 1.);
                if rest >= TITLE_MIN {
                    (Fit::Wide, natural, rest, true)
                } else if rest >= ICON_MIN {
                    (Fit::Tight, natural, rest, false)
                } else {
                    // The icons at their least, scrolling; the tab in front keeps its title as
                    // far as the view holds it in sight.
                    (Fit::Scroll, natural.min(view - FRONT_ROOM).max(FRONT_MIN), ICON_MIN, false)
                }
            }
        }
    };
    let mut places = Vec::with_capacity(count);
    let mut at = 0.;
    for i in 0..count {
        let (width, titled) = if Some(i) == front { (front_w, true) } else { (other_w, others_titled) };
        places.push(Place { left: at, width, titled });
        at += width + GAP;
    }
    let tabs = at - GAP;
    let overflow = fit == Fit::Scroll;
    let content = tabs + GAP + if overflow { FADE } else { ADD_AFTER } + BUTTON;
    let add = if overflow { (view - BUTTON).max(0.) } else { tabs + GAP + ADD_AFTER };
    Laid { fit, places, content, overflow, add }
}

/// The scroll that brings a tab into sight in a view `view` wide, short of "+" and its fade
/// at the end (`scroll-padding`), from `scroll`.
pub fn into_sight(scroll: f32, place: Place, view: f32, end: f32) -> f32 {
    if place.left < scroll {
        place.left
    } else if place.left + place.width > scroll + view - end {
        place.left + place.width - (view - end)
    } else {
        scroll
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f32 = 0.01;

    /// Every layout's invariants: no negative or overlapping slot, the gaps kept, and what the
    /// tabs take with "+" adding up to the view whenever they neither scroll nor stop at 272.
    fn check(view: f32, count: usize, front: Option<usize>, natural: f32) -> Laid {
        let l = lay_out(view, count, front, natural);
        let what = format!("view {view} count {count} front {front:?} natural {natural}: {l:?}");
        assert_eq!(l.places.len(), count, "{what}");
        let mut end = -GAP;
        for (i, p) in l.places.iter().enumerate() {
            assert!(p.width > 0., "{what}");
            assert!((p.left - (end + GAP)).abs() < EPS, "slot {i} not one gap after the last: {what}");
            end = p.left + p.width;
            assert!(p.width <= TAB_MAX + EPS, "{what}");
            match (l.fit, Some(i) == front) {
                (_, true) => assert!(p.titled && p.width >= FRONT_MIN - EPS || count == 1 && p.width > 0., "{what}"),
                (Fit::Wide, false) => assert!(p.titled && p.width >= TITLE_MIN - EPS, "{what}"),
                (Fit::Tight, false) => assert!(!p.titled && p.width >= ICON_MIN - EPS && p.width < TITLE_MIN + EPS, "{what}"),
                (Fit::Scroll, false) => assert!((p.width - ICON_MIN).abs() < EPS && (front.is_some() || !p.titled), "{what}"),
            }
        }
        let used = end + GAP + ADD_AFTER + BUTTON;
        match l.fit {
            Fit::Scroll => {
                assert!(l.overflow && l.content > view - EPS, "{what}");
                assert!((l.add - (view - BUTTON).max(0.)).abs() < EPS, "{what}");
            }
            _ => {
                assert!(!l.overflow, "{what}");
                assert!(used <= view + EPS, "the tabs overflow without scrolling: {what}");
                let at_most = l.places.iter().all(|p| (p.width - TAB_MAX).abs() < EPS) || count == 1 && l.places[0].width >= TAB_MAX - EPS;
                let natural_front = front.is_some_and(|f| l.places.iter().enumerate().all(|(i, p)| i == f || (p.width - TAB_MAX).abs() < EPS));
                if !at_most && !natural_front {
                    assert!((used - view).abs() < 0.05, "the tabs leave room: {used} of {view}: {what}");
                }
                assert!((l.add - (end + GAP + ADD_AFTER)).abs() < EPS, "{what}");
            }
        }
        l
    }

    #[test]
    fn every_count_and_width_adds_up() {
        for count in 1..=40 {
            for w in (0..=180).map(|k| 40. + k as f32 * 8.) {
                for natural in [60., 150., 210., 400.] {
                    for front in [None, Some(0), Some(count / 2), Some(count - 1)] {
                        check(w, count, front, natural);
                    }
                }
            }
        }
    }

    #[test]
    fn the_three_states_and_their_thresholds() {
        // Beside the chat, 370 of tabs' view: 2 tabs share it, 160 each, titled.
        let l = check(370., 2, Some(0), 150.);
        assert_eq!(l.fit, Fit::Wide);
        assert_eq!(l.places[0].width, l.places[1].width);
        // The one in front's title needs 210: it keeps it, the other has the rest.
        let l = check(370., 2, Some(0), 210.);
        assert_eq!((l.fit, l.places[0].width, l.places[1].width), (Fit::Wide, 210., 370. - 4. - 4. - 7. - 32. - 210.));
        // Four tabs: the others would be under 96: their icons alone.
        let l = check(370., 4, Some(1), 150.);
        assert_eq!(l.fit, Fit::Tight);
        assert!(l.places[1].titled && l.places[1].width == 150.);
        assert!(l.places.iter().enumerate().all(|(i, p)| i == 1 || !p.titled && p.width >= ICON_MIN));
        // The threshold, on either side: the slots are the same, only the titles go.
        let rest = |view: f32, count: usize, natural: f32| (view - (count as f32 - 1.) * GAP - GAP - ADD_AFTER - BUTTON - natural) / (count as f32 - 1.);
        let view = 150. + 3. * TITLE_MIN + 3. * GAP + GAP + ADD_AFTER + BUTTON;
        assert!((rest(view, 4, 150.) - TITLE_MIN).abs() < EPS);
        let (a, b) = (check(view + 0.01, 4, Some(0), 150.), check(view - 0.01, 4, Some(0), 150.));
        assert_eq!((a.fit, b.fit), (Fit::Wide, Fit::Tight));
        for (p, q) in a.places.iter().zip(&b.places) {
            assert!((p.left - q.left).abs() < 0.02 && (p.width - q.width).abs() < 0.02);
        }
        // Narrower: the icons down to 40, then they scroll; the tab in front keeps its title.
        let l = check(560., 8, Some(7), 200.);
        assert_eq!(l.fit, Fit::Tight);
        assert!(l.places[..7].iter().all(|p| p.width >= ICON_MIN && p.width < 42.));
        assert_eq!(l.places[7].width, 200.);
        let l = check(500., 8, Some(7), 200.);
        assert_eq!((l.fit, l.places[7].width), (Fit::Scroll, 200.));
        assert!(l.places[..7].iter().all(|p| p.width == ICON_MIN));
        assert!(l.overflow && l.content > 500.);
        // In a view too narrow for it, as wide as it can be seen whole, never under 128.
        assert_eq!(check(220., 8, Some(7), 260.).places[7].width, 220. - FRONT_ROOM);
        assert_eq!(check(150., 8, Some(7), 260.).places[7].width, FRONT_MIN);
        // Wide past 272: the tabs stop there and "+" follows.
        let l = check(1069., 3, Some(0), 150.);
        assert_eq!((l.fit, l.places[2]), (Fit::Wide, Place { left: 552., width: 272., titled: true }));
        assert_eq!(l.add, 3. * 272. + 2. * 4. + 4. + 7.);
    }

    #[test]
    fn continuous_as_the_room_shrinks() {
        // A divider dragged: one width to the next a point apart never moves a slot by more
        // than the point does, at any count (no state change jumps).
        for count in [2, 4, 8, 20] {
            for natural in [140., 260.] {
                let mut last: Option<Laid> = None;
                let mut w = 1200.;
                while w > 60. {
                    let l = lay_out(w, count, Some(count / 2), natural);
                    if let Some(prev) = &last {
                        if prev.overflow == l.overflow {
                            for (p, q) in prev.places.iter().zip(&l.places) {
                                assert!((p.left - q.left).abs() <= 1.01 && (p.width - q.width).abs() <= 1.01, "count {count} at {w}: {p:?} → {q:?}");
                            }
                        }
                    }
                    last = Some(l);
                    w -= 0.5;
                }
            }
        }
    }

    #[test]
    fn the_tab_in_front_kept_in_sight() {
        let view = 300.;
        for count in [10, 20, 40] {
            let mut scroll = 0.;
            for front in (0..count).chain((0..count).rev()) {
                let l = lay_out(view, count, Some(front), 200.);
                assert!(l.overflow);
                scroll = into_sight(scroll, l.places[front], view, 56.).clamp(0., l.max_scroll(view));
                let p = l.places[front];
                assert!(p.left >= scroll - EPS && p.left + p.width <= scroll + view - 56. + EPS, "count {count} front {front}: {p:?} at {scroll}");
            }
        }
    }

    #[test]
    fn one_tab() {
        assert_eq!(check(370., 1, Some(0), 150.).places[0], Place { left: 0., width: 272., titled: true });
        assert_eq!(check(200., 1, Some(0), 250.).places[0].width, 200. - 4. - 7. - 32.);
        let l = check(100., 1, Some(0), 250.);
        assert_eq!((l.fit, l.places[0].width), (Fit::Scroll, FRONT_MIN));
    }

    // From GPT-6 Astra's review of 589ccb6b (review-tests/strip-scenarios.rs), as it wrote them
    // but for names: `into_sight` and `SCROLL_END` from here.

    #[test]
    fn exhaustive_1_to_60_widths_216_to_4000() {
        for n in 1..=60 {
            for natural in [128., 200., 272., 800.] {
                for f in [None, Some(0), Some(n / 2), Some(n - 1)] {
                    let mut prev: Option<Laid> = None;
                    for w in 216..=4000 {
                        let l = lay_out(w as f32, n, f, natural);
                        let mut end = -GAP;
                        for (i, p) in l.places.iter().enumerate() {
                            assert!(p.width > 0. && p.width <= 272.001);
                            assert!((p.left - end - GAP).abs() < 0.005);
                            end = p.left + p.width;
                            if let Some(old) = &prev {
                                let q = old.places[i];
                                assert!((p.left - q.left).abs() <= 1.01 && (p.width - q.width).abs() <= 1.01, "jump {n} {w} {f:?}: {q:?} -> {p:?}");
                            }
                        }
                        assert!((l.content - (end + GAP + if l.overflow { FADE } else { ADD_AFTER } + BUTTON)).abs() < 0.01);
                        if !l.overflow {
                            assert!(l.content <= w as f32 + 0.02);
                        }
                        if let Some(f) = f {
                            let p = l.places[f];
                            let sc = into_sight(0., p, w as f32, SCROLL_END).clamp(0., l.max_scroll(w as f32));
                            let right = w as f32 - if l.overflow { SCROLL_END } else { BUTTON + ADD_AFTER + GAP };
                            assert!(p.left >= sc - 0.01 && p.left + p.width <= sc + right + 0.01, "front invisible n{n} w{w}");
                        }
                        prev = Some(l);
                    }
                }
            }
        }
    }

    #[test]
    fn geometry_even_below_the_normal_panel_minimum() {
        for n in 1..=60 {
            for w in 0..217 {
                for f in [None, Some(0), Some(n - 1)] {
                    let l = lay_out(w as f32, n, f, 800.);
                    let mut end = -GAP;
                    for p in l.places {
                        assert!(p.width > 0. && p.left >= 0.);
                        assert!((p.left - end - GAP).abs() < 0.01);
                        end = p.left + p.width;
                    }
                }
            }
        }
    }
}
