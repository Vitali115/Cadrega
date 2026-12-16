//! The few things the chrome repeats: surfaces in the style's materials and corners, icon
//! buttons, rows, rules and tips. Each takes the theme it is drawn in, so two themes can sit
//! side by side (the gallery does).
use std::{cell::RefCell, collections::{HashMap, VecDeque}, rc::{Rc, Weak}, sync::Arc};

use super::assets::icon;
use super::css::{Paint, Shadow};
use super::style::{Corners, Selection};
use super::text::{Type, Typeset};
use super::theme::{Surface, Theme};
use gpui::{
    AnyView, App, BorderStyle, Bounds, BoxShadow, ClickEvent, Corners as Radii, Div, Edges, ElementId, Hsla, IntoElement,
    PathBuilder, Pixels, Point, RenderOnce, SharedString, Stateful, Window, canvas, div, linear_color_stop, linear_gradient, point,
    prelude::*, px, quad, size,
};

// ── Surfaces ────────────────────────────────────────────────────────────────────

/// A box painted as a style surface, its children over it.
pub fn surface(s: &Surface, corners: Corners) -> Div {
    let s = s.clone();
    div().relative().child(canvas(|_, _, _| (), move |bounds, _, window, _| paint_surface(bounds, &s, corners, window)).absolute().inset_0())
}

/// Paints a surface as the stylesheets draw it: its shadows, its rim or border, its fill
/// (one colour, or a vertical gradient), then the light and shade inside it.
///
/// Solid squircles use an antialiased path. Gradient tiles cover the same exponent-four
/// outline at device resolution, including the blurred inset sheen. Outer shadows and
/// sharp inset lines use GPUI's rounded shadow and border primitives.
pub fn paint_surface(bounds: Bounds<Pixels>, s: &Surface, corners: Corners, window: &mut Window) {
    // CSS scales corners that do not fit down to the box (a pill's 999px is half its height);
    // GPUI's quad draws nothing with them at some scales.
    let r = s.radius.min(f32::from(bounds.size.width) / 2.).min(f32::from(bounds.size.height) / 2.).max(0.);
    let shape = Shape { corners, radius: r };
    let (outer, inner): (Vec<&Shadow>, Vec<&Shadow>) = s.shadows.iter().partition(|sh| !sh.inset);

    // Under it: blurred shadows as GPUI's (whose blur is CSS's sigma, half its radius), and
    // sharp rings as the shape grown by their spread.
    let blurred: Vec<BoxShadow> = outer
        .iter()
        .filter(|sh| !is_ring(sh))
        .map(|sh| BoxShadow { color: sh.color, offset: point(px(sh.x), px(sh.y)), blur_radius: px(sh.blur / 2.), spread_radius: px(sh.spread) })
        .collect();
    if !blurred.is_empty() {
        window.paint_shadows(bounds, Radii::all(px(r)), &blurred);
    }
    for ring in outer.iter().filter(|sh| is_ring(sh)) {
        shape.grown(ring.spread).fill(bounds.dilate(px(ring.spread)), &Paint::Solid(ring.color), window);
    }

    // The rim, then the fill inside it.
    let edge = s.rim.clone().map(|p| (1., p)).or(s.border.map(|(w, c)| (w, Paint::Solid(c)))).or(s.edge.map(|c| (1., Paint::Solid(c))));
    let fill_bounds = match &edge {
        Some((w, paint)) => {
            shape.fill(bounds, paint, window);
            bounds.dilate(px(-w))
        }
        None => bounds,
    };
    let inner_shape = shape.grown(-edge.as_ref().map_or(0., |(w, _)| *w));
    inner_shape.fill(fill_bounds, &s.fill, window);

    // Light and shade inside.
    for sh in inner {
        let color = sh.color;
        if sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0. {
            window.paint_quad(quad(fill_bounds, Radii::all(px(inner_shape.radius)), gpui::transparent_black(), Edges::all(px(sh.spread)), color, BorderStyle::Solid));
        } else if sh.blur == 0. {
            let mut widths = Edges::default();
            if sh.y > 0. {
                widths.top = px(sh.y);
            } else {
                widths.bottom = px(-sh.y);
            }
            window.paint_quad(quad(fill_bounds, Radii::all(px(inner_shape.radius)), gpui::transparent_black(), widths, color, BorderStyle::Solid));
        } else {
            // From the edge it falls on (the top for a positive offset) into the surface.
            let depth = ((sh.y.abs() + sh.blur) / f32::from(fill_bounds.size.height)).clamp(0., 1.);
            let clear = Hsla { a: 0., ..color };
            let stops = if sh.y >= 0. { [(color, 0.), (clear, depth)] } else { [(clear, 1. - depth), (color, 1.)] };
            inner_shape.gradient(fill_bounds, &stops, window);
        }
    }
}

