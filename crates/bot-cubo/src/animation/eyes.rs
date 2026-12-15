//! The gaze-led clips for reading, searching, thinking and editing a file.
use super::*;
pub(super) fn coding(p: &mut Pose, f: Face, t: f64) {
    let gt = t % 7.6;
    let pause = gt >= 6.;
    let st = if pause { gt - 4.5 } else { gt % 1.5 };
    let after = st - 0.76;
    let lift = if st < 0.6 {
        sine(st / 0.6)
    } else if st < 0.76 {
        1. - ((st - 0.6) / 0.16).powi(3)
    } else {
        0.
    };
    let squash = if after >= 0. && !(pause && after >= 0.9) {
        0.05 * (-after * 9.).exp() - damp(after, 0.015, 8., 18.) * smooth(0.04, 0.08, after)
    } else {
        0.
    };
    let hit = if after >= 0. { (-after * 7.).exp() } else { 0. };
    p.y += 0.04 * lift;
    p.pitch += -9. + 4. * lift - 3. * hit;
    p.squash(squash);
    let look = sine(1.4 * (PI * unit((gt - 6.) / 1.6)).sin());
    p.pitch += 6. * look;
    if gt > 7.01 && gt < 7.25 {
        p.both((PI * (gt - 7.01) / 0.24).sin())
    }
    p.gv += lerp(-0.07, 0.01, look);
    p.gu += 0.03 * (TAU * t / 9.).sin() * (1. - look);
    p.follow(0.3);
    if f == Face::Terminale {
        let h = 0.3 - 0.06 * hit + 0.02 * lift;
        p.signs = [
            Sign::line(move_line(PROMPT, 0., -0.03 * hit)),
            Sign::block(-0.38 + h, 0.56, h, 0.22),
        ]
    } else {
        p.eyes = f.eyes(0.78, 1.);
        p.scale_eyes(1., (0.82 - 0.14 * hit + 0.12 * look) / 0.78, 1.)
    }
}
pub(super) fn searching(p: &mut Pose, who: &Persona, t: f64) {
    let c = (t / 7.4).floor() as i32;
    let lt = t % 7.4;
    let place = |i: i32| {
        [
            if i % 2 == 0 { 1. } else { -1. } * (0.06 + 0.08 * hash(i, who.seed.wrapping_add(81))),
            -0.03 + 0.1 * hash(i, who.seed.wrapping_add(82)),
        ]
    };
    let mut found = 0.;
    let mut focus = 0.;
    let g = if lt < 6. {
        let i = (lt / 1.5).floor() as i32;
        let st = lt % 1.5;
        let a = place(c * 4 + i - 1);
        let b = place(c * 4 + i);
        focus = window(st, 0.5, 0.8, 1.3, 1.5);
        std::array::from_fn(|j| lerp(a[j], b[j], cubic(st / 0.5)))
    } else {
        let f = lt - 6.;
        found = back(f / 0.25) * (1. - smooth(1.05, 1.4, f));
        let hop = (PI * unit((f - 0.08) / 0.42)).sin();
        p.eyes = who.face.eyes(1.1, 1.);
        p.scale_eyes(1. + 0.1 * found, 1., 1.);
        p.lids = p.lids.map(|n| n.min(0.05));
        p.y += 0.045 * hop;
        p.sy += 0.03 * hop + damp(f - 0.5, -0.025, 7., 16.);
        p.sx -= 0.015 * hop;
        p.pitch += 3. * found;
        place(c * 4 + 3)
    };
    p.gu += g[0];
    p.gv += g[1];
    if found == 0. {
        p.eyes = who.face.eyes(1. - 0.1 * focus, 1.);
        p.both(0.14 * focus)
    }
    p.yaw += p.gu * 85.;
    p.pitch += p.gv * 60.;
    p.roll -= p.gu * 8.;
    if who.face == Face::Terminale && found <= 0.01 && t % 1.2 >= 0.75 {
        p.signs[1] = Sign::Lines(vec![])
    }
}
pub(super) fn thinking(p: &mut Pose, who: &Persona, t: f64) {
    let seed = who.seed;
    let ev = who.thoughts.last(t);
    let (i, dt, k) = ev.map_or((-1, t + 10., 1.), |(i, at, _)| {
        (i, t - at, sine((t - at) / 1.1))
    });
    let meta = |i: i32| {
        if i < 0 {
            [-0.08, 0.1, -1., 0.]
        } else if i > 0 && hash(i, seed.wrapping_add(73)) < 0.22 {
            [0.01, -0.02, 0., 1.]
        } else {
            let side = if i % 2 == 0 { -1. } else { 1. }
                * if hash(i, seed.wrapping_add(72)) < 0.2 {
                    -1.
                } else {
                    1.
                };
            [
                side * (0.08 + 0.05 * hash(i, seed.wrapping_add(74))),
                0.09 + 0.04 * hash(i, seed.wrapping_add(75)),
                side,
                0.,
            ]
        }
    };
    let a = meta(i - 1);
    let b = meta(i);
    let [u, v, r, pause] = std::array::from_fn(|j| lerp(a[j], b[j], k));
    p.gu += u + 0.012 * noise(t * 0.3, seed.wrapping_add(76));
    p.gv += v + 0.01 * noise(t * 0.26, seed.wrapping_add(77));
    p.scale_eyes(0.96, lerp(0.92, 0.8, pause), 1.);
    p.follow(0.75);
    p.roll += 6. * r;
    let breath = (TAU * t / 5.6).sin();
    p.y += 0.01 * breath;
    p.sy += 0.012 * breath;
    p.sx -= 0.006 * breath;
    p.both(0.28 * pause);
    if ev.is_some() {
        let d = dt - 0.2;
        if (0. ..=0.62).contains(&d) {
            p.both(if d < 0.18 {
                sine(d / 0.18)
            } else if d < 0.3 {
                1.
            } else {
                1. - sine((d - 0.3) / 0.32)
            })
        }
        if who.face == Face::Terminale && dt > 0.15 && dt < 1.05 {
            p.signs[1] = Sign::Lines(vec![])
        }
    }
}
pub(super) fn reading(p: &mut Pose, who: &Persona, t: f64) {
    let seed = who.seed;
    let term = who.face == Face::Terminale;
    let cycle = 4. * 2.04 + 1.1;
    let page = (t / cycle).floor() as i32;
    let ct = t % cycle;
    let lid = if term { 0.06 } else { 0.14 };
    p.pitch -= 4.;
    p.both(lid);
    if !term {
        p.eyes = who.face.eyes(1.06, 1.03)
    }
    let (gu, gv) = if ct < 8.16 {
        let row = (ct / 2.04).floor() as i32;
        let n = page * 4 + row;
        let last = n % 4 == 3;
        let len = if last {
            lerp(0.38, 0.55, hash(n, seed.wrapping_add(71)))
        } else {
            lerp(0.78, 1., hash(n, seed.wrapping_add(72)))
        };
        let count = if last {
            2
        } else if hash(n, seed.wrapping_add(73)) < 0.5 {
            3
        } else {
            4
        };
        let mut fix: Vec<_> = (0..count)
            .map(|i| {
                let jitter = if i == 0 || i == count - 1 {
                    0.
                } else {
                    (hash(n * 7 + i, seed.wrapping_add(74)) - 0.5) * 0.12
                };
                unit(lerp(0.04, len - 0.04, f64::from(i) / f64::from(count - 1)) + jitter)
            })
            .collect();
        let back = !last && hash(n, seed.wrapping_add(75)) < 0.22;
        if back {
            fix.insert(2, fix[1] - 0.04)
        }
        let rt = ct % 2.04;
        if rt < 1.7 {
            let d = 1.7 / fix.len() as f64;
            let i = ((rt / d) as usize).min(fix.len() - 1);
            let lt = rt - i as f64 * d;
            if i == 2 && back {
                let s = (PI * unit(lt / d)).sin();
                p.both(lid + 0.22 * s);
                p.pitch -= 1.5 * s
            }
            (
                -0.1 + 0.2 * lerp(fix[i.saturating_sub(1)], fix[i], sine(lt / 0.16)),
                0.05 - f64::from(row) * 0.034,
            )
        } else {
            let b = (rt - 1.7) / 0.34;
            let e = cubic(b);
            if !term {
                let smear = 0.16 * (PI * b).sin();
                p.scale_eyes(1., 1. - 0.4 * smear, 1. + smear)
            }
            (
                -0.1 + 0.2 * lerp(*fix.last().unwrap(), fix[0], e),
                0.05 - (f64::from(row) + e) * 0.034,
            )
        }
    } else {
        let pt = (ct - 8.16) / 1.1;
        let side = if hash(page, seed.wrapping_add(76)) < 0.5 {
            1.
        } else {
            -1.
        };
        p.roll += 3.5 * side * (PI * pt).sin();
        p.y += 0.012 * (PI * pt).sin();
        p.both(blink((pt - 0.45) * 1.1));
        (-0.1, lerp(0.05 - 4. * 0.034, 0.05, cubic(pt)))
    };
    p.gu += gu;
    p.gv += gv;
    p.yaw += gu * 26.
}
