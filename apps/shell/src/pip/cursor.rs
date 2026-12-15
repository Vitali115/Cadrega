//! The agent's pointer's motion on a card, without its drawing (packages/browser/src/cursor-motion.ts):
//! Codex's springs and curved flights, the wobble on arrival, the exit that fades, shrinks and
//! blurs. Points are the page view's; a pose says where the tip is and how the glyph is turned,
//! stretched and faded. A port, step for step: the TypeScript's poses hold here (`tests`, from
//! golden/cursor-motion.json, which apps/renderer/src/pip/native-golden.test.ts writes).
use std::f64::consts::{PI, SQRT_2};

/// Where the tip is and how the glyph is drawn.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CursorPose {
    pub x: f64,
    pub y: f64,
    /// Degrees, around the tip.
    pub rotate: f64,
    pub scale_x: f64,
    pub scale_y: f64,
    pub opacity: f64,
    /// Points of blur (the exit).
    pub blur: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CursorState {
    pub x: f64,
    pub y: f64,
    pub visible: f64,
    pub moving: bool,
}

const REST: f64 = 0.;
const STEP: f64 = 1. / 240.;

#[derive(Clone, Copy, Debug)]
struct Spring {
    v: f64,
    vel: f64,
    to: f64,
    response: f64,
    damping: f64,
}

impl Spring {
    const fn new(response: f64, damping: f64) -> Self {
        Self { v: 0., vel: 0., to: 0., response, damping }
    }
    fn advance(&mut self, dt: f64) {
        let w = 2. * PI;
        let k = ((w * w) / (self.response * self.response)).min(1. / (2. * STEP * STEP));
        let c = 2. * k.sqrt() * self.damping;
        let f = -k * (self.v - self.to) - c * self.vel;
        self.vel += f * dt;
        self.v += self.vel * dt;
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Pt {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, Debug)]
struct Move {
    from: Pt,
    to: Pt,
    dir: Pt,
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}
fn clamp(v: f64, a: f64, b: f64) -> f64 {
    a.max(b.min(v))
}
fn bez(p: &[Pt; 4], t: f64) -> Pt {
    let u = 1. - t;
    Pt {
        x: u * u * u * p[0].x + 3. * u * u * t * p[1].x + 3. * u * t * t * p[2].x + t * t * t * p[3].x,
        y: u * u * u * p[0].y + 3. * u * u * t * p[1].y + 3. * u * t * t * p[2].y + t * t * t * p[3].y,
    }
}
fn tangent(p: &[Pt; 4], t: f64) -> Pt {
    let u = 1. - t;
    Pt {
        x: 3. * u * u * (p[1].x - p[0].x) + 6. * u * t * (p[2].x - p[1].x) + 3. * t * t * (p[3].x - p[2].x),
        y: 3. * u * u * (p[1].y - p[0].y) + 6. * u * t * (p[2].y - p[1].y) + 3. * t * t * (p[3].y - p[2].y),
    }
}

/// Said once the tip is where it was sent (true), or when another move or a hide took its place.
pub type Arrived = Box<dyn FnOnce(bool)>;

/// One pointer's motion. `clock`: milliseconds, monotonic (the wobble's time).
pub struct CursorMotion {
    reduce: bool,
    clock: Box<dyn Fn() -> f64>,
    x: Spring,
    y: Spring,
    angle: Spring,
    visible: Spring,
    progress: Spring,
    path: Option<[Pt; 4]>,
    motion: Option<Move>,
    arrived: Option<Arrived>,
    wobble_at: f64,
    width: f64,
    height: f64,
}

impl CursorMotion {
    pub fn new(reduce: bool, clock: Box<dyn Fn() -> f64>) -> Self {
        Self {
            reduce,
            clock,
            x: Spring::new(0.19, 0.9),
            y: Spring::new(0.19, 0.9),
            angle: Spring::new(0.12, 0.9),
            visible: Spring::new(0.42, 0.86),
            progress: Spring::new(0.19, 0.94),
            path: None,
            motion: None,
            arrived: None,
            wobble_at: -1.,
            width: 0.,
            height: 0.,
        }
    }

    /// On the real clock: milliseconds since the first ask.
    pub fn live(reduce: bool) -> Self {
        Self::new(reduce, Box::new(crate::switches::since_start))
    }

    fn inside(&self, p: Pt) -> Pt {
        if self.width > 8. && self.height > 8. { Pt { x: clamp(p.x, 4., self.width - 4.), y: clamp(p.y, 4., self.height - 4.) } } else { p }
    }

