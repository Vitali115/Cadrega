//! The image viewer, natively: ImageViewer.tsx's stage (the picture fitted between the bar and
//! the window's foot, its zoom about the centre or at the pointer, its pan kept in reach, the
//! images before and after) as plain data. The sheet draws it (view.rs); the window fetches
//! the pictures and does «Apri», «Scarica» and «Copia» (mod.rs).
use serde_json::Value;

/// Codex's zoom stage constants (image-tools-toolbar `$e`).
pub(crate) const MAX_SCALE: f32 = 5.;
pub(crate) const MIN_PERCENT: f32 = 10.;
pub(crate) const PAN_SLACK: f32 = 24.;
pub(crate) const ARROW_PAN: f32 = 40.;
pub(crate) const STEPS: [f32; 17] = [25., 33., 50., 67., 75., 80., 90., 100., 110., 125., 150., 175., 200., 250., 300., 400., 500.];

/// image-viewer.css: the bar's height, the gutters beside the picture, the bar's start past the
/// window's traffic lights, a control's height and the room between two.
pub(crate) const BAR: f32 = 53.;
pub(crate) const GUTTER: f32 = 80.;
pub(crate) const BAR_INSET: f32 = 82.;
pub(crate) const CONTROL: f32 = 36.;
pub(crate) const GAP: f32 = 6.7;
/// Under the picture. The app's viewer keeps the composer's room there; here it is the bar's.
pub(crate) const FOOT: f32 = BAR;

/// An image the viewer can show (`ViewerImage`): an attachment of this Mac's core.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Image {
    pub id: String,
    pub name: String,
    /// Its MIME type.
    pub kind: String,
    /// An agent brought it: the bar's title is its name, else «Allegato dell'utente».
    pub agent: bool,
}

/// The images and the one in front, from the layer's `args` (`{images, index}`): none without
/// an image that has an id.
pub(crate) fn images(args: &Value) -> Option<(Vec<Image>, usize)> {
    let list: Vec<Image> = args["images"]
        .as_array()?
        .iter()
        .filter_map(|image| {
            let id = image["id"].as_str().filter(|id| !id.is_empty())?;
            let origin = image["origin"].as_str().or_else(|| image["media"]["origin"].as_str());
            Some(Image {
                id: id.to_string(),
                name: image["name"].as_str().unwrap_or(cadrega_i18n::t("shell.dialog.imageTitle")).to_string(),
                kind: image["type"].as_str().unwrap_or("image/png").to_string(),
                agent: origin == Some("agent"),
            })
        })
        .collect();
    if list.is_empty() {
        return None;
    }
    let index = (args["index"].as_u64().unwrap_or(0) as usize).min(list.len() - 1);
    Some((list, index))
}

/// The picture's scale over its fitted size and how far it is from the centre.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Zoom {
    pub scale: f32,
    pub x: f32,
    pub y: f32,
    /// The person chose it: «Adatta allo spazio» is off.
    pub manual: bool,
}

pub(crate) const FIT: Zoom = Zoom { scale: 1., x: 0., y: 0., manual: false };

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Viewer {
    pub images: Vec<Image>,
    pub index: usize,
    pub zoom: Zoom,
    /// The picture in front's own size in pixels, once it is read.
    pub natural: Option<(f32, f32)>,
}

impl Viewer {
    pub(crate) fn new(images: Vec<Image>, index: usize) -> Self {
        Self { images, index, zoom: FIT, natural: None }
    }

    pub(crate) fn image(&self) -> &Image {
        &self.images[self.index.min(self.images.len() - 1)]
    }

    pub(crate) fn many(&self) -> bool {
        self.images.len() > 1
    }

    /// Codex titles the person's image «Allegato dell'utente»; an agent's goes by its name.
    pub(crate) fn title(&self) -> &str {
        let image = self.image();
        if image.agent { &image.name } else { cadrega_i18n::t("shell.dialog.userAttachment") }
    }

    /// The image before or after, round: a new image starts fitted.
    pub(crate) fn go(&mut self, step: isize) {
        let n = self.images.len() as isize;
        self.index = (self.index as isize + step).rem_euclid(n) as usize;
        self.zoom = FIT;
        self.natural = None;
    }

    /// The box the picture is fitted in (`.iv-fit`), in a window of this size.
    pub(crate) fn stage(window: (f32, f32)) -> [f32; 4] {
        [GUTTER, BAR, (window.0 - 2. * GUTTER).max(1.), (window.1 - BAR - FOOT).max(1.)]
    }

    /// The picture's size fitted in the stage: its own, or smaller to fit, never larger
    /// (`max-width: 100%; max-height: 100%`).
    pub(crate) fn fitted(&self, window: (f32, f32)) -> Option<(f32, f32)> {
        let (w, h) = self.natural.filter(|(w, h)| *w > 0. && *h > 0.)?;
        let [_, _, sw, sh] = Self::stage(window);
        let k = (sw / w).min(sh / h).min(1.);
        Some((w * k, h * k))
    }

    /// The fitted picture's size over its own, in percent.
    pub(crate) fn fit_percent(&self, window: (f32, f32)) -> Option<f32> {
        let (w, _) = self.natural?;
        Some(self.fitted(window)?.0 / w * 100.)
    }

    /// What the bar's zoom says.
    pub(crate) fn percent(&self, window: (f32, f32)) -> Option<u32> {
        Some((self.fit_percent(window)? * self.zoom.scale).round() as u32)
    }

