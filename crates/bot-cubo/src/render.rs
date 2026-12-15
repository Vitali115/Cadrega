//! SVG paint order, lighting, eye-plane projection and minimum logical-pixel stroke widths.
use super::*;
use geometry::{Projection, extent, num as n, project, pt};
use std::fmt::Write;
use std::sync::LazyLock;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Look {
    pub ink: u32,
    pub dark: bool,
    pub pale: bool,
}
impl Look {
    fn tone(self, s: f64) -> String {
        format!("#{:06x}", face_tone(self.ink, s))
    }
    pub fn eye(self) -> Option<&'static str> {
        if self.dark {
            None
        } else if self.pale {
            Some("#f2f2f2")
        } else {
            Some("#111111")
        }
    }
}
fn body(svg: &mut String, p: &Projection, look: Look, clip: &str, seam: f64) {
    let darkest = p.faces.iter().map(|f| f.1).fold(f64::INFINITY, f64::min);
    write!(
        svg,
        r##"<path d="{}" fill="{}"/><g clip-path="url(#{clip})">"##,
        p.outline,
        look.tone(darkest)
    )
    .unwrap();
    for (_, shade, path) in &p.faces {
        let tone = look.tone(*shade);
        write!(
            svg,
            r#"<path d="{path}" fill="{tone}" stroke="{tone}" stroke-width="{}" stroke-linejoin="round"/>"#,
            n(seam),
        ).unwrap()
    }
    svg.push_str("</g>")
}
fn line(svg: &mut String, pts: [V; 3], w: f64, paint: &str) {
    write!(
        svg,
        r#"<path d="M{}L{}L{}" fill="none" stroke="{paint}" stroke-width="{}" stroke-linecap="round" stroke-linejoin="round"/>"#,
        pt(pts[0]),
        pt(pts[1]),
        pt(pts[2]),
        n(w),
    ).unwrap()
}
fn eyes(p: &Pose, face: Face, proj: &Projection, px: f64, paint: &str) -> String {
    let alpha = p.eye_alpha * smooth(0.1, 0.3, proj.visibility);
    if alpha <= 0.01 {
        return String::new();
    }
    let mut svg = format!(
        r#"<g transform="matrix({})" opacity="{}">"#,
        proj.front.map(|v| n(v).to_string()).join(" "),
        n(alpha)
    );
    let [_, w, h] = face.style();
    for i in 0..2 {
        let e = p.eyes[i];
        let pts = e.pts.map(|[u, v]| [u + p.gu, v + p.gv]);
        let cx = pts.iter().map(|p| p[0]).sum::<f64>() / 3.;
        let top = pts.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
        let bottom = pts.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
        let cy = (top + bottom) / 2.;
        let tall = top - bottom + e.w;
        let lid = (1. - p.lids[i] * 0.84).max(1.3 / (px * tall));
        if lid < 0.999 {
            write!(
                svg,
                r#"<g transform="translate({} {}) scale(1 {}) translate({} {})">"#,
                n(cx),
                n(cy),
                n(lid),
                n(-cx),
                n(-cy)
            )
            .unwrap()
        }
        let bend = if matches!(p.signs[i], Sign::Capsule) {
            1.
        } else {
            smooth(
                0.04,
                0.18,
                ((pts[0][0] - pts[1][0]).abs() + (pts[2][0] - pts[1][0]).abs()) / h,
            )
        };
        let sy = tall / h;
        let sx = (e.w / w + sy) / 2.;
        if 1. - bend > 0.01 {
            write!(svg, r#"<g opacity="{}">"#, n(1. - bend)).unwrap();
            match &p.signs[i] {
                Sign::Lines(lines) => {
                    for l in lines {
                        line(
                            &mut svg,
                            l.pts.map(|[x, y]| [cx + x * h * sx, cy + y * h * sy]),
                            (l.w * w * sx).max(1.2 / px),
                            paint,
                        )
                    }
                }
                Sign::Rect { x, y, hw, hh, rx } => {
                    let hw = w * hw * sx;
                    let hh = h * hh * sy;
                    write!(
                        svg,
                        r#"<rect x="{}" y="{}" width="{}" height="{}" rx="{}" fill="{paint}"/>"#,
                        n(cx + x * h * sx - hw),
                        n(cy + y * h * sy - hh),
                        n(hw * 2.),
                        n(hh * 2.),
                        n(hw * rx)
                    )
                    .unwrap()
                }
                Sign::Capsule => {}
            }
            svg.push_str("</g>")
        }
        if bend > 0.01 {
            write!(svg, r#"<g opacity="{}">"#, n(bend)).unwrap();
            line(&mut svg, pts, e.w.max(1.2 / px), paint);
            svg.push_str("</g>")
        }
        if lid < 0.999 {
            svg.push_str("</g>")
        }
    }
    svg.push_str("</g>");
    svg
}
static BLOCK: LazyLock<Projection> = LazyLock::new(|| project(&Pose::rest(Face::Pillole), 0.));
/// SVG in a live canvas (1.5 times the logical body size). All geometry remains vector until paint.
pub fn frame_svg(p: &Pose, face: Face, look: Look, size: f64) -> String {
    let ext = extent(0.35);
    let half = ext[0].max(ext[1]) * 1.04 * 1.5;
    let side = (size * 150.).round() / 100.;
    let px = side / (2. * half);
    let proj = project(p, 0.35);
    let paint = look.eye().unwrap_or("#000");
    let eyes = eyes(p, face, &proj, px, paint);
    let cut = look.dark && !eyes.is_empty();
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{side}" height="{side}" viewBox="{} {} {} {}"><defs><clipPath id="body"><path d="{}"/></clipPath>"#,
        n(-half),
        n(-half),
        n(2. * half),
        n(2. * half),
        proj.outline
    );
    if cut {
        write!(
            svg,
            r##"<mask id="holes" maskUnits="userSpaceOnUse" x="-6" y="-6" width="12" height="12"><rect x="-6" y="-6" width="12" height="12" fill="#fff"/>{eyes}</mask>"##,
        ).unwrap()
    }
    if p.decor.iter().any(|d| d.block) {
        write!(
            svg,
            r#"<clipPath id="block"><path d="{}"/></clipPath>"#,
            BLOCK.outline
        )
        .unwrap()
    }
    svg.push_str(r#"</defs><g transform="scale(1 -1)">"#);
    if p.scale > 0.01 {
        let mask = if cut { r##" mask="url(#holes)""## } else { "" };
        write!(
            svg,
            r#"<g transform="matrix({} 0 0 {} {} {})"{mask}>"#,
            n(p.sx * p.scale),
            n(p.sy * p.scale),
            n(p.x * p.scale),
            n(p.scale * (-ext[1] * (1. - p.sy) + p.y))
        )
        .unwrap();
        body(&mut svg, &proj, look, "body", 0.7 / (px * p.scale));
        if !look.dark {
            svg.push_str(&eyes)
        }
        svg.push_str("</g>")
    }
    for d in &p.decor {
        if d.alpha <= 0.004 {
            continue;
        }
        if d.block {
            if d.size <= 0.002 {
                continue;
            }
            let (sx, sy) = (d.size * d.sx, d.size * d.sy);
            write!(
                svg,
                r#"<g transform="translate({} {}) rotate({}) scale({} {}) translate(0 {})" opacity="{}">"#,
                n(d.x),
                n(d.y),
                n(d.rot),
                n(sx),
                n(sy),
                n(extent(0.)[1]),
                n(d.alpha.min(1.)),
            ).unwrap();
            body(&mut svg, &BLOCK, look, "block", 0.7 / (px * sx.min(sy)));
            svg.push_str("</g>")
        } else {
            let s = d.size.max(2. / px);
            write!(
                svg,
                r#"<rect x="{}" y="{}" width="{}" height="{}" rx="{}" fill="{}" opacity="{}" transform="rotate({} {} {})"/>"#,
                n(d.x-s/2.),
                n(d.y-s/2.),
                n(s),
                n(s),
                n(s*0.28),
                look.tone(if d.light{0.35}else{0.}),
                n(d.alpha),
                n(d.rot),
                n(d.x),
                n(d.y),
            ).unwrap()
        }
    }
    svg.push_str("</g></svg>");
    svg
}