    fn settle(&mut self, ok: bool) {
        if let Some(done) = self.arrived.take() {
            done(ok);
        }
    }

    fn turn(&mut self, to: f64) {
        self.angle.to = self.angle.v + ((((to - self.angle.v + 540.) % 360.) + 360.) % 360.) - 180.;
    }

    fn jump(&mut self, p: Pt) {
        self.x.v = p.x;
        self.x.to = p.x;
        self.y.v = p.y;
        self.y.to = p.y;
        self.x.vel = 0.;
        self.y.vel = 0.;
        self.angle.v = REST;
        self.angle.to = REST;
        self.angle.vel = 0.;
        self.path = None;
        self.motion = None;
    }

    /// The area the tip stays inside, 4 points from its edges.
    pub fn size(&mut self, width: f64, height: f64) {
        self.width = width;
        self.height = height;
    }

    /// Flies to a point (or jumps there, shown at once, when hidden or not animated); `done` once the tip is there.
    pub fn go(&mut self, px: f64, py: f64, animate: bool, done: Option<Arrived>) {
        let to = self.inside(Pt { x: px, y: py });
        self.settle(true);
        if self.visible.to < 0.5 || !animate || self.reduce {
            let was_hidden = self.visible.v < 0.05;
            self.jump(to);
            if was_hidden || !animate || self.reduce {
                self.visible.v = 1.;
                self.visible.to = 1.;
                self.visible.vel = 0.;
            } else {
                self.visible.to = 1.;
            }
            self.wobble_at = if self.reduce || !animate { -1. } else { (self.clock)() };
            if let Some(done) = done {
                done(true);
            }
            return;
        }
        let from = Pt { x: self.x.v, y: self.y.v };
        let d = (to.x - from.x).hypot(to.y - from.y);
        self.wobble_at = -1.;
        if d < 0.5 {
            if let Some(done) = done {
                done(true);
            }
            return;
        }
        let dir = Pt { x: (to.x - from.x) / d, y: (to.y - from.y) / d };
        self.motion = Some(Move { from, to, dir });
        if d <= 196. {
            self.path = None;
            self.x.response = 0.19;
            self.y.response = 0.19;
            self.x.to = to.x;
            self.y.to = to.y;
        } else {
            let back = Pt { x: SQRT_2 / 2., y: SQRT_2 / 2. };
            let l1 = clamp(0.42 * d, 48., 640.);
            let l2 = clamp(0.15 * d, 48., 640.);
            let bend = clamp(0.18 * d, 30., 200.) * if to.x >= from.x { -1. } else { 1. };
            let n = Pt { x: -dir.y, y: dir.x };
            self.path = Some([
                from,
                self.inside(Pt { x: from.x + dir.x * l1 + n.x * bend, y: from.y + dir.y * l1 + n.y * bend }),
                self.inside(Pt { x: to.x + back.x * l2, y: to.y + back.y * l2 }),
                to,
            ]);
            self.progress.v = 0.;
            self.progress.vel = 0.;
            self.progress.to = 1.;
            self.progress.response = clamp((0.42 + 0.22 * clamp((d - 180.) / 760., 0., 1.)) * 0.7, 0.12, 2.2);
            let r = clamp(0.18 * self.progress.response, 0.035, 0.12);
            self.x.response = r;
            self.y.response = r;
        }
        self.arrived = done;
    }

    /// Fades out where it is.
    pub fn hide(&mut self, animate: bool) {
        self.settle(true);
        self.motion = None;
        self.path = None;
        self.wobble_at = -1.;
        self.visible.to = 0.;
        if !animate || self.reduce {
            self.visible.v = 0.;
            self.visible.vel = 0.;
        }
    }

    /// Back at a point after a pause, fading in where it was (the person held the page).
    pub fn appear(&mut self, px: f64, py: f64) {
        self.settle(true);
        self.motion = None;
        self.path = None;
        let p = self.inside(Pt { x: px, y: py });
        if self.visible.v < 0.05 {
            self.jump(p);
        } else {
            self.x.to = p.x;
            self.y.to = p.y;
        }
        self.visible.to = 1.;
        if self.reduce {
            self.visible.v = 1.;
            self.visible.vel = 0.;
        }
    }

