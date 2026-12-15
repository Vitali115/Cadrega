//! The chat's header in the Panoramica as a picture: drawn once at home size (1×, the window's
//! own pixels) into a texture kept on the GPU, then scaled by Metal with the window it heads, as
//! its timeline is (timeline/pictures.rs). Laid out again as text at each frame's scale, its size
//! stepped on quarter points (`kit::text::moving_text`) and its glyphs set on the pixel grid, the
//! title trembled while the window grew or shrank under it: letter spacing, widths and baseline
//! snapping frame after frame (seen 2026-12-07, Panoramica opening and closing).
//!
//! The picture of the chat in front is taken at home, before the Panoramica opens, once its
//! header has been still a moment; any other window's on its first frame, its live text standing
//! in until it comes. A few are kept, the least recently drawn let go.
use crate::front::Front;
use crate::layout::HEADER;
use crate::shell::Shell;
use gpui::{AnyElement, Bounds, ContentMask, Context, Corners, IntoElement, KeptPicture, ParentElement, Styled, Window, canvas, div, point, px, size};
use std::hash::{Hash, Hasher};
use std::time::{Duration, Instant};

/// How many header pictures are kept on the GPU (each a header's width × 50 at the window's scale).
pub(crate) const KEPT: usize = 6;
/// How many new pictures one frame asks for.
const PER_FRAME: usize = 4;
/// How long the chat in front's header stays the same at home before its picture is taken (a
/// window being resized changes it every frame).
const STILL: Duration = Duration::from_millis(150);
/// Within this many points of its home width a picture is drawn pixel for pixel (shell/timeline.rs
/// `SNAP`: the Panoramica's first frames as it opens, its last as it closes).
const SNAP: f32 = 2.;
/// A picture taken at a width within this many points of the one wanted stands for it (a window
/// gliding, its width at home recomputed from its scale each frame, is never exactly the same).
const WIDTH_SLACK: f32 = 1.;

/// A picture asked for this frame: its key, its size at home, and the header at that size.
struct Wanted {
    key: u64,
    size: (f32, f32),
    element: AnyElement,
}

struct Entry<T> {
    key: u64,
    /// The size asked for last.
    size: (f32, f32),
    /// The picture kept, and the size it was taken at.
    kept: Option<(T, (f32, f32))>,
    /// The capture this entry waits for (a newer one replaces an older one's answer).
    serial: u64,
    pending: bool,
    used: u64,
}

/// The pictures kept and asked for. `T` is the texture (`KeptPicture`; a number in the checks).
pub(crate) struct Cache<T> {
    entries: Vec<Entry<T>>,
    serial: u64,
    /// The frame's count, for which picture was drawn least recently.
    tick: u64,
    asked: usize,
}

impl<T> Default for Cache<T> {
    fn default() -> Self {
        Self { entries: Vec::new(), serial: 0, tick: 1, asked: 0 }
    }
}

impl<T: Clone> Cache<T> {
    /// The picture for `key` at `width`, and the width it was taken at, noted as drawn this
    /// frame; `ask` says whether to take it (none kept at that width nor on its way, and room
    /// this frame). One taken at another width is not drawn: its live text stands in.
    pub(crate) fn shown(&mut self, key: u64, width: f32) -> (Option<(T, f32)>, bool) {
        let (tick, room) = (self.tick, self.asked < PER_FRAME);
        let Some(e) = self.entries.iter_mut().find(|e| e.key == key) else { return (None, room) };
        e.used = tick;
        let fits = |w: f32| (w - width).abs() <= WIDTH_SLACK;
        let kept = e.kept.as_ref().filter(|(_, size)| fits(size.0)).map(|(p, size)| (p.clone(), size.0));
        let asked = e.pending && fits(e.size.0);
        let ask = kept.is_none() && !asked && room;
        (kept, ask)
    }

    /// A capture of `key` starts: its serial, for its answer.
    pub(crate) fn asking(&mut self, key: u64, size: (f32, f32)) -> u64 {
        self.serial += 1;
        self.asked += 1;
        let (serial, tick) = (self.serial, self.tick);
        match self.entries.iter_mut().find(|e| e.key == key) {
            Some(e) => {
                e.serial = serial;
                e.pending = true;
                e.used = tick;
                e.size = size;
            }
            None => self.entries.push(Entry { key, size, kept: None, serial, pending: true, used: tick }),
        }
        serial
    }

