//! The renderer's icons, as files in the binary (scripts/shell/export-icons.mjs writes
//! them from the components), and the element that draws one.
//!
//! GPUI draws an SVG as a mask in the text colour: the file's own colours are dropped, its
//! shapes and their alpha kept. So a stroked icon draws as the page draws it, at any size,
//! in whatever colour the caller gives. The few icons in colour (a provider's mark) want
//! `img()` instead, which keeps them.
use gpui::{AssetSource, Bounds, Hsla, IntoElement, Negate, Pixels, Point, RenderOnce, SharedString, Size, Styled, TransformationMatrix, Window, canvas, px, radians, size};
use rust_embed::RustEmbed;
use std::{borrow::Cow, time::Instant};

#[derive(RustEmbed)]
#[folder = "assets/icons"]
#[prefix = "icons/"]
struct Icons;

#[derive(RustEmbed)]
#[folder = "assets/brands"]
#[prefix = "brands/"]
struct Brands;

/// Inline glyphs, including those exported from the renderer by export-icons.mjs: SidebarCards.tsx's `CC` (`inline/cc/`),
/// PullRequestGlyph's shapes and its checks' dot (`inline/pr/`), UsageGlyph (`inline/usage`)
/// and the MCP glyph (`inline/mcp`). Drawn as `icon("inline/cc/archive")`.
#[derive(RustEmbed)]
#[folder = "assets/inline"]
#[prefix = "icons/inline/"]
struct Inline;

/// The Bots' faces, the Bot Cubo's stills (scripts/shell/faces.mjs writes them): `faces/<face>.svg`
/// each of the three faces at rest, its ink and tones as placeholders; `faces/rest/` their rests
/// where a face moves, at each size it moves at (kit/faces.rs `rest`); `faces/faces.json` each
/// body's face, the inks and their tones, and those sizes.
#[derive(RustEmbed)]
#[folder = "assets/faces"]
#[prefix = "faces/"]
pub struct Faces;

/// The shell's assets: `icons/<name>.svg` (Icon), `icons/sidebar/<name>.svg` (SideIcon),
/// `icons/spazio/<name>.svg` (SpIcon). The stylesheets change an icon's stroke in some
/// places, and a path says so as they do: `?stroke=W` is a rule on the `svg`
/// (`.tool-tab .tab-close .icon { stroke-width: 2 }`), which parts with a width of their own
/// keep; `?strokes=W` a rule on every part (`.cx-item .cx-item-icon * { stroke-width: 1.75 }`).
pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> gpui::Result<Option<Cow<'static, [u8]>>> {
        let (file, query) = path.split_once('?').unwrap_or((path, ""));
        if file.starts_with("brands/") {
            return Ok(Brands::get(file).map(|f| f.data));
        }
        let Some(bytes) = Icons::get(file).or_else(|| Inline::get(file)).or_else(|| Faces::get(file)).map(|f| f.data) else { return Ok(None) };
        let svg = || String::from_utf8_lossy(&bytes).into_owned();
        Ok(Some(match query.split_once('=') {
            Some(("stroke", width)) => Cow::Owned(with_stroke(&svg(), width, false).into_bytes()),
            Some(("strokes", width)) => Cow::Owned(with_stroke(&svg(), width, true).into_bytes()),
            _ => bytes,
        }))
    }

    fn list(&self, path: &str) -> gpui::Result<Vec<SharedString>> {
        Ok(Icons::iter().chain(Inline::iter()).chain(Faces::iter()).chain(Brands::iter()).filter(|p| p.starts_with(path)).map(|p| SharedString::from(p.to_string())).collect())
    }
}

/// The file with the root's stroke at this width, which its parts inherit, and with `every`
/// each part's own too.
fn with_stroke(svg: &str, width: &str, every: bool) -> String {
    let open = svg.find('>').map_or(0, |i| i + 1);
    let (root, body) = if every { (svg, "") } else { svg.split_at(open) };
    let mut out = String::with_capacity(svg.len() + 32);
    let mut rest = root;
    while let Some(at) = rest.find("stroke-width=\"") {
        out.push_str(&rest[..at]);
        let value = &rest[at + 14..];
        let end = value.find('"').unwrap_or(0);
        out.push_str(&format!("stroke-width=\"{width}\""));
        rest = &value[end + 1..];
    }
    out.push_str(rest);
    out.push_str(body);
    if !out[..out.find('>').unwrap_or(0)].contains("stroke-width") {
        out = out.replacen("<svg ", &format!("<svg stroke-width=\"{width}\" "), 1);
    }
    out
}

