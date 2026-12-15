//! Orthographic projection of the inner box dilated by a sphere (motore/body.ts).
use super::Pose;
use std::fmt::Write;
type Matrix = [[f64; 3]; 3];
pub(crate) type Point = [f64; 2];
fn rotation(axis: usize, degrees: f64) -> Matrix {
    let (s, c) = degrees.to_radians().sin_cos();
    match axis {
        0 => [[1., 0., 0.], [0., c, -s], [0., s, c]],
        1 => [[c, 0., s], [0., 1., 0.], [-s, 0., c]],
        _ => [[c, -s, 0.], [s, c, 0.], [0., 0., 1.]],
    }
}
fn mul(a: Matrix, b: Matrix) -> Matrix {
    std::array::from_fn(|i| std::array::from_fn(|j| (0..3).map(|k| a[i][k] * b[k][j]).sum()))
}
fn rest(facing: f64) -> Matrix {
    let k = 1. - facing;
    mul(
        rotation(2, 19. * k),
        mul(rotation(0, 15. * k), rotation(1, 24. * k)),
    )
}
fn apply(m: Matrix, p: [f64; 3]) -> [f64; 3] {
    m.map(|r| r[0] * p[0] + r[1] * p[1] + r[2] * p[2])
}
pub(crate) fn extent(facing: f64) -> [f64; 2] {
    let r = rest(facing);
    std::array::from_fn(|i| r[i].iter().map(|n| n.abs() * 0.72).sum::<f64>() + 0.28)
}
pub(crate) fn num(n: f64) -> f64 {
    let v = (n * 1000. + 0.5).floor() / 1000.;
    if v == 0. { 0. } else { v }
}
pub(crate) fn pt(p: Point) -> String {
    format!("{} {}", num(p[0]), num(p[1]))
}
pub(crate) fn polygon(points: &[Point]) -> String {
    format!(
        "M{}Z",
        points.iter().copied().map(pt).collect::<Vec<_>>().join("L")
    )
}
fn hull(mut v: Vec<Point>) -> Vec<Point> {
    v.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    let chain = |points: &[Point]| {
        let mut h: Vec<Point> = Vec::new();
        for &p in points {
            while h.len() >= 2 {
                let a = h[h.len() - 2];
                let b = h[h.len() - 1];
                if (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-9 {
                    break;
                }
                h.pop();
            }
            h.push(p);
        }
        h.pop();
        h
    };
    let mut h = chain(&v);
    v.reverse();
    h.extend(chain(&v));
    h
}
fn outline(verts: Vec<Point>, r: f64) -> String {
    let h = hull(verts);
    let h: Vec<_> = h
        .iter()
        .enumerate()
        .filter(|(i, p)| {
            let q = h[(i + 1) % h.len()];
            (q[0] - p[0]).hypot(q[1] - p[1]) > 1e-5
        })
        .map(|(_, p)| *p)
        .collect();
    let mut d = String::new();
    let normal = |i: usize| {
        let a = h[i];
        let b = h[(i + 1) % h.len()];
        let (x, y) = (b[0] - a[0], b[1] - a[1]);
        let l = x.hypot(y);
        [r * y / l, -r * x / l]
    };
    for (i, p) in h.iter().enumerate() {
        let a = normal((i + h.len() - 1) % h.len());
        let b = normal(i);
        write!(
            d,
            "{}{}A{} {} 0 0 1 {}",
            if i == 0 { "M" } else { "L" },
            pt([p[0] + a[0], p[1] + a[1]]),
            num(r),
            num(r),
            pt([p[0] + b[0], p[1] + b[1]])
        )
        .unwrap();
    }
    d.push('Z');
    d
}
pub(crate) struct Projection {
    pub outline: String,
    pub faces: Vec<(f64, f64, String)>,
    pub front: [f64; 6],
    pub visibility: f64,
}
pub(crate) fn project(p: &Pose, facing: f64) -> Projection {
    let head = mul(
        rotation(1, p.yaw),
        mul(rotation(0, -p.pitch), rotation(2, p.roll)),
    );
    let m = mul(
        head,
        mul(
            rest(facing),
            mul(rotation(1, p.turn_y), rotation(0, p.turn_x)),
        ),
    );
    let r = (0.28 * p.rk).min(0.98 * p.half.into_iter().fold(f64::INFINITY, f64::min));
    let a = p.half.map(|x| x - r);
    let verts = (0..8)
        .map(|bits| {
            let v = apply(
                m,
                std::array::from_fn(|i| if bits & (1 << i) == 0 { -a[i] } else { a[i] }),
            );
            [v[0], v[1]]
        })
        .collect();
    let mut faces = Vec::new();
    let light = |m: Matrix, k: usize| {
        (-0.42 * m[0][k] + 0.8 * m[1][k] + 0.44 * m[2][k])
            / (0.42_f64.powi(2) + 0.8_f64.powi(2) + 0.44_f64.powi(2)).sqrt()
    };
    for k in 0..3 {
        let s = m[2][k].signum();
        if m[2][k].abs() <= 1e-4 {
            continue;
        }
        let (i, j) = ((k + 1) % 3, (k + 2) % 3);
        let edges = [(j, 1.), (i, -1.), (j, -1.), (i, 1.)];
        let mut points = Vec::new();
        for (q, (si, sj)) in [(1., 1.), (-1., 1.), (-1., -1.), (1., -1.)]
            .into_iter()
            .enumerate()
        {
            let before = edges[(q + 3) % 4];
            let after = edges[q];
            for extra in [&[before][..], &[before, after][..], &[after][..]] {
                let mut c = [0.; 3];
                c[k] = a[k] * s;
                c[i] = a[i] * si;
                c[j] = a[j] * sj;
                let shift = r / ((1 + extra.len()) as f64).sqrt();
                c[k] += shift * s;
                for &(axis, sg) in extra {
                    c[axis] += sg * shift;
                }
                let mut v = apply(m, c);
                for &(axis, sg) in extra {
                    if m[2][axis] * sg <= 1e-4 {
                        let len = m[0][axis].hypot(m[1][axis]);
                        if len >= 1e-3 {
                            for n in 0..2 {
                                v[n] += sg * m[n][axis] * 1.6 * r / len;
                            }
                        }
                    }
                }
                points.push([v[0], v[1]]);
            }
        }
        faces.push((
            m[2][k] * s,
            light(m, k) * s - light(rest(0.), 2),
            polygon(&points),
        ));
    }
    faces.sort_by(|a, b| a.0.total_cmp(&b.0));
    Projection {
        outline: outline(verts, r),
        faces,
        front: [
            m[0][0],
            m[1][0],
            m[0][1],
            m[1][1],
            m[0][2] * p.half[2],
            m[1][2] * p.half[2],
        ],
        visibility: m[2][2],
    }
}
