//! Cadrega 2's run glyph (RunProgressGlyph.tsx, runProgressGlyphModel.ts), ported as it is:
//! block glyphs from ❘ to ▟ one frame at a time, each run with its own schedule of six
//! scale variants (one run in twenty plays the classic 120 ms cycle), the frame a function
//! of the time since the run began, so a glyph drawn again resumes where it was.

pub const GLYPHS: [&str; 13] = ["❘", "❙", "❚", "▖", "▗", "▘", "▙", "▚", "▛", "▜", "▝", "▞", "▟"];
const CLASSIC_CHANCE: f64 = 0.05;
const CLASSIC_FRAME_MS: f64 = 120.;
const MIN_SEGMENT_MS: f64 = 2. * 60. * 1000.;
const MAX_SEGMENT_MS: f64 = 4. * 60. * 1000.;
const WEIGHTS: [f64; 13] = [0.55, 0.62, 0.72, 0.6, 0.63, 0.63, 0.88, 0.8, 0.92, 0.9, 0.62, 0.84, 1.];

#[derive(Clone, Copy, PartialEq, Debug)]
enum Ease {
    Linear,
    Sine,
    Cubic,
}

#[derive(Clone, Copy, Debug)]
enum Scale {
    Progressive { from: f64, to: f64, ease: Option<Ease> },
    Optical,
}

#[derive(Clone, Copy, Debug)]
struct Variant {
    cycle: f64,
    ease: Ease,
    yoyo: bool,
    scale: Scale,
}

const VARIANTS: [Variant; 6] = [
    Variant { cycle: 2600., ease: Ease::Linear, yoyo: false, scale: Scale::Progressive { from: 0.62, to: 1.3, ease: None } },
    Variant { cycle: 2600., ease: Ease::Sine, yoyo: false, scale: Scale::Optical },
    Variant { cycle: 2600., ease: Ease::Linear, yoyo: false, scale: Scale::Progressive { from: 1.3, to: 0.62, ease: None } },
    Variant { cycle: 4200., ease: Ease::Sine, yoyo: true, scale: Scale::Progressive { from: 0.75, to: 1.25, ease: None } },
    Variant { cycle: 4200., ease: Ease::Cubic, yoyo: true, scale: Scale::Optical },
    Variant { cycle: 2600., ease: Ease::Linear, yoyo: false, scale: Scale::Progressive { from: 0.62, to: 1.3, ease: Some(Ease::Cubic) } },
];

fn easing(ease: Ease, p: f64) -> f64 {
    match ease {
        Ease::Sine => -((std::f64::consts::PI * p).cos() - 1.) / 2.,
        Ease::Cubic => {
            if p < 0.5 {
                4. * p * p * p
            } else {
                1. - (-2. * p + 2.).powi(3) / 2.
            }
        }
        Ease::Linear => p,
    }
}

/// FNV-1a over UTF-16 units, as `hashRunProgressKey` does with `charCodeAt`.
fn hash(value: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for unit in value.encode_utf16() {
        h ^= unit as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

/// `seededRunProgressRandom`: mulberry32.
struct Random(u32);
impl Random {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut v = self.0;
        v = (v ^ (v >> 15)).wrapping_mul(v | 1);
        v ^= v.wrapping_add((v ^ (v >> 7)).wrapping_mul(v | 61));
        ((v ^ (v >> 14)) as f64) / 4_294_967_296.
    }
}

fn classic(key: &str) -> bool {
    (hash(&format!("mode:{key}")) as f64) / 4_294_967_296. < CLASSIC_CHANCE
}

/// The variant at `elapsed` and when its segment began.
fn segment(key: &str, elapsed: f64) -> (usize, f64) {
    let mut random = Random(hash(&format!("schedule:{key}")));
    let mut start = 0.;
    let mut previous: i64 = -1;
    loop {
        let available = VARIANTS.len() as i64 - if previous >= 0 { 1 } else { 0 };
        let pick = (available - 1).min((random.next() * available as f64).floor() as i64);
        let index = if previous >= 0 && pick >= previous { pick + 1 } else { pick } as usize;
        let v = VARIANTS[index.min(VARIANTS.len() - 1)];
        let min = (MIN_SEGMENT_MS / v.cycle).ceil();
        let max = (MAX_SEGMENT_MS / v.cycle).floor();
        let count = min + (max - min).min((random.next() * (max - min + 1.)).floor());
        let end = start + count * v.cycle;
        if elapsed < end {
            return (index, start);
        }
        start = end;
        previous = index as i64;
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub glyph: &'static str,
    pub scale: f32,
    /// The ink's centre against the box's, in px at scale 1 (down positive): the page moves
    /// the glyph up by it, then scales it about the centre. The blocks take the full
    /// block's ink (`█`); measured in the page for Apple Symbols at 18px.
    pub ink: f32,
}

/// The frame of the run `key` (its id) at `elapsed` ms; a still `▚` with reduced motion.
pub fn frame(key: &str, elapsed: f64, reduced: bool) -> Frame {
    let ink = |g: &str| if g.starts_with(['❘', '❙', '❚']) { -0.16 } else { -0.16 };
    if reduced {
        return Frame { glyph: "▚", scale: 1., ink: ink("▚") };
    }
    let elapsed = if elapsed.is_finite() { elapsed.max(0.) } else { 0. };
    if classic(key) {
        let i = ((elapsed / CLASSIC_FRAME_MS).floor() as usize) % GLYPHS.len();
        return Frame { glyph: GLYPHS[i], scale: 1., ink: ink(GLYPHS[i]) };
    }
    let (index, start) = segment(key, elapsed);
    let v = VARIANTS[index];
    let t = elapsed - start;
    let raw = t.rem_euclid(v.cycle) / v.cycle;
    let directional = if v.yoyo {
        if raw < 0.5 { raw * 2. } else { 2. - raw * 2. }
    } else {
        raw
    };
    let position = (easing(v.ease, directional) * (GLYPHS.len() - 1) as f64).clamp(0., (GLYPHS.len() - 1) as f64);
    // `Math.round`: halves up.
    let i = (position + 0.5).floor() as usize;
    let progress = position / (GLYPHS.len() - 1) as f64;
    let scale = match v.scale {
        Scale::Optical => 0.55 + 0.75 * WEIGHTS[i],
        Scale::Progressive { from, to, ease } => from + (to - from) * ease.map_or(progress, |e| easing(e, progress)),
    };
    Frame { glyph: GLYPHS[i], scale: scale as f32, ink: ink(GLYPHS[i]) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_keeps_its_schedule() {
        let a = frame("run-1", 100_000., false);
        let b = frame("run-1", 100_000., false);
        assert_eq!(a, b);
        assert!(GLYPHS.contains(&a.glyph));
        assert_eq!(frame("x", 0., true).glyph, "▚");
    }
}