    /// A capture's answer: kept if its entry still waits for it, else handed back to be let go;
    /// and the picture it replaced, to be let go too.
    pub(crate) fn arrived(&mut self, key: u64, serial: u64, picture: Option<T>) -> Vec<T> {
        let Some(e) = self.entries.iter_mut().find(|e| e.key == key && e.serial == serial) else { return picture.into_iter().collect() };
        e.pending = false;
        match picture {
            Some(p) => e.kept.replace((p, e.size)).map(|(old, _)| old).into_iter().collect(),
            None => Vec::new(),
        }
    }

    /// The frame ends: past `KEPT`, the pictures drawn least recently go (not one drawn this
    /// frame); what they held, to be let go.
    pub(crate) fn end_frame(&mut self) -> Vec<T> {
        let mut gone = Vec::new();
        while self.entries.len() > KEPT {
            let Some((i, _)) = self.entries.iter().enumerate().filter(|(_, e)| e.used < self.tick).min_by_key(|(_, e)| e.used) else { break };
            gone.extend(self.entries.remove(i).kept.map(|(p, _)| p));
        }
        self.tick += 1;
        self.asked = 0;
        gone
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    fn size_of(&self, key: u64) -> Option<(f32, f32)> {
        self.entries.iter().find(|e| e.key == key).map(|e| e.size)
    }
}

/// What the Shell keeps: the cache, the pictures asked for this frame (asked while the frame's
/// windows are built, from `&self`; captured at the root, where no clip of the sidebar cuts them),
/// and the chat in front's header at home as last seen, and since when.
#[derive(Default)]
pub(crate) struct HeaderPictures {
    pub(crate) cache: Cache<KeptPicture>,
    wanted: Vec<Wanted>,
    still: Option<((u64, u32), Instant)>,
}

/// One number for a header picture: what it shows (`stamp`), and the look and the window's scale
/// and zoom it is drawn in. Any of them changing, the picture is taken again; so is it at another
/// width at home (`Cache::shown`), in place.
pub(crate) fn key(stamp: u64, look: u64) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    stamp.hash(&mut h);
    look.hash(&mut h);
    h.finish()
}

/// The scale a picture `width` wide is drawn at for a window at `k`: 1 within `SNAP` of home, so
/// the header is the live one to the pixel there.
pub(crate) fn drawn_scale(width: f32, k: f32) -> f32 {
    if (width * k - width).abs() < SNAP { 1. } else { k }
}

fn hash_color(c: gpui::Hsla, h: &mut impl Hasher) {
    for v in [c.h, c.s, c.l, c.a] {
        v.to_bits().hash(h);
    }
}

/// A view taken off screen into a picture: laid out at the root at `size`, painted into a
/// texture only (the frame does not draw it, nothing of it takes the pointer).
pub(crate) fn capture(element: AnyElement, (w, h): (f32, f32), tx: futures::channel::oneshot::Sender<Option<KeptPicture>>) -> AnyElement {
    canvas(
        move |bounds, window, cx| {
            let mut child = element;
            window.with_content_mask(Some(ContentMask { bounds: Bounds::default() }), |window| {
                child.prepaint_as_root(bounds.origin, bounds.size.map(gpui::AvailableSpace::Definite), window, cx);
            });
            child
        },
        move |bounds, mut child, window, cx| {
            let (_, mark) = window.paint_picture(bounds, false, |window| child.paint(window, cx));
            window.take_picture(&mark, Box::new(move |picture| {
                let _ = tx.send(picture);
            }));
        },
    )
    .absolute()
    .left_0()
    .top_0()
    .w(px(w))
    .h(px(h))
    .into_any_element()
}

/// A kept picture `width` × `height` at home, drawn at the window's scale `k` from its top left,
/// its corners rounded by `corners` (on screen).
fn picture_quad(picture: KeptPicture, (width, height): (f32, f32), k: f32, corners: Corners<gpui::Pixels>) -> AnyElement {
    let k = drawn_scale(width, k);
    let part = Bounds { origin: point(0., 0.), size: size(picture.width as f32, picture.height as f32) };
    div()
        .absolute()
        .left_0()
        .top_0()
        .w(px(width * k))
        .h(px(height * k))
        .child(canvas(|_, _, _| (), move |bounds, _, window, _| window.paint_kept_picture(bounds, part, corners, &picture)).size_full())
        .into_any_element()
}

