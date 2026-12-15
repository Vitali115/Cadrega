//! Seeded base motion and the registered Bot clips, matching animazioni/registro.ts.
use super::*;
mod eyes;
mod idle;
mod moments;
/// Face proportions and seeded schedules shared by every clip for one Bot.
pub struct Persona {
    pub(crate) face: Face,
    pub(crate) seed: u32,
    blinks: Schedule,
    thoughts: Schedule,
    calls: Schedule,
    gestures: [Schedule; 2],
}
impl Persona {
    pub fn new(face: Face, seed: u32) -> Self {
        Self {
            face,
            seed,
            blinks: Schedule::new(seed, 2.3, 5.4, 600.),
            thoughts: Schedule::new(seed.wrapping_add(701), 4.2, 7.5, 900.),
            calls: Schedule::new(seed.wrapping_add(701), 10., 16., 600.),
            gestures: [
                Schedule::new(seed.wrapping_add(101), 2.8, 5.6, 600.),
                Schedule::new(seed.wrapping_add(211), 1.9, 3.8, 600.),
            ],
        }
    }
    fn life(&self, time: f64) -> Pose {
        let mut p = Pose::rest(self.face);
        let seed = self.seed;
        if let Some((i, at, _)) = self.blinks.last(time) {
            let t = time - at;
            let second = if hash(i, seed.wrapping_add(3)) < 0.18 {
                blink(t - 0.27)
            } else {
                0.
            };
            p.both(blink(t).max(second))
        }
        let i = (time / 0.55).floor() as i32;
        let k = out((time - f64::from(i) * 0.55) / 0.05);
        let saccade = |salt, amp| {
            (lerp(
                hash(i - 1, seed.wrapping_add(salt)),
                hash(i, seed.wrapping_add(salt)),
                k,
            ) * 2.
                - 1.)
                * amp
        };
        p.gu = saccade(31, 0.012);
        p.gv = saccade(32, 0.009);
        p.yaw = 2. * noise(time * 0.17, seed);
        p.pitch = 1.5 * noise(time * 0.13, seed.wrapping_add(1));
        p.roll = 1.1 * noise(time * 0.11, seed.wrapping_add(2));
        let b = (TAU * time / 3.4).sin();
        p.y = 0.012 * b;
        p.sx -= 0.006 * b;
        p.sy += 0.012 * b;
        p
    }
    /// Sample a clip independently of playback. Both clocks are in seconds. The
    /// clip clock resets on entry, while the life clock drives breathing and blinks.
    pub fn sample(&self, s: State, variant: u32, t: f64, time: f64) -> Pose {
        let v = variant % s.variants();
        let mut p = self.life(time);
        let f = self.face;
        match s {
            State::Idle => idle::idle(&mut p, self, v, t, time),
            State::Running => {
                let hit = pulse(t, 0.2, 0.11);
                p.squash(
                    0.04 * hit
                        - if t > 0.32 {
                            damp(t - 0.32, 0.014, 7., 15.)
                        } else {
                            0.
                        },
                );
                p.yaw = 0.;
                p.pitch = -5. - 3. * hit;
                p.roll = 0.;
                p.y -= 0.006 * hit;
                p.gv -= 0.045;
                p.eyes = f.eyes(0.78, 1.);
                if f == Face::Terminale {
                    let s = Sign::line(arrow(0.06 * hit));
                    p.signs = [s.clone(), s]
                }
            }
            State::Streaming => {
                let k = cubic(t / 0.36);
                p.scale = 1. - k;
                p.eye_alpha = 1. - smooth(0., 0.6, k);
                p.both(smooth(0., 0.5, k));
                let spread = back((t - 0.06) / 0.42);
                for i in 0..3 {
                    let since = t - 0.42 - f64::from(i) * 0.15;
                    let (mut lift, mut sy, mut rot) = (0., 1., 0.);
                    if since >= 0. {
                        let a = since % 1.;
                        if a < 0.44 {
                            let u = a / 0.44;
                            lift = 0.34 * 4. * u * (1. - u);
                            sy += 0.14 * (PI * u).sin();
                            rot = if i == 1 { -7. } else { 7. } * (TAU * u).sin()
                        } else {
                            sy -= damp(a - 0.44, 0.2, 13., 24.)
                        }
                    }
                    p.decor.push(Decor {
                        block: true,
                        x: f64::from(i - 1) * 1.04 * spread,
                        y: -0.45 + lift,
                        size: 0.34 * unit(spread),
                        sx: 1. / sy.sqrt(),
                        sy,
                        rot,
                        alpha: 1.,
                        light: false,
                    })
                }
            }
            State::Working => {
                let ph = (t % 3.2).min(1.2);
                p.eyes = f.eyes(0.78, 1.);
                p.gv -= 0.04;
                let sq = if ph < 0.16 {
                    0.1 * out(ph / 0.16)
                } else if ph < 0.66 {
                    let u = (ph - 0.16) / 0.5;
                    p.y += 0.3 * 4. * u * (1. - u);
                    let k = unit((ph - 0.18) / 0.44);
                    if k < 1. {
                        p.turn_x = 90. * cubic(k)
                    }
                    -0.07 * (1. - u).powi(2)
                } else {
                    damp(ph - 0.66, 0.14, 8., 17.)
                };
                p.squash(sq);
                p.eye_alpha = unit(1. - smooth(0.12, 0.2, ph) + smooth(0.62, 0.72, ph));
                if ph >= 0.62 {
                    p.both(1. - smooth(0.64, 0.8, ph))
                }
                if f == Face::Terminale {
                    p.signs = [Sign::line(arrow(0.)), Sign::block(0., 0.62, 0.4, 0.24)]
                }
            }
            State::Reading => eyes::reading(&mut p, self, t),
            State::Thinking => eyes::thinking(&mut p, self, t),
            State::Searching => eyes::searching(&mut p, self, t),
            State::Coding => eyes::coding(&mut p, f, t),
            State::Progress => progress(&mut p, self, t, v),
            State::Waiting => moments::waiting(&mut p, self, t),
            State::Orbit | State::Sending | State::Receiving => moments::messages(&mut p, s, t),
            State::Done => moments::done(&mut p, self, v, t),
            State::Failed => moments::failed(&mut p, self, v, t),
        }
        p
    }
}
fn arrow(x: f64) -> Stroke {
    Stroke {
        pts: [
            [x - 0.14 * 1.04, 0.31],
            [x + 0.14 * 1.04, 0.05],
            [x - 0.14 * 1.04, -0.21],
        ],
        w: 0.78,
    }
}
fn bar(x: f64, y: f64, w: f64) -> Stroke {
    Stroke {
        pts: [[-x, y], [0., y], [x, y]],
        w,
    }
}
fn move_line(mut s: Stroke, dx: f64, dy: f64) -> Stroke {
    s.pts = s.pts.map(|[x, y]| [x + dx, y + dy]);
    s
}
fn progress(p: &mut Pose, who: &Persona, t: f64, v: u32) {
    let c = t % 4.2;
    let f = who.face;
    if v == 0 {
        let breath = window(c, 0., 0.45, 0.45, 0.57);
        let down = cubic((c - 0.45) / 0.6);
        let narrow = cubic((c - 1.05) / 0.5);
        let inside = 1. - back((c - 2.25) / 0.5);
        p.sy = lerp(p.sy, lerp(lerp(1., 0.64, down), 0.74, narrow), inside) + 0.035 * breath;
        p.sx = lerp(p.sx, lerp(lerp(1., 1.16, down), 0.76, narrow), inside) - 0.01 * breath;
        p.half[2] = lerp(1., 0.8, narrow * inside);
        p.rk = lerp(1., 0.55, narrow * inside);
        p.squash(damp(c - 2.75, 0.05, 8., 17.));
        let effort = window(c, 0.45, 0.7, 2.2, 2.5);
        p.both((0.85 * window(c, 0.45, 0.65, 0.95, 1.2)).max(0.3 * effort));
        p.eyes = f.eyes(1. + 0.12 * breath, 1.);
        p.scale_eyes(1., 1. - 0.1 * effort, 1.);
        p.gv -= 0.02 * effort;
        if f == Face::Terminale {
            p.signs[0] = Sign::line(arrow(0.));
            if c > 0.6 && c < 2.33 {
                p.signs = std::array::from_fn(|_| Sign::line(bar(0.22, -0.02, 0.7)))
            }
            if c > 2.17 && c < 2.41 {
                p.both(1. - (c - 2.29).abs() / 0.12)
            }
        }
    } else {
        let mut steps = 0.;
        let mut click = 0.;
        for (i, at) in [0.3, 0.85, 1.4].into_iter().enumerate() {
            let k = unit((c - at) / 0.2);
            steps += cubic(k);
            if c < 2.55 {
                p.roll += if i == 1 { 3. } else { -3. } * (PI * k).sin()
            }
            click += damp(c - at - 0.2, 0.03, 10., 22.)
        }
        let lv = steps * (1. - back((c - 2.55) / 0.42)) / 3.;
        p.half = [lerp(1., 0.62, lv), lerp(1., 1.07, lv), lerp(1., 0.86, lv)];
        p.y += p.half[1] - 1.;
        p.rk = lerp(1., 0.6, lv);
        p.squash(click + damp(c - 2.97, 0.06, 8., 17.));
        p.y += 0.08 * (PI * unit((c - 2.55) / 0.42)).sin();
        if c > 1.6 && c < 2.55 {
            p.x += 0.02 * noise(c * 3., who.seed.wrapping_add(81))
        }
        p.both(0.4 * lv);
        p.eyes = f.eyes(0.78, 1.);
        for e in &mut p.eyes {
            for a in &mut e.pts {
                a[0] *= lerp(1., 0.74, lv)
            }
        }
        p.scale_eyes(1. + 0.14 * (PI * unit((c - 2.55) / 0.6)).sin(), 1., 1.);
        if f == Face::Terminale {
            p.signs[0] = Sign::line(arrow(0.));
            if (0.5..2.67).contains(&c) {
                p.signs[1] = Sign::block(0., 0.62, 0.4, 0.24)
            }
        }
    }
}