/// The names of every icon under a folder of `icons/` ("" for Icon's own), for the gallery.
pub fn icon_names(folder: &str) -> Vec<String> {
    let prefix = if folder.is_empty() { "icons/".to_string() } else { format!("icons/{folder}/") };
    let mut names: Vec<String> = Icons::iter()
        .filter_map(|p| p.strip_prefix(&prefix).and_then(|n| n.strip_suffix(".svg")).filter(|n| !n.contains('/')).map(str::to_string))
        .collect();
    names.sort();
    names
}

/// One of the renderer's icons, by the name its component takes: `icon("search")` is
/// `<Icon name="search">`, `icon("sidebar/plus")` `<SideIcon name="plus">`,
/// `icon("spazio/back")` `<SpIcon name="back">`.
pub fn icon(name: impl AsRef<str>) -> Icon {
    Icon { path: format!("icons/{}.svg", name.as_ref()), size: px(20.), color: None, button: None }
}

/// An icon at the size and in the colour the caller gives: 20 px (`svg.icon`) and the
/// inherited text colour unless told otherwise.
#[derive(IntoElement)]
pub struct Icon {
    path: String,
    size: Pixels,
    color: Option<Hsla>,
    button: Option<(Size<Pixels>, Pixels)>,
}

impl Icon {
    /// Opt in only at a clickable button. The same glyph in a row or preview stays still.
    pub fn in_button(self, width: f32, height: f32) -> Self {
        self.in_button_at(width, height, width / 2.)
    }

    /// The icon of a labelled button may sit left of the button's centre.
    pub fn in_button_at(mut self, width: f32, height: f32, center_x: f32) -> Self {
        self.button = Some((size(px(width), px(height)), px(width / 2. - center_x)));
        self
    }