    /// Advances the springs by `seconds`; true while something still moves.
    pub fn advance(&mut self, seconds: f64) -> bool {
        let mut dt = seconds.max(0.).min(0.25);
        while dt > 0. {
            let h = STEP.min(dt);
            dt -= h;
            if let Some(path) = self.path {
                self.progress.advance(h);
                let t = clamp(self.progress.v, 0., 1.);
                let p = bez(&path, t);
                self.x.to = p.x;
                self.y.to = p.y;
                let g = tangent(&path, t);
                if g.x.hypot(g.y) > 1. {
                    self.turn(if t > 0.85 { REST } else { g.y.atan2(g.x) * 180. / PI + 135. });
                }
            }
            self.x.advance(h);
            self.y.advance(h);
            self.angle.advance(h);
            self.visible.advance(h);
        }
        if let Some(m) = self.motion {
            let near = (m.to.x - self.x.v).hypot(m.to.y - self.y.v) <= 0.85 && self.x.vel.hypot(self.y.vel) <= 12. && (self.path.is_none() || self.progress.v >= 0.999);
            if near {
                self.x.v = m.to.x;
                self.x.to = m.to.x;
                self.y.v = m.to.y;
                self.y.to = m.to.y;
                self.x.vel = 0.;
                self.y.vel = 0.;
                self.path = None;
                self.motion = None;
                self.angle.to = REST;
                self.wobble_at = if self.reduce { -1. } else { (self.clock)() };
                self.settle(true);
            }
        }
        if self.wobble_at >= 0. && ((self.clock)() - self.wobble_at) / 1000. > 1.41 {
            self.wobble_at = -1.;
        }
        self.motion.is_some()
            || self.wobble_at >= 0.
            || (self.visible.v - self.visible.to).abs() > 0.001
            || (self.angle.v - self.angle.to).abs() > 0.05
            || self.x.vel.abs() + self.y.vel.abs() > 0.01
    }

    pub fn pose(&self) -> CursorPose {
        let v = self.visible.v;
        let s = lerp(0.4, 1., clamp(v, 0., 1.));
        let (mut rot, mut sx, mut sy) = (self.angle.v, 1., 1.);
        if let (Some(m), None) = (self.motion, self.path) {
            let d = (m.to.x - m.from.x).hypot(m.to.y - m.from.y);
            let d = if d != 0. { d } else { 1. };
            let done = 1. - (m.to.x - self.x.v).hypot(m.to.y - self.y.v) / d;
            let k = (PI * clamp(done, 0., 1.)).sin();
            rot += clamp(m.dir.x * 0.75 - m.dir.y * 0.62, -1., 1.) * 70. * k;
            sy = 1. - 0.15 * k;
        }
        if self.path.is_some() {
            let speed = self.x.vel.hypot(self.y.vel);
            sx = clamp(1. - speed / 5500., 0.65, 1.);
        }
        if self.wobble_at >= 0. {
            let t = ((self.clock)() - self.wobble_at) / 1000.;
            if t <= 1.41 {
                rot += 12.5 * ((2. * PI * t) / 0.66).sin() * ((PI * t) / 1.41).sin();
            }
        }
        CursorPose {
            x: self.x.v,
            y: self.y.v,
            rotate: rot,
            scale_x: s * sx,
            scale_y: s * sy,
            opacity: clamp(v, 0., 1.),
            blur: if v < 0.999 { lerp(5., 0., clamp(v, 0., 1.)) } else { 0. },
        }
    }

    pub fn state(&self) -> CursorState {
        CursorState { x: self.x.v, y: self.y.v, visible: self.visible.v, moving: self.motion.is_some() }
    }
}

/// Where the glyph's tip is in its own 28-point box: the point the pose's x and y name.
pub const CURSOR_TIP: f64 = 3.7;

/// A size in points.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CursorFrame {
    pub width: f64,
    pub height: f64,
}

/// The part of the page's view a picture of it holds, in the view's points: the page's CSS
/// viewport times its zoom and a fixed viewport's shrink (`input_scale`).
pub fn picture_frame(viewport: CursorFrame, zoom: f64, input_scale: f64) -> CursorFrame {
    let z = if zoom.is_finite() && zoom > 0. { zoom } else { 1. };
    let s = if input_scale.is_finite() && input_scale > 0. { input_scale } else { 1. };
    let k = z * s;
    CursorFrame { width: viewport.width * k, height: viewport.height * k }
}

/// The agent's pointer on a card: its tip mapped through the part of the view the card's
/// picture holds onto the card as drawn. `k`: card points per view point; `inside`: the tip is
/// on the picture (a pointer past the picture's edge is not drawn on the card).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OnCard {
    pub x: f64,
    pub y: f64,
    pub k: f64,
    pub inside: bool,
}