impl Shell {
    /// The look a header picture is drawn in: the style's revision, the theme's mode, the header's
    /// inks and font, the window's scale and zoom.
    fn header_look(&self, window: &Window) -> u64 {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        self.style_rev.hash(&mut h);
        cadrega_i18n::locale_gen().hash(&mut h);
        (self.theme.mode == crate::kit::Mode::Dark).hash(&mut h);
        self.theme.font.hash(&mut h);
        let ink = &self.theme.header;
        for c in [ink.title, ink.project, ink.button, ink.sep, self.theme.muted] {
            hash_color(c, &mut h);
        }
        window.scale_factor().to_bits().hash(&mut h);
        window.zoom().to_bits().hash(&mut h);
        h.finish()
    }

    /// Whether a chat's header is a paired Computer's (`paired_header`) rather than this Mac's
    /// (`header::picture`), as the Panoramica's window draws it.
    fn header_paired(&self, front: &Front) -> bool {
        front.paired().is_some() && !self.is_bot(front)
    }

    /// What a chat's header shows, as one number: what `header_element` draws it from.
    fn header_stamp(&self, front: &Front) -> Option<u64> {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        if self.header_paired(front) {
            1u8.hash(&mut h);
            self.paired_header_words(front)?.hash(&mut h);
            self.conversation_row(front).and_then(super::origin_words).hash(&mut h);
            self.remote_owner(front).is_some().hash(&mut h);
            let panel = self.panel_of(front);
            panel.open.hash(&mut h);
            super::tab_count(&panel).hash(&mut h);
        } else {
            let c = self.conversation_row(front)?;
            2u8.hash(&mut h);
            c.title.hash(&mut h);
            (!c.projectless && c.group.is_none() && !c.cwd.is_empty()).hash(&mut h);
            super::origin_words(c).hash(&mut h);
            c.bot.is_none().hash(&mut h);
            let panel = self.frame_for(front).1;
            panel.open.hash(&mut h);
            super::tab_count(&panel).hash(&mut h);
        }
        Some(h.finish())
    }

    /// A chat's header as the Panoramica's window draws it, live: `width` its column at home, `k`
    /// its scale.
    fn header_element(&self, front: &Front, width: f32, k: f32, moving: bool) -> Option<AnyElement> {
        if self.header_paired(front) {
            return self.paired_header(front, crate::motion::Rect { w: width * k, ..Default::default() }, [0., 0.], k, true, None);
        }
        let c = self.conversation_row(front)?;
        let panel = self.frame_for(front).1;
        Some(super::picture(c, (0., 0., width), k, moving, &panel, &self.theme))
    }

    /// The picture of `key`, `width` × `height` at home, and the width it was taken at: the one
    /// kept, or asked for this frame (drawn by `build`, at home size).
    fn picture_for(&self, key: u64, (width, height): (f32, f32), build: impl FnOnce() -> Option<AnyElement>) -> Option<(KeptPicture, f32)> {
        if width < 1. {
            return None;
        }
        let mut pictures = self.header_pictures.borrow_mut();
        let (kept, ask) = pictures.cache.shown(key, width);
        if ask && self.frame.chrome.is_none() && !pictures.wanted.iter().any(|w| w.key == key)
            && let Some(element) = build()
        {
            pictures.wanted.push(Wanted { key, size: (width, height), element });
        }
        kept
    }

    /// A picture of a chat's header `width` wide at home.
    fn header_picture_for(&self, front: &Front, width: f32, look: u64) -> Option<(KeptPicture, f32)> {
        let key = key(self.header_stamp(front)?, look);
        self.picture_for(key, (width, HEADER), || self.header_element(front, width, 1., false))
    }

    /// A picture of a browser tab's row `width` wide at home (`browser_picture`), square: its
    /// window's corners are given as it is drawn.
    fn browser_row_picture_for(&self, tab: &str, width: f32, full: bool, look: u64) -> Option<(KeptPicture, f32)> {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        3u8.hash(&mut h);
        self.browser_picture_stamp(tab, full)?.hash(&mut h);
        let key = key(h.finish(), look);
        self.picture_for(key, (width, crate::panel::browser::NAV), || self.browser_picture(tab, width, 1., false, full, 0.))
    }

