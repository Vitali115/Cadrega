//! The run indicator's patterns (runPatterns.ts, ported): nine dots in a 3×3 square lit by a
//! pattern of the "Selezione · 31" board. A run takes a pattern no other running chat shows,
//! keeps it until it ends and starts from the top of its cycle. A pattern is a function of the
//! seconds since the run's spinner appeared (`t`), the cycle's progress (`p`), the dot (`i`,
//! row × 3 + column), its column and row and its centred coordinates; it gives a brightness,
//! a raw opacity, or a brightness and a scale.
use std::cell::RefCell;
use std::collections::HashMap;
use std::f32::consts::{PI, TAU};
use std::time::Instant;

const LO: f32 = 0.17;

/// What a pattern says of a dot.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Dot {
    Bright(f32),
    Opacity(f32),
    Scaled(f32, f32),
}

impl Dot {
    /// Its opacity and scale (`paint`).
    pub fn paint(self) -> (f32, f32) {
        match self {
            Dot::Bright(b) => (cl(LO + (1. - LO) * cl(b)), 1.),
            Dot::Opacity(o) => (cl(o), 1.),
            Dot::Scaled(b, s) => (cl(LO + (1. - LO) * cl(b)), s.max(0.)),
        }
    }
}

#[derive(Clone, Copy)]
pub struct At {
    pub t: f32,
    pub p: f32,
    pub i: usize,
    pub c: f32,
    pub r: f32,
    pub x: f32,
    pub y: f32,
}

pub struct Pattern {
    /// runPatterns.ts's id and name, which the tests match against the app's.
    #[cfg_attr(not(test), allow(dead_code))]
    pub id: u32,
    #[cfg_attr(not(test), allow(dead_code))]
    pub name: &'static str,
    pub dur: f32,
    pub f: fn(At) -> Dot,
}

fn fr(x: f32) -> f32 {
    x - x.floor()
}
fn cl(x: f32) -> f32 {
    x.clamp(0., 1.)
}
fn sm(x: f32) -> f32 {
    let x = cl(x);
    x * x * (3. - 2. * x)
}
fn tri(u: f32) -> f32 {
    1. - (2. * fr(u) - 1.).abs()
}
fn hash(n: f32) -> f32 {
    // In doubles, as JavaScript's: the flicker is the fraction's.
    let n = n as f64;
    let v = (n * 12.9898 + 78.233).sin() * 43758.5453;
    (v - v.floor()) as f32
}
fn lin(d: f32, w: f32) -> f32 {
    (1. - d / w).max(0.)
}
fn circ(a: f32, b: f32, n: f32) -> f32 {
    let d = (a - b).abs() % n;
    d.min(n - d)
}
/// The old sidebar's keyframes (0.17 → 1 at 35 % → 0.22 at 70 %) as a brightness.
fn kf(x: f32) -> f32 {
    let x = fr(x);
    if x < 0.35 {
        x / 0.35
    } else if x < 0.7 {
        1. - (x - 0.35) / 0.35 * 0.94
    } else {
        0.06 * (1. - (x - 0.7) / 0.3)
    }
}
fn tail(x: f32, a: f32, w: f32) -> f32 {
    if x < a { x / a } else { (1. - (x - a) / w).max(0.) }
}
fn index(order: &[usize], i: usize) -> Option<usize> {
    order.iter().position(|&o| o == i)
}
fn seq(order: &[usize], p: f32, i: usize, w: f32) -> f32 {
    match index(order, i) {
        Some(k) => tail(fr(p - k as f32 / order.len() as f32), 0.03, w),
        None => 0.,
    }
}

const ORIG: [usize; 8] = [3, 6, 7, 8, 5, 2, 1, 0];
const RING: [usize; 8] = [0, 1, 2, 5, 8, 7, 6, 3];
const RT: [usize; 8] = [1, 2, 5, 8, 7, 6, 3, 0];
const TET: [usize; 9] = [6, 8, 7, 3, 5, 4, 1, 0, 2];
const SHAPES: [&str; 7] = ["000010000", "010111010", "101010101", "111111111", "111101111", "101000101", "010101010"];
use Dot::{Bright as B, Opacity as O};

