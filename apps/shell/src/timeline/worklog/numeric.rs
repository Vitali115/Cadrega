//! The numbers that roll (`@numeric-text/core` 0.1.4, behind `@numeric-text/react`'s
//! `NumericText`), ported: a group's counts, the live row's time and tokens, a file's
//! counts. A value is split in graphemes; against the last one, the characters shared at
//! the start and at the end stay, the ones between leave (rising out, shrinking, fading,
//! where they were) and the new ones come (from below, growing), each a little after the
//! one before, over 550 ms of the library's spring-like `linear()` easing; the characters
//! after the change slide from where they were (FLIP). Up or down from `parseFloat` of the
//! two values, as the library decides it. Set without motion the first time (React's
//! first mount), and with reduced motion.
//!
//! Not drawn: the 2° turn and the 0.1em blur the library adds to a character in motion
//! (GPUI paints a glyph upright and sharp); its place, size and fade are the library's.

/// `DEFAULT_TRANSITION`.
pub const DURATION: f64 = 550.;
const EASING: [f32; 18] = [0., 0.1052, 0.3155, 0.532, 0.7112, 0.8414, 0.9265, 0.9765, 1.0023, 1.013, 1.0151, 1.0133, 1.01, 1.0068, 1.0041, 1.0022, 1.001, 1.];
/// `CONFIG`: a character in motion is 0.35em off, at 0.6 of its size; the stagger shares
/// 0.3 of the duration among the characters that move.
const Y: f32 = 0.35;
const SCALE: f32 = 0.6;
const STAGGER: f64 = 0.3;
const SPACE: &str = "\u{a0}";

/// CSS's `linear(…)` with stops spread evenly.
pub fn ease(p: f32) -> f32 {
    if p <= 0. {
        return 0.;
    }
    if p >= 1. {
        return 1.;
    }
    let n = (EASING.len() - 1) as f32;
    let at = p * n;
    let i = at.floor() as usize;
    let f = at - i as f32;
    EASING[i] + (EASING[i + 1] - EASING[i]) * f
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Motion {
    since: f64,
    delay: f64,
    trend: f32,
}

#[derive(Clone, Debug, PartialEq)]
struct Char {
    text: String,
    enter: Option<Motion>,
}

#[derive(Clone, Debug, PartialEq)]
struct Leaving {
    text: String,
    /// Where it was, from the number's left.
    x: f32,
    motion: Motion,
}

/// One number's characters and what of them moves, kept between frames.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Roll {
    value: String,
    chars: Vec<Char>,
    leaving: Vec<Leaving>,
    /// The characters after the change, sliding from `dx` to their place since then.
    suffix: Option<(f32, f64)>,
    mounted: bool,
}

/// A character to paint: its text, its left from the number's (where it rests, plus a
/// slide), how far it is moved up or down, its scale about its centre, its opacity.
#[derive(Clone, Debug, PartialEq)]
pub struct Shown {
    pub text: String,
    pub x: f32,
    pub dy: f32,
    pub scale: f32,
    pub alpha: f32,
}

fn graphemes(value: &str) -> Vec<String> {
    use unicode_segmentation::UnicodeSegmentation;
    value.graphemes(true).map(|g| if g == " " { SPACE.to_string() } else { g.to_string() }).collect()
}