    /// A browser tab's row over its window in the Panoramica (`laid`): its picture scaled with the
    /// window, else (until it comes) its live text at the window's scale, as a chat's header.
    pub(crate) fn pano_browser_row(&self, tab: &str, full: bool, laid: &crate::pano::Laid, window: &Window) -> Option<AnyElement> {
        let k = laid.scale;
        let width = laid.rect.w / k.max(0.01);
        if let Some((picture, taken)) = self.browser_row_picture_for(tab, width, full, self.header_look(window)) {
            let r = px(laid.radius);
            return Some(picture_quad(picture, (taken, crate::panel::browser::NAV), k, Corners { top_left: r, top_right: r, bottom_right: px(0.), bottom_left: px(0.) }));
        }
        self.browser_picture(tab, width, k, self.pano_moving() || self.frame.chrome.is_some(), full, laid.radius)
    }

    /// The header of a chat's window in the Panoramica (`laid`): its picture scaled with the
    /// window, else (until it comes) its live text at the window's scale.
    pub(crate) fn pano_header(&self, front: &Front, laid: &crate::pano::Laid, window: &Window) -> Option<AnyElement> {
        let k = laid.scale;
        let width = laid.rect.w / k.max(0.01);
        if let Some((picture, taken)) = self.header_picture_for(front, width, self.header_look(window)) {
            return Some(picture_quad(picture, (taken, HEADER), k, Corners::all(px(0.))));
        }
        self.header_element(front, width, k, self.pano_moving() || self.frame.chrome.is_some())
    }