pub const PATTERNS: &[Pattern] = &[
    Pattern { id: 1, name: "Attuale", dur: 1.05, f: |a| match index(&ORIG, a.i) {
        None => O(0.),
        Some(k) => B(kf((a.t + k as f32 * 0.13) / 1.05)),
    } },
    Pattern { id: 2, name: "Orbita e nucleo", dur: 1.05, f: |a| match index(&ORIG, a.i) {
        None => B(0.25 + 0.6 * (0.5 - 0.5 * (TAU * a.p).cos())),
        Some(k) => B(kf((a.t + k as f32 * 0.13) / 1.05)),
    } },
    Pattern { id: 3, name: "Doppia cometa", dur: 1.2, f: |a| match index(&RING, a.i) {
        None => B(0.),
        Some(k) => {
            let d = fr((a.p * 8. - k as f32) / 4.) * 4.;
            B(if d > 3.6 { (d - 3.6) / 0.4 } else { lin(d, 2.4).powf(1.4) })
        }
    } },
    Pattern { id: 4, name: "Cometa lunga", dur: 1.5, f: |a| match index(&RING, a.i) {
        None => B(0.),
        Some(k) => {
            let d = fr((a.p * 8. - k as f32) / 8.) * 8.;
            B(if d > 7.6 { (d - 7.6) / 0.4 } else { lin(d, 6.5).powf(1.8) })
        }
    } },
    Pattern { id: 5, name: "Lettura", dur: 1.8, f: |a| B(seq(&[0, 1, 2, 3, 4, 5, 6, 7, 8], a.p, a.i, 0.3)) },
    Pattern { id: 6, name: "Serpente", dur: 1.6, f: |a| B(seq(&[0, 1, 2, 5, 4, 3, 6, 7, 8], a.p, a.i, 0.32)) },
    Pattern { id: 7, name: "Spirale", dur: 2.2, f: |a| {
        let k = index(&[0, 1, 2, 5, 8, 7, 6, 3, 4], a.i).map_or(-1., |k| k as f32);
        let s = 8. * (0.5 - 0.5 * (TAU * a.p).cos());
        B(lin((k - s).abs(), 1.6).powf(1.2))
    } },
    Pattern { id: 8, name: "Diagonale", dur: 1.2, f: |a| B(kf(a.p - (a.c + a.r) * 0.11)) },
    Pattern { id: 9, name: "Righe", dur: 1.0, f: |a| B(kf(a.p - a.r * 0.17)) },
    Pattern { id: 10, name: "Scanner", dur: 1.4, f: |a| {
        let x = 2. * (0.5 - 0.5 * (TAU * a.p).cos());
        B(lin((a.c - x).abs(), 1.1).powf(1.3))
    } },
    Pattern { id: 11, name: "Onda", dur: 1.3, f: |a| B(kf(a.p - (a.x.abs() + a.y.abs()) * 0.15)) },
    Pattern { id: 12, name: "Implosione", dur: 1.3, f: |a| B(kf(a.p - (2. - a.x.abs() - a.y.abs()) * 0.15)) },
    Pattern { id: 13, name: "Croce e X", dur: 1.6, f: |a| {
        if a.i == 4 {
            return B(1.);
        }
        let s = sm(0.5 + 1.3 * (TAU * a.p).cos());
        B(if a.x == 0. || a.y == 0. { s } else { 1. - s })
    } },
    Pattern { id: 14, name: "Scacchiera", dur: 1.1, f: |a| {
        let s = sm(0.5 + 1.4 * (TAU * a.p).cos());
        B(if (a.c + a.r) as i32 % 2 == 1 { s } else { 1. - s })
    } },
    Pattern { id: 15, name: "Respiro", dur: 2.6, f: |a| {
        let e = 0.5 - 0.5 * (TAU * (a.p - (a.x.abs() + a.y.abs()) * 0.035)).cos();
        Dot::Scaled(e.powf(1.3), 0.72 + 0.36 * e)
    } },
    Pattern { id: 16, name: "Scintille", dur: 1., f: |a| {
        let (p, o) = (0.75 + hash(a.i as f32) * 0.9, hash(a.i as f32 + 17.));
        B((TAU * (a.t / p + o)).sin().max(0.).powi(5))
    } },
    Pattern { id: 17, name: "Pioggia", dur: 1., f: |a| {
        let c = a.c as usize;
        let (p, o) = ([0.95, 1.3, 1.1][c], [0., 0.45, 0.7][c]);
        let d = fr(a.t / p + o) * 4.2 - 0.9 - a.r;
        B(if d >= 0. { lin(d, 1.7) } else { lin(-d, 0.45) })
    } },
    Pattern { id: 18, name: "Equalizzatore", dur: 1., f: |a| {
        let c = a.c as usize;
        let h = 0.3 + 2.7 * (0.5 + 0.5 * ((TAU * a.t) / [0.9, 0.7, 1.1][c] + a.c * 2.1).sin()) * (0.65 + 0.35 * ((TAU * a.t) / [1.7, 1.3, 2.1][c] + a.c).sin());
        B(cl(h - (2. - a.r)))
    } },
    Pattern { id: 19, name: "Riempimento", dur: 3.0, f: |a| {
        let k = index(&[4, 0, 8, 2, 6, 1, 7, 3, 5], a.i).map_or(-1., |k| k as f32);
        B(sm((a.p - 0.02 - (k / 9.) * 0.42) / 0.04) * (1. - sm((a.p - 0.55 - (k / 9.) * 0.4) / 0.06)))
    } },
    Pattern { id: 20, name: "Lancetta", dur: 2.4, f: |a| {
        if a.i == 4 {
            return B(1.);
        }
        let u = a.p * 8.;
        let s = u.floor() + sm((fr(u) - 0.72) / 0.28);
        let k = index(&RT, a.i).map_or(-1., |k| k as f32);
        B(lin(circ(k, s, 8.), 1.))
    } },
    Pattern { id: 21, name: "Elica", dur: 1.6, f: |a| {
        if a.i == 4 {
            return B(1.);
        }
        let u = a.p * 4.;
        let th = (u.floor() + sm((fr(u) - 0.45) / 0.55)) * (PI / 4.);
        // JavaScript's `%` keeps the dividend's sign.
        let mut d = ((a.y.atan2(a.x) - th) % PI).abs();
        d = d.min(PI - d);
        B(lin(d, PI / 4.))
    } },
    Pattern { id: 23, name: "Tetris", dur: 3.4, f: |a| {
        let l = 0.75 / 9.;
        if a.p >= 0.75 {
            let q = (a.p - 0.75) / 0.25;
            return B(if q < 0.45 { if (q * 8.).floor() as i32 % 2 == 1 { 0.3 } else { 1. } } else { 1. - sm((q - 0.45) / 0.5) });
        }
        let j = (a.p / l).floor() as usize;
        if index(&TET, a.i).is_some_and(|k| k < j) {
            return B(1.);
        }
        let Some(&t) = TET.get(j) else { return B(0.) };
        if a.c as usize != t % 3 {
            return B(0.);
        }
        let u = fr(a.p / l);
        let y = -1. + ((t / 3) as f32 + 1.) * (u * u * 1.15).min(1.);
        B(lin((a.r - y).abs(), 0.65))
    } },
    Pattern { id: 24, name: "Rimbalzo", dur: 1., f: |a| B(lin((a.c - tri(a.t / 1.35) * 2.).hypot(a.r - tri(a.t / 0.95) * 2.), 1.05).powf(1.4)) },
    Pattern { id: 25, name: "Radar", dur: 1.8, f: |a| {
        if a.i == 4 {
            return B(0.7);
        }
        let d = fr(a.p - fr(a.x.atan2(-a.y) / TAU));
        let b = lin(d, 0.42).powf(1.5);
        let spark = [2, 6, 8, 0, 5, 1][(a.t / 1.8).floor() as usize % 6];
        B(if a.i == spark { b.max(lin(d, 0.95)) } else { b })
    } },
    Pattern { id: 26, name: "Marea", dur: 1.8, f: |a| {
        let y = -1.3 + 5. * a.p - a.c * 0.32;
        B((-((a.r - y).powi(2)) / (2. * 0.42 * 0.42)).exp())
    } },
    Pattern { id: 27, name: "Forme", dur: 4.2, f: |a| {
        let s = a.p * SHAPES.len() as f32;
        let (k, m) = (s.floor() as usize % SHAPES.len(), sm((fr(s) - 0.62) / 0.38));
        let on = |shape: &str| if shape.as_bytes()[a.i] == b'1' { 1. } else { 0. };
        B(on(SHAPES[k]) * (1. - m) + on(SHAPES[(k + 1) % SHAPES.len()]) * m)
    } },
    Pattern { id: 28, name: "Angoli e lati", dur: 1.6, f: |a| B(seq(&[0, 2, 8, 6, 1, 5, 7, 3], a.p, a.i, 0.24)) },
    Pattern { id: 29, name: "Sinusoide", dur: 1.3, f: |a| B(lin((a.r - (1. + (TAU * (a.p + a.c * 0.17)).sin() * 1.05)).abs(), 0.8)) },
    Pattern { id: 30, name: "Livello", dur: 2.6, f: |a| {
        let lv = if a.p < 0.45 { 3. * sm(a.p / 0.45) } else if a.p < 0.55 { 3. } else { 3. - 3. * sm((a.p - 0.55) / 0.45) };
        B(cl(lv - (2. - a.r)))
    } },
    Pattern { id: 32, name: "Lucciole", dur: 1., f: |a| {
        let g = |x: f32, y: f32| (-((a.c - x).powi(2) + (a.r - y).powi(2)) / 0.45).exp();
        B(cl(
            g(1. + (TAU * a.t / 1.7).cos() * 1.1, 1. + (TAU * a.t / 1.15).sin() * 1.1)
                + g(1. + (TAU * a.t / 1.3 + 2.).cos() * 1.1, 1. + (TAU * a.t / 1.9 + 1.).sin() * 1.1),
        ))
    } },
];