/// A rounded rectangle in one colour, with the style's corners (`Corners::Round` an arc,
/// `Squircle` a superellipse): the one shape of the sidebar's rows lit, chosen and stacked in a
/// deck, so a row under the pointer and the row in front are rounded alike.
pub fn paint_shape(bounds: Bounds<Pixels>, corners: Corners, radius: f32, color: gpui::Hsla, window: &mut Window) {
    let r = radius.min(f32::from(bounds.size.width) / 2.).min(f32::from(bounds.size.height) / 2.).max(0.);
    Shape { corners, radius: r }.fill(bounds, &Paint::Solid(color), window);
}

fn is_ring(sh: &Shadow) -> bool {
    sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0.
}

/// A rounded rectangle's outline: its corners' kind and radius.
#[derive(Clone, Copy)]
struct Shape {
    corners: Corners,
    radius: f32,
}

impl Shape {
    fn grown(self, by: f32) -> Shape {
        Shape { radius: (self.radius + by).max(0.), ..self }
    }

    fn fill(self, bounds: Bounds<Pixels>, paint: &Paint, window: &mut Window) {
        match paint {
            Paint::Solid(color) => self.paint(bounds, (*color).into(), window),
            Paint::Vertical(stops) => self.gradient(bounds, stops, window),
        }
    }

    fn gradient(self, bounds: Bounds<Pixels>, stops: &[(Hsla, f32)], window: &mut Window) {
        let Some(&(first, _)) = stops.first() else { return };
        if stops.iter().all(|(c, _)| *c == first) {
            self.paint(bounds, first.into(), window);
            return;
        }
        let scale = window.scale_factor();
        let physical = |v: Pixels| (f32::from(v) * scale).round() as i32;
        let x = physical(bounds.origin.x);
        let y = physical(bounds.origin.y);
        let width = physical(bounds.right()) - x;
        let height = physical(bounds.bottom()) - y;
        if width <= 0 || height <= 0 { return; }
        let clip = window.content_mask().bounds;
        let radius = (self.radius * scale).min(width.min(height) as f32 * 0.5);
        let stops = stops.iter().map(|(color, at)| {
            let c = color.to_rgb();
            ([c.b * c.a, c.g * c.a, c.r * c.a, c.a], *at)
        }).collect::<Arc<[_]>>();
        let cache = window_cache(window);
        let mut cache = cache.borrow_mut();
        let (submitted, completed) = window.gpu_frames();
        let start = |pos, origin: i32| (physical(pos) - origin).max(0) / TILE * TILE;
        for dy in (start(clip.origin.y, y)..height.min(physical(clip.bottom()) - y + 1)).step_by(TILE as usize) {
            for dx in (start(clip.origin.x, x)..width.min(physical(clip.right()) - x + 1)).step_by(TILE as usize) {
                let w = TILE.min(width - dx);
                let h = TILE.min(height - dy);
                let tile = GradientTile {
                    w, h, height, dy, radius, corners: self.corners, stops: stops.clone(),
                    // Interior tiles with the same dither phase share one atlas slot.
                    left: dx.min(radius.ceil() as i32), right: (width - dx - w).min(radius.ceil() as i32),
                };
                // paint_image floors origins and ceils sizes in device pixels. Keep the
                // conversion away from an integer boundary even at fractional UI zoom.
                let at = Bounds::new(point(px((x as f32 + dx as f32 + 0.125) / scale), px((y as f32 + dy as f32 + 0.125) / scale)),
                    size(px((w as f32 - 0.125) / scale), px((h as f32 - 0.125) / scale)));
                let image = cache.image(&tile, submitted, completed, |old| { let _ = window.drop_image(old); });
                if image.is_none_or(|image| window.paint_image(at, Radii::default(), image, 0, false).is_err()) {
                    tile.paint_scanlines(x + dx, y + dy, scale, window);
                }
            }
        }
    }

    fn paint(self, bounds: Bounds<Pixels>, background: gpui::Background, window: &mut Window) {
        match self.corners {
            Corners::Round => window.paint_quad(quad(bounds, Radii::all(px(self.radius)), background, Edges::default(), gpui::transparent_black(), BorderStyle::Solid)),
            Corners::Squircle => {
                if let Some(path) = squircle(bounds, self.radius) {
                    window.paint_path(path, background);
                }
            }
        }
    }
}

const TILE: i32 = 256;
// At most 16 MiB of BGRA per window, including images still read by the GPU.
const CACHE_ENTRIES: usize = 64;
type Stops = Arc<[([f32; 4], f32)]>;
type CacheRef = Rc<RefCell<GradientCache>>;
#[derive(Default)]
struct GradientWindows(HashMap<gpui::AnyWindowHandle, CacheRef>);
impl gpui::Global for GradientWindows {}