    /// Once a frame, after the Panoramica's windows are built: at home, the chat in front's header
    /// asked for once still a moment (so the Panoramica's first frame has it); the pictures asked
    /// for taken, off screen at the root; the least recently drawn let go.
    pub(crate) fn header_pictures_round(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if !self.pano_showing() && self.resizing.is_none() && self.frame.chrome.is_none() {
            let front = self.current.clone();
            let (frame, panel, home) = self.pano_home(&front);
            // The full view's chat tab is the header there (`chat_tab_landed`); no header without its row.
            let headed = home.y >= HEADER && !(panel.open && panel.full);
            // The browser tab in front, whose row heads its window (`pano_browser_row`), at the
            // width of the panel's body.
            let row = self.front_tab().filter(|id| self.model.as_ref().and_then(|m| m.workspace.as_ref()).is_some_and(|w| w.tabs.iter().any(|t| t.id == *id && matches!(t.kind, cadrega_core_client::TabKind::Browser))));
            let body = frame.regions().body.map_or(0., |b| b.w);
            let look = self.header_look(window);
            let mut h = std::collections::hash_map::DefaultHasher::new();
            let header = headed.then(|| self.header_stamp(&front)).flatten();
            header.hash(&mut h);
            let row_stamp = row.as_deref().and_then(|tab| self.browser_picture_stamp(tab, panel.full));
            row_stamp.hash(&mut h);
            look.hash(&mut h);
            let key = (header.is_some() || row_stamp.is_some()).then(|| (h.finish(), home.w.to_bits() ^ body.to_bits().rotate_left(16)));
            let now = Instant::now();
            let still = {
                let mut pictures = self.header_pictures.borrow_mut();
                match (key, pictures.still) {
                    (Some(k), Some((was, since))) if k == was => now.duration_since(since) >= STILL,
                    (Some(k), _) => {
                        pictures.still = Some((k, now));
                        // A window at rest draws no frame: one more once it has been still, to
                        // take the picture before the Panoramica opens.
                        cx.spawn_in(window, async move |this, cx| {
                            cx.background_executor().timer(STILL).await;
                            let _ = this.update(cx, |_, cx| cx.notify());
                        })
                        .detach();
                        false
                    }
                    (None, _) => {
                        pictures.still = None;
                        false
                    }
                }
            };
            if still {
                if header.is_some() {
                    let _ = self.header_picture_for(&front, home.w, look);
                }
                if let Some(tab) = row.as_deref().filter(|_| row_stamp.is_some()) {
                    let _ = self.browser_row_picture_for(tab, body, panel.full, look);
                }
            }
        }
        let wanted = std::mem::take(&mut self.header_pictures.get_mut().wanted);
        let mut out = Vec::with_capacity(wanted.len());
        for Wanted { key, size, element } in wanted {
            let serial = self.header_pictures.get_mut().cache.asking(key, size);
            let (tx, rx) = futures::channel::oneshot::channel();
            cx.spawn_in(window, async move |this, cx| {
                let picture = rx.await.ok().flatten();
                let _ = this.update_in(cx, |shell, window, cx| {
                    let came = picture.is_some();
                    for old in shell.header_pictures.get_mut().cache.arrived(key, serial, picture) {
                        window.release_kept_picture(old);
                    }
                    if came {
                        cx.notify();
                    }
                });
            })
            .detach();
            out.push(capture(element, size, tx));
        }
        for gone in self.header_pictures.get_mut().cache.end_frame() {
            window.release_kept_picture(gone);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: f32 = 900.;

    #[test]
    fn a_header_picture_is_taken_again_when_what_it_shows_or_how_changes() {
        let base = key(1, 7);
        assert_ne!(base, key(2, 7), "another title, folder, badge or set of buttons");
        assert_ne!(base, key(1, 8), "another look, scale or zoom");
        let mut c: Cache<u32> = Cache::default();
        let s = c.asking(base, (W, HEADER));
        c.arrived(base, s, Some(1));
        assert_eq!(c.shown(base, W + 0.6), (Some((1, W)), false), "a window gliding a fraction of a point keeps its picture");
        assert_eq!(c.shown(base, W + 40.), (None, true), "another width at home: its live text, and taken again");
        let s = c.asking(base, (W + 40., HEADER));
        assert_eq!(c.shown(base, W + 40.), (None, false), "on its way");
        assert_eq!(c.arrived(base, s, Some(2)), vec![1], "in place of the old one, which goes");
        assert_eq!(c.shown(base, W + 40.), (Some((2, W + 40.)), false));
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn a_picture_is_asked_once_and_kept_once_it_comes() {
        let mut c: Cache<u32> = Cache::default();
        let (kept, ask) = c.shown(10, W);
        assert!(kept.is_none() && ask, "none kept: taken");
        let serial = c.asking(10, (W, HEADER));
        let (kept, ask) = c.shown(10, W);
        assert!(kept.is_none() && !ask, "on its way: not asked again, its live text stands in");
        assert!(c.arrived(10, serial, Some(1)).is_empty());
        assert_eq!(c.shown(10, W), (Some((1, W)), false), "kept: drawn, nothing asked");
        assert_eq!(c.size_of(10), Some((W, HEADER)));
    }

    #[test]
    fn a_late_answer_is_handed_back_and_a_replaced_picture_let_go() {
        let mut c: Cache<u32> = Cache::default();
        let first = c.asking(10, (W, HEADER));
        let second = c.asking(10, (W, HEADER));
        assert_eq!(c.arrived(10, first, Some(1)), vec![1], "an older capture's answer goes");
        assert!(c.arrived(10, second, Some(2)).is_empty());
        let third = c.asking(10, (W, HEADER));
        assert_eq!(c.arrived(10, third, Some(3)), vec![2], "the picture it replaces goes");
        assert_eq!(c.arrived(99, 1, Some(4)), vec![4], "a picture nobody waits for goes");
    }

    #[test]
    fn a_failed_capture_is_asked_again() {
        let mut c: Cache<u32> = Cache::default();
        let s = c.asking(10, (W, HEADER));
        assert!(c.arrived(10, s, None).is_empty());
        c.end_frame();
        assert_eq!(c.shown(10, W), (None, true));
    }

    #[test]
    fn past_the_few_kept_the_least_recently_drawn_go() {
        let mut c: Cache<u32> = Cache::default();
        for key in 0..KEPT as u64 {
            let s = c.asking(key, (W, HEADER));
            c.arrived(key, s, Some(key as u32));
            assert!(c.end_frame().is_empty(), "up to the few kept, none goes");
        }
        // Two more taken in a frame that draws the oldest again: it stays, the next two go.
        c.shown(0, W);
        for key in [100, 101] {
            let s = c.asking(key, (W, HEADER));
            c.arrived(key, s, Some(key as u32));
        }
        let gone = c.end_frame();
        assert_eq!(gone, vec![1, 2]);
        assert_eq!(c.len(), KEPT);
    }

    #[test]
    fn a_frame_asks_for_a_few_pictures_at_most() {
        let mut c: Cache<u32> = Cache::default();
        for key in 0..PER_FRAME as u64 {
            assert!(c.shown(key, W).1);
            c.asking(key, (W, HEADER));
        }
        assert!(!c.shown(99, W).1, "the rest wait for the next frame, their live text standing in");
        c.end_frame();
        assert!(c.shown(99, W).1);
    }

    #[test]
    fn the_picture_scales_with_its_window_and_is_pixel_for_pixel_near_home() {
        // Opening: the first frames within a couple of points of home are drawn 1:1, as the
        // timeline's picture is; then the window's own scale, continuously (no quarter-point
        // steps, which `moving_text` gives live text).
        assert_eq!(drawn_scale(W, 0.999), 1.);
        assert_eq!(drawn_scale(W, 1.001), 1.);
        let mut last = drawn_scale(W, 0.99);
        assert_eq!(last, 0.99);
        let mut sizes = std::collections::BTreeSet::new();
        for i in 1..=200 {
            let k = 0.99 - 0.55 * i as f32 / 200.;
            let s = drawn_scale(W, k);
            assert_eq!(s, k, "the picture's scale is the window's");
            assert!(s < last);
            last = s;
            sizes.insert(s.to_bits());
        }
        assert_eq!(sizes.len(), 200, "a scale for every frame: nothing steps");
    }

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div()
        }
    }

    /// A window with this Mac's chats `a` (in front) and `else`, at home.
    fn with_shell(f: impl FnOnce(&mut Shell, &mut Window, &mut Context<Shell>)) {
        use gpui::AppContext;
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let window = cx.add_window(|_, _| Blank);
        let (helper, _wire) = crate::helper::Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        let scene: crate::fixture::Scene = serde_json::from_value(serde_json::json!({
            "bootstrap": { "conversations": [
                { "id": "a", "title": "Verifica su Antigravity", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 10 },
                { "id": "else", "title": "Else", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 6 }
            ], "approvals": [], "providers": [], "defaultCwd": "/t" },
            "selected": "a"
        }))
        .unwrap();
        window
            .update(&mut cx, |_, window, cx| {
                shell.update(cx, |s, cx| {
                    s.load_fixture(scene);
                    s.current = Front::here("a").unwrap();
                    s.frame.width = 1280.;
                    s.frame.height = 860.;
                    s.frame.sidebar_open = true;
                    s.frame.sidebar = 260.;
                    f(s, window, cx)
                })
            })
            .expect("the test window");
    }

    #[test]
    fn the_chat_in_front_s_header_is_pictured_at_home_once_still_before_the_panoramica_opens() {
        with_shell(|s, window, cx| {
            assert!(!s.pano_showing());
            let (_, _, home) = s.pano_home(&s.current.clone());
            assert!(home.y >= HEADER && home.w > 1., "the chat has its header row: {home:?}");
            // First seen: not yet still, nothing taken (a window being resized changes it every frame).
            assert!(s.header_pictures_round(window, cx).is_empty());
            assert!(s.header_pictures.borrow().still.is_some());
            // Still a moment: taken once, off screen at the root.
            let pictures = s.header_pictures.get_mut();
            let (key, since) = pictures.still.unwrap();
            pictures.still = Some((key, since.checked_sub(STILL).unwrap()));
            assert_eq!(s.header_pictures_round(window, cx).len(), 1, "the header asked for, captured at the root");
            assert_eq!(s.header_pictures.borrow().cache.len(), 1);
            let header = super::key(s.header_stamp(&s.current.clone()).unwrap(), s.header_look(window));
            assert_ne!(key.0, header);
            assert_eq!(s.header_pictures.borrow().cache.size_of(header), Some((home.w, HEADER)), "at its width at home, 1×");
            // On its way: not asked again.
            assert!(s.header_pictures_round(window, cx).is_empty());
        });
    }

    #[test]
    fn a_header_s_stamp_follows_what_it_shows_and_its_look_the_theme() {
        with_shell(|s, window, _| {
            let a = Front::here("a").unwrap();
            let other = Front::here("else").unwrap();
            let stamp = s.header_stamp(&a).unwrap();
            assert_eq!(stamp, s.header_stamp(&a).unwrap());
            assert_ne!(stamp, s.header_stamp(&other).unwrap(), "another title");
            let look = s.header_look(window);
            s.style_rev += 1;
            assert_ne!(look, s.header_look(window), "another style");
            assert!(s.header_stamp(&Front::here("gone").unwrap()).is_none(), "no chat, no picture");
        });
    }
}
