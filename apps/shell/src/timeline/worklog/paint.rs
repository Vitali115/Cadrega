//! A laid out row painted, at an origin, at a moment: its surfaces, its text (a shimmer's
//! glyphs filled by the moving gradient the page clips to them), its icons and marks, what
//! the pointer reveals, and what moves (a rule's light, a spinner, the run glyph).
use super::look::WorkLook;
use super::out::*;
use super::out::Ring;
use crate::kit::css::Paint as Fill;
use crate::kit::theme::Surface;
use crate::timeline::layout::{Deco, Rect, Role, TextBox};
use crate::timeline::shaper::Glyphs;
use crate::timeline::style::CODE_RADIUS;
use crate::timeline::text::{CODE_PAD_X, CODE_PAD_Y};
use gpui::{App, Bounds, ContentMask, Corners, Edges, Hsla, Pixels, Point, RenderImage, TransformationMatrix, Window, linear_color_stop, linear_gradient, point, px, quad, size};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// What changes a row's look from one frame to the next without laying it out again.
pub struct Moment<'a> {
    pub origin: Point<Pixels>,
    /// The hit under the pointer, and whether the pointer is over the row; what they were
    /// before, and how long ago they changed (ms): what the pointer reveals fades in and out
    /// in 120 ms (`transition: opacity 120ms ease`).
    pub hover: Option<usize>,
    pub row_hover: bool,
    pub was: Hover,
    /// The hit with the keyboard (`:focus-visible`): its ring, and what its hover shows.
    pub focus: Option<usize>,
    /// A hit held open (`[aria-expanded=true]`: a card's «⋯» while its menu is open): shown as
    /// under the pointer.
    pub held: Option<usize>,
    /// Milliseconds since the row was first drawn: the shimmers' and spinners' clocks.
    pub t: f64,
    /// Elapsed paint time for marks whose own run is active, including a child of a quiet run.
    pub marks_t: f64,
    /// Endless motion at its first frame (the corpus's pictures).
    pub frozen: bool,
    /// The selected bytes of a text box, by its index.
    pub selected: &'a dyn Fn(usize, usize) -> Option<(usize, usize)>,
    pub highlight: Hsla,
    /// The search's marks of this row (timeline/find.rs), under its texts' glyphs.
    pub found: Option<&'a crate::timeline::find::Marks<'a>>,
}

fn bounds(r: Rect, origin: Point<Pixels>) -> Bounds<Pixels> {
    Bounds { origin: origin + point(px(r.x), px(r.y)), size: size(px(r.w.max(0.)), px(r.h.max(0.))) }
}

fn faded(c: Hsla, a: f32) -> Hsla {
    Hsla { a: c.a * a, ..c }
}

fn faded_fill(p: &Fill, a: f32) -> Fill {
    match p {
        Fill::Solid(c) => Fill::Solid(faded(*c, a)),
        Fill::Vertical(stops) => Fill::Vertical(stops.iter().map(|(c, s)| (faded(*c, a), *s)).collect()),
    }
}

fn faded_surface(s: &Surface, a: f32) -> Surface {
    if a >= 1. {
        return s.clone();
    }
    Surface {
        fill: faded_fill(&s.fill, a),
        rim: s.rim.as_ref().map(|r| faded_fill(r, a)),
        border: s.border.map(|(w, c)| (w, faded(c, a))),
        edge: s.edge.map(|c| faded(c, a)),
        shadows: s.shadows.iter().map(|sh| crate::kit::css::Shadow { color: faded(sh.color, a), ..sh.clone() }).collect(),
        radius: s.radius,
    }
}

/// The pointer before it last moved onto or off something, and how long ago.
#[derive(Clone, Copy, Debug, Default)]
pub struct Hover {
    pub hit: Option<usize>,
    pub row: bool,
    /// Milliseconds since the hit and since the row changed (∞: long settled).
    pub hit_age: f64,
    pub row_age: f64,
}

impl Hover {
    pub const SETTLED: Hover = Hover { hit: None, row: false, hit_age: f64::INFINITY, row_age: f64::INFINITY };
}

/// CSS's `ease`: `cubic-bezier(0.25, 0.1, 0.25, 1)`.
fn ease(t: f32) -> f32 {
    super::rows::bezier(0.25, 0.1, 0.25, 1., t)
}

fn fade(on: bool, was: bool, age: f64) -> f32 {
    let p = ease((age / 120.).clamp(0., 1.) as f32);
    match (on, was) {
        (true, true) => 1.,
        (true, false) => p,
        (false, true) => 1. - p,
        (false, false) => 0.,
    }
}

/// How much of something shown on hover shows.
fn shown(vis: Vis, m: &Moment, out: &Out) -> f32 {
    match vis {
        Vis::Always => 1.,
        Vis::Hover(h) if m.focus == Some(h) && out.hits.get(h).and_then(|x| x.focus.as_ref()).is_some_and(|f| f.reveals()) => 1.,
        Vis::Hover(h) if m.held == Some(h) => 1.,
        Vis::Hover(h) => fade(m.hover == Some(h), m.was.hit == Some(h), m.was.hit_age),
        Vis::NotHover(h) => 1. - shown(Vis::Hover(h), m, out),
        Vis::RowHover if focus_within(out, m.focus) => 1.,
        Vis::RowHover => fade(m.row_hover, m.was.row, m.was.row_age),
        Vis::Within(a, b) | Vis::Rise(a, b) => {
            let inside = |h: Option<usize>| h.is_some_and(|h| (a..=b).contains(&h));
            if inside(m.focus) || inside(m.held) { 1. } else { fade(inside(m.hover), inside(m.was.hit), m.was.hit_age) }
        }
        Vis::Nudge(h, ..) => shown(Vis::Hover(h), m, out),
    }
}

/// How far below its place something rising in is drawn (`Vis::Rise`): all of `RISE` hidden,
/// none shown, on v6's `cubic-bezier(0.2, 0.8, 0.2, 1)`.
fn risen(vis: Vis, shown: f32) -> f32 {
    match vis {
        Vis::Rise(..) => RISE * (1. - super::rows::bezier(0.2, 0.8, 0.2, 1., shown.clamp(0., 1.))),
        _ => 0.,
    }
}

/// A text's ink and cut as its hit's hover has them now: the ink moving towards the hover's as
/// the hover fades in, the hover's cut from half way (`TextHover`).
fn hovered_text<'c>(hover: Option<&'c TextHover>, cut: Option<&'c Cut>, m: &Moment, out: &Out) -> (Option<(Hsla, f32)>, Option<&'c Cut>) {
    let Some(h) = hover else { return (None, cut) };
    let p = shown(Vis::Hover(h.hit), m, out);
    let ink = (p > 0.).then_some((h.ink, p));
    (ink, if p >= 0.5 { h.cut.as_ref() } else { cut })
}

/// How far from its place something nudged in is drawn (`Vis::Nudge`): all of its (dx, dy)
/// hidden, none shown, on v7's `cubic-bezier(0.2, 0.8, 0.2, 1)`.
fn nudged(vis: Vis, shown: f32) -> (f32, f32) {
    match vis {
        Vis::Nudge(_, dx, dy) => {
            let left = 1. - super::rows::bezier(0.2, 0.8, 0.2, 1., shown.clamp(0., 1.));
            (f32::from(dx) * left, f32::from(dy) * left)
        }
        _ => (0., 0.),
    }
}