    fn limits(fit: f32) -> (f32, f32) {
        ((MIN_PERCENT / fit).min(1.), MAX_SCALE)
    }

    /// The pan kept in reach: the picture's edge never further in than the slack past the stage.
    fn clamp(&self, zoom: Zoom, window: (f32, f32)) -> Zoom {
        let Some((w, h)) = self.fitted(window) else { return zoom };
        let [_, _, sw, sh] = Self::stage(window);
        let mx = ((w * zoom.scale - sw) / 2. + PAN_SLACK).max(0.);
        let my = ((h * zoom.scale - sh) / 2. + PAN_SLACK).max(0.);
        Zoom { x: zoom.x.clamp(-mx, mx), y: zoom.y.clamp(-my, my), ..zoom }
    }

    /// A percent of the picture's own size about the centre, or «Adatta allo spazio» (`None`).
    pub(crate) fn zoom_to(&mut self, percent: Option<f32>, window: (f32, f32)) {
        let Some(fit) = self.fit_percent(window) else { return };
        let Some(percent) = percent else {
            self.zoom = FIT;
            return;
        };
        let (min, max) = Self::limits(fit);
        let scale = (percent / fit).clamp(min, max);
        let ratio = scale / self.zoom.scale;
        self.zoom = self.clamp(Zoom { scale, x: self.zoom.x * ratio, y: self.zoom.y * ratio, manual: true }, window);
    }

    /// «+» and «−»: the step after or before what shows now.
    pub(crate) fn step(&mut self, direction: i8, window: (f32, f32)) {
        let Some(now) = self.percent(window).map(|p| p as f32) else { return };
        let next = if direction > 0 { STEPS.iter().copied().find(|s| *s > now).unwrap_or(STEPS[STEPS.len() - 1]) } else { STEPS.iter().rev().copied().find(|s| *s < now).unwrap_or(STEPS[0]) };
        self.zoom_to(Some(next), window);
    }

    /// A pinch or ⌃ with the wheel: the point under the pointer stays under it.
    pub(crate) fn zoom_at(&mut self, delta: f32, pointer: (f32, f32), window: (f32, f32)) {
        let (Some(fit), Some([x, y, w, h])) = (self.fit_percent(window), self.picture(window)) else { return };
        let (min, max) = Self::limits(fit);
        let scale = (self.zoom.scale * (-delta * 0.01).exp()).clamp(min, max);
        let ratio = scale / self.zoom.scale;
        let (cx, cy) = (x + w / 2., y + h / 2.);
        self.zoom = self.clamp(Zoom { scale, x: self.zoom.x + (1. - ratio) * (pointer.0 - cx), y: self.zoom.y + (1. - ratio) * (pointer.1 - cy), manual: true }, window);
    }

    /// The picture moved under two fingers, a drag or the arrows: only one larger than its fit.
    pub(crate) fn pan_by(&mut self, dx: f32, dy: f32, window: (f32, f32)) -> bool {
        if self.zoom.scale <= 1. {
            return false;
        }
        let next = self.clamp(Zoom { x: self.zoom.x + dx, y: self.zoom.y + dy, ..self.zoom }, window);
        let moved = next != self.zoom;
        self.zoom = next;
        moved
    }

    /// Where the picture is drawn now, in the window.
    pub(crate) fn picture(&self, window: (f32, f32)) -> Option<[f32; 4]> {
        let (w, h) = self.fitted(window)?;
        let [sx, sy, sw, sh] = Self::stage(window);
        let (w, h) = (w * self.zoom.scale, h * self.zoom.scale);
        Some([sx + (sw - w) / 2. + self.zoom.x, sy + (sh - h) / 2. + self.zoom.y, w, h])
    }

    /// Whether a point is on the picture (a press there is not one on nothing, which closes).
    pub(crate) fn on_picture(&self, point: (f32, f32), window: (f32, f32)) -> bool {
        self.picture(window).is_some_and(|[x, y, w, h]| point.0 >= x && point.0 <= x + w && point.1 >= y && point.1 <= y + h)
    }
}

/// What a key does in the viewer (ImageViewer.tsx's `keydown`, and «+», «−», «0»).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Key {
    Close,
    Step(i8),
    Fit,
    Pan(i8, i8),
    Go(i8),
}

/// A key as GPUI names it, without ⌘, ⌃ or ⌥: Escape closes; the arrows pan a picture larger
/// than its fit, else ← and → walk the images when there are several; «+» («=»), «−» and «0».
pub(crate) fn key(viewer: &Viewer, key: &str) -> Option<Key> {
    let arrow = match key {
        "left" => Some((1, 0)),
        "right" => Some((-1, 0)),
        "up" => Some((0, 1)),
        "down" => Some((0, -1)),
        _ => None,
    };
    match (key, arrow) {
        ("escape", _) => Some(Key::Close),
        ("+" | "=", _) => Some(Key::Step(1)),
        ("-", _) => Some(Key::Step(-1)),
        ("0", _) => Some(Key::Fit),
        (_, Some((dx, dy))) if viewer.zoom.scale > 1. => Some(Key::Pan(dx, dy)),
        ("left", _) if viewer.many() => Some(Key::Go(-1)),
        ("right", _) if viewer.many() => Some(Key::Go(1)),
        _ => None,
    }
}