fn window_cache(window: &Window) -> CacheRef {
    // Surface paint callbacks have a Window but no App. The window owns the
    // initial frame callback, then the app holds this cache until window close.
    thread_local! { static CACHES: RefCell<HashMap<gpui::AnyWindowHandle, Weak<RefCell<GradientCache>>>> = RefCell::default(); }
    let handle = window.window_handle();
    CACHES.with_borrow_mut(|caches| {
        if let Some(cache) = caches.get(&handle).and_then(Weak::upgrade) { return cache; }
        caches.retain(|_, cache| cache.strong_count() > 0);
        let cache = CacheRef::default();
        caches.insert(handle, Rc::downgrade(&cache));
        let owned = cache.clone();
        window.on_next_frame(move |_, cx| {
            if !cx.has_global::<GradientWindows>() {
                cx.on_window_closed(|cx| {
                    let live = cx.windows();
                    cx.global_mut::<GradientWindows>().0.retain(|window, _| live.contains(window));
                }).detach();
            }
            cx.default_global::<GradientWindows>().0.insert(handle, owned);
        });
        cache
    })
}

#[derive(Clone, PartialEq)]
struct GradientTile {
    w: i32, h: i32, height: i32, dy: i32, left: i32, right: i32,
    radius: f32, corners: Corners, stops: Stops,
}

impl GradientTile {
    fn row(&self, y: i32) -> [f32; 4] {
        let t = (self.dy as f32 + y as f32 + 0.5) / self.height as f32;
        let end = self.stops.partition_point(|(_, at)| *at <= t);
        let mut color = match (end, self.stops.get(end)) {
            (0, _) => self.stops[0].0,
            (_, None) => self.stops[end - 1].0,
            (_, Some(&(b, to))) => {
                let (a, from) = self.stops[end - 1];
                let k = (t - from) / (to - from);
                std::array::from_fn(|i| a[i] + (b[i] - a[i]) * k)
            }
        };
        // CSS interpolates premultiplied sRGB. Metal's ordinary image sprite
        // multiplies RGB by alpha during blending, so store straight BGRA.
        let alpha = color[3];
        if alpha > 0. {
            for c in &mut color[..3] { *c /= alpha; }
        }
        color
    }

    // Half-width removed at this scanline by a circle or exponent-four superellipse.
    fn inset(&self, y: f32) -> f32 {
        let r = self.radius;
        let d = (r - y.min(self.height as f32 - y)).max(0.);
        if d == 0. { return 0.; }
        r - match self.corners {
            Corners::Round => (r * r - d * d).max(0.).sqrt(),
            Corners::Squircle => (r.powi(4) - d.powi(4)).max(0.).sqrt().sqrt(),
        }
    }

    // When every slot is in use, draw the same interpolated rows directly.
    // A one-LSB horizontal ramp spreads the transition over each scanline.
    fn paint_scanlines(&self, x: i32, y: i32, scale: f32, window: &mut Window) {
        for row in 0..self.h {
            let inset = self.inset((self.dy + row) as f32 + 0.5);
            let left = (inset - self.left as f32).max(0.);
            let right = self.w as f32 - (inset - self.right as f32).max(0.);
            if right <= left { continue; }
            let color = self.row(row);
            let shade = |bias: f32| {
                let [b, g, r, a] = color.map(|v| (v + bias / 255.).clamp(0., 1.));
                Hsla::from(gpui::Rgba { r, g, b, a })
            };
            let ramp = linear_gradient(if row % 2 == 0 { 90. } else { 270. },
                linear_color_stop(shade(-0.499), 0.), linear_color_stop(shade(0.499), 1.));
            let bounds = Bounds::new(point(px((x as f32 + left) / scale), px((y + row) as f32 / scale)),
                size(px((right - left) / scale), px(1. / scale)));
            window.paint_quad(quad(bounds, Radii::default(), ramp, Edges::default(), gpui::transparent_black(), BorderStyle::Solid));
        }
    }