/// Where an op can paint, in the row's coordinates (before its clip), with room for what reaches
/// past its box (a surface's shadow, a glyph's overhang, inline code's padding); none for what
/// is not culled.
/// An op wholly outside the content mask paints nothing GPUI would keep (its scene drops what
/// the mask leaves empty), so it is not painted at all: a tall extended card shaped its every
/// line and formatted its every mark at each frame of a scroll or a hover.
fn reach(out: &Out, op: &Op) -> Option<Rect> {
    let grow = |r: Rect, by: f32| Rect { x: r.x - by, y: r.y - by, w: r.w + 2. * by, h: r.h + 2. * by };
    let r = match &op.paint {
        Paint::Text { index, .. } => {
            let t = out.texts.get(*index)?;
            grow(Rect { x: t.x, y: t.y, w: t.width.max(t.para.max_width), h: t.para.height }, 16.)
        }
        Paint::Surface { rect, surface, .. } => grow(*rect, surface_reach(surface)),
        Paint::Deco(Deco::Surface { rect, .. }) => grow(*rect, 48.),
        Paint::Deco(Deco::Fill { rect, .. } | Deco::Rule { rect, .. } | Deco::Check { rect, .. }) => grow(*rect, 4.),
        Paint::Picture { rect, .. } => grow(*rect, 8.),
        // It asks its window for its own frames: painted wherever it is.
        Paint::Orchestra { .. } => return None,
        Paint::Quad { rect, .. }
        | Paint::Gradient { rect, .. }
        | Paint::Icon { rect, .. }
        | Paint::Mark { rect, .. }
        | Paint::Svg { rect, .. }
        | Paint::Spinner { rect, .. }
        | Paint::Rule { rect, .. }
        | Paint::Triangle { rect, .. }
        | Paint::Image { rect, .. }
        | Paint::Process { rect, .. }
        | Paint::Fade { rect, .. } => grow(*rect, 4.),
    };
    Some(r)
}

/// How far a surface paints past its box: its outer shadows' offset, blur and spread.
fn surface_reach(s: &Surface) -> f32 {
    s.shadows.iter().filter(|sh| !sh.inset).map(|sh| sh.x.abs().max(sh.y.abs()) + sh.blur + sh.spread.max(0.)).fold(2., f32::max) + 2.
}

