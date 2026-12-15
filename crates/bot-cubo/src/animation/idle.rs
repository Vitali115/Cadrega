//! Calmo and Curioso gestures, drowsiness, sleep, and terminal cursor timing.
use super::*;
#[derive(Clone, Copy)]
enum Gesture {
    Look,
    Check,
    Curious,
    Squint,
    Wink,
    Up,
    Happy,
    Surprise,
    Shy,
    Quiet,
}
use Gesture::*;
const CALM: &[(Gesture, f64)] = &[
    (Look, 0.3),
    (Up, 0.12),
    (Squint, 0.1),
    (Happy, 0.1),
    (Check, 0.06),
    (Curious, 0.06),
    (Shy, 0.04),
    (Quiet, 0.22),
];
const CURIOUS: &[(Gesture, f64)] = &[
    (Look, 0.24),
    (Check, 0.16),
    (Curious, 0.15),
    (Up, 0.08),
    (Surprise, 0.06),
    (Wink, 0.05),
    (Happy, 0.08),
    (Squint, 0.06),
    (Quiet, 0.12),
];
fn gesture(p: &mut Pose, who: &Persona, v: u32, time: f64, force: f64) {
    if force <= 0.001 {
        return;
    }
    let seed = who.seed.wrapping_add(if v == 0 { 101 } else { 211 });
    let Some((i, at, next)) = who.gestures[v as usize].last(time) else {
        return;
    };
    let dt = time - at;
    let dur = (next - at - 0.15).min(1.3 + hash(i, seed.wrapping_add(42)) * 1.6);
    if dt > dur {
        return;
    }
    let mut choice = hash(i, seed.wrapping_add(41));
    let weights = if v == 0 { CALM } else { CURIOUS };
    let g = weights
        .iter()
        .find(|(_, w)| {
            choice -= w;
            choice < 0.
        })
        .map_or(Quiet, |(g, _)| *g);
    let env = back(dt / 0.26)
        * (1. - cubic((dt - dur + 0.36) / 0.36))
        * force
        * if v == 0 { 0.85 } else { 1.05 };
    let moving =
        ((PI * unit(dt / 0.26)).sin() + (PI * unit((dt - dur + 0.36) / 0.36)).sin()) * force;
    let r = hash(i, seed.wrapping_add(43)) * 2. - 1.;
    let r2 = hash(i, seed.wrapping_add(44)) * 2. - 1.;
    let side = if r < 0. { -1. } else { 1. };
    let (mut scale, mut tall, mut smear) = (1., 1., 0.);
    match g {
        Look => {
            p.gu += (0.1 + 0.11 * r.abs()) * side * env;
            p.gv += 0.1 * r2 * env;
            smear = 0.2 * moving
        }
        Check => {
            let mid = dur * 0.48;
            let k = 1. - 2. * smooth(mid - 0.12, mid + 0.12, dt);
            p.gu += 0.17 * side * k * env;
            p.gv += 0.02 * env;
            smear = 0.2 * moving + 0.24 * pulse(dt, mid, 0.1) * force;
            p.yaw += 2. * side * k * env
        }
        Curious => {
            p.gu += 0.05 * r * env;
            p.gv += 0.04 * env;
            scale += 0.22 * env;
            p.roll += 8. * side * env;
            p.pitch += 2. * env
        }
        Squint => {
            p.gu += 0.12 * side * env;
            tall -= 0.48 * env;
            p.yaw += 4. * side * env;
            smear = 0.12 * moving
        }
        Wink => {
            let eye = usize::from(side > 0.);
            p.lids[eye] = p.lids[eye].max(window(dt, 0.12, 0.2, 0.55, 0.68));
            p.roll += 6. * side * env;
            p.gu += 0.04 * side * env
        }
        Up => {
            p.gu += 0.05 * r * env;
            p.gv += 0.15 * env;
            scale -= 0.06 * env;
            p.pitch += 4. * env;
            smear = 0.1 * moving
        }
        Happy => {
            tall -= 0.42 * env;
            scale += 0.05 * env;
            p.gv += 0.03 * env;
            p.pitch += 3. * env;
            p.y += 0.035 * pulse(dt, 0.3, 0.11);
            p.roll += 3. * (dt * 7.).sin() * env
        }
        Surprise => {
            scale += 0.18 * env;
            tall += 0.1 * env;
            p.both(blink(dt - 0.45).max(blink(dt - 0.72)));
            p.y += 0.03 * pulse(dt, 0.12, 0.08)
        }
        Shy => {
            p.gu += 0.08 * r * env;
            p.gv -= 0.12 * env;
            tall -= 0.18 * env;
            p.pitch -= 4. * env;
            p.roll += 3. * side * env;
            smear = 0.1 * moving
        }
        Quiet => {}
    }
    p.scale_eyes(scale, tall * (1. - smear * 0.45), 1. + smear)
}
pub(super) fn idle(p: &mut Pose, who: &Persona, v: u32, t: f64, time: f64) {
    let (sale, start, head) = if v == 0 {
        (101, 42., 0.8)
    } else {
        (211, 50., 1.05)
    };
    let ts = t - start - 8. * hash(who.seed as i32, sale + 7);
    let tz = ts - 14.;
    let s = smooth(0., 5., ts);
    let z = smooth(0., 1.8, tz);
    let term = who.face == Face::Terminale;
    let side = if hash(who.seed as i32, sale + 9) < 0.5 {
        -1.
    } else {
        1.
    };
    let breath = (TAU * time / lerp(3.4, lerp(4.4, 5.6, z), s)).sin();
    let amp = lerp(1., 1.9, z) + pulse(tz.rem_euclid(11.), 6., 0.9) * z * 1.2;
    p.y = 0.012 * amp * breath - 0.02 * z;
    p.sx = 1. - 0.006 * amp * breath;
    p.sy = 1. + 0.012 * amp * breath - 0.01 * z;
    gesture(p, who, v, time, 1. - s);
    let nod = if ts < 5. {
        0.
    } else {
        let ph = (ts - 5.) % 4.6;
        let k = ((ts - 5.) / 4.6).floor() as i32;
        let down = 0.75 + 0.25 * hash(k, who.seed.wrapping_add(61));
        down * if ph < 4.1 {
            sine(ph / 4.1)
        } else {
            1. - out((ph - 4.1) / 0.3)
        }
    };
    if s > 0. {
        let u = (ts - 0.6) / 2.1;
        let yawn = if (0. ..=1.).contains(&u) {
            (PI * (u * 1.25).min(1.)).sin().powi(2) * (1. - smooth(0.85, 1., u))
        } else {
            0.
        };
        let lid = if term { 0. } else { 0.38 * s + 0.32 * nod * s };
        p.both(lid.max(yawn * 0.85));
        p.gv -= 0.04 * s;
        p.pitch -= (2. + 5. * nod) * s - 6. * yawn;
        p.roll += 2.5 * side * s;
        p.sy += 0.05 * yawn;
        p.sx -= 0.025 * yawn;
        p.y += 0.02 * yawn;
        p.scale_eyes(1., 1. - 0.5 * yawn, 1.)
    }
    if z > 0. {
        let close = smooth(0., 0.5, z);
        let lid = if term {
            0.
        } else {
            close * (1. - smooth(0.55, 1., z))
        };
        p.lids = p.lids.map(|l| lerp(l, lid, close));
        p.pitch += -5. * z + 1.5 * breath * z;
        p.roll += 3. * side * z;
        p.yaw += 4. * side * z;
        p.gu = lerp(p.gu, 0.02 * side, z);
        p.gv = lerp(p.gv, -0.05, z);
        if z > 0.55 && !term {
            p.signs = std::array::from_fn(|_| {
                Sign::line(Stroke {
                    pts: [[-0.25, 0.02], [0., -0.035], [0.25, 0.02]],
                    w: 0.5,
                })
            })
        }
    }
    if term {
        let k = smooth(0., 0.6, z);
        let open = lerp(1., 0.86, s) * (1. - k);
        let (sin, cos) = (-16. * nod * s * (1. - z)).to_radians().sin_cos();
        let w = lerp(0.17, 0.15, open);
        let pts = [[-w, 0.26 * open], [w, 0.], [-w, -0.26 * open]]
            .map(|[x, y]| [x * cos - y * sin, 0.05 + x * sin + y * cos]);
        p.signs[0] = Sign::line(Stroke {
            pts,
            w: lerp(0.78, 0.62, s),
        });
        p.signs[1] = if k > 0. {
            Sign::line(bar(
                lerp(0.19, 0.17, k),
                lerp(-0.3, 0.05, k),
                lerp(0.78, 0.62, k),
            ))
        } else if (t / lerp(0.53, 0.95, s)).floor() as i64 % 2 == 0 {
            Sign::line(CURSOR)
        } else {
            Sign::Lines(vec![])
        }
    }
    p.follow(head * (1. - 0.6 * z))
}
