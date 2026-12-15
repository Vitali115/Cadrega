//! A Bot's face as the app draws it at rest: the Bot Cubo's still (`stillSvg`, bots/cubo), its
//! faces in the tones of the colour's ink with the eyes cut out. A stored body, of now or before,
//! chooses one of the three faces (`faces` in faces.json, the renderer's `voltoOf`); the files
//! are drawn with placeholders for the ink and its tones (`ink`, `tones`), which the colour's
//! own replace (`shades`). The files are scripts/shell/faces.mjs's (assets.rs `Faces`); the
//! names and the old ones a stored Bot may carry are contracts' `botShape` and `botColor`.
//!
//! Moving faces use locally sampled cadrega-bot-cubo frames (faces.rs) and the same pixel placement.
use super::css::Mode;
use super::assets::Faces;
use gpui::{AnyElement, Bounds, Corners, IntoElement, ParentElement, Pixels, RenderImage, Styled, div, point, px};
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

#[derive(Deserialize)]
struct Ink {
    light: String,
    dark: String,
}

/// The eyes' look in a theme: their colour in the cut (black cuts them out of the body, white
/// leaves it whole) and the colour painted over them (`transparent` for none).
#[derive(Deserialize)]
struct EyeLook {
    cut: String,
    paint: String,
}

/// The eyes' placeholders, and what each theme puts there: painted black on the light theme, cut
/// out on the dark one; `pale` the inks whose eyes are light on the light theme (black's, dark).
#[derive(Deserialize)]
struct Eyes {
    cut: String,
    paint: String,
    light: EyeLook,
    dark: EyeLook,
    pale: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Table {
    /// The stills' side (`faces/<face>.svg`), CSS pixels.
    size: f32,
    /// The files' own ink, the front face's, which a face replaces with its colour's.
    ink: String,
    /// The sizes a face may move at, and the engine's canvas there (CSS pixels across): its
    /// frames' and its rest's (`faces/rest/`).
    rest: HashMap<String, f32>,
    /// Each body's face: the file stem of its still, its mask and its rests.
    faces: HashMap<String, String>,
    colors: HashMap<String, Ink>,
    /// The colour a body's official look wears.
    original: HashMap<String, Ink>,
    /// The placeholders of the other faces' tones, in order.
    tones: Vec<String>,
    /// Each ink's tones, in the order of `tones`.
    shades: HashMap<String, Vec<String>>,
    eyes: Eyes,
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        let file = Faces::get("faces/faces.json").expect("faces.json is in the binary");
        serde_json::from_slice(&file.data).expect("faces.json reads")
    })
}

/// contracts' `BOT_SHAPES`.
pub(crate) const SHAPES: &[&str] = &[
    "blob", "pebble", "bean", "egg", "squircle", "tablet", "capsule", "cylinder", "hex", "gem", "crystal", "wedge", "shield", "dome", "arch", "cloud",
    "teardrop", "leaf", "square", "sparkle", "clover", "flower", "heart", "house", "star", "pumpkin", "claude-code", "codex", "spark", "nova", "squint",
    "doze", "orbital-pebble",
];

/// A stored shape, old or new, as the engine knows it (`botShape`).
pub fn shape(value: &str) -> &'static str {
    if let Some(s) = SHAPES.iter().find(|s| **s == value) {
        return s;
    }
    match value {
        "cercle" => "blob",
        "galet" => "pebble",
        "squircle" => "squircle",
        "capsule" => "capsule",
        "triangle" => "wedge",
        "hexagone" => "hex",
        "nuage" => "cloud",
        "goutte" => "teardrop",
        _ => "hex",
    }
}

pub(crate) const COLORS: &[&str] = &["black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "original"];

/// A stored colour, old or new, as the engine knows it (`botColor`).
pub fn color(value: &str) -> &'static str {
    if let Some(c) = COLORS.iter().find(|c| **c == value) {
        return c;
    }
    match value {
        "encre" | "creme" => "black",
        "brun" => "brown",
        "rouge" => "red",
        "orange" => "orange",
        "ambre" => "yellow",
        "vert" => "green",
        "turquoise" => "cyan",
        "bleu" => "blue",
        "violet" => "violet",
        "rose" => "magenta",
        "gris" => "gray",
        _ => "blue",
    }
}

/// The face a body wears, or none for a body the files do not know.
fn volto(shape: &str) -> Option<&'static str> {
    table().faces.get(shape).map(String::as_str)
}

/// A face's file drawn in `ink` on the theme (`light` or not): the placeholders replaced by the
/// ink, its tones and the theme's eyes.
fn inked(markup: &str, ink: &str, light: bool) -> String {
    let t = table();
    let ink = ink.to_ascii_lowercase();
    let mut out = markup.replace(&t.ink, &ink);
    let tones = t.shades.get(&ink);
    for (i, placeholder) in t.tones.iter().enumerate() {
        out = out.replace(placeholder, tones.and_then(|tones| tones.get(i)).map_or(&ink, |tone| tone));
    }
    let eyes = if light { &t.eyes.light } else { &t.eyes.dark };
    let paint = if light { t.eyes.pale.get(&ink).unwrap_or(&eyes.paint) } else { &eyes.paint };
    out.replace(&t.eyes.cut, &eyes.cut).replace(&t.eyes.paint, paint)
}