    pub fn size(mut self, size: Pixels) -> Self {
        self.size = size;
        self
    }
    pub fn color(mut self, color: Hsla) -> Self {
        self.color = Some(color);
        self
    }
    /// The stroke width a rule on the `svg` gives it where it is drawn.
    pub fn stroke(mut self, width: f32) -> Self {
        self.path = format!("{}?stroke={width}", self.path.split('?').next().unwrap_or_default());
        self
    }
    /// The stroke width a rule on every part gives it (`.icon *`).
    pub fn strokes(mut self, width: f32) -> Self {
        self.path = format!("{}?strokes={width}", self.path.split('?').next().unwrap_or_default());
        self
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Flick {
    Sidebar,
    Close,
    Expand,
    Collapse,
    Split,
}

impl Flick {
    fn for_path(path: &str) -> Option<Self> {
        match path.split('?').next()? {
            "icons/sidebar.svg" | "icons/sidebar/sidebar.svg" => Some(Self::Sidebar),
            "icons/close.svg" => Some(Self::Close),
            "icons/sidebar/expandAll.svg" | "icons/expandCorners.svg" => Some(Self::Expand),
            "icons/sidebar/collapseAll.svg" | "icons/collapseCorners.svg" => Some(Self::Collapse),
            "icons/panelSplit.svg" => Some(Self::Split),
            _ => None,
        }
    }

    fn matrix(self, center: Point<Pixels>, scale: f32, amount: f32) -> TransformationMatrix {
        let (x, y, degrees) = match self {
            Self::Sidebar => (0.075, 0., 0.),
            Self::Close => (0.06, 0.06, 13.),
            Self::Expand => (0.09, 0.09, 0.),
            Self::Collapse => (-0.12, -0.12, 0.),
            Self::Split => (0.06, 0., 0.),
        };
        let pivot = center.scale(scale);
        TransformationMatrix::unit()
            .translate(pivot)
            .rotate(radians((degrees * amount).to_radians()))
            .scale(size(1. + x * amount, 1. + y * amount))
            .translate(pivot.negate())
    }
}

/// One pulse per entry. A held pointer stays latched after the last frame.
#[derive(Default)]
struct Hover {
    inside: bool,
    start: Option<Instant>,
}

impl Hover {
    fn sample(&mut self, inside: bool, now: Instant, reduced: impl FnOnce() -> bool) -> Option<f32> {
        if inside != self.inside {
            self.inside = inside;
            self.start = (inside && !reduced()).then_some(now);
        }
        let t = now.duration_since(self.start?).as_secs_f32() / 0.410;
        if t >= 1. {
            self.start = None;
            return None;
        }
        Some(crate::motion::smooth(if t < 0.46 { t / 0.46 } else { (1. - t) / 0.54 }))
    }
}

impl RenderOnce for Icon {
    fn render(self, _: &mut Window, _: &mut gpui::App) -> impl IntoElement {
        // The inherited colour is read where it is painted, not laid out: a parent's
        // `hover(text_color)` holds only from its paint, as the pointer is known there.
        let (path, color) = (SharedString::from(self.path), self.color);
        let hover = self.button.and_then(|area| Flick::for_path(&path).map(|flick| (area, flick)));
        canvas(
            move |bounds, window, _| {
                hover.map(|((area, dx), flick)| {
                    let mut button = Bounds::centered_at(bounds.center(), area);
                    button.origin.x += dx;
                    (window.insert_hitbox(button, Default::default()), flick)
                })
            },
            move |bounds, hover, window, cx| {
                let color = color.unwrap_or_else(|| window.text_style().color);
                let transform = hover.and_then(|(hit, flick)| {
                    // Scoped by the parent button id. Its normal hover style already wakes
                    // the view on entry and exit, so only a live pulse needs another frame.
                    window.with_global_id("icon-hover".into(), |id, window| {
                        window.with_element_state(id, |state: Option<Hover>, window| {
                            let mut state = state.unwrap_or_default();
                            let amount = state.sample(hit.is_hovered(window), Instant::now(), crate::motion::reduced);
                            (amount, state)
                        })
                    }).map(|amount| {
                        window.request_animation_frame();
                        flick.matrix(bounds.center(), window.scale_factor(), amount)
                    })
                });
                let _ = window.paint_svg(bounds, path, transform.unwrap_or_default(), color, cx);
            },
        )
        .size(self.size)
        .flex_none()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn button_motion_stops_and_only_rearms_after_exit() {
        let mut pulse = Hover::default();
        let now = Instant::now();
        let at = |ms| now + std::time::Duration::from_millis(ms);
        assert_eq!(pulse.sample(false, now, || unreachable!()), None);
        assert_eq!(pulse.sample(true, now, || false), Some(0.));
        assert!(pulse.sample(true, at(189), || unreachable!()).unwrap() > 0.999);
        assert_eq!(pulse.sample(true, at(410), || unreachable!()), None);
        assert_eq!(pulse.sample(true, at(500), || unreachable!()), None);
        assert_eq!(pulse.sample(false, at(510), || unreachable!()), None);
        assert_eq!(pulse.sample(true, at(520), || true), None);
        assert_eq!(pulse.sample(true, at(610), || unreachable!()), None);
        pulse.sample(false, at(620), || unreachable!());
        assert_eq!(pulse.sample(true, at(630), || false), Some(0.));
        assert_eq!(pulse.sample(false, at(640), || unreachable!()), None);
    }

    #[test]
    fn only_chrome_moves_and_its_center_stays_fixed_at_retina_scale() {
        assert_eq!(Flick::for_path("icons/close.svg?stroke=2"), Some(Flick::Close));
        assert_eq!(Flick::for_path("icons/sidebar/sidebar.svg"), Some(Flick::Sidebar));
        assert_eq!(Flick::for_path("icons/sidebar/plus.svg"), None);
        assert_eq!(Flick::for_path("icons/event/search.svg"), None);
        let center = gpui::point(px(103.), px(27.));
        for flick in [Flick::Sidebar, Flick::Close, Flick::Expand, Flick::Collapse, Flick::Split] {
            let matrix = flick.matrix(center, 2., 1.);
            assert_ne!(matrix, TransformationMatrix::unit());
            let drift = matrix.apply(center * 2.) - center * 2.;
            assert!(drift.x.abs() < px(0.001) && drift.y.abs() < px(0.001));
        }
    }

    #[test]
    fn every_icon_is_there_and_strokes_can_change() {
        assert!(icon_names("").len() > 200);
        assert!(icon_names("sidebar").contains(&"plus".to_string()));
        assert!(Assets.load("icons/codexDevice.svg").unwrap().is_some());
        assert!(Assets.load("icons/inline/cc/archive.svg").unwrap().is_some());
        let load = |p: &str| String::from_utf8(Assets.load(p).unwrap().unwrap().into_owned()).unwrap();
        assert_eq!(load("icons/tabsBox.svg?strokes=1.75").matches("stroke-width=\"1.75\"").count(), 2);
        let root = load("icons/tabsBox.svg?stroke=2");
        assert!(root.contains("stroke-width=\"2\"") && root.contains("stroke-width=\"1.8\""));
        assert!(load("icons/codexGlobe.svg?stroke=2").starts_with("<svg stroke-width=\"2\""));
    }
}
