//! Shared-agent, waiting, success and failure clips (insieme, attende and fatto).
use super::*;
fn hop(t: f64, d: f64, h: f64) -> V {
    if t < 0. {
        [0., 1.]
    } else if t < d {
        let u = t / d;
        [h * 4. * u * (1. - u), 1. + 0.08 * (PI * u).sin()]
    } else {
        [0., 1. - damp(t - d, 0.12, 12., 20.)]
    }
}
fn happy(p: &mut Pose, k: f64) {
    p.scale_eyes(1., 1. - 0.42 * k, 1. + 0.05 * k);
    p.gv += 0.025 * k
}
fn chip(x: f64, y: f64, size: f64, rot: f64, alpha: f64, light: bool) -> Decor {
    Decor {
        block: false,
        x,
        y,
        size,
        rot,
        alpha,
        light,
        sx: 1.,
        sy: 1.,
    }
}
pub(super) fn messages(p: &mut Pose, s: State, t: f64) {
    let bottom = -geometry::extent(0.)[1];
    match s {
        State::Orbit => {
            let c = t % 4.2;
            let spawn = back((t - 0.1) / 0.6);
            let look = -window(c, 1., 1.35, 2.15, 2.5);
            let [lift, sy] = hop(c - 1.45, 0.34, 0.2);
            p.decor.push(Decor {
                block: true,
                x: -lerp(1.36 * 0.6, 1.36, spawn),
                y: bottom + lift,
                size: 0.2 * unit(spawn * 1.3),
                sx: 1. / sy.sqrt(),
                sy,
                rot: 0.,
                alpha: 1.,
                light: false,
            });
            p.gu += 0.12 * look;
            p.gv -= 0.02 * look.abs();
            p.yaw += 8. * look;
            p.follow(0.25);
            happy(p, 0.8 * window(c, 1.6, 1.75, 2.1, 2.35))
        }
        State::Sending => {
            let u = unit((t - 0.36) / 0.75);
            let x = lerp(0.15, 1.65, u * u);
            let y = lerp(-bottom - 0.15, 1.35, u) + 0.4 * (PI * u * 0.8).sin();
            let charge = window(t, 0., 0.324, 0.36, 0.48);
            p.sy *= 1. - 0.06 * charge;
            p.sx *= 1. + 0.03 * charge;
            p.roll += 5. * charge;
            let [lift, sy] = hop(t - 0.36, 0.32, 0.08);
            p.y += lift;
            p.sy *= sy;
            p.roll -= 5. * window(t, 0.36, 0.46, 0.71, 0.96);
            let follow = window(t, 0.26, 0.41, 1.05, 1.3);
            p.scale_eyes(1., 1. - 0.22 * charge, 1.);
            p.gu += 0.04 * charge + 0.13 * follow * unit(x / 1.5);
            p.gv += 0.1 * follow * unit(y / 1.3);
            p.lids = [0.; 2];
            p.follow(0.45 * (1. - smooth(1.3, 1.55, t)));
            happy(p, window(t, 1.08, 1.22, 1.38, 1.56));
            if t >= 0.36 && u < 1. {
                p.decor.push(chip(
                    x,
                    y,
                    0.44 * lerp(1., 0.75, u),
                    -200. * u,
                    1. - smooth(0.75, 1., u),
                    false,
                ))
            }
        }
        State::Receiving => {
            let u = unit(t / 0.42);
            let x = lerp(-1.5, 0.05, 1. - (1. - u).powi(2));
            let y = lerp(1.6, 0.85, u * u) + 0.3 * (PI * u).sin();
            let before = 1. - smooth(0.37, 0.47, t);
            p.gu += 0.12 * (x / 1.6).clamp(-1., 1.) * before;
            p.gv += 0.11 * (y / 1.6).clamp(-0.3, 1.) * before;
            p.yaw += 7. * (x / 1.6).clamp(-1., 1.) * before;
            p.x -= 0.04 * window(t, 0.1, 0.35, 0.42, 0.52) - 0.03 * window(t, 0.42, 0.48, 0.6, 0.8);
            let sq = damp(t - 0.42, 0.1, 9., 18.);
            p.sy *= 1. - sq;
            p.sx *= 1. + sq * 0.5;
            let surprise = window(t, 0.42, 0.5, 0.62, 0.74);
            p.scale_eyes(1. + 0.18 * surprise, 1. + 0.06 * surprise, 1.);
            p.gv += 0.04 * surprise;
            p.lids = [blink(t - 0.7); 2];
            p.follow(0.4 * before);
            if t < 0.5 {
                let k = smooth(0.38, 0.5, t);
                p.decor.push(chip(
                    x,
                    y,
                    0.44 * (1. - 0.6 * k),
                    220. * u,
                    smooth(0., 0.15, u) * (1. - k),
                    false,
                ))
            }
        }
        _ => unreachable!(),
    }
}
fn step(p: &mut Pose, t: f64, h: f64) -> f64 {
    if !(0. ..=1.4).contains(&t) {
        return 0.;
    }
    if t < 0.11 {
        p.squash(0.07 * out(t / 0.11));
        0.
    } else if t < 0.43 {
        let u = (t - 0.11) / 0.32;
        let air = (PI * u).sin();
        p.y += 4. * h * u * (1. - u);
        p.squash(-0.05 * air);
        air
    } else {
        p.squash(damp(t - 0.43, 0.07, 9., 18.));
        0.
    }
}
pub(super) fn waiting(p: &mut Pose, who: &Persona, t: f64) {
    let k = smooth(0., 0.7, t);
    p.yaw *= 1. - 0.85 * k;
    p.roll *= 1. - 0.8 * k;
    p.pitch = p.pitch * (1. - 0.6 * k) + 13. * k;
    p.sy += 0.035 * k;
    p.sx -= 0.015 * k;
    p.y += 0.015 * k;
    p.gu *= 1. - 0.7 * k;
    p.gv = p.gv * (1. - 0.5 * k) + 0.09 * k;
    p.scale_eyes(1. + 0.08 * k, 1., 1.);
    let r = (t * TAU / 4.2).sin();
    p.sy += 0.008 * r * k;
    p.y += 0.006 * r * k;
    if t >= 0.45 {
        let at = who.calls.last(t).map_or(0.45, |(i, at, _)| {
            if at < 2.65 {
                0.45
            } else if at > 60. && i % 2 == 1 {
                who.calls.last(at - 0.01).map_or(0.45, |(_, at, _)| at)
            } else {
                at
            }
        });
        let air = step(p, t - at, 0.1);
        if air > 0. {
            p.scale_eyes(1. + 0.07 * air, 1., 1.);
            p.lids = [0.; 2];
            p.pitch += 3. * air
        }
    }
    if who.face == Face::Terminale && t % 1.1 >= 0.62 {
        p.signs[1] = Sign::Lines(vec![])
    }
}
fn bell(t: f64, at: f64, d: f64) -> f64 {
    if t < at || t > at + d {
        0.
    } else {
        (PI * (t - at) / d).sin()
    }
}
fn sigh(p: &mut Pose, t: f64) {
    let s = bell(t, 0., 1.8);
    p.sy -= 0.045 * s;
    p.sx += 0.02 * s;
    p.y -= 0.02 * s;
    p.both(0.45 * s)
}
fn sorry(p: &mut Pose, f: Face, k: f64, blend: f64) {
    let open = f.eyes(1., 1.);
    let [gap, _, h] = f.style();
    for (i, side) in [-1., 1.].into_iter().enumerate() {
        let mut e = open[i].scaled(1., 1. - 0.34 * k, 1.);
        let angle = if f == Face::Terminale {
            0.
        } else {
            15. * side * k
        };
        let (s, c) = angle.to_radians().sin_cos();
        e.pts = e.pts.map(|[x, y]| {
            let u = x - gap * side;
            let v = y - 0.07;
            [
                gap * side + u * c - v * s - side * 0.02 * h * k,
                0.07 + u * s + v * c - 0.05 * h * k,
            ]
        });
        p.eyes[i] = p.eyes[i].blend(e, blend)
    }
}
pub(super) fn failed(p: &mut Pose, who: &Persona, v: u32, t: f64) {
    let term = who.face == Face::Terminale;
    let closed = || {
        [
            Sign::line(bar(0.19, 0., 0.78)),
            Sign::line(bar(0.19, -0.04, 0.78)),
        ]
    };
    let cursor = |off: bool, dy: f64| {
        if off {
            Sign::Lines(vec![])
        } else {
            Sign::line(move_line(CURSOR, 0., dy))
        }
    };
    match v {
        0 => {
            let hit = if t < 0.09 {
                out(t / 0.09)
            } else {
                1. - smooth(0.09, 0.5, t)
            };
            p.sy -= 0.1 * hit;
            p.sx += 0.06 * hit;
            let shake = damp(t - 0.08, 1., 4.2, 34.);
            p.x += 0.05 * shake;
            p.roll += 5. * shake;
            let down = smooth(0.4, 1., t) * (1. - 0.55 * smooth(4.4, 5.4, t));
            sorry(p, who.face, 1., down);
            p.gv -= 0.06 * down;
            p.gu *= 1. - 0.6 * down;
            p.pitch -= 7. * down;
            p.yaw *= 1. - 0.5 * down;
            p.y -= 0.015 * down;
            p.both(
                0.8 * if t < 0.06 {
                    t / 0.06
                } else {
                    1. - smooth(0.25, 0.5, t)
                },
            );
            sigh(p, t - 2.1);
            p.pitch += 5. * bell(t, 4.5, 0.5);
            if term {
                p.signs = if t < 0.55 {
                    closed()
                } else {
                    [
                        Sign::line(move_line(PROMPT, 0., -0.03 * down)),
                        cursor(t < 3.2, -0.06 * down),
                    ]
                }
            }
        }
        1 => {
            let hit = if t < 0.08 {
                t / 0.08
            } else {
                1. - smooth(0.08, 0.4, t)
            };
            p.sy -= 0.07 * hit;
            p.sx += 0.04 * hit;
            let a = (t - 0.15).max(0.);
            let no = (a * 15.).sin() * (-a * 2.4).exp() * smooth(0.1, 0.2, t);
            p.yaw += 13. * no;
            p.gu -= 0.05 * no;
            let down = window(t, 0.3, 0.8, 3.1, 3.6);
            sorry(p, who.face, 1., down);
            p.gv -= 0.05 * down;
            p.pitch -= 6. * down;
            sigh(p, t - 1.5);
            let a = (t - 3.1).max(0.);
            let shake = (a * 55.).sin() * (-a * 7.).exp();
            p.sx += 0.03 * shake;
            p.sy -= 0.03 * shake;
            step(p, t - 3.45, 0.06);
            if term {
                p.signs = [
                    Sign::line(move_line(PROMPT, 0., -0.03 * down)),
                    cursor(t > 0.3 && t < 3.1, -0.04 * down),
                ]
            }
        }
        _ => {
            p.turn_x += if t < 0.22 {
                -22. * out(t / 0.22)
            } else {
                damp(t - 0.22, -22., 4.2, 9.)
            };
            let wide = window(t, 0., 0.1, 0.5, 0.8);
            let down = window(t, 0.9, 1.4, 3.6, 4.4);
            p.scale_eyes(1. + 0.18 * wide, 1., 1.);
            sorry(p, who.face, 0.85, down);
            let lid = bell(t, 0.75, 0.35);
            p.both(lid);
            p.gv -= 0.05 * down;
            p.pitch -= 5. * down;
            p.roll += 4. * down;
            sigh(p, t - 2.);
            let a = (t - 3.6).max(0.);
            p.yaw += 8. * (a * 22.).sin() * (-a * 5.).exp();
            if term {
                p.signs = if (t > 0.1 && t < 0.7) || lid > 0.5 {
                    closed()
                } else {
                    [
                        Sign::line(move_line(PROMPT, 0., -0.02 * down)),
                        cursor(t < 3.6, -0.04 * down),
                    ]
                }
            }
        }
    }
}
fn jump(t: f64, crouch: f64, air: f64, height: f64, sq: f64) -> V {
    if t < 0. {
        [0., 0.]
    } else if t < crouch {
        [0., sq * out(t / crouch)]
    } else if t < crouch + air {
        let u = (t - crouch) / air;
        [height * 4. * u * (1. - u), -0.06 * (1. - u).powi(2)]
    } else {
        [0., damp(t - crouch - air, sq * 1.1, 8., 16.)]
    }
}
pub(super) fn done(p: &mut Pose, who: &Persona, v: u32, t: f64) {
    let f = who.face;
    let [gap, w, h] = f.style();
    let dir = |salt| {
        if hash(who.seed as i32, salt) < 0.5 {
            -1.
        } else {
            1.
        }
    };
    match v {
        0 => {
            let [y, sq] = jump(t, 0.16, 0.44, 0.26, 0.11);
            p.y += y;
            p.squash(if t >= 0.6 {
                damp(t - 0.6, 0.12, 8., 16.)
            } else {
                sq
            });
            p.pitch += 8. * bell(t, 0.16, 0.44);
            let k = if t < 1.45 {
                back((t - 0.2) / 0.26)
            } else {
                1. - cubic((t - 1.45) / 0.26)
            };
            p.eyes[0] = p.eyes[0].scaled(1., 1. - 0.14 * unit(k), 1.);
            if f == Face::Terminale {
                p.eyes[1] = p.eyes[1].scaled(1. + 0.08 * unit(k), 1., 1.);
                p.signs[1] = Sign::line(CURSOR.blend(
                    Stroke {
                        pts: [[-0.24, 0.], [-0.07, -0.2], [0.27, 0.25]],
                        w: 0.72,
                    },
                    k,
                ))
            } else {
                p.eyes[1] = p.eyes[1].blend(
                    Stroke {
                        pts: [[0.36, 0.38], [-0.07, -0.2], [-0.3, 0.03]]
                            .map(|[x, y]| [gap + x * h, 0.07 + y * h]),
                        w: w * 0.66,
                    },
                    k,
                )
            }
            if t < 1.8 {
                p.lids = [0.; 2]
            }
            let proud = window(t, 0.2, 0.5, 1.4, 1.8);
            p.gu += 0.03 * proud;
            p.gv += 0.03 * proud;
            p.pitch += 4. * proud;
            p.roll += 4. * proud;
            if (0.6..1.15).contains(&t) {
                let e = out((t - 0.6) / 0.55);
                for i in 0..6 {
                    let a = (90. + (f64::from(i) - 2.5) * 26.).to_radians();
                    let d = 0.95 + 0.5 * e;
                    p.decor.push(chip(
                        a.cos() * d,
                        a.sin() * d * 0.9,
                        0.15 * (1. - 0.4 * e),
                        if i % 2 == 0 { -120. } else { 120. } * e,
                        1. - (t - 0.6) / 0.55,
                        i % 2 == 0,
                    ))
                }
            }
        }
        1 => {
            let a = jump(t - 0.12, 0.12, 0.34, 0.13, 0.08);
            let b = jump(t - 0.74, 0.12, 0.34, 0.13, 0.08);
            let s = if t < 0.74 { a } else { b };
            p.y += s[0];
            p.squash(s[1] + if t >= 0.74 { a[1] * 0.3 } else { 0. });
            let k = window(t, 0.08, 0.3, 1.35, 1.75);
            p.roll += dir(71) * 6. * (TAU * (t - 0.12) / 1.24).sin() * k;
            p.pitch += 5. * k;
            p.gv += 0.02 * k;
            if t < 1.8 {
                p.lids = [bell(t, 0.02, 0.18).max(bell(t, 1.53, 0.2)); 2]
            }
            if t > 0.1 && t < 1.62 {
                if f == Face::Terminale {
                    for i in 0..2 {
                        let y = 0.13
                            * (TAU * (t - 0.3 - i as f64 * 0.17) / 0.62).sin().max(0.)
                            * window(t, 0.25, 0.4, 1.3, 1.5);
                        p.signs[i] = Sign::line(move_line(
                            Stroke {
                                pts: [[-0.21, -0.1], [0., 0.14], [0.21, -0.1]],
                                w: 0.78,
                            },
                            0.,
                            y,
                        ))
                    }
                } else {
                    p.eyes = [-gap, gap].map(|x| Stroke {
                        pts: [
                            [x - 0.2 * h, 0.07 - 0.06 * h],
                            [x, 0.07 + 0.1 * h],
                            [x + 0.2 * h, 0.07 - 0.06 * h],
                        ],
                        w: w * 0.52,
                    })
                }
            }
        }
        2 => {
            let side = dir(73);
            let [y, sq] = jump(t, 0.18, 0.78, 0.34, 0.12);
            p.y += y;
            p.squash(sq);
            if (0.18..0.96).contains(&t) {
                let k = unit((t - 0.2) / 0.7);
                if k < 1. {
                    p.turn_y = side * 360. * cubic(k)
                }
                p.roll -= side * 4. * (PI * k).sin()
            }
            p.eye_alpha = unit(1. - smooth(0.16, 0.24, t) + smooth(0.9, 1., t));
            if t < 1.26 {
                p.both(if t < 0.18 {
                    smooth(0.06, 0.18, t)
                } else {
                    1. - smooth(0.94, 1.14, t)
                })
            }
            let k = window(t, 0.96, 1.21, 1.55, 1.95);
            p.scale_eyes(1. + 0.12 * k * (1. + damp(t - 0.96, 0.35, 7., 14.)), 1., 1.);
            p.pitch += 5. * k;
            p.roll += side * 4. * k;
            p.gv += 0.025 * k;
            if f == Face::Terminale && t >= 0.18 {
                let c = back((t - 1.26) / 0.22);
                p.signs[1] = if c > 0.02 {
                    Sign::line(Stroke {
                        pts: CURSOR
                            .pts
                            .map(|[x, y]| [x * c, y + 0.12 * bell(t, 1.64, 0.3)]),
                        w: 0.78 * c,
                    })
                } else {
                    Sign::Lines(vec![])
                }
            }
        }
        _ => {
            let k = window(t, 0.04, 0.26, 1.5, 1.8);
            let nod = 10. * bell(t, 0.22, 0.42) + 7. * bell(t, 0.72, 0.4);
            p.pitch -= nod;
            p.y -= 0.0012 * nod;
            p.roll += dir(83) * 4. * k;
            p.gv += 0.015 * k;
            p.squash(0.03 * bell(t, 0.24, 0.3) + 0.02 * bell(t, 0.74, 0.3));
            if f == Face::Terminale {
                if t < 1.9 {
                    p.lids = [0.; 2]
                }
                let closed = bar(0.2, 0., 0.78);
                p.signs = [
                    Sign::line(PROMPT.blend(closed, k)),
                    Sign::line(CURSOR.blend(closed, k)),
                ]
            } else {
                if t < 1.9 {
                    p.lids = [bell(t, 0.02, 0.2).max(bell(t, 1.55, 0.22)); 2]
                }
                if t > 0.12 && t < 1.66 {
                    p.eyes = [-gap, gap]
                        .map(|x| move_line(bar(0.2 * h, 0.07 - 0.02 * h, w * 0.56), x, 0.))
                }
            }
        }
    }
}