/// A face's still in its colour, `size` across, as markup: for painters of their own (the work
/// log's Bot line).
pub fn still_markup(shape: &str, color: &str, mode: Mode, size: f32) -> Option<String> {
    let (ink, file) = look(shape, color, mode, None);
    let markup = String::from_utf8_lossy(&Faces::get(&file)?.data).into_owned();
    let across = table().size;
    Some(inked(&markup, &ink, mode == Mode::Light).replacen(&format!(r#"width="{across}" height="{across}""#), &format!(r#"width="{size}" height="{size}""#), 1))
}

/// The still of `shape` in `color` at `size`, as the theme in `mode` inks it.
pub fn still(shape: &str, color: &str, mode: Mode, size: f32) -> AnyElement {
    still_scaled(shape, color, mode, size, size)
}

/// The still `size` across, its picture drawn `drawn` across and scaled to it: a face whose size
/// moves (chrome_motion.rs) keeps one picture, the largest it needs, and is sharp all the way.
/// A picture as the rests are (`laid`): its faces' tones are colours, which a tinted shape is not.
pub fn still_scaled(shape: &str, color: &str, mode: Mode, size: f32, drawn: f32) -> AnyElement {
    let (ink, file) = look(shape, color, mode, None);
    let light = mode == Mode::Light;
    laid(size, size, move |scale, kept| if kept { rest_picture(&file, &ink, light, drawn, scale) } else { rest_made(&file, &ink, light, drawn, scale) })
}

fn ink_of(shape: &str, color: &str, mode: Mode) -> String {
    let t = table();
    let pick = |c: &Ink| if mode == Mode::Light { c.light.clone() } else { c.dark.clone() };
    let found = if color == "original" { t.original.get(shape) } else { t.colors.get(color) };
    found.map_or_else(|| if mode == Mode::Light { "#397ba9".into() } else { "#75acd2".into() }, pick)
}

/// Voce & Chiamate 3.5: a Bot's own colour as its face wears it (`ink_of`), for what is filled
/// with it (the composer's call button, a call's lines of the person); the stored shape and colour
/// read as the engine reads them.
pub fn accent(body: &str, tone: &str, mode: Mode) -> gpui::Hsla {
    let ink = ink_of(shape(body), color(tone), mode);
    gpui::Hsla::from(gpui::rgb(u32::from_str_radix(ink.trim_start_matches('#'), 16).unwrap_or(0x75acd2)))
}

/// The ink that reads over a filled `ground`: white, or near black over a pale one.
pub fn ink_over(ground: gpui::Hsla) -> gpui::Hsla {
    let c = ground.to_rgb();
    let lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    if lum > 0.72 { gpui::Hsla::from(gpui::rgb(0x111111)) } else { gpui::white() }
}

pub fn live_look(shape: &str, color: &str, mode: Mode) -> cadrega_bot_cubo::Look {
    let ink = ink_of(shape, color, mode);
    cadrega_bot_cubo::Look {
        ink: u32::from_str_radix(ink.trim_start_matches('#'), 16).expect("hex ink in bundled faces table"),
        dark: mode != Mode::Light,
        pale: table().eyes.pale.contains_key(&ink.to_ascii_lowercase()),
    }
}

/// The ink a face is drawn in, and the file it is drawn from: its still, or with a `size` its rest
/// there (`rest`).
fn look(shape: &str, color: &str, mode: Mode, size: Option<f32>) -> (String, String) {
    let face = volto(shape).unwrap_or("pillole");
    let file = size.map_or_else(|| format!("faces/{face}.svg"), |size| format!("faces/rest/{face}-{size}.svg"));
    (ink_of(shape, color, mode), file)
}

/// A group's face (GroupAvatar.tsx, Grok Bot's group mark): the person first, then its Bots,
/// four at most, in their discs (`cluster`); later discs over earlier ones, each earlier one cut
/// round every later one's outline grown by 2/36 of the frame, so the faces read apart on any
/// ground. Drawn as the app draws it, one SVG with its masks, at three pixels to a CSS pixel;
/// the person's initials are the caller's to set, under it.
pub fn group(members: &[(&str, &str)], size: f32, mode: Mode, discs: &[(f32, f32, f32)]) -> Option<Arc<RenderImage>> {
    thread_local! {
        static GROUPS: RefCell<HashMap<String, Arc<RenderImage>>> = RefCell::new(HashMap::new());
    }
    let light = mode == Mode::Light;
    let key = format!("{members:?}|{size}|{light}");
    if let Some(image) = GROUPS.with(|g| g.borrow().get(&key).cloned()) {
        return Some(image);
    }
    let r2 = |v: f32| (v * 100.).round() / 100.;
    let gap = r2(2. * size / 36.);
    let (fill, stroke) = if light { ("rgba(28,28,28,0.04)", "rgba(28,28,28,0.08)") } else { ("rgba(245,245,245,0.02)", "rgba(245,245,245,0.06)") };
    let draw = |i: usize, cut: bool| -> String {
        let (x, y, d) = discs[i];
        if i == 0 {
            let r = d / 2.;
            return if cut {
                format!(r#"<circle cx="{}" cy="{}" r="{}"/>"#, r2(x + r), r2(y + r), r2(r))
            } else {
                format!(r#"<circle cx="{}" cy="{}" r="{}" fill="{fill}" stroke="{stroke}" stroke-width="0.5"/>"#, r2(x + r), r2(y + r), r2(r - 0.25))
            };
        }
        let (shape, color) = members[i - 1];
        let (ink, file) = look(shape, color, mode, None);
        let Some(markup) = Faces::get(&file).map(|f| String::from_utf8_lossy(&f.data).into_owned()) else { return String::new() };
        inked(&markup, &ink, light).replacen(r#"width="96" height="96""#, &format!(r#"x="{}" y="{}" width="{}" height="{}""#, r2(x), r2(y), r2(d), r2(d)), 1)
    };
    let n = discs.len().min(members.len() + 1);
    let mut defs = format!(
        r##"<filter id="cut" x="-20%" y="-20%" width="140%" height="140%"><feMorphology in="SourceAlpha" operator="dilate" radius="{gap}" result="grown"/><feFlood flood-color="#000"/><feComposite in2="grown" operator="in"/></filter>"##
    );
    for i in 0..n.saturating_sub(1) {
        let later: String = (i + 1..n).map(|k| format!(r#"<g filter="url(#cut)">{}</g>"#, draw(k, true))).collect();
        defs.push_str(&format!(
            r##"<mask id="m{i}" maskUnits="userSpaceOnUse" x="{}" y="{}" width="{}" height="{}"><rect x="{}" y="{}" width="{}" height="{}" fill="#fff"/>{later}</mask>"##,
            -gap, -gap, size + 2. * gap, size + 2. * gap, -gap, -gap, size + 2. * gap, size + 2. * gap
        ));
    }
    let body: String = (0..n).map(|i| if i + 1 < n { format!(r#"<g mask="url(#m{i})">{}</g>"#, draw(i, false)) } else { format!("<g>{}</g>", draw(i, false)) }).collect();
    let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}" overflow="visible"><defs>{defs}</defs>{body}</svg>"#);
    let image = picture(&svg, size, 3.)?;
    GROUPS.with(|g| {
        let mut g = g.borrow_mut();
        if g.len() > 64 {
            g.clear();
        }
        g.insert(key, image.clone());
    });
    Some(image)
}

/// A face drawn this frame where it may move: its place (`rail:<id>`, `row:<id>`, `tile:<id>`),
/// whose, its size, and whether the pointer over its row turns it.
#[derive(Clone, Debug, PartialEq)]
pub struct Drawn {
    pub key: String,
    pub conversation: String,
    pub size: f32,
    pub follows: bool,
}

thread_local! {
    static DRAWN: RefCell<Vec<Drawn>> = const { RefCell::new(Vec::new()) };
    /// The faces drawn where they may move that the frame being laid out shows, and their boxes:
    /// inside everything their parents let show (a list scrolled, the window), as each face's
    /// prepaint finds it (`live`).
    static SEEN: RefCell<HashMap<String, Bounds<Pixels>>> = RefCell::new(HashMap::new());
    /// Each moving face's locally sampled frame, the latest only (`Live`).
    static LIVE: RefCell<HashMap<String, Live>> = RefCell::new(HashMap::new());
    /// Pictures the window painted and let go, each with the GPU frames the window had committed
    /// at the first scene drawn after it (none yet: `frame_drawn` gives it).
    static HELD: RefCell<Vec<(Arc<RenderImage>, Option<u64>)>> = const { RefCell::new(Vec::new()) };
    /// The scene being drawn, counted by `frame_drawn`: what the rests were last painted in.
    static SCENE: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    /// The window whose scenes and GPU frames `frame_drawn` is told of: the pictures kept here
    /// (`LIVE`, `RESTS`) are its own (`laid`).
    static MAIN: std::cell::Cell<Option<gpui::WindowId>> = const { std::cell::Cell::new(None) };
}

/// A moving face's frame: the engine's SVG and its canvas across, and the picture made of it,
/// with the scale it was made at, once the window painted it (`live_picture`). Frames that come
/// faster than the window draws replace one another unmade.
struct Live {
    svg: String,
    canvas: f32,
    picture: Option<(Arc<RenderImage>, f32)>,
}

/// The faces drawn since the last call.
pub fn take_drawn() -> Vec<Drawn> {
    DRAWN.with(|d| std::mem::take(&mut *d.borrow_mut()))
}

/// The faces in sight laid out since the last call, and their boxes (`SEEN`).
pub fn take_seen() -> HashMap<String, Bounds<Pixels>> {
    SEEN.with(|s| std::mem::take(&mut *s.borrow_mut()))
}

/// A face's native frame (its SVG and logical canvas size), or none (at rest again): whether one
/// was there before, which the window then draws no more. Its picture, if the window painted it,
/// is let go (`let_go`).
pub fn set_live(key: &str, frame: Option<(String, f32)>) -> bool {
    let old = LIVE.with(|l| {
        let mut l = l.borrow_mut();
        match frame {
            Some((svg, canvas)) => l.insert(key.to_string(), Live { svg, canvas, picture: None }),
            None => l.remove(key),
        }
    });
    old.map(|old| old.picture.map(|(picture, _)| let_go(picture))).is_some()
}

/// The prefix of the keys frames are held under while their faces fly (`hold_live`): no place's,
/// so the player never overwrites them, and the window does not forget them (`tell_faces`).
pub const FLIGHT: &str = "flight:";

/// A face's frame held while it flies (chrome_motion.rs `TakeOff`): under its key among the live
/// ones (`FLIGHT`), its canvas across, the face's size it was shown at.
#[derive(Clone, Debug, PartialEq)]
pub struct Held {
    pub key: String,
    pub canvas: f32,
    pub size: f32,
}

/// The frame a face showed at `key` (it took off in the middle of a clip), moved to `held` among
/// the live ones: painted there as live frames are (`held_scaled`) and let go as they are, by its
/// holder (`set_live(held, None)`). Its canvas, if the face had a frame.
pub fn hold_live(key: &str, held: &str) -> Option<f32> {
    LIVE.with(|l| {
        let mut l = l.borrow_mut();
        let frame = l.remove(key)?;
        let canvas = frame.canvas;
        l.insert(held.to_string(), frame);
        Some(canvas)
    })
}

/// A held frame on a face now `size` across: scaled with it, laid and painted as live frames are.
pub fn held_scaled(held: &Held, size: f32) -> AnyElement {
    let key = held.key.clone();
    laid(size, held.canvas * size / held.size, move |scale, kept| if kept { live_picture(&key, scale) } else { live_made(&key, scale) })
}

/// The faces no longer drawn: their frames go, the pictures painted of them let go.
pub fn forget_live(keep: &dyn Fn(&str) -> bool) {
    let gone: Vec<Live> = LIVE.with(|l| {
        let mut l = l.borrow_mut();
        let keys: Vec<String> = l.keys().filter(|k| !keep(k)).cloned().collect();
        keys.into_iter().filter_map(|k| l.remove(&k)).collect()
    });
    gone.into_iter().filter_map(|frame| frame.picture).for_each(|(picture, _)| let_go(picture));
}

/// A face's frame as the window paints it, at `scale`: made a picture the first time, again at a
/// new scale (the one before let go).
fn live_picture(key: &str, scale: f32) -> Option<Arc<RenderImage>> {
    let (made, before) = LIVE.with(|l| {
        let mut l = l.borrow_mut();
        let frame = l.get_mut(key)?;
        if let Some((picture, at)) = &frame.picture
            && *at == scale
        {
            return Some((picture.clone(), None));
        }
        #[cfg(test)]
        MADE.with(|m| m.set(m.get() + 1));
        let picture = rasterize(&frame.svg, frame.canvas, scale)?;
        let before = frame.picture.replace((picture.clone(), scale)).map(|(picture, _)| picture);
        Some((picture, before))
    })?;
    before.into_iter().for_each(let_go);
    Some(made)
}

/// A face's frame made a picture for a window of its own (a popover): kept nowhere, it lives in
/// that window's atlas and goes with it.
fn live_made(key: &str, scale: f32) -> Option<Arc<RenderImage>> {
    LIVE.with(|l| l.borrow().get(key).and_then(|frame| rasterize(&frame.svg, frame.canvas, scale)))
}

#[cfg(test)]
thread_local! {
    /// How many frames `live_picture` made pictures of, for the tests.
    static MADE: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// A picture the window painted and no longer draws (a face's frame replaced or gone, a rest out
/// of sight): it stays in the atlas until a scene without it has been drawn and every frame the
/// window had committed to the GPU by then has completed (`frame_drawn`). The atlas gives its
/// place to the next picture (vendor/CADREGA.md, «an image let go gives its place back»): given
/// while a frame that drew it was still on the GPU, that frame showed another face there, one
/// moving beside it (the owner's recording of 30 Nov: two tiles' faces exchanged for a frame at a
/// time).
fn let_go(picture: Arc<RenderImage>) {
    HELD.with(|h| h.borrow_mut().push((picture, None)));
}

/// `window` draws a scene, having committed `committed` frames to the GPU, `completed` of them
/// completed (`Window::gpu_frames`): the pictures that leave the atlas now. The pictures kept here
/// are that window's: another (a card is a window of its own) paints pictures of its own, which go
/// with it (`laid`), so none of them is let go while that window's GPU may still read it. A picture let go before
/// it is in no scene from this one on: it is given the frames committed so far, and leaves once
/// they have completed; one let go while this scene is built, the next scene's. A draw never
/// presented (GPUI draws a dirty window on a key event) and a covered window commit nothing:
/// nothing they let go leaves while a frame that read it is still on the GPU. The rests not painted
/// in the scene before are let go too: the rests kept are those on screen.
pub fn frame_drawn(window: gpui::WindowId, committed: u64, completed: u64) -> Vec<Arc<RenderImage>> {
    MAIN.with(|m| m.set(Some(window)));
    let scene = SCENE.with(|s| {
        s.set(s.get() + 1);
        s.get()
    });
    let stale: Vec<Arc<RenderImage>> = RESTS.with(|r| {
        let mut r = r.borrow_mut();
        let keys: Vec<String> = r.iter().filter(|(_, (_, painted))| *painted + 1 < scene).map(|(k, _)| k.clone()).collect();
        keys.into_iter().filter_map(|k| r.remove(&k)).map(|(picture, _)| picture).collect()
    });
    stale.into_iter().for_each(let_go);
    HELD.with(|h| {
        let mut h = h.borrow_mut();
        let (gone, kept): (Vec<_>, Vec<_>) = h.drain(..).partition(|(_, at)| at.is_some_and(|at| at <= completed));
        *h = kept.into_iter().map(|(picture, at)| (picture, Some(at.unwrap_or(committed)))).collect();
        gone.into_iter().map(|(picture, _)| picture).collect()
    })
}

/// A Bot's face where it may move: its frame while it moves, its rest (`rest`) at rest.
pub fn live(drawn: Drawn, shape: &str, color: &str, mode: Mode) -> AnyElement {
    let size = drawn.size;
    let canvas = LIVE.with(|l| l.borrow().get(&drawn.key).map(|frame| frame.canvas));
    let (key, seen) = (drawn.key.clone(), drawn.key.clone());
    DRAWN.with(|d| d.borrow_mut().push(drawn));
    let face = match canvas {
        Some(canvas) => laid(size, canvas, move |scale, kept| if kept { live_picture(&key, scale) } else { live_made(&key, scale) }),
        None => rest(shape, color, mode, size),
    };
    // Whether the frame shows it, once laid out: only visible faces need a player.
    let sight = gpui::canvas(
        move |bounds, window, _| {
            if bounds.intersects(&window.content_mask().bounds) {
                SEEN.with(|s| s.borrow_mut().insert(seen, bounds));
            }
        },
        |_, _, _, _| {},
    );
    div().relative().flex_none().size(px(size)).child(face).child(sight.absolute().inset_0()).into_any_element()
}

/// A Bot's face at rest (where it may move, and where it never does: a paired Computer's, a
/// copy of the section): the engine's own rest frame at `size` (faces.mjs `rest/`), on the canvas
/// its frames come on (half as large again, centred on the face), made a picture and laid as they
/// are. The still is the same pose fitted into its box, its lines drawn for a body of 96.
/// A size the faces never move at has no rest, and keeps the still.
pub fn rest(shape: &str, color: &str, mode: Mode, size: f32) -> AnyElement {
    let Some((ink, file, canvas)) = rest_look(shape, color, mode, size) else { return still(shape, color, mode, size) };
    let light = mode == Mode::Light;
    laid(size, canvas, move |scale, kept| if kept { rest_picture(&file, &ink, light, canvas, scale) } else { rest_made(&file, &ink, light, canvas, scale) })
}

/// The rest `size` across drawn as the rest at `drawn` is (its picture, its canvas) and scaled to
/// it, as `still_scaled` scales a still: a face whose size moves (chrome_motion.rs) shows each
/// end's own rest on its way. At `drawn` itself, the rest.
pub fn rest_scaled(shape: &str, color: &str, mode: Mode, size: f32, drawn: f32) -> AnyElement {
    if drawn == size {
        return rest(shape, color, mode, size);
    }
    let Some((ink, file, canvas)) = rest_look(shape, color, mode, drawn) else { return still_scaled(shape, color, mode, size, drawn) };
    let light = mode == Mode::Light;
    laid(size, canvas * size / drawn, move |scale, kept| if kept { rest_picture(&file, &ink, light, canvas, scale) } else { rest_made(&file, &ink, light, canvas, scale) })
}

/// A face's rest at `size`: its ink, its file, its canvas across; or none where it has none, at a
/// size faces never move at, for a body the files do not know or with its file missing from the
/// binary, and the still is drawn (a rest that cannot be made would be painted as nothing).
fn rest_look(shape: &str, color: &str, mode: Mode, size: f32) -> Option<(String, String, f32)> {
    let &canvas = table().rest.get(&size.to_string())?;
    volto(shape)?;
    let (ink, file) = look(shape, color, mode, Some(size));
    Faces::get(&file).is_some().then_some((ink, file, canvas))
}

thread_local! {
    /// The rests (and stills) made pictures, by file, ink, side and scale, each with the scene it
    /// was last painted in: those on screen, made once and kept while they show (`frame_drawn` lets the others go,
    /// so a zoom, a display, a theme or a colour left behind keeps nothing).
    static RESTS: RefCell<HashMap<String, (Arc<RenderImage>, u64)>> = RefCell::new(HashMap::new());
}

fn rest_picture(file: &str, ink: &str, light: bool, canvas: f32, scale: f32) -> Option<Arc<RenderImage>> {
    let key = format!("{file}|{ink}|{light}|{canvas}|{scale}");
    let scene = SCENE.with(|s| s.get());
    if let Some(image) = RESTS.with(|r| r.borrow_mut().get_mut(&key).map(|(image, painted)| {
        *painted = scene;
        image.clone()
    })) {
        return Some(image);
    }
    let image = rest_made(file, ink, light, canvas, scale)?;
    RESTS.with(|r| r.borrow_mut().insert(key, (image.clone(), scene)));
    Some(image)
}

/// A rest made a picture, kept nowhere (`rest_picture` keeps the main window's).
fn rest_made(file: &str, ink: &str, light: bool, canvas: f32, scale: f32) -> Option<Arc<RenderImage>> {
    let markup = String::from_utf8_lossy(&Faces::get(file)?.data).into_owned();
    picture(&inked(&markup, ink, light), canvas, scale)
}

/// A face's box, `size` across, with the engine's canvas (wider, centred on it, `canvasStyle`)
/// painted over it `across` wide (the canvas's own, or scaled): the picture `paint` makes at the
/// window's scale, one kept here when the window is the one whose scenes let pictures go
/// (`frame_drawn`), one of the window's own otherwise.
fn laid(size: f32, across: f32, paint: impl FnOnce(f32, bool) -> Option<Arc<RenderImage>> + 'static) -> AnyElement {
    gpui::canvas(
        |_, _, _| {},
        move |bounds, (), window, _| {
            let scale = window.scale_factor();
            // The shell's window tells `frame_drawn` before it first paints: a window painting before
            // any did is the only one there is.
            let kept = MAIN.with(|m| m.get()).is_none_or(|main| main == window.window_handle().window_id());
            if let Some(image) = paint(scale, kept) {
                let at = placed(bounds, across, scale);
                #[cfg(test)]
                PAINTED.with(|p| p.borrow_mut().push((Arc::as_ptr(&image) as usize, bounds, at)));
                let _ = window.paint_image(at, Corners::default(), image, 0, false);
            }
        },
    )
    .flex_none()
    .size(px(size))
    .into_any_element()
}

#[cfg(test)]
thread_local! {
    /// What `laid` painted, for the tests: the picture, the face's box, where it went.
    pub(crate) static PAINTED: RefCell<Vec<(usize, Bounds<Pixels>, Bounds<Pixels>)>> = const { RefCell::new(Vec::new()) };
}

/// GPUI floors an image's origin and ceils its size, in device pixels: bounds a quarter of one in
/// from whole pixels land on them.
const WHOLE: f32 = 0.25;

/// Where the picture of a canvas `canvas` across, made at `scale` (`pixels`: round(canvas ×
/// scale) a side), is painted to centre it on `face`: at its own side, on whole device pixels,
/// so that GPUI draws its pixels as they are. A frame and the rest after it land on the same.
fn placed(face: Bounds<Pixels>, canvas: f32, scale: f32) -> Bounds<Pixels> {
    let side = (canvas * scale).round().max(1.);
    // Halves up, wherever the face is: `round` takes them away from zero, and two faces laid alike
    // either side of the window's edge would land half a pixel apart.
    let corner = |at: Pixels, across: Pixels| ((f32::from(at) + f32::from(across) / 2.) * scale - side / 2. + 0.5).floor();
    let (x, y) = (corner(face.origin.x, face.size.width), corner(face.origin.y, face.size.height));
    let across = px((side - WHOLE) / scale);
    Bounds::new(point(px((x + WHOLE) / scale), px((y + WHOLE) / scale)), gpui::size(across, across))
}

/// A frame of the engine (its canvas's `<svg>`, `canvas` CSS pixels across) as a picture at
/// `scale` device pixels to a CSS pixel.
pub fn rasterize(svg: &str, canvas: f32, scale: f32) -> Option<Arc<RenderImage>> {
    // The canvas's own size, which the page gives as 100 % of its element.
    let svg = svg.replacen("width=\"100%\"", &format!("width=\"{canvas}\""), 1).replacen("height=\"100%\"", &format!("height=\"{canvas}\""), 1);
    picture(&svg, canvas, scale)
}

/// An SVG `across` CSS pixels wide, drawn by resvg at `scale` pixels to a CSS pixel.
fn picture(svg: &str, across: f32, scale: f32) -> Option<Arc<RenderImage>> {
    let (mut data, side) = pixels(svg, across, scale)?;
    // tiny-skia's pixels are premultiplied RGBA; GPUI's images straight BGRA.
    for px in data.chunks_exact_mut(4) {
        let a = px[3] as f32 / 255.;
        if a > 0. {
            for c in &mut px[..3] {
                *c = ((*c as f32 / a).round()).min(255.) as u8;
            }
        }
        px.swap(0, 2);
    }
    let buffer = image::ImageBuffer::from_raw(side, side, data)?;
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)])))
}

/// The card owns its GPUI picture and retires textures against its own GPU fence.
pub struct CardFace {
    conversation: String,
    rest: String,
    frame: Option<String>,
    dirty: bool,
    picture: Option<(Arc<RenderImage>, f32)>,
    retired: Vec<(Arc<RenderImage>, u64)>,
}

impl CardFace {
    fn rest_svg(body: &str, hue: &str, mode: Mode) -> String {
        let body = shape(body);
        let face = cadrega_bot_cubo::Face::of(body);
        let look = live_look(body, color(hue), mode);
        cadrega_bot_cubo::frame_svg(&cadrega_bot_cubo::Pose::rest(face), face, look, 18.)
    }
    pub fn set_rest(&mut self, id: &str, body: &str, hue: &str, mode: Mode, cx: &mut gpui::Context<Self>) {
        if id != self.conversation { return; }
        let rest = Self::rest_svg(body, hue, mode);
        if rest != self.rest {
            self.rest = rest;
            self.dirty = true;
            cx.notify();
        }
    }
    pub fn new(conversation: &str, body: &str, hue: &str, mode: Mode) -> Self {
        let rest = Self::rest_svg(body, hue, mode);
        Self { conversation: conversation.into(), rest, frame: None, dirty: true, picture: None, retired: vec![] }
    }
    pub fn set_frame(&mut self, id: &str, svg: Option<String>, cx: &mut gpui::Context<Self>) {
        if self.conversation == id && self.frame != svg {
            self.frame = svg;
            self.dirty = true;
            cx.notify();
        }
    }
}

impl gpui::Render for CardFace {
    fn render(&mut self, window: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        let scale = window.scale_factor();
        let (committed, completed) = window.gpu_frames();
        if self.dirty || self.picture.as_ref().is_none_or(|(_, s)| *s != scale) {
            if let Some((old, _)) = self.picture.take() { self.retired.push((old, committed)); }
            self.picture = picture(self.frame.as_deref().unwrap_or(&self.rest), 27., scale).map(|p| (p, scale));
            self.dirty = false;
        }
        self.retired.retain(|(picture, at)| {
            if *at > completed { return true; }
            let _ = window.drop_image(picture.clone());
            false
        });
        let image = self.picture.as_ref().map(|(p, _)| p.clone());
        laid(18., 27., move |_, _| image)
    }
}

fn pixels(svg: &str, across: f32, scale: f32) -> Option<(Vec<u8>, u32)> {
    let tree = resvg::usvg::Tree::from_str(svg, &resvg::usvg::Options::default()).ok()?;
    let side = (across * scale).round().max(1.) as u32;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(side, side)?;
    let k = side as f32 / tree.size().width().max(1.);
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(k, k), &mut pixmap.as_mut());
    Some((pixmap.take(), side))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The window whose scenes the tests draw.
    fn main_window() -> gpui::WindowId {
        gpui::WindowId::from(1)
    }

    const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 92 92"><circle cx="46" cy="46" r="30" fill="#d05040"/></svg>"##;

    /// The window paints `key`'s face, as `laid` does: its picture, made if need be.
    fn paint(key: &str) -> Arc<RenderImage> {
        live_picture(key, 2.).expect("a frame to paint")
    }

    fn held() -> usize {
        HELD.with(|h| h.borrow().len())
    }

    #[test]
    fn a_picture_let_go_leaves_the_atlas_once_the_gpu_has_finished_every_frame_that_drew_it() {
        set_live("tile:a", Some((SVG.into(), 92.)));
        let first = paint("tile:a");
        // The next frame comes; 7 frames are committed, the last of them reading the first picture.
        set_live("tile:a", Some((SVG.into(), 92.)));
        // The scene without it: it gets the frames committed so far, and nothing has completed.
        assert!(frame_drawn(main_window(), 7, 5).is_empty());
        paint("tile:a");
        // Scenes drawn and never presented (a key event's draws), a covered window: nothing
        // committed, nothing completed, nothing let go.
        for _ in 0..10 {
            assert!(frame_drawn(main_window(), 7, 6).is_empty());
        }
        // Presented, the frames done: it goes.
        let gone = frame_drawn(main_window(), 9, 7);
        assert_eq!(gone.iter().map(|p| p.id).collect::<Vec<_>>(), vec![first.id]);
        assert_eq!(held(), 0);
    }

    #[test]
    fn a_picture_let_go_waits_for_a_scene_without_it_even_with_the_gpu_idle() {
        set_live("row:b", Some((SVG.into(), 92.)));
        paint("row:b");
        set_live("row:b", Some((SVG.into(), 92.)));
        // Everything committed has completed, but until a scene without it is drawn, the scene
        // that holds it may be presented again: it waits for that scene, then goes.
        assert!(frame_drawn(main_window(), 3, 3).is_empty());
        assert_eq!(frame_drawn(main_window(), 4, 4).len(), 1);
    }

    #[test]
    fn frames_never_painted_are_neither_made_nor_held() {
        MADE.with(|m| m.set(0));
        for k in 0..100 {
            set_live("tile:c", Some((format!("{SVG}<!-- {k} -->"), 92.)));
        }
        assert_eq!((held(), MADE.with(|m| m.get())), (0, 0));
        paint("tile:c");
        assert_eq!(MADE.with(|m| m.get()), 1);
        // A covered window draws nothing: frames keep coming, one picture painted at most is held.
        for k in 0..100 {
            set_live("tile:c", Some((format!("{SVG}<!-- {k} -->"), 92.)));
        }
        assert_eq!((held(), MADE.with(|m| m.get())), (1, 1));
    }

    #[test]
    fn a_long_run_of_moving_faces_keeps_the_atlas_steady() {
        // Two faces moving for a minute at 30 frames a second, one scene each, the GPU two frames
        // behind: the pictures let go wait a few scenes, then go; none piles up.
        let mut gone = 0;
        for scene in 0..1800u64 {
            for key in ["tile:d", "tile:e"] {
                set_live(key, Some((SVG.into(), 92.)));
            }
            gone += frame_drawn(main_window(), scene, scene.saturating_sub(2)).len();
            paint("tile:d");
            paint("tile:e");
            assert!(held() <= 8, "scene {scene}: {} held", held());
        }
        assert!(gone >= 2 * 1800 - 8, "{gone} let go");
    }

    #[test]
    fn rests_left_behind_by_zoom_scale_and_theme_go_and_the_cache_comes_back_steady() {
        let rests = || RESTS.with(|r| r.borrow().len());
        let mut steady = None;
        for _cycle in 0..3 {
            // A zoom, a display's scale, the other theme, a colour: each a look painted for a while.
            for (ink, scale) in [("#d05040", 2.), ("#d05040", 2.4), ("#d05040", 1.), ("#f5f5f5", 2.), ("#808080", 2.)] {
                for scene in 0..3 {
                    let _ = frame_drawn(main_window(), scene, scene);
                    rest_picture("faces/rest/pillole-60.svg", ink, false, 90., scale).expect("the rest of the pills at 60");
                    rest_picture("faces/rest/rettangoli-36.svg", ink, false, 54., scale).expect("the rest of the rectangles at 36");
                }
            }
            // Back to the first look, for a few scenes: only what shows is kept, and what was let go has gone.
            for scene in 0..4 {
                let _ = frame_drawn(main_window(), 100 + scene, 100 + scene);
                rest_picture("faces/rest/pillole-60.svg", "#d05040", false, 90., 2.);
                rest_picture("faces/rest/rettangoli-36.svg", "#d05040", false, 54., 2.);
            }
            let now = (rests(), held());
            assert_eq!(now.0, 2);
            assert_eq!(*steady.get_or_insert(now), now);
        }
    }

    /// A Bot's face at rest, `size` across, as a window draws it.
    struct Face(f32);

    impl gpui::Render for Face {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
            div().size(px(120.)).child(rest("blob", "blue", Mode::Dark, self.0))
        }
    }

    #[test]
    fn a_rest_another_window_paints_is_its_own_and_the_main_windows_is_kept() {
        // A card is a window of its own: its face's picture lives in its atlas and goes with it,
        // never through the main window's retirement, which knows only the main window's GPU.
        let mut app = gpui::TestAppContext::single();
        let id = |handle: gpui::WindowHandle<Face>| gpui::AnyWindowHandle::from(handle).window_id();
        let main = app.add_window(|_, _| Face(60.));
        // The shell's window has drawn a scene when a card opens.
        let _ = frame_drawn(id(main), 0, 0);
        let card = app.add_window(|_, _| Face(18.));
        for handle in [main, card] {
            handle.update(&mut app, |_, window, _| window.refresh()).unwrap();
            app.simulate_display_frame(handle.into());
        }
        app.run_until_parked();
        assert_eq!(PAINTED.with(|p| p.borrow().len()) >= 2, true, "both windows painted a face");
        let kept: Vec<String> = RESTS.with(|r| r.borrow().keys().cloned().collect());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert!(kept[0].contains("pillole-60"), "{kept:?}");
    }

    #[test]
    fn every_shape_and_colour_has_its_face() {
        let t = table();
        for s in SHAPES {
            let face = volto(s).unwrap_or_else(|| panic!("{s} has no face"));
            assert!(Faces::get(&format!("faces/{face}.svg")).is_some(), "{s}");
            assert!(still_markup(s, "blue", Mode::Dark, 17.).is_some_and(|m| m.contains(r#"width="17" height="17""#)), "{s}");
            assert!(t.original.contains_key(*s), "{s}");
        }
        for c in ["black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray"] {
            let ink = &t.colors[c];
            // Every ink has its tones, one for each placeholder: none is left in a face drawn in it.
            for (ink, light) in [(&ink.light, true), (&ink.dark, false)] {
                assert_eq!(t.shades.get(ink).map(Vec::len), Some(t.tones.len()), "{c}: {ink}");
                let face = String::from_utf8_lossy(&Faces::get("faces/pillole.svg").unwrap().data).into_owned();
                let drawn = inked(&face, ink, light);
                let placeholders = [&t.ink, &t.eyes.cut, &t.eyes.paint];
                assert!(placeholders.iter().all(|p| !drawn.contains(p.as_str())) && t.tones.iter().all(|p| !drawn.contains(p)), "{c}: {ink}");
                // On the light theme the eyes are painted (pale on black's dark ink), on the dark one cut out.
                let paint = if !light { "transparent" } else if c == "black" { "#f2f2f2" } else { "#111111" };
                assert!(drawn.contains(&format!(r#"fill="{paint}""#)) || drawn.contains(&format!(r#"stroke="{paint}""#)), "{c}: {ink}");
            }
        }
        assert_eq!((shape("hexagone"), shape("nothing"), color("bleu"), color("")), ("hex", "hex", "blue", "blue"));
        assert_eq!((volto("codex"), volto("claude-code"), volto("blob"), volto("no-such-shape")), (Some("terminale"), Some("rettangoli"), Some("pillole"), None));
    }

    /// Every size the shell lets a face move at has its rest, for every shape and look: a row's
    /// and the rail's, a tile's, a Bot's card's (faces.rs `tell_faces`), the pill's (bot.rs) and
    /// the Panoramica's chip's (panel/bar.rs). A size without one would rest on the still, and
    /// step from the last frame to it.
    /// A rest that cannot be made falls back to the still, which shows: at a size the faces never
    /// move at, and at one they do with the rest's file missing (a shape the generator did not
    /// write). Every known shape has its rest there.
    #[test]
    fn a_face_with_no_rest_file_is_drawn_as_its_still() {
        assert!(rest_look("blob", "blue", Mode::Dark, 16.).is_none(), "no rest at 16");
        assert!(rest_look("no-such-shape", "blue", Mode::Dark, 36.).is_none(), "no file: the still");
        assert!(rest_look("no-such-shape", "original", Mode::Light, 60.).is_none());
        for s in SHAPES {
            for size in table().rest.keys() {
                let size: f32 = size.parse().unwrap();
                assert!(rest_look(s, "original", Mode::Dark, size).is_some_and(|(_, file, _)| Faces::get(&file).is_some()), "{s} at {size}");
            }
        }
    }

    #[test]
    fn every_size_a_face_moves_at_has_its_rest() {
        use crate::sidebar::style::{metrics as m, rail as r};
        let t = table();
        for size in [m::BOT_FACE, m::TILE_FACE, r::FACE_SIZE, 18., 24., 22.] {
            assert!(t.rest.contains_key(&size.to_string()), "no rest at {size}");
        }
        for size in t.rest.keys() {
            for s in SHAPES {
                let face = volto(s).unwrap();
                assert!(Faces::get(&format!("faces/rest/{face}-{size}.svg")).is_some(), "{s} at {size}");
            }
        }
    }

    #[test]
    fn native_animation_raster_matches_typescript_frames() {
        use cadrega_bot_cubo::{Face, Player, State, frame_svg};
        for (reference, shape, state, seconds, color, mode) in [
            (include_str!("../../../../crates/bot-cubo/tests/streaming.svg"), "blob", State::Streaming, 0.78, "blue", Mode::Dark),
            (include_str!("../../../../crates/bot-cubo/tests/progress.svg"), "tablet", State::Progress, 1.68, "blue", Mode::Light),
            (include_str!("../../../../crates/bot-cubo/tests/coding.svg"), "wedge", State::Coding, 0.78, "black", Mode::Light),
            (include_str!("../../../../crates/bot-cubo/tests/done.svg"), "tablet", State::Done, 0.84, "blue", Mode::Dark),
        ] {
            let face = Face::of(shape);
            let mut player = Player::new(face, 12);
            player.set_state(state);
            player.advance(seconds);
            let native = frame_svg(&player.pose(), face, live_look(shape, color, mode), 36.);
            for scale in [1., 1.5, 2., 2.5] {
                let (expected, side) = pixels(reference, 54., scale).unwrap();
                let (actual, native_side) = pixels(&native, 54., scale).unwrap();
                assert_eq!(native_side, side);
                let error = expected.iter().zip(actual).map(|(a, b)| a.abs_diff(b)).max();
                assert_eq!(error, Some(0), "{shape} {state:?} at {scale}×");
            }
        }
    }

    #[test]
    fn card_faces_replace_pictures_in_their_own_window_and_restore_the_current_theme() {
        let mut app = gpui::TestAppContext::single();
        let card = app.add_window(|_, _| CardFace::new("card", "blob", "blue", Mode::Light));
        let paint = |app: &mut gpui::TestAppContext| {
            card.update(app, |_, window, _| window.refresh()).unwrap();
            app.simulate_display_frame(card.into());
            app.run_until_parked();
            card.update(app, |view, _, _| view.picture.as_ref().unwrap().0.as_bytes(0).unwrap().to_vec()).unwrap()
        };
        let original = paint(&mut app);
        card.update(&mut app, |view, _, cx| view.set_frame("card", Some(SVG.to_owned()), cx)).unwrap();
        let live = paint(&mut app);
        assert_ne!(original, live);
        card.update(&mut app, |view, _, cx| {
            view.set_rest("card", "tablet", "black", Mode::Dark, cx);
            view.set_frame("card", None, cx);
        }).unwrap();
        let rest = paint(&mut app);
        assert_ne!(rest, original);
        let svg = CardFace::rest_svg("tablet", "black", Mode::Dark);
        let expected = card.update(&mut app, |_, window, _| picture(&svg, 27., window.scale_factor()).unwrap()).unwrap();
        assert_eq!(rest.as_slice(), expected.as_bytes(0).unwrap());
        app.quit();
    }

    /// The cached still (generated by TS) and the native player's rest must have identical pixels.
    #[test]
    fn a_rest_is_the_pixels_of_a_frame_of_its_pose() {
        let t = table();
        for (size, &canvas) in &t.rest {
            let size: f32 = size.parse().unwrap();
            for s in SHAPES {
                for (color, mode) in [("blue", Mode::Dark), ("original", Mode::Light), ("black", Mode::Light), ("original", Mode::Dark)] {
                    for scale in [1., 2.] {
                        let (ink, file) = look(s, color, mode, Some(size));
                        let light = mode == Mode::Light;
                        let rest = rest_picture(&file, &ink, light, canvas, scale).unwrap();
                        let face = cadrega_bot_cubo::Face::of(s);
                        let svg = cadrega_bot_cubo::frame_svg(&cadrega_bot_cubo::Pose::rest(face), face, live_look(s, color, mode), f64::from(size));
                        let frame = rasterize(&svg, canvas, scale).unwrap();
                        let difference = rest.as_bytes(0).unwrap().iter().zip(frame.as_bytes(0).unwrap()).map(|(a, b)| a.abs_diff(*b)).max();
                        assert_eq!(difference, Some(0), "{file} at {scale}× for {s}/{color} ({mode:?})");
                    }
                }
            }
        }
    }

    /// On the dark theme the eyes are cut out and nothing is painted over them (`transparent` is no
    /// paint to resvg, as `none`); on the light one they are painted, and the body is whole.
    #[test]
    fn the_eyes_are_holes_on_the_dark_theme_and_painted_on_the_light_one() {
        let t = table();
        let file = String::from_utf8_lossy(&Faces::get("faces/rest/pillole-60.svg").unwrap().data).into_owned();
        let ink = &t.colors["blue"];
        let dark = inked(&file, &ink.dark, false);
        let unpainted = file.replace(&t.eyes.paint, "none");
        let unpainted = inked(&unpainted, &ink.dark, false);
        assert_eq!(pixels(&dark, 90., 2.).unwrap().0, pixels(&unpainted, 90., 2.).unwrap().0);
        let alpha = |svg: &str| pixels(svg, 90., 2.).unwrap().0.chunks_exact(4).filter(|p| p[3] == 255).count();
        // The light theme's body has no holes: more of it is opaque than the dark theme's.
        assert!(alpha(&inked(&file, &ink.light, true)) > alpha(&dark));
    }

    /// A frame or a rest is painted at its picture's own side, on whole device pixels, centred on
    /// the face's box within half a pixel: GPUI draws its pixels as they are, never stretched by
    /// one (the frames were: 110 pixels drawn on 111 at a row's 36 on a 2× screen) nor moved by
    /// a fraction between one face and the next.
    #[test]
    fn a_picture_lands_on_whole_pixels_at_its_own_side() {
        for (size, &canvas) in &table().rest {
            let size: f32 = size.parse().unwrap();
            for scale in [1., 2., 1.5] {
                let side = (canvas * scale).round();
                for at in [0., 7., 10.5, 13.25, 101.75] {
                    let face = Bounds::new(point(px(at), px(at + 3.)), gpui::size(px(size), px(size)));
                    let b = placed(face, canvas, scale);
                    // GPUI's `paint_image`: the bounds scaled, the origin floored, the size ceiled.
                    let (x, y, w) = (f32::from(b.origin.x) * scale, f32::from(b.origin.y) * scale, f32::from(b.size.width) * scale);
                    let (dx, dy, dw) = (x.floor(), y.floor(), w.ceil());
                    assert_eq!(dw, side, "{size} at {scale}×: the picture's side");
                    assert!((x - dx - WHOLE).abs() < 1e-3 && (y - dy - WHOLE).abs() < 1e-3 && (dw - w - WHOLE).abs() < 1e-3, "{size} at {scale}×, {at}");
                    let centre = |o: f32| (o + size / 2.) * scale;
                    assert!((dx + side / 2. - centre(at)).abs() <= 0.5 && (dy + side / 2. - centre(at + 3.)).abs() <= 0.5, "{size} at {scale}×, {at}: centred");
                    // Two faces a whole pixel apart, either side of the window's edge, laid alike.
                    let away = placed(Bounds::new(point(px(at - 40.), px(at + 3.)), gpui::size(px(size), px(size))), canvas, scale);
                    assert!((f32::from(b.origin.x - away.origin.x) - 40.).abs() < 1e-3, "{size} at {scale}×, {at}: laid alike anywhere");
                }
            }
        }
    }
}