/// A run's pattern and when its spinner appeared.
#[derive(Clone, Copy)]
pub struct Slot {
    pub pattern: usize,
    pub start: Instant,
}

thread_local! {
    static SLOTS: RefCell<HashMap<String, Slot>> = RefCell::new(HashMap::new());
}

/// The run's pattern, picked the first time its spinner shows, at random among those no
/// running chat is showing (the least used once all are taken).
pub fn slot(run: &str) -> Slot {
    SLOTS.with(|s| {
        let mut slots = s.borrow_mut();
        if let Some(slot) = slots.get(run) {
            return *slot;
        }
        let mut uses = vec![0usize; PATTERNS.len()];
        for slot in slots.values() {
            uses[slot.pattern] += 1;
        }
        let least = uses.iter().copied().min().unwrap_or(0);
        let free: Vec<usize> = (0..PATTERNS.len()).filter(|&i| uses[i] == least).collect();
        let seed = run.bytes().fold(Instant::now().elapsed().subsec_nanos() as u64 ^ 0x9e37_79b9, |h, b| h.wrapping_mul(31).wrapping_add(b as u64))
            ^ std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos() as u64);
        let slot = Slot { pattern: free[(seed % free.len() as u64) as usize], start: Instant::now() };
        slots.insert(run.to_string(), slot);
        slot
    })
}