    fn raster(&self) -> gpui::RenderImage {
        // Each row visits all eight thresholds. Rows permute their phase so the
        // rounding error varies on both axes while neutral stops remain neutral.
        const ORDER: [usize; 8] = [0, 4, 2, 6, 1, 5, 3, 7];
        let mut bytes = Vec::with_capacity((self.w * self.h * 4) as usize);
        for y in 0..self.h {
            let color = self.row(y);
            let phase = ORDER[((self.dy + y) % 8) as usize];
            let pattern: [[u8; 4]; 8] = std::array::from_fn(|x| {
                let threshold = ((ORDER[x] ^ phase) as f32 + 0.5) / 8.;
                color.map(|v| (v * 255. + threshold) as u8)
            });
            let start = bytes.len();
            let pattern = pattern.as_flattened();
            for _ in 0..self.w / 8 { bytes.extend_from_slice(pattern); }
            bytes.extend_from_slice(&pattern[..(self.w % 8 * 4) as usize]);

            // Most rows are entirely inside the outline. Only integrate coverage
            // in the two short spans that actually meet a curved edge.
            let samples: [f32; 4] = std::array::from_fn(|i| self.inset((self.dy + y) as f32 + (i as f32 + 0.5) / 4.));
            let reach = samples[0].max(samples[3]).ceil() as i32;
            let left_end = (reach - self.left).clamp(0, self.w);
            let right_start = (self.w + self.right - reach).clamp(left_end, self.w);
            for x in (0..left_end).chain(right_start..self.w) {
                let edge = (self.left + x).min(self.right + self.w - 1 - x) as f32;
                let coverage = samples.iter().map(|inset| (edge + 1. - inset).clamp(0., 1.)).sum::<f32>() * 0.25;
                let alpha = &mut bytes[start + (4 * x + 3) as usize];
                *alpha = (coverage * f32::from(*alpha)).round() as u8;
            }
        }
        let buffer = image::RgbaImage::from_raw(self.w as u32, self.h as u32, bytes).unwrap();
        gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)])
    }
}

#[derive(Default)]
struct GradientCache(VecDeque<CachedTile>);

struct CachedTile {
    tile: GradientTile,
    image: Arc<gpui::RenderImage>,
    last_draw: u64,
    retire_after: Option<u64>,
}

impl GradientCache {
    fn image(&mut self, tile: &GradientTile, submitted: u64, completed: u64, evict: impl FnOnce(Arc<gpui::RenderImage>)) -> Option<Arc<gpui::RenderImage>> {
        let image = if let Some(index) = self.0.iter().position(|entry| entry.tile == *tile) {
            self.0.remove(index).unwrap().image
        } else {
            if self.0.len() == CACHE_ENTRIES {
                // A scene may have been presented more than once. Fence an old
                // tile at the latest submission, then wait for the GPU. Hitting
                // the tile again cancels its retirement.
                let index = self.0.iter_mut().position(|entry| {
                    entry.last_draw < submitted && *entry.retire_after.get_or_insert(submitted) <= completed
                })?;
                evict(self.0.remove(index).unwrap().image);
            }
            Arc::new(tile.raster())
        };
        self.0.push_back(CachedTile { tile: tile.clone(), image: image.clone(), last_draw: submitted, retire_after: None });
        Some(image)
    }
}

/// A rectangle with superellipse corners, as CSS draws `corner-shape: squircle`:
/// |x|⁴ + |y|⁴ = r⁴ in each corner, through the same points the arc would start and end at.
fn squircle(bounds: Bounds<Pixels>, radius: f32) -> Option<gpui::Path<Pixels>> {
    let (x, y) = (f32::from(bounds.origin.x), f32::from(bounds.origin.y));
    let (w, h) = (f32::from(bounds.size.width), f32::from(bounds.size.height));
    let r = radius.min(w / 2.).min(h / 2.);
    const STEPS: usize = 12;
    let mut builder = PathBuilder::fill();
    // Corners clockwise from the top right, each from its start on one side to the next.
    let centres = [(x + w - r, y + r), (x + w - r, y + h - r), (x + r, y + h - r), (x + r, y + r)];
    let mut first = true;
    for (corner, (cx, cy)) in centres.iter().enumerate() {
        for i in 0..=STEPS {
            let t = (corner as f32 + i as f32 / STEPS as f32) * std::f32::consts::FRAC_PI_2 - std::f32::consts::FRAC_PI_2;
            let (c, s) = (t.cos(), t.sin());
            let p: Point<Pixels> = point(px(cx + r * c.signum() * c.abs().sqrt()), px(cy + r * s.signum() * s.abs().sqrt()));
            if first {
                builder.move_to(p);
                first = false;
            } else {
                builder.line_to(p);
            }
        }
    }
    builder.close();
    builder.build().ok()
}

// ── Icon buttons ────────────────────────────────────────────────────────────────

/// The grammar's third shape (a sheet holds, a capsule groups, a circle acts with a glyph alone):
/// `side` square, always 1:1, its corners the whole of it, what it holds in its middle. Every
/// control of a top band that is a glyph and nothing else is one: the chat's header, the tabs'
/// strip, the titlebar, a tab's "×".
pub fn circle(id: impl Into<ElementId>, side: f32) -> Stateful<Div> {
    div().id(id).flex().flex_none().items_center().justify_center().size(px(side)).rounded_full()
}