fn overlaps(a: Rect, b: Rect) -> bool {
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/// A turn's action has the keyboard: its row of actions shows (`:focus-within`).
fn focus_within(out: &Out, focus: Option<usize>) -> bool {
    focus.and_then(|h| out.hits.get(h)).and_then(|h| h.focus.as_ref()).is_some_and(|f| f.class == "turn-action")
}

/// The focused hit's ring, over everything.
fn paint_ring(out: &Out, m: &Moment, window: &mut Window) {
    let Some(hit) = m.focus.and_then(|h| out.hits.get(h)) else { return };
    let Some(focus) = &hit.focus else { return };
    let outline = |r: Rect, width: f32, offset: f32, color: Hsla, radius: f32, window: &mut Window| {
        let o = offset + width;
        let b = bounds(Rect { x: r.x - o, y: r.y - o, w: r.w + 2. * o, h: r.h + 2. * o }, m.origin);
        let corner = if radius > 0. { radius + o } else { 0. };
        window.paint_quad(quad(b, Corners::all(px(corner)), gpui::transparent_black(), Edges::all(px(width)), color, gpui::BorderStyle::Solid));
    };
    // An outline is clipped by what clips its button (a card's `overflow: hidden`).
    let ring = |window: &mut Window| match &focus.ring {
        Ring::Outline { width, offset, color, radius } => outline(hit.rect, *width, *offset, *color, *radius, window),
        Ring::Auto { color } => outline(hit.rect, 1., -1., *color, 2., window),
        Ring::Hover(Some((width, offset, color, radius))) => outline(hit.rect, *width, *offset, *color, *radius, window),
        Ring::Hover(None) => {}
    };
    match hit.clip {
        Some(clip) => window.with_content_mask(Some(ContentMask { bounds: bounds(clip, m.origin) }), ring),
        None => ring(window),
    }
}

/// Whether a fade of the pointer's is still running (a tilt's 180 ms too): the caller asks
/// for frames meanwhile.
pub fn fading(m: &Moment) -> bool {
    m.was.hit_age < 180. || m.was.row_age < 120.
}

/// How far a tilt has gone: the pointer or the keyboard in its holder, eased over 180 ms
/// from when the pointer last moved onto or off a hit.
pub(super) fn tilted(t: &Tilt, m: &Moment) -> f32 {
    let within = |h: Option<usize>| h.is_some_and(|h| t.hits.contains(&h));
    let on = within(m.hover) || within(m.focus);
    let was = within(m.was.hit);
    let p = super::rows::bezier(0.22, 1., 0.36, 1., (m.was.hit_age / 180.).clamp(0., 1.) as f32);
    match (on, was) {
        (true, true) => 1.,
        (true, false) => p,
        (false, true) => 1. - p,
        (false, false) => 0.,
    }
}

pub fn paint(out: &Out, look: &WorkLook, m: &Moment, window: &mut Window, cx: &mut App) {
    // A box with a transform is a stacking context of its own: it paints over the outlines
    // of the boxes around it (the diff card's tipped page over a row's ring).
    let lifted = |op: &Op| matches!(&op.paint, Paint::Picture { tilt: Some(t), .. } if tilted(t, m) > 0.);
    // What the row may paint into, in its own coordinates.
    let mask = window.content_mask().bounds;
    let mask = Rect { x: f32::from(mask.origin.x - m.origin.x), y: f32::from(mask.origin.y - m.origin.y), w: f32::from(mask.size.width), h: f32::from(mask.size.height) };
    let draw_op = |op: &Op, window: &mut Window, cx: &mut App| {
        let seen = shown(op.vis, m, out);
        let alpha = op.alpha * seen;
        if alpha <= 0.001 {
            return;
        }
        // Rising in, it moves inside its clip, which stays (`.sheet { overflow: hidden }`).
        let (nx, ny) = nudged(op.vis, seen);
        let rise = risen(op.vis, seen) + ny;
        if let Some(r) = reach(out, op) {
            let r = Rect { x: r.x + nx, y: r.y + op.dy + rise, ..r };
            let r = match op.clip {
                Some(c) => intersect(Some(Rect { x: c.x - 1., y: c.y + op.dy - 1., w: c.w + 2., h: c.h + 2. }), r),
                None => r,
            };
            if !overlaps(r, mask) {
                return;
            }
        }
        let base = m.origin + point(px(0.), px(op.dy));
        let origin = base + point(px(nx), px(rise));
        let draw = |window: &mut Window, cx: &mut App| paint_op(out, look, &op.paint, origin, alpha, m, window, cx);
        match op.clip {
            Some(clip) => window.with_content_mask(Some(ContentMask { bounds: bounds(clip, base) }), |w| draw(w, cx)),
            None => draw(window, cx),
        }
    };
    for op in out.ops.iter().filter(|op| !lifted(op)) {
        draw_op(op, window, cx);
    }
    paint_ring(out, m, window);
    for op in out.ops.iter().filter(|op| lifted(op)) {
        draw_op(op, window, cx);
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_op(out: &Out, look: &WorkLook, paint: &Paint, origin: Point<Pixels>, alpha: f32, m: &Moment, window: &mut Window, cx: &mut App) {
    match paint {
        Paint::Text { index, shimmers, cut, hover } => {
            let t = &out.texts[*index];
            let selected = (m.selected)(*index, t.para.text.len());
            let (ink, cut) = hovered_text(hover.as_ref(), cut.as_ref(), m, out);
            paint_text_cut(t, origin, selected, m.highlight, alpha, shimmers, cut.map(|(a, x, p)| (*a, *x, p.as_ref())), ink, m.found.map(|f| (f, *index)), m, window);
        }
        Paint::Surface { rect, surface, corners } => paint_surface(bounds(*rect, origin), &faded_surface(surface, alpha), *corners, window),
        Paint::Quad { rect, fill, radius, border, border_color } => {
            let b = bounds(*rect, origin);
            let r = radius.min(rect.w / 2.).min(rect.h / 2.).max(0.);
            window.paint_quad(quad(b, Corners::all(px(r)), faded(*fill, alpha), Edges { top: px(border[0]), right: px(border[1]), bottom: px(border[2]), left: px(border[3]) }, faded(*border_color, alpha), gpui::BorderStyle::Solid));
        }
        Paint::Gradient { rect, stops, radius } => {
            let h = rect.h;
            for pair in stops.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                let band = Rect { x: rect.x, y: rect.y + a.1 * h, w: rect.w, h: (b.1 - a.1) * h };
                if band.h <= 0. {
                    continue;
                }
                let corners = Corners { top_left: px(if a.1 == 0. { radius[0] } else { 0. }), top_right: px(if a.1 == 0. { radius[1] } else { 0. }), bottom_right: px(if b.1 >= 1. { radius[2] } else { 0. }), bottom_left: px(if b.1 >= 1. { radius[3] } else { 0. }) };
                let g = linear_gradient(180., linear_color_stop(faded(a.0, alpha), 0.), linear_color_stop(faded(b.0, alpha), 1.));
                window.paint_quad(quad(bounds(band, origin), corners, g, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
            }
        }
        Paint::Icon { rect, path, color } => {
            let _ = window.paint_svg(bounds(*rect, origin), path.clone(), TransformationMatrix::unit(), faded(*color, alpha), cx);
        }
        Paint::Mark { rect, id, provider, live, tones } => {
            let t = if m.frozen { 0. } else { m.marks_t };
            // A mark wider than its height (a Mistral cat, 4:3) laid in a square slot: as tall as
            // the slot, its own width about the slot's centre (`mark_rect`), never squeezed.
            let rect = mark_rect(*rect, provider);
            let svg = faded_svg(super::avatar::svg(id, provider, rect.h, *live, t, !look.dark(), tones.as_deref()), rect.w, rect.h, alpha);
            if let Some(image) = rasterize(&svg, rect.w, rect.h, window.scale_factor()) {
                let _ = window.paint_image(bounds(rect, origin), Corners::default(), image, 0, false);
            }
        }
        Paint::Process { rect, kind, live, color } => {
            let t = if m.frozen { 0. } else { m.marks_t };
            // `process-cursor`: 1.1 s, steps(1, end), at 0.15 from the half; `process-pulse`:
            // 1.1 s ease-in-out to 0.45 at the half.
            let phase = ((t % 1100.) / 1100.) as f32;
            let cursor = if *live && phase >= 0.5 { 0.15 } else { 1. };
            let pulse = if *live { 1. - 0.55 * super::rows::bezier(0.42, 0., 0.58, 1., if phase < 0.5 { phase * 2. } else { 2. - phase * 2. }) } else { 1. };
            let pulse = (pulse * 20.).round() / 20.;
            let svg = faded_svg(process_svg(kind, rect.w, &rgba(*color), cursor, pulse), rect.w, rect.h, alpha);
            if let Some(image) = rasterize(&svg, rect.w, rect.h, window.scale_factor()) {
                let _ = window.paint_image(bounds(*rect, origin), Corners::default(), image, 0, false);
            }
        }
        Paint::Image { rect, image, radius } => {
            window.with_element_opacity((alpha < 0.999).then_some(alpha), |window| {
                let _ = window.paint_image(bounds(*rect, origin), Corners::all(px(*radius)), image.clone(), 0, false);
            });
        }
        Paint::Fade { rect, color, to_right } => {
            let (a, b) = (Hsla { a: 0., ..*color }, faded(*color, alpha));
            let (from, to) = if *to_right { (a, b) } else { (b, a) };
            let g = linear_gradient(90., linear_color_stop(from, 0.), linear_color_stop(to, 1.));
            window.paint_quad(quad(bounds(*rect, origin), Corners::default(), g, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
        }
        Paint::Svg { rect, markup, color } => {
            let c = gpui::Rgba::from(faded(*color, alpha));
            let hex = format!("rgba({},{},{},{})", (c.r * 255.).round(), (c.g * 255.).round(), (c.b * 255.).round(), c.a);
            let svg = markup.replace("{color}", &hex);
            if let Some(image) = rasterize(&svg, rect.w, rect.h, window.scale_factor()) {
                let _ = window.paint_image(bounds(*rect, origin), Corners::default(), image, 0, false);
            }
        }
        Paint::Orchestra { rect, key, color, working } => {
            let speed = crate::orchestra_mark::Speed::Slow;
            crate::orchestra_mark::paint(key, bounds(*rect, origin), faded(*color, alpha), *working && !m.frozen, speed, window, cx);
        }
        Paint::Spinner { rect, ring, top, moving } => {
            let b = bounds(*rect, origin);
            window.paint_quad(quad(b, Corners::all(px(rect.w / 2.)), gpui::transparent_black(), Edges::all(px(2.)), faded(*ring, alpha), gpui::BorderStyle::Solid));
            // The lit top quarter, turning once in 760 ms.
            let turn = if m.frozen || !moving { 0. } else { (m.t % 760.) / 760. } as f32;
            let c = (rect.x + rect.w / 2., rect.y + rect.h / 2.);
            let r = rect.w / 2. - 1.;
            let mut path = gpui::PathBuilder::stroke(px(2.));
            let start = -0.75 * std::f32::consts::PI + turn * std::f32::consts::TAU;
            for k in 0..=12 {
                let a = start + (k as f32 / 12.) * 0.5 * std::f32::consts::PI;
                let p = origin + point(px(c.0 + r * a.cos()), px(c.1 + r * a.sin()));
                if k == 0 { path.move_to(p) } else { path.line_to(p) }
            }
            if let Ok(path) = path.build() {
                window.paint_path(path, faded(*top, alpha));
            }
        }
        Paint::Rule { rect, base, shine, intro } => {
            let b = bounds(*rect, origin);
            if !*intro {
                window.paint_quad(quad(b, Corners::all(px(rect.h / 2.)), faded(*base, alpha), Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                return;
            }
            // `cadrega-run-work-rule-enter`, 840 ms: opened from the centre, visible by 24 %;
            // `…-rule-shimmer`, 900 ms: a light from right to left, seen from 12 % to 100 %.
            let t = m.t as f32;
            let p = (t / 840.).clamp(0., 1.);
            let open = super::rows::bezier(0.16, 1., 0.3, 1., p);
            let o = (p / 0.24).min(1.);
            let half = rect.w / 2. * open;
            let r = Rect { x: rect.x + rect.w / 2. - half, w: 2. * half, ..*rect };
            window.paint_quad(quad(bounds(r, origin), Corners::all(px(rect.h / 2.)), faded(*base, alpha * o), Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
            let q = (t / 900.).clamp(0., 1.);
            let e = super::rows::bezier(0.65, 0., 0.35, 1., q) as f32;
            let so = if q < 0.12 { 0. } else if q < 0.3 { (q - 0.12) / 0.18 } else if q < 0.78 { 1. } else { 1. - (q - 0.78) / 0.22 };
            // The light's gradient is twice the rule, moved from 100 % to -100 %.
            let pos = rect.w * (1. - 2. * e);
            let w2 = rect.w * 2.;
            let left = rect.x + pos - w2 / 2. + w2 * 0.5 - rect.w;
            let band = Rect { x: left + w2 * 0.38, y: rect.y, w: w2 * 0.24, h: rect.h };
            window.with_content_mask(Some(ContentMask { bounds: bounds(r, origin) }), |window| {
                let half = Rect { w: band.w / 2., ..band };
                let g1 = linear_gradient(90., linear_color_stop(Hsla { a: 0., ..*shine }, 0.), linear_color_stop(faded(*shine, alpha * so), 1.));
                let g2 = linear_gradient(90., linear_color_stop(faded(*shine, alpha * so), 0.), linear_color_stop(Hsla { a: 0., ..*shine }, 1.));
                window.paint_quad(quad(bounds(half, origin), Corners::default(), g1, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                window.paint_quad(quad(bounds(Rect { x: band.x + band.w / 2., ..half }, origin), Corners::default(), g2, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
            });
        }
        Paint::Deco(d) => match d {
            Deco::Fill { rect, fill, edge, radius } => window.paint_quad(quad(bounds(*rect, origin), Corners::all(px(*radius)), faded(*fill, alpha), Edges::all(px(if edge.is_some() { 1. } else { 0. })), faded(edge.unwrap_or(gpui::transparent_black()), alpha), gpui::BorderStyle::Solid)),
            Deco::Rule { rect, color } => window.paint_quad(gpui::fill(bounds(*rect, origin), faded(*color, alpha))),
            Deco::Surface { rect, bubble } => paint_surface(bounds(*rect, origin), &faded_surface(if *bubble { &look.md.bubble } else { &look.md.pre }, alpha), look.md.corners, window),
            Deco::Check { .. } => crate::timeline::view::paint_decos(std::slice::from_ref(d), origin, &look.md, window),
        },
        Paint::Picture { rect, markup, tilt } => {
            let p = tilt.as_ref().map_or(0., |t| tilted(t, m));
            // Tilted, or faded, it is drawn again around its box (a few pixels for the turn).
            let pad = if p > 0. { 4. } else { 0. };
            let svg = if p > 0. || alpha < 0.999 {
                let (w, h) = (rect.w, rect.h);
                let (deg, dy, ox, oy) = match tilt {
                    Some(t) => (t.deg * p, t.dy * p, t.origin.0 * w, t.origin.1 * h),
                    None => (0., 0., 0., 0.),
                };
                // The picture's own root (its width and height the box's), nested at the origin.
                let inner = markup.replacen("<svg ", "<svg x=\"0\" y=\"0\" ", 1);
                format!(
                    r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="{} {} {} {}"><g opacity="{:.2}" transform="rotate({:.2} {ox} {oy}) translate(0 {:.2})">{inner}</g></svg>"#,
                    w + 2. * pad,
                    h + 2. * pad,
                    -pad,
                    -pad,
                    w + 2. * pad,
                    h + 2. * pad,
                    (alpha * 20.).round() / 20.,
                    deg,
                    dy
                )
            } else {
                markup.to_string()
            };
            let r = Rect { x: rect.x - pad, y: rect.y - pad, w: rect.w + 2. * pad, h: rect.h + 2. * pad };
            if let Some(image) = rasterize(&svg, r.w, r.h, window.scale_factor()) {
                let _ = window.paint_image(bounds(r, origin), Corners::default(), image, 0, false);
            }
        }
        Paint::Triangle { rect, open, color } => {
            let o = origin + point(px(rect.x), px(rect.y));
            let mut path = gpui::PathBuilder::fill();
            let (w, h) = (rect.w, rect.h);
            if *open {
                path.move_to(o);
                path.line_to(o + point(px(w), px(0.)));
                path.line_to(o + point(px(w / 2.), px(h)));
            } else {
                path.move_to(o);
                path.line_to(o + point(px(w), px(h / 2.)));
                path.line_to(o + point(px(0.), px(h)));
            }
            path.close();
            if let Ok(path) = path.build() {
                window.paint_path(path, faded(*color, alpha));
            }
        }
    }
}

/// From this height (logical px) a surface's straight middle is painted apart (`paint_surface`).
const BANDED_FROM: f32 = 256.;

/// A surface as the kit paints it (`kit::elements::paint_surface`), a tall one at its rounded
/// ends only: between them its sides are straight and its gradients a few rows of one colour
/// each, so its rim, fill and shadows there are GPUI's own primitives (a gradient quad per
/// stop, a shadow), the same colours the kit's rows interpolate.
///
/// Why: the kit draws a gradient in 256-pixel tiles kept in a cache of 64 per window, and each
/// row of tiles of a surface is a tile of its own (its colours depend on its row). An extended
/// card's frame (rim and fill) and sheet are three gradients, three tiles wide: past some 500 px
/// of a card in view they wanted more tiles than the cache holds, every frame of a scroll or a
/// hover rasterized tiles again and, the cache full, painted the rest a quad per pixel row.
/// Banded, a tall surface keeps one or two rows of tiles at each end, whatever its height.
pub(super) fn paint_surface(b: Bounds<Pixels>, s: &Surface, corners: crate::kit::style::Corners, window: &mut Window) {
    let (w, h) = (f32::from(b.size.width), f32::from(b.size.height));
    let r = s.radius.min(w / 2.).min(h / 2.).max(0.);
    let Some(cap) = band_cap(s, r, h) else {
        crate::kit::elements::paint_surface(b, s, corners, window);
        return;
    };
    let scale = window.scale_factor();
    let snap = |v: f32| (v * scale).round() / scale;
    let top = f32::from(b.origin.y);
    let (cut0, cut1) = (snap(top + cap), snap(top + h - cap));
    let mask = window.content_mask().bounds;
    let (mx0, mx1, my0, my1) = (mask.origin.x, mask.right(), f32::from(mask.origin.y), f32::from(mask.bottom()));
    let band = |y0: f32, y1: f32| {
        let (a, z) = (y0.max(my0), y1.min(my1));
        (z > a).then(|| ContentMask { bounds: Bounds::from_corners(point(mx0, px(a)), point(mx1, px(z))) })
    };
    // The rounded ends, the kit's, each under its own mask: only their rows of tiles.
    for (y0, y1) in [(my0, cut0), (cut1, my1)] {
        if let Some(m) = band(y0, y1) {
            window.with_content_mask(Some(m), |window| crate::kit::elements::paint_surface(b, s, corners, window));
        }
    }
    if let Some(m) = band(cut0, cut1) {
        window.with_content_mask(Some(m), |window| paint_middle(b, s, r, (cut0, cut1), scale, window));
    }
}

/// How tall a banded surface's ends are: its corners, its rim and the reach of its inner light
/// and shade (all inside them). None: painted whole by the kit (short, or an inner ring along
/// its sides).
fn band_cap(s: &Surface, radius: f32, h: f32) -> Option<f32> {
    if h < BANDED_FROM {
        return None;
    }
    let mut reach: f32 = 0.;
    for sh in s.shadows.iter().filter(|sh| sh.inset) {
        if sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0. {
            return None;
        }
        reach = reach.max(sh.y.abs() + sh.blur + sh.spread.max(0.));
    }
    let edge = s.rim.as_ref().map(|_| 1.).or(s.border.map(|(w, _)| w)).or(s.edge.map(|_| 1.)).unwrap_or(0.);
    let cap = (radius + edge + 2.).max(reach + 2.).max(16.).ceil();
    (h >= 2. * cap + 32.).then_some(cap)
}

/// A colour of a vertical gradient at `t` (0 at its top), interpolated premultiplied as the
/// kit's rows are (`GradientTile::row`).
fn stop_at(stops: &[(Hsla, f32)], t: f32) -> Hsla {
    let end = stops.partition_point(|(_, at)| *at <= t);
    let (a, b, k) = match (end, stops.get(end)) {
        (0, _) => return stops[0].0,
        (_, None) => return stops[end - 1].0,
        (_, Some(&(b, to))) => {
            let (a, from) = stops[end - 1];
            (a, b, if to > from { (t - from) / (to - from) } else { 1. })
        }
    };
    let (a, b) = (gpui::Rgba::from(a), gpui::Rgba::from(b));
    let alpha = a.a + (b.a - a.a) * k;
    let ch = |x: f32, y: f32| {
        let v = x * a.a + (y * b.a - x * a.a) * k;
        if alpha > 0. { (v / alpha).clamp(0., 1.) } else { 0. }
    };
    gpui::Rgba { r: ch(a.r, b.r), g: ch(a.g, b.g), b: ch(a.b, b.b), a: alpha }.into()
}

/// The pieces of a paint over `over` (its gradient's full height) between `y0` and `y1`: one
/// rectangle and its top and bottom colours per stretch between stops, on device pixels.
fn vertical_pieces(paint: &Fill, over: (f32, f32), (y0, y1): (f32, f32), scale: f32) -> Vec<(f32, f32, Hsla, Hsla)> {
    let snap = |v: f32| (v * scale).round() / scale;
    let (top, h) = over;
    match paint {
        Fill::Solid(c) => vec![(y0, y1, *c, *c)],
        Fill::Vertical(stops) if stops.is_empty() => Vec::new(),
        Fill::Vertical(stops) => {
            let t = |y: f32| ((y - top) / h.max(1.)).clamp(0., 1.);
            let (t0, t1) = (t(y0), t(y1));
            let mut at: Vec<f32> = std::iter::once(t0).chain(stops.iter().map(|s| s.1).filter(|s| *s > t0 && *s < t1)).chain(std::iter::once(t1)).collect();
            at.dedup();
            at.windows(2)
                .filter_map(|p| {
                    let (a, b) = (if p[0] == t0 { y0 } else { snap(top + p[0] * h) }, if p[1] == t1 { y1 } else { snap(top + p[1] * h) });
                    (b > a).then(|| (a, b, stop_at(stops, p[0]), stop_at(stops, p[1])))
                })
                .collect()
        }
    }
}

/// A banded surface's straight middle, between `cut` (inside its mask): its outer shadows, its
/// rim or border, its fill, each a few GPUI primitives.
fn paint_middle(b: Bounds<Pixels>, s: &Surface, radius: f32, cut: (f32, f32), scale: f32, window: &mut Window) {
    let snap = |v: f32| (v * scale).round() / scale;
    let blurred: Vec<gpui::BoxShadow> = s.shadows.iter().filter(|sh| !sh.inset && !(sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0.)).map(|sh| gpui::BoxShadow { color: sh.color, offset: point(px(sh.x), px(sh.y)), blur_radius: px(sh.blur / 2.), spread_radius: px(sh.spread) }).collect();
    if !blurred.is_empty() {
        window.paint_shadows(b, Corners::all(px(radius)), &blurred);
    }
    for ring in s.shadows.iter().filter(|sh| !sh.inset && sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0.) {
        let g = b.dilate(px(ring.spread));
        window.paint_quad(gpui::fill(Bounds::from_corners(point(px(snap(f32::from(g.origin.x))), px(cut.0)), point(px(snap(f32::from(g.right()))), px(cut.1))), ring.color));
    }
    let edge = s.rim.clone().map(|p| (1., p)).or(s.border.map(|(w, c)| (w, Fill::Solid(c)))).or(s.edge.map(|c| (1., Fill::Solid(c))));
    let layer = |inner: Bounds<Pixels>, paint: &Fill, window: &mut Window| {
        let (x0, x1) = (snap(f32::from(inner.origin.x)), snap(f32::from(inner.right())));
        for (y0, y1, a, z) in vertical_pieces(paint, (f32::from(inner.origin.y), f32::from(inner.size.height)), cut, scale) {
            let r = Bounds::from_corners(point(px(x0), px(y0)), point(px(x1), px(y1)));
            if a == z {
                window.paint_quad(gpui::fill(r, a));
            } else {
                window.paint_quad(quad(r, Corners::default(), linear_gradient(180., linear_color_stop(a, 0.), linear_color_stop(z, 1.)), Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
            }
        }
    };
    let fill_bounds = match &edge {
        Some((w, paint)) => {
            layer(b, paint, window);
            b.dilate(px(-w))
        }
        None => b,
    };
    layer(fill_bounds, &s.fill, window);
}

fn rgba(c: Hsla) -> String {
    let r = gpui::Rgba::from(c);
    format!("rgba({},{},{},{})", (r.r * 255.).round(), (r.g * 255.).round(), (r.b * 255.).round(), r.a)
}

/// An SVG at an opacity (GPUI paints an image whole): nested in one that fades it.
fn faded_svg(svg: String, w: f32, h: f32, alpha: f32) -> String {
    if alpha >= 0.999 {
        return svg;
    }
    let inner = svg.replacen("<svg ", "<svg x=\"0\" y=\"0\" ", 1);
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><g opacity="{:.2}">{inner}</g></svg>"#, (alpha * 20.).round() / 20.)
}

/// Where an agent's mark paints in its slot: the slot itself for a square mark; for a wider one
/// (a Mistral cat, `avatar::width`) the slot's height and the mark's own width, centred on the
/// slot, so it is drawn at its proportions and its pixels as big as Claude's. Within `reach`'s 4.
pub(crate) fn mark_rect(slot: Rect, provider: &str) -> Rect {
    let w = super::avatar::width(provider, slot.h);
    if w <= slot.w { slot } else { Rect { x: slot.x - (w - slot.w) / 2., w, ..slot } }
}

/// `ProcessMark`'s markup (AgentAvatar.tsx), in its colour, its cursor and its plug at their
/// opacities of the moment.
fn process_svg(kind: &str, size: f32, color: &str, cursor: f32, pulse: f32) -> String {
    let glyph = match kind {
        "monitor" => format!(r#"<path stroke-width="1.7" d="M5.6 12c1.3-2.5 3.6-4 6.4-4s5.1 1.5 6.4 4c-1.3 2.5-3.6 4-6.4 4s-5.1-1.5-6.4-4Z"/><circle opacity="{cursor}" cx="12" cy="12" r="1.6" fill="{color}" stroke="none"/>"#),
        "mcp" => format!(r#"<path opacity="{pulse}" fill="{color}" stroke="none" transform="translate(12 12) scale(.6) translate(-12 -12)" d="M8.75 17.25C8.75 16.1454 7.85457 15.25 6.75 15.25C5.64543 15.25 4.75 16.1454 4.75 17.25C4.75 18.3546 5.64543 19.25 6.75 19.25C7.85457 19.25 8.75 18.3546 8.75 17.25ZM19.25 17.25C19.25 16.1454 18.3546 15.25 17.25 15.25C16.1454 15.25 15.25 16.1454 15.25 17.25C15.25 18.3546 16.1454 19.25 17.25 19.25C18.3546 19.25 19.25 18.3546 19.25 17.25ZM8.75 6.75C8.75 5.64543 7.85457 4.75 6.75 4.75C5.64543 4.75 4.75 5.64543 4.75 6.75C4.75 7.85457 5.64543 8.75 6.75 8.75C7.85457 8.75 8.75 7.85457 8.75 6.75ZM19.25 6.75C19.25 5.64543 18.3546 4.75 17.25 4.75C16.1454 4.75 15.25 5.64543 15.25 6.75C15.25 7.85457 16.1454 8.75 17.25 8.75C18.3546 8.75 19.25 7.85457 19.25 6.75ZM21.25 17.25C21.25 19.4591 19.4591 21.25 17.25 21.25C15.0409 21.25 13.25 19.4591 13.25 17.25C13.25 15.0409 15.0409 13.25 17.25 13.25C19.4591 13.25 21.25 15.0409 21.25 17.25ZM10.75 6.75C10.75 8.95914 8.95914 10.75 6.75 10.75C4.54086 10.75 2.75 8.95914 2.75 6.75C2.75 4.54086 4.54086 2.75 6.75 2.75C8.95914 2.75 10.75 4.54086 10.75 6.75ZM21.25 6.75C21.25 8.95914 19.4591 10.75 17.25 10.75C16.508 10.75 15.8134 10.5474 15.2178 10.1953L10.1953 15.2178C10.5474 15.8134 10.75 16.508 10.75 17.25C10.75 19.4591 8.95914 21.25 6.75 21.25C4.54086 21.25 2.75 19.4591 2.75 17.25C2.75 15.0409 4.54086 13.25 6.75 13.25C7.49157 13.25 8.18587 13.452 8.78125 13.8037L13.8037 8.78125C13.452 8.18587 13.25 7.49157 13.25 6.75C13.25 4.54086 15.0409 2.75 17.25 2.75C19.4591 2.75 21.25 4.54086 21.25 6.75Z"/>"#),
        "workflow" => format!(r#"<g stroke-width="1.6"><circle cx="7.4" cy="8" r="1.7"/><circle cx="16.6" cy="8" r="1.7"/><circle opacity="{cursor}" cx="12" cy="16.4" r="1.7"/><path d="M9.1 8h5.8M8.3 9.5l2.8 5.3M15.7 9.5l-2.8 5.3"/></g>"#),
        _ => format!(r#"<path d="m7.4 8.6 3.2 3.2-3.2 3.2"/><path opacity="{cursor}" d="M12.9 15.6h3.9"/>"#),
    };
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="{color}" fill-opacity=".1" stroke="{color}" stroke-opacity=".16"/><g stroke="{color}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">{glyph}</g></svg>"#)
}

/// An SVG drawn by resvg at the display's scale, in its own colours: the agents' marks.
/// Kept by its text and size (a mark that moves has a few frames).
pub(crate) fn rasterize(svg: &str, w: f32, h: f32, scale: f32) -> Option<Arc<RenderImage>> {
    static CACHE: OnceLock<Mutex<HashMap<(String, u32, u32), Arc<RenderImage>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    let (pw, ph) = ((w * scale).round().max(1.) as u32, (h * scale).round().max(1.) as u32);
    let key = (svg.to_string(), pw, ph);
    if let Some(image) = cache.lock().ok()?.get(&key) {
        return Some(image.clone());
    }
    let tree = resvg::usvg::Tree::from_str(svg, &resvg::usvg::Options::default()).ok()?;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(pw, ph)?;
    let sx = pw as f32 / tree.size().width();
    let sy = ph as f32 / tree.size().height();
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(sx, sy), &mut pixmap.as_mut());
    // tiny-skia's pixels are premultiplied RGBA; GPUI's images straight BGRA.
    let mut data = pixmap.take();
    for px in data.chunks_exact_mut(4) {
        let a = px[3] as f32 / 255.;
        if a > 0. {
            for c in &mut px[..3] {
                *c = ((*c as f32 / a).round()).min(255.) as u8;
            }
        }
        px.swap(0, 2);
    }
    let buffer = image::ImageBuffer::from_raw(pw, ph, data)?;
    let image = Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)]));
    let mut cache = cache.lock().ok()?;
    if cache.len() > 512 {
        // Their textures too: GPUI keeps an image's tiles until told (`take_dropped_marks`).
        dropped_marks().lock().unwrap_or_else(|e| e.into_inner()).extend(cache.drain().map(|(_, image)| image));
    }
    cache.insert(key, image.clone());
    Some(image)
}

fn dropped_marks() -> &'static Mutex<Vec<Arc<RenderImage>>> {
    static DROPPED: OnceLock<Mutex<Vec<Arc<RenderImage>>>> = OnceLock::new();
    DROPPED.get_or_init(Default::default)
}

/// The marks' pictures the rasterizer let go since last asked, for the timeline to free their
/// textures: let go without it, each stayed in the window's atlas for good (docs/shell.md,
/// «Quanto costa»).
pub fn take_dropped_marks() -> Vec<Arc<RenderImage>> {
    std::mem::take(&mut *dropped_marks().lock().unwrap_or_else(|e| e.into_inner()))
}

/// The shimmer's colour at `x` (from the element's left) at time `t`: a 200 % gradient,
/// base to 35 %, the shine at 50 %, base again from 65 %, moving its width every 1.05 s
/// (`cadrega-timeline-text-shimmer`, 2.1 s for twice its width), repeated.
fn shimmer_color(s: &Shimmer, x: f32, t: f64) -> Hsla {
    let w2 = (2. * s.w).max(1.);
    let at = ((t / 2100.) % 1.) as f32 * w2;
    let mut u = (x - at).rem_euclid(w2);
    if u >= w2 / 2. {
        u -= w2;
    }
    let g = 0.5 + u / w2;
    let k = if g <= 0.5 - s.band || g >= 0.5 + s.band { 0. } else { 1. - ((g - 0.5).abs() / s.band) };
    let (a, b) = (gpui::Rgba::from(s.base), gpui::Rgba::from(s.shine));
    gpui::Rgba { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k, a: a.a + (b.a - a.a) * k }.into()
}

/// One text box (the prototype's `paint_text`, with fades, shimmers and an ellipsis).
#[allow(clippy::too_many_arguments)]
/// `ink`: a colour every glyph moves towards, and how far (a card's head under the pointer).
#[allow(clippy::too_many_arguments)]
fn paint_text_cut(t: &TextBox<Glyphs>, origin: Point<Pixels>, selected: Option<(usize, usize)>, highlight: Hsla, alpha: f32, shimmers: &[Shimmer], cut: Option<(usize, f32, &crate::timeline::text::Paragraph<Glyphs>)>, ink: Option<(Hsla, f32)>, found: Option<(&crate::timeline::find::Marks, usize)>, m: &Moment, window: &mut Window) {
    let p = &t.para;
    let inked = |c: Hsla| match ink {
        Some((to, by)) => mix_ink(c, to, by),
        None => c,
    };
    let time = if m.frozen { 0. } else { m.t };
    let paint = |window: &mut Window| {
        // What the frame cuts away is not painted, as in `view::paint_text` (there, why).
        let mask = window.content_mask().bounds;
        let (top, bottom) = (f32::from(mask.origin.y), f32::from(mask.origin.y + mask.size.height));
        for line in &p.lines {
            let line_origin = origin + point(px(t.x + line.x), px(t.y + line.top));
            let y = f32::from(line_origin.y);
            let slack = line.height + 8.;
            if y + line.height + slack < top || y - slack > bottom {
                continue;
            }
            // Inline code's boxes.
            let mut i = 0;
            while i < line.frags.len() {
                let style = &p.styles[p.items[line.frags[i].item].style];
                let Some(fill) = style.boxed else {
                    i += 1;
                    continue;
                };
                let mut j = i;
                while j + 1 < line.frags.len() && p.styles[p.items[line.frags[j + 1].item].style].mark.code == style.mark.code {
                    j += 1;
                }
                let item = &p.items[line.frags[i].item];
                let left = line.frags[i].x - CODE_PAD_X;
                let right = line.frags[j].x + line.frags[j].width + CODE_PAD_X;
                let top = line.baseline - item.ascent - CODE_PAD_Y;
                let height = item.ascent + item.descent + 2. * CODE_PAD_Y;
                window.paint_quad(quad(Bounds { origin: line_origin + point(px(left), px(top)), size: size(px(right - left), px(height)) }, Corners::all(px(CODE_RADIUS)), faded(fill, alpha), Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                i = j + 1;
            }
            if let Some((a, b)) = selected {
                for frag in &line.frags {
                    let from = a.max(frag.range.start);
                    let to = b.min(frag.range.end);
                    if from >= to {
                        continue;
                    }
                    let (x0, x1) = (crate::timeline::view::frag_x(t, frag, from), crate::timeline::view::frag_x(t, frag, to));
                    let (x0, x1) = (x0.min(x1), x0.max(x1));
                    window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(x0), px(0.)), size: size(px(x1 - x0), px(line.height)) }, highlight));
                }
                if b > line.range.end && a <= line.range.end && t.role != Role::Marker {
                    let end = line.frags.iter().map(|f| f.x + f.width).fold(0f32, f32::max);
                    window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(end), px(0.)), size: size(px(5.), px(line.height)) }, highlight));
                }
            }
            if let Some((marks, index)) = found {
                crate::timeline::view::paint_marks(t, line, line_origin, marks, index, alpha, window);
            }
            for frag in &line.frags {
                let item = &p.items[frag.item];
                let style = &p.styles[item.style];
                let Some(shaped) = &item.shaped else { continue };
                let local = (frag.range.start - item.range.start)..(frag.range.end - item.range.start);
                let left = shaped.glyphs.0.iter().filter(|g| local.contains(&g.index)).map(|g| g.x).fold(f32::INFINITY, f32::min);
                if &p.text[frag.range.clone()] == "\t" {
                    continue;
                }
                let start = item.x(frag.range.start);
                for g in shaped.glyphs.0.iter() {
                    if !local.contains(&g.index) {
                        continue;
                    }
                    let byte = item.range.start + g.index;
                    if let Some((at, _, _)) = cut
                        && byte >= at
                    {
                        continue;
                    }
                    let gx = frag.x + g.x - left;
                    let at = line_origin + point(px(gx), px(line.baseline + g.y));
                    if g.emoji {
                        let _ = window.paint_emoji(at, g.font, g.id, px(style.size));
                        continue;
                    }
                    let shimmer = shimmers.iter().find(|s| s.range.contains(&byte));
                    match shimmer {
                        None => {
                            let _ = window.paint_glyph(at, g.font, g.id, px(style.size), faded(inked(style.color), alpha));
                        }
                        Some(s) => {
                            // The glyph's columns, a pixel each, in the gradient's colour there.
                            let x0 = t.x + line.x + gx - s.x;
                            let advance = shaped.glyphs.0.iter().find(|n| n.index > g.index).map_or(item.width() - (g.x - shaped.glyphs.0.first().map_or(0., |f| f.x)), |n| n.x - g.x).max(style.size * 0.6);
                            let flat = (0..=((advance + 4.) as i32)).all(|k| shimmer_color(s, x0 - 2. + k as f32, time) == s.base);
                            if flat {
                                let _ = window.paint_glyph(at, g.font, g.id, px(style.size), faded(s.base, alpha));
                                continue;
                            }
                            let columns = (advance + 6.).ceil() as i32;
                            for k in 0..columns {
                                let cx0 = gx - 3. + k as f32;
                                let color = shimmer_color(s, x0 - 3. + k as f32 + 0.5, time);
                                let strip = Bounds { origin: line_origin + point(px(cx0), px(0.)), size: size(px(1.), px(line.height)) };
                                window.with_content_mask(Some(ContentMask { bounds: strip }), |window| {
                                    let _ = window.paint_glyph(at, g.font, g.id, px(style.size), faded(color, alpha));
                                });
                            }
                        }
                    }
                }
                if style.underline || style.strike {
                    let visible = p.text[frag.range.clone()].trim_end_matches([' ', '\n']).len();
                    let width = item.x(frag.range.start + visible) - start;
                    let thickness = (style.size / 18.).round().max(1.);
                    let y = if style.underline { line.baseline + 3. } else { line.baseline - style.size * 0.3 };
                    window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(frag.x), px(y)), size: size(px(width), px(thickness)) }, faded(inked(style.color), alpha)));
                }
            }
            if let Some((_, x, dots)) = cut
                && let Some(dl) = dots.lines.first()
            {
                for frag in &dl.frags {
                    let item = &dots.items[frag.item];
                    let style = &dots.styles[item.style];
                    let Some(shaped) = &item.shaped else { continue };
                    for g in shaped.glyphs.0.iter() {
                        let at = line_origin + point(px(x + g.x), px(line.baseline + g.y));
                        let _ = window.paint_glyph(at, g.font, g.id, px(style.size), faded(inked(style.color), alpha));
                    }
                }
            }
        }
    };
    crate::timeline::view::text_layer(t, origin, window, |window| match t.clip {
        Some(clip) => window.with_content_mask(Some(ContentMask { bounds: bounds(clip, origin) }), paint),
        None => paint(window),
    })
}

/// The text box's cut, as `Paint::Text` keeps it.
pub fn paint_text_op(t: &TextBox<Glyphs>, origin: Point<Pixels>, selected: Option<(usize, usize)>, highlight: Hsla, alpha: f32, shimmers: &[Shimmer], cut: Option<&(usize, f32, Arc<crate::timeline::text::Paragraph<Glyphs>>)>, m: &Moment, window: &mut Window) {
    paint_text_cut(t, origin, selected, highlight, alpha, shimmers, cut.map(|(a, x, p)| (*a, *x, p.as_ref())), None, None, m, window)
}

/// `a` moved `by` of the way to `b`, in sRGB, its alpha too (a text's ink on hover).
pub(super) fn mix_ink(a: Hsla, b: Hsla, by: f32) -> Hsla {
    if by <= 0. {
        return a;
    }
    let (x, y) = (gpui::Rgba::from(a), gpui::Rgba::from(b));
    let t = by.clamp(0., 1.);
    let l = |p: f32, q: f32| p + (q - p) * t;
    gpui::Rgba { r: l(x.r, y.r), g: l(x.g, y.g), b: l(x.b, y.b), a: l(x.a, y.a) }.into()
}

#[cfg(test)]
mod marks_tests {
    use super::*;

    #[test]
    fn the_marks_let_go_are_handed_back_to_free_their_textures() {
        let _ = take_dropped_marks();
        for i in 0..520 {
            let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="{}" fill="red"/></svg>"#, 1 + i % 7 + i);
            assert!(rasterize(&svg, 8., 8., 2.).is_some());
        }
        // Past 512 kept, what was kept goes, each to be told to the window's atlas.
        assert!(take_dropped_marks().len() >= 500);
        // A live mark's breathing is twenty pictures, whatever the clock says.
        let frames: std::collections::BTreeSet<String> = (0..1600).map(|t| super::super::avatar::svg("a-1", "codex", 18., true, t as f64, false, None)).collect();
        assert!(frames.len() <= 20, "{} frames", frames.len());
    }
}

#[cfg(test)]
mod card_tests {
    use super::*;

    fn moment<'a>(hover: Option<usize>, focus: Option<usize>, none: &'a dyn Fn(usize, usize) -> Option<(usize, usize)>) -> Moment<'a> {
        Moment { origin: point(px(0.), px(0.)), hover, row_hover: false, was: Hover::SETTLED, focus, held: None, t: 0., marks_t: 0., frozen: true, selected: none, highlight: gpui::transparent_black(), found: None }
    }

    /// A closed card's actions show as its «⋯» did (the card or a control of it under the
    /// pointer, or with the keyboard), rising `RISE` px into place as they do.
    #[test]
    fn a_card_s_actions_rise_while_it_is_pointed_at() {
        let out = Out::new(300.);
        let none = |_: usize, _: usize| None;
        assert_eq!(shown(Vis::Rise(1, 3), &moment(Some(2), None, &none), &out), 1.);
        assert_eq!(shown(Vis::Rise(1, 3), &moment(None, Some(3), &none), &out), 1.);
        assert_eq!(shown(Vis::Rise(1, 3), &moment(Some(4), None, &none), &out), 0.);
        assert_eq!(risen(Vis::Rise(1, 3), 0.), RISE);
        assert_eq!(risen(Vis::Rise(1, 3), 1.), 0.);
        assert!(risen(Vis::Rise(1, 3), 0.5) < RISE * 0.2, "most of the way on v6's curve");
        assert_eq!(risen(Vis::Within(1, 3), 0.), 0.);
    }

    /// What lies wholly outside the content mask is not painted; what reaches into it is.
    #[test]
    fn what_the_mask_leaves_out_is_not_painted() {
        let mut out = Out::new(600.);
        out.op(Paint::Quad { rect: rect(10., 3000., 100., 40.), fill: gpui::white(), radius: 0., border: [0.; 4], border_color: gpui::white() });
        out.op(Paint::Orchestra { rect: rect(10., 3000., 14., 14.), key: "k".into(), color: gpui::white(), working: true });
        let s = crate::kit::theme::Surface { fill: Fill::Solid(gpui::white()), rim: None, border: None, edge: None, shadows: crate::kit::css::shadows("0 6px 18px rgb(0 0 0 / 0.38)"), radius: 9. };
        out.op(Paint::Surface { rect: rect(10., 815., 100., 30.), surface: Box::new(s), corners: crate::kit::style::Corners::Round });
        let mask = rect(0., 0., 600., 800.);
        let quad = reach(&out, &out.ops[0]).unwrap();
        assert!(!overlaps(quad, mask));
        assert!(reach(&out, &out.ops[1]).is_none(), "Orchestra's mark asks for its own frames");
        // A surface just below the mask still casts its shadow into it.
        assert!(overlaps(reach(&out, &out.ops[2]).unwrap(), mask));
    }

    /// A tall surface is banded at its rounded ends; a short one, or one with an inner ring
    /// along its sides, is the kit's whole.
    #[test]
    fn a_tall_surface_keeps_its_tiles_to_its_ends() {
        let look = WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false);
        let frame = &look.cards.frame_in;
        assert_eq!(band_cap(frame, 20., 178.), None);
        let cap = band_cap(frame, 20., 3000.).expect("banded");
        assert!((21. ..=32.).contains(&cap), "{cap}");
        let mut ringed = frame.clone();
        ringed.shadows.push(crate::kit::css::Shadow { inset: true, x: 0., y: 0., blur: 0., spread: 1., color: gpui::white() });
        assert_eq!(band_cap(&ringed, 20., 3000.), None);
    }

    /// The middle's pieces meet end to end, break at the gradient's stops, and take the colours
    /// the kit's rows interpolate there.
    #[test]
    fn a_banded_middle_follows_the_gradient() {
        let (a, b, c): (Hsla, Hsla, Hsla) = (gpui::rgb(0x202020).into(), gpui::rgb(0x1c1c1c).into(), gpui::rgb(0x191919).into());
        let fill = Fill::Vertical(vec![(a, 0.), (b, 0.55), (c, 1.)]);
        let pieces = vertical_pieces(&fill, (100., 1000.), (130., 1070.), 2.);
        assert_eq!(pieces.len(), 2);
        assert_eq!((pieces[0].0, pieces[1].1), (130., 1070.));
        assert_eq!(pieces[0].1, pieces[1].0, "no seam, no overlap");
        assert_eq!(pieces[0].1, 650.);
        let close = |x: Hsla, y: Hsla| { let (x, y) = (gpui::Rgba::from(x), gpui::Rgba::from(y)); (x.r - y.r).abs() < 1e-4 && (x.a - y.a).abs() < 1e-4 };
        assert!(close(pieces[0].3, b) && close(pieces[1].2, b));
        assert!(close(stop_at(&[(a, 0.), (b, 0.55), (c, 1.)], 0.), a) && close(stop_at(&[(a, 0.), (b, 0.55), (c, 1.)], 1.), c));
        // Premultiplied: half way to transparent keeps the colour, halves the alpha.
        let clear = Hsla { a: 0., ..a };
        let mid = gpui::Rgba::from(stop_at(&[(a, 0.), (clear, 1.)], 0.5));
        assert!((mid.a - 0.5).abs() < 1e-4 && (mid.r - gpui::Rgba::from(a).r).abs() < 1e-3);
        // One colour: one piece.
        assert_eq!(vertical_pieces(&Fill::Solid(a), (0., 10.), (2., 8.), 2.).len(), 1);
    }

    #[test]
    fn a_card_s_more_stays_while_its_menu_is_open() {
        let out = Out::new(300.);
        let none = |_: usize, _: usize| None;
        let m = |held| Moment { origin: point(px(0.), px(0.)), hover: None, row_hover: false, was: Hover::SETTLED, focus: None, held, t: 0., marks_t: 0., frozen: true, selected: &none, highlight: gpui::transparent_black(), found: None };
        // Card hit 2, its «⋯» 3: the menu of 3 open, the pointer away.
        assert_eq!(shown(Vis::Within(2, 3), &m(Some(3)), &out), 1.);
        assert_eq!(shown(Vis::Hover(3), &m(Some(3)), &out), 1.);
        assert_eq!(shown(Vis::Within(5, 6), &m(Some(3)), &out), 0.);
        assert_eq!(shown(Vis::Within(2, 3), &m(None), &out), 0.);
    }
}
