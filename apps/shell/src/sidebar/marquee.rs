//! A long title scrolling to its tail while the pointer is on its row (MarqueeText.tsx,
//! sidebar.css `.sb-marquee`): 350 ms after the pointer came, at 48 px a second (0.9 to 8 s),
//! linearly, until its end reaches 24 px before its box's (the trailing fade's start), a
//! leading fade of 16 px growing in over 90 ms as it starts; with the pointer gone it slides
//! back over 180 ms, easing out.
use std::time::{Duration, Instant};

const DELAY: f32 = 0.35;
const SPEED: f32 = 48.;
const FADE: f32 = 24.;
const LEAD: f32 = 16.;
const BACK: f32 = 0.18;

thread_local! {
    static MARQUEE: std::cell::RefCell<Marquee> = std::cell::RefCell::new(Marquee::default());
}

/// The pointer onto a row whose title may scroll, or off it.
pub fn hover(key: &str, on: bool) {
    MARQUEE.with(|m| m.borrow_mut().hover(key, on));
}

/// Where a row's title is now: how far it has gone, its leading fade's width, whether it moves.
pub fn at(key: &str, content: f32, viewport: f32) -> (f32, f32, bool) {
    MARQUEE.with(|m| m.borrow_mut().at(key, content, viewport))
}

#[derive(Default)]
pub struct Marquee {
    /// The row under the pointer and since when.
    on: Option<(String, Instant)>,
    /// The row it left, when, and how far its title had gone.
    back: Option<(String, Instant, f32)>,
    /// How far each title last was, by row.
    last: Option<(String, f32)>,
}

/// How far a title travels in a box: none when it fits, else to 24 px before the box's end.
pub fn travel(content: f32, viewport: f32) -> (f32, f32) {
    let overflow = (content - (viewport - FADE).max(0.)).ceil().max(0.);
    if overflow <= 1. {
        return (0., 0.);
    }
    let duration = (overflow / SPEED).clamp(0.9, 8.);
    (overflow, duration)
}

/// `.sb-marquee-inner`'s way back, `cubic-bezier(0.22, 1, 0.36, 1)`.
fn ease_out(t: f32) -> f32 {
    crate::motion::bezier([0.22, 1., 0.36, 1.], t)
}

impl Marquee {
    pub fn hover(&mut self, key: &str, on: bool) {
        let now = Instant::now();
        if on {
            // Told again (the row drawn anew under a pointer that stayed): it goes on as it was.
            if self.on.as_ref().is_some_and(|(k, _)| k == key) {
                return;
            }
            self.on = Some((key.to_string(), now));
            if self.back.as_ref().is_some_and(|(k, ..)| k == key) {
                self.back = None;
            }
        } else if self.on.as_ref().is_some_and(|(k, _)| k == key) {
            self.on = None;
            let from = self.last.as_ref().filter(|(k, _)| k == key).map_or(0., |(_, s)| *s);
            self.back = (from > 0.).then(|| (key.to_string(), now, from));
        }
    }

    /// Where a row's title is now (`shift`, the leading fade's width) and whether it moves.
    pub fn at(&mut self, key: &str, content: f32, viewport: f32) -> (f32, f32, bool) {
        // Measured as the web measures them (`scrollWidth`, `clientWidth`), in whole pixels.
        let (overflow, duration) = travel(content.round(), viewport.round());
        let (shift, lead, moving) = match (&self.on, &self.back) {
            (Some((k, since)), _) if k == key && overflow > 0. => {
                let t = since.elapsed().as_secs_f32() - DELAY;
                let shift = overflow * (t / duration).clamp(0., 1.);
                let lead = LEAD * (t / 0.09).clamp(0., 1.);
                (shift, lead, t < duration)
            }
            (_, Some((k, when, from))) if k == key => {
                let t = when.elapsed().as_secs_f32() / BACK;
                let left = 1. - ease_out(t);
                (from * left, LEAD * (1. - (when.elapsed().as_secs_f32() / 0.09).clamp(0., 1.)), t < 1.)
            }
            _ => (0., 0., false),
        };
        // For the checks: how far the title under the pointer has gone, from its arrival.
        if let Some((k, since)) = &self.on
            && k == key
        {
            crate::motion::dump("marquee", *since, shift);
        }
        if shift > 0. || self.last.as_ref().is_some_and(|(k, _)| k == key) {
            self.last = Some((key.to_string(), shift));
        }
        if !moving && self.back.as_ref().is_some_and(|(k, when, _)| k == key && when.elapsed() > Duration::from_millis(200)) {
            self.back = None;
        }
        (shift, lead, moving || self.on.as_ref().is_some_and(|(k, since)| k == key && overflow > 0. && since.elapsed().as_secs_f32() < DELAY))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_travels_to_the_fade_at_48_a_second() {
        // MarqueeText's own numbers: 300 of text in a 200 box goes 124, in 2.58 s.
        assert_eq!(travel(300., 200.), (124., 124. / 48.));
        assert_eq!(travel(150., 200.), (0., 0.));
        assert_eq!(travel(1000., 200.).1, 8.);
        assert_eq!(travel(200., 200.).1, 0.9);
    }

    #[test]
    fn a_row_told_again_goes_on_and_slides_back_when_left() {
        let mut m = Marquee::default();
        m.hover("chat:a", true);
        let since = m.on.as_ref().unwrap().1;
        std::thread::sleep(Duration::from_millis(5));
        m.hover("chat:a", true);
        assert_eq!(m.on.as_ref().unwrap().1, since);
        // Before its delay it waits, still asking for frames.
        assert_eq!(m.at("chat:a", 300., 200.), (0., 0., true));
        m.last = Some(("chat:a".into(), 40.));
        m.hover("chat:a", false);
        let (shift, _, moving) = m.at("chat:a", 300., 200.);
        assert!(moving && shift > 30. && shift <= 40., "{shift}");
        assert_eq!(m.at("chat:b", 300., 200.), (0., 0., false));
    }
}