/// The three icon buttons of the chrome.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonKind {
    /// The titlebar's (`.cc-tbtn`): a circle of 32, a 20 px glyph.
    Titlebar,
    /// The sidebar's toolbars (`.sb-icon-button`): 28 square, corners of 7, a 16 px glyph.
    Sidebar,
    /// The panels' (`.icon-button`): a circle of 32, a 20 px glyph.
    Panel,
}

impl ButtonKind {
    /// Its side, its corners (none: a circle, whatever side it is given) and its glyph. The
    /// titlebar's and the panels' are one circle: a button that trades one kind for the other as
    /// the sidebar opens (titlebar.rs) keeps its shape.
    pub(crate) fn quotas(self) -> (f32, Option<f32>, f32) {
        match self {
            ButtonKind::Titlebar | ButtonKind::Panel => (32., None, 20.),
            ButtonKind::Sidebar => (28., Some(7.), 16.),
        }
    }
}

/// An icon button with its hover and pressed grounds.
#[derive(IntoElement)]
pub struct IconButton {
    id: ElementId,
    icon: SharedString,
    kind: ButtonKind,
    on: bool,
    open: bool,
    size: Option<f32>,
    /// A height of its own, where its box is not square.
    height: Option<f32>,
    glyph: Option<f32>,
    tip: Option<(SharedString, Theme)>,
    colors: [Hsla; 4],
    on_click: Option<Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>>,
}

impl IconButton {
    pub fn new(id: impl Into<ElementId>, icon: impl Into<SharedString>, kind: ButtonKind, theme: &Theme) -> Self {
        // Glyph at rest, under the pointer; ground under the pointer, and while on.
        let colors = match kind {
            ButtonKind::Titlebar => [theme.chrome.ink, theme.chrome.ink_strong, theme.chrome.button_hover, theme.chrome.button_hover],
            ButtonKind::Sidebar => [theme.side.icon, theme.side.icon_hover, theme.side.hover, theme.side.hover],
            ButtonKind::Panel => [theme.button_icon, theme.button_icon_hover, theme.button_hover, theme.button_active],
        };
        Self { id: id.into(), icon: icon.into(), kind, on: false, open: false, size: None, height: None, glyph: None, tip: None, colors, on_click: None }
    }
    /// Pressed or open: the sidebar's `aria-pressed`, the panels' `.active`.
    pub fn on(mut self, on: bool) -> Self {
        self.on = on;
        self
    }
    /// Its menu is open: the ground and glyph it has under the pointer stay
    /// (chrome.css `.cc-card .sb-icon-button.is-open`).
    pub fn open(mut self, open: bool) -> Self {
        self.open = open;
        self
    }
    /// Another size, square unless `height` says otherwise.
    pub fn size(mut self, size: f32) -> Self {
        self.size = Some(size);
        self
    }
    /// Its height, where its box is not square (`.sb-section-header .sb-icon-button`: 32 × 30).
    pub fn height(mut self, height: f32) -> Self {
        self.height = Some(height);
        self
    }
    pub fn glyph(mut self, size: f32) -> Self {
        self.glyph = Some(size);
        self
    }
    pub fn tooltip(mut self, text: impl Into<SharedString>, theme: &Theme) -> Self {
        self.tip = Some((text.into(), theme.clone()));
        self
    }
    pub fn on_click(mut self, f: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Box::new(f));
        self
    }
}

impl RenderOnce for IconButton {
    fn render(self, _: &mut Window, _: &mut App) -> impl IntoElement {
        let (side, radius, glyph) = self.kind.quotas();
        let side = self.size.unwrap_or(side);
        let glyph = self.glyph.unwrap_or(glyph);
        let icon = icon(self.icon.as_ref()).size(px(glyph));
        let icon = if self.on_click.is_some() { icon.in_button(side, self.height.unwrap_or(side)) } else { icon };
        let [rest, hover, ground, pressed] = self.colors;
        // A sidebar button that is on keeps its ground clear and its glyph lit.
        let (ink, back) = match (self.on, self.kind) {
            _ if self.open => (hover, Some(ground)),
            (true, ButtonKind::Sidebar) => (hover, None),
            (true, _) => (hover, Some(pressed)),
            (false, _) => (rest, None),
        };
        let group = SharedString::from(format!("icon-button-{}", self.id));
        div()
            .id(self.id)
            .group(group.clone())
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .w(px(side))
            .h(px(self.height.unwrap_or(side)))
            .map(|d| match radius {
                Some(radius) => d.rounded(px(radius)),
                None => d.rounded_full(),
            })
            .when_some(back, |d, c| d.bg(c))
            .hover(move |s| s.bg(if back.is_some() { pressed } else { ground }))
            .child(
                div()
                    .text_color(ink)
                    .group_hover(group, move |s| s.text_color(hover))
                    // No colour of its own: it takes its box's, as `currentColor` does.
                    .child(icon),
            )
            .when_some(self.on_click, |d, f| d.on_click(move |e, w, cx| f(e, w, cx)))
            .when_some(self.tip, |d, (text, theme)| d.tooltip(move |window, cx| tip(text.clone(), &theme, window, cx)))
    }
}