/// JavaScript's `parseFloat`: the longest number at the start, else NaN.
pub fn parse_float(s: &str) -> f64 {
    let s = s.trim_start();
    let b = s.as_bytes();
    let mut end = 0;
    let mut best = None;
    if end < b.len() && (b[end] == b'+' || b[end] == b'-') {
        end += 1;
    }
    let mut digits = false;
    while end < b.len() && b[end].is_ascii_digit() {
        end += 1;
        digits = true;
        best = Some(end);
    }
    if end < b.len() && b[end] == b'.' {
        end += 1;
        while end < b.len() && b[end].is_ascii_digit() {
            end += 1;
            digits = true;
            best = Some(end);
        }
    }
    if s[..end.min(s.len())].starts_with("Infinity") || s.starts_with("+Infinity") {
        return f64::INFINITY;
    }
    match best.filter(|_| digits) {
        Some(e) => s[..e].parse().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

/// A value's width as its characters are drawn.
pub fn graphemes_width(value: &str, width: &mut dyn FnMut(&str) -> f32) -> f32 {
    graphemes(value).iter().map(|g| width(g)).sum()
}

impl Roll {
    pub fn value(&self) -> &str {
        &self.value
    }

    /// The number becomes `value` at `now`; `width` measures a character as it is drawn
    /// (its advance and the tracking). `animate` false: set at once (`update(v, false)`).
    pub fn update(&mut self, value: &str, now: f64, animate: bool, width: &mut dyn FnMut(&str) -> f32) {
        if self.mounted && value == self.value {
            return;
        }
        let animate = animate && self.mounted;
        self.mounted = true;
        let prev_value = std::mem::replace(&mut self.value, value.to_string());
        let curr = graphemes(value);
        let (old, new) = (self.chars.len(), curr.len());
        let mut start = 0;
        while start < old && start < new && self.chars[start].text == curr[start] {
            start += 1;
        }
        let mut end = 0;
        let max = (old - start).min(new - start);
        while end < max && self.chars[old - 1 - end].text == curr[new - 1 - end] {
            end += 1;
        }
        let middle: Vec<String> = curr[start..new - end].to_vec();
        if !animate {
            let mut next: Vec<Char> = self.chars[..start].to_vec();
            next.extend(middle.into_iter().map(|text| Char { text, enter: None }));
            next.extend(self.chars[old - end..].iter().cloned());
            self.chars = next;
            return;
        }
        let (c, p) = (parse_float(value), parse_float(&prev_value));
        let trend = if !c.is_nan() && !p.is_nan() { if c > p { 1. } else { -1. } } else { 1. };
        // Where the old characters were, the suffix with its slide in flight.
        let lefts = |chars: &[Char], width: &mut dyn FnMut(&str) -> f32| {
            let mut x = 0.;
            chars.iter().map(|ch| {
                let at = x;
                x += width(&ch.text);
                at
            }).collect::<Vec<f32>>()
        };
        let old_x = lefts(&self.chars, width);
        let old_total: f32 = self.chars.iter().map(|c| width(&c.text)).sum();
        let slide = self.slide(now);
        let old_suffix_left = if end > 0 { old_x.get(old - end).copied().unwrap_or(old_total) + slide } else { old_x.get(start).copied().unwrap_or(old_total) };
        // The ones that leave, where they were.
        let leaving: Vec<&Char> = self.chars[start..old - end].iter().collect();
        let movers = leaving.iter().filter(|c| c.text != SPACE).count().max(1);
        let stagger = DURATION * STAGGER / movers as f64;
        for (i, ch) in leaving.iter().enumerate() {
            if ch.text == SPACE {
                continue;
            }
            self.leaving.push(Leaving { text: ch.text.clone(), x: old_x[start + i], motion: Motion { since: now, delay: i as f64 * stagger, trend } });
        }
        let movers = middle.iter().filter(|c| *c != SPACE).count().max(1);
        let stagger = DURATION * STAGGER / movers as f64;
        let mut next: Vec<Char> = self.chars[..start].to_vec();
        next.extend(middle.iter().enumerate().map(|(i, text)| Char { text: text.clone(), enter: (text != SPACE).then_some(Motion { since: now, delay: i as f64 * stagger, trend }) }));
        next.extend(self.chars[old - end..].iter().cloned());
        self.chars = next;
        let new_x = lefts(&self.chars, width);
        let new_suffix_left = new_x.get(start + middle.len()).copied().unwrap_or_else(|| self.chars.iter().map(|c| width(&c.text)).sum());
        let dx = old_suffix_left - new_suffix_left;
        self.suffix = (end > 0 && dx != 0.).then_some((dx, now));
    }

    fn slide(&self, now: f64) -> f32 {
        match self.suffix {
            Some((dx, since)) => dx * (1. - ease(((now - since) / DURATION) as f32)),
            None => 0.,
        }
    }

    /// Whether anything still moves at `now`.
    pub fn moving(&self, now: f64) -> bool {
        let busy = |m: &Motion| now < m.since + m.delay + DURATION;
        self.chars.iter().any(|c| c.enter.as_ref().is_some_and(busy)) || self.leaving.iter().any(|l| busy(&l.motion)) || self.suffix.is_some_and(|(_, s)| now < s + DURATION)
    }

    /// What to paint at `now`, at a font size of `em`; done motions are dropped.
    pub fn shown(&mut self, now: f64, em: f32, width: &mut dyn FnMut(&str) -> f32) -> Vec<Shown> {
        let progress = |m: &Motion| ease((((now - m.since - m.delay) / DURATION) as f32).clamp(0., 1.));
        self.leaving.retain(|l| now < l.motion.since + l.motion.delay + DURATION);
        if self.suffix.is_some_and(|(_, s)| now >= s + DURATION) {
            self.suffix = None;
        }
        for c in &mut self.chars {
            if c.enter.is_some_and(|m| now >= m.since + m.delay + DURATION) {
                c.enter = None;
            }
        }
        let suffix_from = self.chars.iter().rposition(|c| c.enter.is_some()).map_or(usize::MAX, |i| i + 1);
        let slide = self.slide(now);
        let mut out = Vec::new();
        let mut x = 0.;
        for (i, c) in self.chars.iter().enumerate() {
            let w = width(&c.text);
            let (dy, scale, alpha) = match &c.enter {
                Some(m) => {
                    let e = progress(m);
                    (m.trend * Y * em * (1. - e), SCALE + (1. - SCALE) * e, e.clamp(0., 1.))
                }
                None => (0., 1., 1.),
            };
            let dx = if self.suffix.is_some() && i >= suffix_from { slide } else { 0. };
            out.push(Shown { text: c.text.clone(), x: x + dx, dy, scale, alpha });
            x += w;
        }
        for l in &self.leaving {
            let e = progress(&l.motion);
            out.push(Shown { text: l.text.clone(), x: l.x, dy: -l.motion.trend * Y * em * e, scale: 1. - (1. - SCALE) * e, alpha: (1. - e).clamp(0., 1.) });
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(_: &str) -> f32 {
        10.
    }

    #[test]
    fn a_number_reaches_its_final_value_after_a_minute_without_frames() {
        // GPT-6 Astra's review (review-tests/run-motion.py): a roll drawn again only at its beat,
        // or not for a minute, still ends where it should.
        let mut r = Roll::default();
        let mut width = |_: &str| 10.;
        r.update("9", 0., true, &mut width);
        r.update("10", 1000., true, &mut width);
        let shown = r.shown(61_000., 16., &mut width);
        assert_eq!(shown.iter().map(|s| s.text.as_str()).collect::<String>(), "10");
        assert!(shown.iter().all(|s| s.alpha == 1. && s.scale == 1.));
        assert!(!r.moving(61_000.));
    }

    #[test]
    fn the_changed_characters_roll() {
        let mut r = Roll::default();
        r.update("1m 40s", 0., true, &mut w);
        // The first value is set at once.
        assert!(!r.moving(0.));
        r.update("1m 41s", 1000., true, &mut w);
        let shown = r.shown(1000., 16., &mut w);
        // "1m 4" stays, "0" leaves, "1" comes, "s" stays: parseFloat says 1 and 1, so down.
        let entering = shown.iter().find(|s| s.text == "1" && s.x == 40.).unwrap();
        assert_eq!(entering.alpha, 0.);
        assert!((entering.dy + 0.35 * 16.).abs() < 1e-4);
        assert!(shown.iter().any(|s| s.text == "0" && s.alpha == 1.));
        assert!(r.moving(1500.));
        assert!(!r.moving(1551.));
        let rest = r.shown(1600., 16., &mut w);
        assert_eq!(rest.len(), 6);
        assert!(rest.iter().all(|s| s.alpha == 1. && s.scale == 1.));
    }

    #[test]
    fn javascript_parses_the_start() {
        assert_eq!(parse_float("1m 40s"), 1.);
        assert_eq!(parse_float("+4"), 4.);
        assert_eq!(parse_float("-2"), -2.);
        assert!(parse_float("tokens").is_nan());
        assert_eq!(parse_float("195"), 195.);
    }

    #[test]
    fn the_easing_is_the_librarys() {
        assert_eq!(ease(0.), 0.);
        assert_eq!(ease(1.), 1.);
        assert!(ease(0.6) > 1.);
    }
}