/// Frees the patterns of the runs that ended. A run waiting for approval keeps its id, so
/// it finds its own spinner again afterwards.
pub fn keep(running: &[&str]) {
    SLOTS.with(|s| s.borrow_mut().retain(|run, _| running.contains(&run.as_str())));
}

/// Each dot's opacity and scale for a run's spinner now.
pub fn dots(run: &str, resting: bool) -> [(f32, f32); 9] {
    let slot = slot(run);
    let pattern = &PATTERNS[slot.pattern];
    let t = if resting { 0. } else { slot.start.elapsed().as_secs_f32() };
    let p = fr(t / pattern.dur);
    std::array::from_fn(|i| {
        let (c, r) = ((i % 3) as f32, (i / 3) as f32);
        (pattern.f)(At { t, p, i, c, r, x: c - 1., y: r - 1. }).paint()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pattern_paints_every_dot_in_range_and_runs_take_different_ones() {
        for pattern in PATTERNS {
            for step in 0..40 {
                let t = step as f32 * 0.137;
                let p = fr(t / pattern.dur);
                for i in 0..9 {
                    let (c, r) = ((i % 3) as f32, (i / 3) as f32);
                    let (o, s) = (pattern.f)(At { t, p, i, c, r, x: c - 1., y: r - 1. }).paint();
                    assert!((0. ..=1.).contains(&o) && s >= 0. && o.is_finite(), "{} {i} {t}", pattern.name);
                }
            }
        }
        assert_eq!(PATTERNS.len(), 30);
        let a = slot("run-a").pattern;
        let b = slot("run-b").pattern;
        assert_ne!(a, b);
        keep(&["run-b"]);
        assert_eq!(slot("run-b").pattern, b);
        // The old ring: the centre is out, as in "Attuale".
        assert_eq!((PATTERNS[0].f)(At { t: 0., p: 0., i: 4, c: 1., r: 1., x: 0., y: 0. }), Dot::Opacity(0.));
    }

    /// Every pattern, dot by dot, as runPatterns.ts paints it (scripts/shell/run-patterns-fixture.mjs).
    #[test]
    fn the_patterns_are_the_apps() {
        #[derive(serde::Deserialize)]
        struct Frame {
            t: f32,
            dots: Vec<[f32; 2]>,
        }
        #[derive(serde::Deserialize)]
        struct Fixture {
            id: u32,
            frames: Vec<Frame>,
        }
        let fixtures: Vec<Fixture> = serde_json::from_str(include_str!("../../tests/run-patterns.json")).unwrap();
        assert_eq!(fixtures.len(), PATTERNS.len());
        for (fixture, pattern) in fixtures.iter().zip(PATTERNS) {
            assert_eq!(fixture.id, pattern.id);
            for frame in &fixture.frames {
                let p = fr(frame.t / pattern.dur);
                for (i, want) in frame.dots.iter().enumerate() {
                    let (c, r) = ((i % 3) as f32, (i / 3) as f32);
                    let (o, s) = (pattern.f)(At { t: frame.t, p, i, c, r, x: c - 1., y: r - 1. }).paint();
                    assert!((o - want[0]).abs() < 2e-3 && (s - want[1]).abs() < 2e-3, "{} dot {i} at {}: {o}, {s} for {want:?}", pattern.name, frame.t);
                }
            }
        }
    }
}