// ── Rows, rules, tips ───────────────────────────────────────────────────────────

/// A sidebar row (`.sb-row`): 37 high, 8 in from its sides, corners of 8, 11 between its
/// parts, idle ink brightening under the pointer. The chosen one is drawn in the style's
/// selection: its family's surface (Flat's veil unless a style fills it), or with `line` a
/// bar of light on its edge and light fading from it (styles/shapes.css). The caller gives
/// its parts (an icon, a label…) as children.
pub fn row(id: impl Into<ElementId>, theme: &Theme, selected: bool) -> Stateful<Div> {
    row_lit(id, theme, selected, true)
}

/// A row as `row`, brightening under the pointer only if `lit` (a copy that takes no pointer,
/// as `pointer-events: none` has it, does not).
pub fn row_lit(id: impl Into<ElementId>, theme: &Theme, selected: bool, lit: bool) -> Stateful<Div> {
    let (hover, fg) = (theme.side.hover, theme.side.fg);
    let chosen = Surface { radius: 8., ..theme.selected_row.clone() };
    let corners = theme.corners;
    let base = div()
        .id(id)
        .relative()
        .flex()
        .items_center()
        .gap(px(11.))
        .w_full()
        .h(px(37.))
        .px(px(8.))
        .rounded(px(8.))
        .typeset(Type::ROW, theme.font)
        .text_color(if selected { fg } else { theme.side.idle });
    if !selected {
        // Lit under the pointer with the same shape as the chosen row (the style's corners), not
        // a box's arc: the two must be rounded alike.
        return if lit {
            base.group("row-lit").hover(move |s| s.text_color(fg)).child(
                div().absolute().inset_0().invisible().group_hover("row-lit", |s| s.visible()).child(canvas(|_, _, _| (), move |bounds, _, window, _| paint_shape(bounds, corners, 8., hover, window)).size_full()),
            )
        } else {
            base
        };
    }
    match theme.selection {
        Selection::Line => base
            .bg(linear_gradient(90., linear_color_stop(fg.opacity(0.08), 0.), linear_color_stop(fg.opacity(0.), 0.82)))
            .child(
                div()
                    .absolute()
                    .left_0()
                    .top(px(10.))
                    .bottom(px(10.))
                    .w(px(2.))
                    .rounded(px(2.))
                    .bg(fg.opacity(0.92))
                    .shadow(vec![BoxShadow { color: fg.opacity(0.33), offset: point(px(0.), px(0.)), blur_radius: px(3.5), spread_radius: px(0.) }]),
            ),
        Selection::Fill | Selection::Veil => {
            base.child(canvas(|_, _, _| (), move |bounds, _, window, _| paint_surface(bounds, &chosen, corners, window)).absolute().inset_0())
        }
    }
}

/// A rule across a menu or a panel (`.cx-sep`), with the line material's light under it.
pub fn separator(theme: &Theme) -> Div {
    let line = &theme.divider;
    div()
        .h(px(1.))
        .flex_none()
        .bg(line.color)
        .when_some(line.light, |d, light| d.shadow(vec![BoxShadow { color: light, offset: point(px(0.), px(1.)), blur_radius: px(0.), spread_radius: px(0.) }]))
}

/// The tip shown over a control (`.tip`): a panel of the style, 15/20 text, a shortcut's
/// keys after it.
pub struct Tip {
    text: SharedString,
    theme: Theme,
}

/// A tooltip view for GPUI's `.tooltip(…)`.
pub fn tip(text: SharedString, theme: &Theme, _: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|_| Tip { text, theme: theme.clone() }).into()
}

impl gpui::Render for Tip {
    fn render(&mut self, window: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        let theme = &self.theme;
        let border = theme.tip.inset();
        let text_w = crate::sidebar::style::text_width(window, &self.text, Type::MENU, theme.font).ceil();
        let pad_x = 14. * 2. + 2. * border;
        let slack = 6.;
        let max_w = 363.;
        let single_line = text_w + slack + pad_x <= max_w;
        let width = (text_w + slack + pad_x).min(max_w);
        surface(&theme.tip, theme.corners)
            .w(px(width))
            .flex()
            .items_center()
            .min_h(px(34.))
            .px(px(14.))
            .py(px(6.))
            .typeset(Type::MENU, theme.font)
            .text_color(theme.menu.text)
            .when(single_line, |d| d.whitespace_nowrap())
            .child(self.text.clone())
    }
}

#[cfg(test)]
mod gradient_tests {
    use super::*;

