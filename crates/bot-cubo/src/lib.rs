//! Clock-free Bot Cubo geometry and animation. Time is measured in seconds.
mod animation;
mod color;
mod geometry;
mod player;
mod render;
pub use animation::Persona;
pub use color::face_tone;
pub use player::Player;
pub use render::{Look, frame_svg};
use std::f64::consts::{PI, TAU};
type V = [f64; 2];
fn lerp(a: f64, b: f64, k: f64) -> f64 {
    a + (b - a) * k
}
fn unit(v: f64) -> f64 {
    v.clamp(0., 1.)
}
fn smooth(a: f64, b: f64, v: f64) -> f64 {
    let k = unit((v - a) / (b - a));
    k * k * (3. - 2. * k)
}
fn window(t: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    smooth(a, b, t) * (1. - smooth(c, d, t))
}
fn cubic(k: f64) -> f64 {
    let k = unit(k);
    if k < 0.5 {
        4. * k * k * k
    } else {
        1. - (-2. * k + 2.).powi(3) / 2.
    }
}
fn out(k: f64) -> f64 {
    1. - (1. - unit(k)).powi(3)
}
fn sine(k: f64) -> f64 {
    (1. - (PI * unit(k)).cos()) / 2.
}
fn back(k: f64) -> f64 {
    let x = unit(k) - 1.;
    1. + 2.6 * x.powi(3) + 1.6 * x.powi(2)
}
fn damp(t: f64, a: f64, d: f64, f: f64) -> f64 {
    if t < 0. {
        0.
    } else {
        a * (-d * t).exp() * (f * t).cos()
    }
}
fn pulse(t: f64, a: f64, w: f64) -> f64 {
    (-((t - a) / w).powi(2)).exp()
}
fn blink(t: f64) -> f64 {
    if !(0. ..=0.24).contains(&t) {
        0.
    } else if t < 0.065 {
        (t / 0.065).powi(3)
    } else if t < 0.1 {
        1.
    } else {
        1. - out((t - 0.1) / 0.14)
    }
}
pub fn seed_of(id: &str) -> u32 {
    if id.is_empty() {
        11
    } else {
        id.encode_utf16()
            .fold(2166136261, |h, x| (h ^ u32::from(x)).wrapping_mul(16777619))
            % 9973
            + 1
    }
}
fn hash(i: i32, seed: u32) -> f64 {
    let h = ((i as u32) ^ 0x9e3779b9).wrapping_mul(0x85ebca6b) ^ seed.wrapping_mul(0xc2b2ae35);
    let h = (h ^ (h >> 13)).wrapping_mul(0x27d4eb2f);
    f64::from(h ^ (h >> 16)) / 4294967296.
}
fn noise(t: f64, seed: u32) -> f64 {
    let i = t.floor() as i32;
    lerp(hash(i, seed), hash(i + 1, seed), sine(t - t.floor())) * 2. - 1.
}
struct Schedule {
    times: Vec<f64>,
    period: f64,
}
impl Schedule {
    fn new(mut seed: u32, min: f64, max: f64, period: f64) -> Self {
        let mut next = || {
            seed = seed.wrapping_add(0x6d2b79f5);
            let mut t = (seed ^ (seed >> 15)).wrapping_mul(seed | 1);
            t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
            f64::from(t ^ (t >> 14)) / 4294967296.
        };
        let mut times = vec![];
        let mut t = min * next();
        while t < period {
            times.push(t);
            t += lerp(min, max, next())
        }
        Self { times, period }
    }
    fn last(&self, t: f64) -> Option<(i32, f64, f64)> {
        if t < self.times[0] {
            return None;
        }
        let lap = (t / self.period).floor() as i32;
        let n = self.times.len() as i32;
        let i = lap * n
            + self
                .times
                .partition_point(|x| *x <= t - f64::from(lap) * self.period) as i32
            - 1;
        let at = |i: i32| {
            f64::from(i.div_euclid(n)) * self.period + self.times[i.rem_euclid(n) as usize]
        };
        Some((i, at(i), at(i + 1)))
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Face {
    Pillole,
    Rettangoli,
    Terminale,
}
impl Face {
    pub fn of(shape: &str) -> Self {
        match shape {
            "codex" | "capsule" | "wedge" => Self::Terminale,
            "claude-code" | "tablet" | "square" | "house" | "hex" | "cylinder" => Self::Rettangoli,
            _ => Self::Pillole,
        }
    }
    fn style(self) -> [f64; 3] {
        match self {
            Self::Pillole => [0.3, 0.26 * 1.16, 0.6 * 1.16],
            Self::Terminale => [0.32, 0.26 * 1.16, 0.6 * 1.16],
            Self::Rettangoli => [0.3 * 1.12, 0.26 * 1.16 * 1.08, 0.6 * 1.16 * 0.86],
        }
    }
    fn eyes(self, tall: f64, wide: f64) -> [Stroke; 2] {
        let [gap, w, h] = self.style();
        let w = w * wide;
        let hh = (h * tall - w).max(0.) / 2.;
        [-gap, gap].map(|x| Stroke {
            pts: [[x, 0.07 + hh], [x, 0.07], [x, 0.07 - hh]],
            w,
        })
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum State {
    #[default]
    Idle,
    Waiting,
    Streaming,
    Thinking,
    Orbit,
    Running,
    Reading,
    Coding,
    Searching,
    Progress,
    Working,
    Sending,
    Receiving,
    Done,
    Failed,
}
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stroke {
    pts: [V; 3],
    w: f64,
}
impl Stroke {
    fn blend(self, b: Self, k: f64) -> Self {
        Self {
            pts: std::array::from_fn(|i| {
                std::array::from_fn(|j| lerp(self.pts[i][j], b.pts[i][j], k))
            }),
            w: lerp(self.w, b.w, k),
        }
    }
    fn scaled(self, k: f64, tall: f64, wide: f64) -> Self {
        let cx = (self.pts[0][0] + self.pts[2][0]) / 2.;
        let cy = (self.pts[0][1] + self.pts[2][1]) / 2.;
        Self {
            pts: self
                .pts
                .map(|[x, y]| [cx + (x - cx) * k * wide, cy + (y - cy) * k * tall]),
            w: self.w * k * wide,
        }
    }
}
const PROMPT: Stroke = Stroke {
    pts: [[-0.15, 0.31], [0.15, 0.05], [-0.15, -0.21]],
    w: 0.78,
};
const CURSOR: Stroke = Stroke {
    pts: [[-0.19, -0.3], [0., -0.3], [0.19, -0.3]],
    w: 0.78,
};
#[derive(Clone, Debug, PartialEq)]
enum Sign {
    Capsule,
    Lines(Vec<Stroke>),
    Rect {
        x: f64,
        y: f64,
        hw: f64,
        hh: f64,
        rx: f64,
    },
}
impl Sign {
    fn line(s: Stroke) -> Self {
        Self::Lines(vec![s])
    }
    fn block(y: f64, hw: f64, hh: f64, rx: f64) -> Self {
        Self::Rect {
            x: 0.,
            y,
            hw,
            hh,
            rx,
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
struct Decor {
    block: bool,
    x: f64,
    y: f64,
    size: f64,
    sx: f64,
    sy: f64,
    rot: f64,
    alpha: f64,
    light: bool,
}
#[derive(Debug, Clone, PartialEq)]
/// Body rotations are degrees. Translation and gaze are in body coordinates
/// (x right, y up). The undeformed cube has half extents of one on each axis.
pub struct Pose {
    pub yaw: f64,
    pub pitch: f64,
    pub roll: f64,
    pub turn_x: f64,
    pub turn_y: f64,
    pub x: f64,
    pub y: f64,
    pub sx: f64,
    pub sy: f64,
    pub scale: f64,
    pub half: [f64; 3],
    pub rk: f64,
    pub gu: f64,
    pub gv: f64,
    pub lids: V,
    pub eye_alpha: f64,
    eyes: [Stroke; 2],
    signs: [Sign; 2],
    decor: Vec<Decor>,
}
impl Pose {
    pub fn rest(face: Face) -> Self {
        let signs = match face {
            Face::Pillole => [Sign::Capsule, Sign::Capsule],
            Face::Rettangoli => std::array::from_fn(|_| Sign::block(0., 0.56, 0.44, 0.32)),
            Face::Terminale => [Sign::line(PROMPT), Sign::line(CURSOR)],
        };
        Self {
            yaw: 0.,
            pitch: 0.,
            roll: 0.,
            turn_x: 0.,
            turn_y: 0.,
            x: 0.,
            y: 0.,
            sx: 1.,
            sy: 1.,
            scale: 1.,
            half: [1.; 3],
            rk: 1.,
            gu: 0.,
            gv: 0.,
            lids: [0.; 2],
            eye_alpha: 1.,
            eyes: face.eyes(1., 1.),
            signs,
            decor: vec![],
        }
    }
    fn both(&mut self, lid: f64) {
        self.lids = self.lids.map(|x| x.max(lid))
    }
    fn squash(&mut self, k: f64) {
        self.sy -= k;
        self.sx += k * 0.55
    }
    fn scale_eyes(&mut self, k: f64, tall: f64, wide: f64) {
        self.eyes = self.eyes.map(|e| e.scaled(k, tall, wide))
    }
    fn follow(&mut self, k: f64) {
        self.yaw += self.gu * 42. * k;
        self.pitch += self.gv * 48. * k
    }
    fn gaze(&mut self, g: [f64; 3], f: f64) {
        let f = g[2] * f;
        self.gu = self.gu * (1. - 0.7 * f) + g[0] * 0.17 * f;
        self.gv = self.gv * (1. - 0.7 * f) + g[1] * 0.12 * f;
        self.yaw += g[0] * 22. * f;
        self.pitch += g[1] * 16. * f
    }
    fn blend(a: &Self, mut b: Self, k: f64) -> Self {
        macro_rules! mix {
            ($($field:ident),*) => {
                $(b.$field = lerp(a.$field, b.$field, k);)*
            };
        }
        mix!(yaw, pitch, roll, x, y, sx, sy, scale, rk, gu, gv, eye_alpha);
        let nearest = |x: f64| x - 90. * (x / 90. + 0.5).floor();
        b.turn_x = lerp(nearest(a.turn_x), b.turn_x, k);
        b.turn_y = lerp(nearest(a.turn_y), b.turn_y, k);
        for i in 0..3 {
            b.half[i] = lerp(a.half[i], b.half[i], k)
        }
        for i in 0..2 {
            b.lids[i] = lerp(a.lids[i], b.lids[i], k);
            b.eyes[i] = a.eyes[i].blend(b.eyes[i], k)
        }
        if k < 0.5 {
            b.signs = a.signs.clone()
        }
        let mut decor = a.decor.clone();
        for d in &mut decor {
            if d.block {
                d.x *= 1. - k;
                d.y *= 1. - k;
                d.size *= 1. - k
            } else {
                d.alpha *= 1. - k
            }
        }
        for d in &mut b.decor {
            d.alpha *= k
        }
        decor.append(&mut b.decor);
        b.decor = decor;
        b
    }
}

#[cfg(test)]
mod parity;