pub fn cursor_on_card(tip: (f64, f64), frame: CursorFrame, card: (f64, f64)) -> OnCard {
    let kx = card.0 / frame.width.max(1.);
    let ky = card.1 / frame.height.max(1.);
    OnCard { x: tip.0 * kx, y: tip.1 * ky, k: kx.min(ky), inside: tip.0 >= 0. && tip.1 >= 0. && tip.0 <= frame.width && tip.1 <= frame.height }
}

/// How large the pointer's glyph is drawn on a card: between 55 and 85 % of its size over the page.
pub fn cursor_glyph_scale(k: f64) -> f64 {
    0.55_f64.max(0.85_f64.min(k * 2.2))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::rc::Rc;

    #[test]
    fn maps_the_tip_onto_a_card_and_sizes_its_glyph() {
        assert_eq!(picture_frame(CursorFrame { width: 1000., height: 500. }, 1.25, 0.8), CursorFrame { width: 1000., height: 500. });
        assert_eq!(picture_frame(CursorFrame { width: 10., height: 5. }, f64::NAN, -1.), CursorFrame { width: 10., height: 5. });
        let on = cursor_on_card((500., 250.), CursorFrame { width: 1000., height: 500. }, (400., 200.));
        assert_eq!(on, OnCard { x: 200., y: 100., k: 0.4, inside: true });
        assert!(!cursor_on_card((1001., 0.), CursorFrame { width: 1000., height: 500. }, (400., 200.)).inside);
        assert_eq!(cursor_glyph_scale(0.1), 0.55);
        assert_eq!(cursor_glyph_scale(0.3), 0.66);
        assert_eq!(cursor_glyph_scale(1.), 0.85);
    }

    #[test]
    fn says_it_arrived_once_and_when_a_later_move_takes_its_place() {
        let clock = Rc::new(Cell::new(0.));
        let now = clock.clone();
        let mut m = CursorMotion::new(false, Box::new(move || now.get()));
        m.size(800., 500.);
        m.go(100., 100., true, None);
        let heard = Rc::new(Cell::new(0));
        let first = heard.clone();
        m.go(400., 300., true, Some(Box::new(move |ok| first.set(first.get() + if ok { 1 } else { 100 }))));
        let second = heard.clone();
        // Another move settles the first: said once, as arrived.
        m.go(420., 300., true, Some(Box::new(move |_| second.set(second.get() + 10))));
        assert_eq!(heard.get(), 1);
        for _ in 0..240 {
            clock.set(clock.get() + 1000. / 60.);
            m.advance(1. / 60.);
        }
        assert_eq!(heard.get(), 11);
        assert!(!m.state().moving);
        assert_eq!((m.state().x, m.state().y), (420., 300.));
    }

    /// The poses the TypeScript computes for the same script, frame by frame.
    #[test]
    fn the_typescripts_poses_hold() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("golden/cursor-motion.json")).unwrap();
        for scenario in doc["scenarios"].as_array().unwrap() {
            let name = scenario["name"].as_str().unwrap();
            let clock = Rc::new(Cell::new(0.));
            let now = clock.clone();
            let mut m = CursorMotion::new(scenario["reduce"].as_bool().unwrap(), Box::new(move || now.get()));
            let mut frame = 0;
            for step in scenario["steps"].as_array().unwrap() {
                let n = |k: &str| step[k].as_f64().unwrap();
                match step["op"].as_str().unwrap() {
                    "size" => m.size(n("width"), n("height")),
                    "move" => m.go(n("x"), n("y"), step["animate"].as_bool().unwrap(), None),
                    "hide" => m.hide(step["animate"].as_bool().unwrap()),
                    "appear" => m.appear(n("x"), n("y")),
                    "advance" => {
                        clock.set(clock.get() + n("dt") * 1000.);
                        let moving = m.advance(n("dt"));
                        let p = m.pose();
                        let want = &step["pose"];
                        assert_eq!(moving, step["moving"].as_bool().unwrap(), "{name} frame {frame}: moving");
                        for (got, key) in [(p.x, "x"), (p.y, "y"), (p.rotate, "rotate"), (p.scale_x, "scaleX"), (p.scale_y, "scaleY"), (p.opacity, "opacity"), (p.blur, "blur")] {
                            let w = want[key].as_f64().unwrap();
                            assert!((got - w).abs() <= 1e-6 * (1. + w.abs()), "{name} frame {frame} {key}: {got} vs {w}");
                        }
                        frame += 1;
                    }
                    other => panic!("{other}"),
                }
            }
            assert!(frame > 0, "{name}");
        }
    }
}