    fn tile(height: i32, stops: &[([f32; 4], f32)]) -> GradientTile {
        GradientTile {
            w: 8, h: height, height, dy: 0, left: 0, right: 0,
            corners: Corners::Round, radius: 0., stops: stops.into(),
        }
    }

    fn gray(v: f32) -> [f32; 4] {
        [v / 255., v / 255., v / 255., 1.]
    }

    #[test]
    fn shallow_dark_ramp_varies_across_rows_without_a_cast_or_brightness_shift() {
        let gradient = tile(256, &[(gray(18.), 0.), (gray(10.), 1.)]);
        let image = gradient.raster();
        let mut mixed = 0;
        for (y, row) in image.as_bytes(0).unwrap().as_chunks::<32>().0.iter().enumerate() {
            let ideal = 18. - 8. * (y as f32 + 0.5) / 256.;
            let mut sum = 0;
            for pixel in row.as_chunks::<4>().0 {
                assert_eq!(pixel, &[pixel[0], pixel[0], pixel[0], 255]);
                sum += i32::from(pixel[0]);
            }
            mixed += usize::from(row.as_chunks::<4>().0.iter().any(|p| p[0] != row[0]));
            assert!((sum as f32 / 8. - ideal).abs() <= 0.063);
        }
        assert!(mixed > 220);
    }

    #[test]
    fn light_multistop_gradient_crosses_stop_and_tile_boundaries_continuously() {
        let mut gradient = tile(513, &[(gray(201.), 0.), (gray(245.), 0.5), (gray(213.), 1.)]);
        gradient.h = 1;
        for y in [0, 254, 255, 256, 257, 258, 512] {
            gradient.dy = y;
            let t = (y as f32 + 0.5) / 513.;
            let expected = if t < 0.5 { 201. + 88. * t } else { 245. - 64. * (t - 0.5) };
            assert!((gradient.row(0)[0] * 255. - expected).abs() < 0.0001);
        }
    }

    #[test]
    fn clipped_corner_coverage_distinguishes_round_and_squircle_at_both_scales() {
        for scale in [1, 2] {
            let side = 32 * scale;
            let mut tile = tile(side, &[(gray(255.), 0.)]);
            tile.w = side;
            tile.radius = side as f32 / 2.;
            let alpha = |tile: &GradientTile, x: i32, y: i32| {
                tile.raster().as_bytes(0).unwrap()[((y * side + x) * 4 + 3) as usize]
            };
            for corners in [Corners::Round, Corners::Squircle] {
                tile.corners = corners;
                assert_eq!(alpha(&tile, 0, 0), 0);
                assert_eq!(alpha(&tile, side / 2, 0), 255);
                assert_eq!(alpha(&tile, 3 * scale, 3 * scale), if corners == Corners::Round { 0 } else { 255 });
            }
        }
    }

    #[test]
    fn adjoining_device_tiles_match_one_raster_across_a_stop_and_a_curved_edge() {
        let stops = [(gray(18.), 0.), (gray(12.), 0.5), (gray(10.), 1.)];
        let mut full = tile(2 * TILE, &stops);
        full.w = TILE + 19;
        full.radius = 38.5;
        full.corners = Corners::Squircle;
        let reference = full.raster();
        let stride = full.w as usize * 4;
        for dy in [0, TILE] {
            for dx in [0, TILE] {
                let mut part = full.clone();
                part.w = TILE.min(full.w - dx);
                part.h = TILE;
                part.dy = dy;
                part.left = dx.min(39);
                part.right = (full.w - dx - part.w).min(39);
                let image = part.raster();
                for (line, row) in image.as_bytes(0).unwrap().chunks_exact(part.w as usize * 4).enumerate() {
                    let offset = (dy as usize + line) * stride + dx as usize * 4;
                    assert_eq!(row, &reference.as_bytes(0).unwrap()[offset..offset + row.len()]);
                }
            }
        }
    }

    #[test]
    fn sprite_bytes_apply_alpha_once_and_flat_stops_stay_flat() {
        let blue = [0.5, 0., 0., 0.5];
        let translucent = tile(1, &[(blue, 0.), ([0.; 4], 1.)]);
        assert_eq!(translucent.row(0), [1., 0., 0., 0.25]);
        assert!(translucent.raster().as_bytes(0).unwrap().as_chunks::<4>().0.iter().all(|p| p[0..3] == [255, 0, 0] && (63..=64).contains(&p[3])));
        for stops in [vec![(gray(230.), 0.)], vec![(gray(230.), 0.), (gray(230.), 1.)]] {
            let gradient = tile(1, &stops);
            assert!(gradient.raster().as_bytes(0).unwrap().as_chunks::<4>().0.iter().all(|p| *p == [230, 230, 230, 255]));
        }
        assert!(tile(0, &[(gray(0.), 0.)]).raster().as_bytes(0).unwrap().is_empty());
    }

    #[test]
    fn resize_churn_recycles_only_completed_tiles_and_bounds_atlas_growth() {
        let mut cache = GradientCache::default();
        let mut tile = tile(1, &[(gray(10.), 0.)]);
        let mut retired = Vec::new();
        for i in 0..CACHE_ENTRIES {
            tile.height = i as i32 + 1;
            assert!(cache.image(&tile, 1, 0, |_| unreachable!()).is_some());
        }
        let hot = cache.image(&tile, 1, 0, |_| unreachable!()).unwrap();
        tile.height += 1;
        for (submitted, completed) in [(1,0), (1,1), (2,1)] {
            assert!(cache.image(&tile, submitted, completed, |_| unreachable!()).is_none());
        }
        for i in 0..3 * CACHE_ENTRIES {
            tile.height += 1;
            let frame = i as u64 + 2;
            assert!(cache.image(&tile, frame, frame, |old| retired.push(old.id)).is_some());
            assert_eq!(cache.0.len(), CACHE_ENTRIES);
        }
        assert_eq!(retired.len(), 3 * CACHE_ENTRIES);
        assert_eq!(retired[CACHE_ENTRIES - 1], hot.id);
    }
}

/// A test's ruler for the three shapes: what a builder gave an element, read off its style.
#[cfg(test)]
pub(crate) mod shapes {
    use super::*;

    /// Its width, its height, and its corners where all four are one absolute radius.
    pub(crate) fn drawn(el: &mut impl Styled) -> (Option<f32>, Option<f32>, Option<f32>) {
        let style = el.style();
        let side = |l: Option<gpui::Length>| match l {
            Some(gpui::Length::Definite(gpui::DefiniteLength::Absolute(gpui::AbsoluteLength::Pixels(p)))) => Some(f32::from(p)),
            _ => None,
        };
        let corner = |c: Option<gpui::AbsoluteLength>| match c {
            Some(gpui::AbsoluteLength::Pixels(p)) => Some(f32::from(p)),
            _ => None,
        };
        let r = &style.corner_radii;
        let corners = [corner(r.top_left), corner(r.top_right), corner(r.bottom_right), corner(r.bottom_left)];
        (side(style.size.width), side(style.size.height), corners[0].filter(|_| corners.iter().all(|c| *c == corners[0])))
    }

    /// A circle `side` across: 1:1, and corners no less than half of it (`rounded_full`).
    pub(crate) fn is_circle(el: &mut impl Styled, side: f32) -> bool {
        let (w, h, r) = drawn(el);
        w == Some(side) && h == Some(side) && r.is_some_and(|r| r >= side / 2.)
    }

    /// A capsule: corners no less than half its height, whatever its width (`R = h / 2`).
    pub(crate) fn is_capsule(el: &mut impl Styled, height: f32) -> bool {
        let (_, h, r) = drawn(el);
        h == Some(height) && r.is_some_and(|r| r >= height / 2.)
    }

    #[test]
    fn a_circle_is_one_to_one_and_a_square_with_corners_is_not_one() {
        for side in [20., 24., 28., 32., 36.] {
            assert!(is_circle(&mut circle("c", side), side), "{side}");
        }
        // The shapes it replaced: 32 with corners of 8 and of 6, 22 with corners of 6.
        assert!(!is_circle(&mut div().size(px(32.)).rounded(px(8.)), 32.));
        assert!(!is_circle(&mut div().size(px(32.)).rounded(px(6.)), 32.));
        assert!(!is_circle(&mut div().size(px(22.)).rounded(px(6.)), 22.));
        // Not 1:1: a capsule at most.
        assert!(!is_circle(&mut div().w(px(40.)).h(px(32.)).rounded_full(), 32.));
        assert!(is_capsule(&mut div().w(px(40.)).h(px(32.)).rounded_full(), 32.));
        assert!(!is_capsule(&mut div().w(px(240.)).h(px(32.)).rounded(px(9.)), 32.));
    }

    /// The titlebar's buttons and the panels' are the grammar's circle, and one circle: the
    /// titlebar's tools take the panels' kind as the sidebar opens, and keep their shape.
    #[test]
    fn the_titlebar_s_and_the_panels_icon_buttons_are_one_circle_of_32() {
        assert_eq!(ButtonKind::Titlebar.quotas(), (32., None, 20.));
        assert_eq!(ButtonKind::Panel.quotas(), ButtonKind::Titlebar.quotas());
        // A row's own button inside the sidebar is not a control of a top band: a tile of 28.
        assert_eq!(ButtonKind::Sidebar.quotas(), (28., Some(7.), 16.));
    }
}
