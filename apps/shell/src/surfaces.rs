//! The web content the shell shows (docs/shell.md, "Surfaces"). Each surface is drawn by
//! Chromium in a window nobody sees; here a CALayerHost shows that window's layers by their
//! CAContext id. The window server composes them at the display's rate: no frame passes
//! through the shell, and moving, scaling, rounding or fading one costs a layer's properties.
//!
//! Each surface sits in a layer of its own that clips it, rounds its corners and carries its
//! place, scale and opacity, inside one clipped to the area surfaces may show in (so none
//! goes over the sidebar), flipped so places count from the top left as the layout does. A
//! surface the frame did not place is hidden; Chromium goes on drawing it.
//!
//! Places are in the window's logical pixels, which are the app's CSS pixels at its zoom
//! (zoom.rs: the chrome is drawn at that zoom too); layers are in the view's points, the zoom
//! times as many. An app page measures in CSS pixels, so its sizes and points go to the helper
//! as they are, and the helper makes its window the zoom times as wide; a browser tab's page
//! has its own zoom, as in Chrome, and measures in its view's points, the zoom times them.
mod stills;
use crate::helper::Helper;
use crate::protocol::{SurfaceQuery, SurfaceSight, ToHelper};
use crate::surface_watch::{Ask, Opens, Trace, Verdict, Watch, What};
use cocoa::base::{NO, YES, id, nil};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use objc::rc::StrongPtr;
use objc::{class, msg_send, sel, sel_impl};
use std::collections::HashMap;
use std::time::{Duration, Instant};

#[repr(C)]
#[derive(Clone, Copy)]
struct CATransform3D {
    m: [f64; 16],
}
impl CATransform3D {
    fn scale(s: f64) -> Self {
        let mut m = [0.; 16];
        m[0] = s;
        m[5] = s;
        m[10] = 1.;
        m[15] = 1.;
        Self { m }
    }
}
unsafe impl objc::Encode for CATransform3D {
    fn encode() -> objc::Encoding {
        unsafe { objc::Encoding::from_str("{CATransform3D=dddddddddddddddd}") }
    }
}

/// Where a surface goes this frame, in points from the window's top left: the size it is
/// laid out at, where its top left lands, its scale, how much it shows, its corners on screen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub size: (f32, f32),
    pub at: (f32, f32),
    pub scale: f32,
    pub opacity: f32,
    pub radius: f32,
    /// Over the whole window, sidebar included (Settings, the overlay), rather than in the
    /// workspace.
    pub top: bool,
    /// Above the surfaces of a lower order where they overlap: a panel sliding over the chat,
    /// the chat floating over a tab.
    pub z: f32,
    /// How much of the page's top is cut off, in its points: what shows begins there, at
    /// `at` (the floating chat at rest shows its composer only).
    pub cut: f32,
    /// A rounded rectangle cut out of what shows, in window points (x, y, width, height,
    /// corner radius): the window's own drawing, under every page, shows there (the
    /// floating chat's card over the tab under it).
    pub hole: Option<[f32; 5]>,
    /// What shows of the page, as a rectangle of it in its own points (x, y, width, height),
    /// rather than all of it less the cut: its top left lands at `at`. The composer surface
    /// shows a chat's footer so, out of a page laid out larger (column.rs).
    pub window: Option<[f32; 4]>,
}

impl Place {
    pub fn at_home(x: f32, y: f32, w: f32, h: f32) -> Self {
        Self { size: (w, h), at: (x, y), scale: 1., opacity: 1., radius: 0., top: false, z: 0., cut: 0., hole: None, window: None }
    }

    /// The part of the page that shows, in its points: its window, or all of it below the cut.
    fn part(&self) -> [f32; 4] {
        self.window.unwrap_or([0., self.cut, self.size.0, (self.size.1 - self.cut).max(0.)])
    }

    /// Reveal this viewport in a page kept at a fixed width. The origin of
    /// the visible part stays put, so input, holes and the browser pointer
    /// use the very same crop as the host. Anchor 0.5 centres a chat, 1 keeps
    /// the right side of a tab and 0 the left side of a swapped panel.
    pub fn reveal(mut self, width: f32, anchor: f32) -> Self {
        if width > 0. && self.size.0 != width {
            let [x, y, w, h] = self.part();
            let extra = width - self.size.0;
            self.window = Some([(x + extra * anchor).clamp(0., (width - w).max(0.)), y, w.min(width), h]);
            self.size.0 = width;
        }
        self
    }

    /// What shows of the page, in the window: its place, less the cut.
    pub fn shown(&self) -> (f32, f32, f32, f32) {
        let [_, _, w, h] = self.part();
        (self.at.0, self.at.1, w * self.scale, h * self.scale)
    }

    pub fn contains(&self, x: f32, y: f32) -> bool {
        let (sx, sy, w, h) = self.shown();
        x >= sx && y >= sy && x < sx + w && y < sy + h
    }

    /// Where the page's own top left is in the window, cut included.
    pub fn origin(&self) -> (f32, f32) {
        let [x, y, ..] = self.part();
        (self.at.0 - x * self.scale, self.at.1 - y * self.scale)
    }

    /// Whether every number of it is one. Core Animation raises on a layer's position or
    /// size that is not (CALayerInvalidGeometry), and nothing here catches what Objective-C
    /// raises: the app would end.
    fn finite(&self) -> bool {
        let numbers = [self.size.0, self.size.1, self.at.0, self.at.1, self.scale, self.opacity, self.radius, self.z, self.cut];
        numbers.iter().chain(self.hole.iter().flatten()).chain(self.window.iter().flatten()).all(|v| v.is_finite())
    }
}

/// An extra rounded rectangle cut out of a surface beside `Place::hole`, in window points
/// (`[x, y, width, height]`), with independent top and bottom corner radii (`bottom_r = 0` for
/// the floating new-chat tray's flat foot against the card).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExtraHole {
    pub rect: [f32; 4],
    pub top_r: f32,
    pub bottom_r: f32,
}

impl ExtraHole {
    pub fn finite(&self) -> bool {
        self.rect.iter().all(|v| v.is_finite())
            && self.top_r.is_finite()
            && self.bottom_r.is_finite()
            && self.rect[2] > 0.
            && self.rect[3] > 0.
    }
}

/**
 * What a page said of itself, kept on its layer: its `occluded` report (a menu, a dialog of its
 * own open over it) and, for the notch, its outline. The one place where «what a page said is
 * forgotten when that page is gone» holds: a layer goes when its page goes (`gone`, `close`,
 * `reset` when the helper is lost) and a page made again gets a new layer, so it starts with
 * nothing said until it says it (reviews N5 and T1).
 */
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Said {
    pub presented_outcome: Option<u64>,
    /// The gallery detail wants the shared live viewer. Lifetime is this physical page's.
    pub artifact_preview: Option<Instant>,
    pub occluded: bool,
    pub shape: Option<[f32; 4]>,
    pub outline_revision: u64,
}

/// An app document can refuse a close while it settles its edits. Its name cannot be
/// opened under a new wire generation until this helper has answered for the old one.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Close {
    #[default]
    Open,
    Awaiting { generation: u64, until: Instant },
    // The local close has failed. Keep its wire identity until the helper confirms which
    // document it holds, so a new request can only reattach to this one.
    Unconfirmed(u64),
    RetryAt(Instant),
    Kept,
}

impl Close {
    fn pending(self) -> bool { matches!(self, Self::Awaiting { .. }) }

    fn generation(self) -> Option<u64> {
        match self { Self::Awaiting { generation, .. } | Self::Unconfirmed(generation) => Some(generation), _ => None }
    }
}

// The helper bounds settlement in seconds. Give a busy main process and its socket
// a further margin before releasing local close requests and reconciling this page.
const CLOSE_ACK_GUARD: Duration = Duration::from_secs(30);

#[derive(Default)]
struct SightDemand {
    shown: bool,
    keep_near: bool,
    warm_until: Option<Instant>,
}

#[derive(Clone, Copy)]
enum AgentsResize {
    Parked,
    Returning(Instant),
}

#[derive(Default)]
struct Layer {
    close: Close,
    /// Only a browser/launcher home actually opened as such can be discarded on navigation.
    empty_tab_home: bool,
    replacing_home: bool,
    /// A clipped band displayed by an echo of a paired composer page.
    band: Option<(crate::front::ChatKey,u64)>,
    clip: Option<usize>,
    host: Option<usize>,
    context: u32,
    /// Its page's generation: rising with each opening, so a page made again is another page
    /// (keyboard.rs: a press holds for the page pressed, not its successor).
    opened: u64,
    /// A browser tab's: layers to host over its page (the agent's pointer, apps/desktop/
    /// shell-cursor.ts), 0 for none. They are a layer of their own (`pointer_id`), placed with
    /// the page every frame, just above it.
    overlay_context: u32,
    /// The size Chromium lays the page out at.
    sent: (i32, i32),
    placed: Option<Place>,
    origin: (f32, f32),
    fresh: bool,
    ready: bool,
    cursor: String,
    caret: Option<[f32; 4]>,
    /// What scrolls sideways in the page, in its own coordinates.
    scrollers: Vec<[f32; 4]>,
    /// An island's boxes that scroll up and down, and whether each can go further up and down.
    vscrollers: Vec<([f32; 4], bool, bool)>,
    /// The context last sent to the page.
    told: Option<serde_json::Value>,
    /// Where its window was last told to sit, in screen points.
    framed: Option<[f32; 4]>,
    /// The app's own page, which takes the app's zoom; not a browser tab's.
    page: bool,
    /// The browser host's page it shows, by its id: none for the app's own page.
    browser: Option<String>,
    /// Its last picture stands in its place until it has drawn: read on a thread of its
    /// own, it arrives here (a CGImage, retained) and is put in on the next placing.
    showing_still: bool,
    still_request: Option<u64>,
    /// Its layers are not hosted while its page rests: a host on screen pointing at a
    /// hidden window's layers holds up every frame of the window server.
    host_hidden: bool,
    /// The hole cut in it this frame (the last placing's), and the one cut: placed twice in
    /// a frame (the tab under the floating chat), it is cut once, at the frame's end.
    hole_wanted: Option<(Place, f64)>,
    hole_cut: Option<(Place, f64)>,
    holes_wanted: Vec<ExtraHole>,
    holes_cut: Vec<ExtraHole>,
    /// First frame neither placed nor wanted awake. A continuous read-ahead asks for no timer.
    away: Option<Instant>,
    wanted_awake: bool,
    /// The one page the current switch is waiting for, distinct from read-ahead.
    switching_to: bool,
    /// Demand recorded by the last placement. A deadline can expire it without a display tick.
    last_demand: SightDemand,
    /// A farther swipe candidate remains warm only until the burst of gestures settles.
    wanted_until: Option<Instant>,
    /// Separate from sight: a parked page may remain open for a quick return.
    unused: crate::surface_policy::Unused,
    /// A second host (a composer band or the overlay's widget viewer) places this page.
    shown_elsewhere: bool,
    sight: SurfaceSight,
    touching: bool,
    coasting: bool,
    /// Its page, to a screen reader: the remote element the helper's token makes
    /// (accessibility.rs). It goes with the surface.
    accessible: Option<StrongPtr>,
    /// The window's size last told to the page, for its media queries.
    window: Option<(f32, f32)>,
    /// Where in it the pointer is the page's, in its own points, when not wherever it shows
    /// (the composer surface: its footer, not the transparent column above it).
    takes: Option<Vec<[f32; 4]>>,
    /// What the page said of itself (`Said`): on its layer, so it goes with the page.
    said: Said,
    /// The size the page last said it drew at (`surface.drawn`), in its units as `sent` is:
    /// a frame of the size it is placed at is on screen when the two agree. Only a word for the
    /// state it is in now counts (`epoch`, `revision`).
    drawn: Option<(i32, i32)>,
    /// A sized, non-loading frame for this document, context and size revision.
    painted: Option<(u64, u64, (i32, i32))>,
    /// A parked Agents page changed width. Its old frame must not be stretched
    /// into a different panel. Bound the wait from the *first visible* demand.
    agents_resize: Option<AgentsResize>,
    /// The state the shell last gave the page: rising with each context, carried by every message
    /// for it (helper.rs `set_epoch`), and by the page's word that it drew.
    epoch: u64,
    /// Rising with each size or repaint asked: the page's word names the one it answers.
    revision: u64,
    /// The page's own ground, as it last said (a site's white, an app page's none): under its
    /// layers, so what a late frame does not cover yet is the page's colour, never a hole.
    ground: Option<[f32; 4]>,
    ground_set: Option<[f32; 4]>,
    /// The top fade of the column it lies over, in the window (poses.rs `TopFade`), the fade into
    /// its composer it goes on under (`FootFade`), and as last given its host's mask (the top
    /// fade's zero, the foot, the page's height, in the page's points; past either end for
    /// none): kept on the host, so the clip's own mask (its hole) and its corners are never
    /// touched.
    fade: Option<crate::poses::TopFade>,
    foot: Option<crate::poses::FootFade>,
    fade_set: Option<[f32; 3]>,
    /// The net's episode for it (surface_watch.rs).
    watch: Watch,
    /// The net asked for it to be arranged and shown again at its next placing, as it is.
    rearrange: bool,
    /// Its picture is the clip's contents now (a decoded still arrived).
    still_set: bool,
    /// Since the last `beliefs`: the frames it was placed in, those in which its page showed a
    /// frame of another size than the one placed (a strip of it uncovered, or cut), and those in
    /// which nothing of it showed (neither its page nor its picture): for the checks.
    frames: [u32; 3],
}

impl Layer {
    /// One sizing path for placed pages and pages kept ready out of sight.
    fn resize(&mut self, helper: &Helper, id: &str, size: (f32, f32), zoom: f32, trace: &mut Trace) {
        let units = if self.page { 1. } else { zoom };
        let size = ((size.0 * units).round() as i32, (size.1 * units).round() as i32);
        if size != self.sent && size.0 > 0 && size.1 > 0 {
            self.sent = size;
            self.revision += 1;
            helper.send(&ToHelper::Size { id: id.to_string(), width: size.0 as f32, height: size.1 as f32, revision: self.revision });
            if known(id) {
                self.watch.resized(std::time::Instant::now());
                trace.note(id, What::Sized, size.0, size.1);
            }
        }
    }
}

/// These pages serve the keyboard, dialogs and notices immediately.
fn answers_at_once(id: &str) -> bool {
    crate::column::is_composer_page(id)
        || matches!(id, crate::side::SIDE_COMPOSER | crate::shell::OVERLAY | crate::notch::NOTCH)
}

pub struct Surfaces {
    pub(crate) expired_closes: Vec<(String, u64)>,
    /// Nothing moves (no switch, no Panoramica, no resize): a page resting may wake.
    pub calm: bool,
    /// A transaction is open for this frame's changes (`begin_frame`).
    in_frame: bool,
    /// Where pictures of closed chat surfaces are kept, by surface id: shown in their place
    /// when they open again, until they have drawn.
    stills: std::path::PathBuf,
    pictures: stills::Pictures,
    root: id,
    /// Over everything GPUI draws and over `root`: the window-wide surfaces.
    top: id,
    /// The window's layer's size the top layer was last given.
    top_size: (f64, f64),
    area: (f32, f32, f32, f32),
    /// The height of GPUI's layer the area was last set against, in points.
    area_host: f64,
    layers: HashMap<String, Layer>,
    /// The surface that has the keyboard, and its field as macOS's text input sees it.
    pub focused: Option<String>,
    /// The generation of the page the last focus message went to: with `focused`, what tells
    /// whether a message must go again (a page made again under the same id).
    focused_at: u64,
    /// The generations given so far (`Layer::opened`).
    opened: u64,
    pub text: crate::ime::Text,
    /// A composition ended without the input method: it must let go of its marked text
    /// once nothing in the window is borrowed (`Shell::render` does it).
    pub discard: bool,
    /// The window's zoom: points to a logical pixel, which is a CSS pixel of the app's pages.
    zoom: f32,
    /// The window's size in logical pixels (the app's CSS pixels).
    window: (f32, f32),
    /// The shadow the floating card casts on the tab under it (`shadow`): its layer, the layer
    /// that casts it, and whether this frame cast it.
    shadow: Option<(usize, usize, bool)>,
    /// What happened to the surfaces lately, for the log when something goes wrong.
    pub trace: Trace,
    /// How often each surface was opened lately: one opened again and again is left alone for a
    /// while (surface_watch.rs `Opens`).
    opens: Opens,
    preview: Option<(String, u64)>,
    /// Which row has each tab's surface for this frame, among the chats not in front
    /// (shell.rs `surface_row`): the first that asked. Forgotten when the next frame begins.
    claimed: HashMap<String, cadrega_core_client::WorkspaceTab>,
    /// The tests' way to see every decision: no surface is held back (`test_unbraked`).
    #[cfg(test)]
    unbraked: bool,
    /// A synchronous helper for the main-line tab comparison: every clean close acknowledged
    /// immediately. Tests of delayed replies use the normal socket and answer explicitly.
    #[cfg(test)]
    immediate_close_ack: bool,
}

/// Whether a layer is a page the helper holds (not a second host of one, nor the pointer over
/// a tab): only those are sized, said drawn, and watched.
fn known(id: &str) -> bool {
    !id.contains('~')
}

/// What the net did in a look (`Surfaces::watch`): when to look again, and whether it acted on
/// a page for the second time or more, for the window to tell the helper its sight again.
#[derive(Debug, Default)]
pub struct Looked {
    pub next: Option<std::time::Duration>,
    pub insisted: bool,
    pub reopen: Vec<String>,
}

impl Surfaces {
    pub fn new() -> Self {
        // A run's stills are in its own content folder in the data folder (installation.rs
        // `content_folder`), made new for it: nothing of another run's is ever there. Without one
        // (a run that holds no lock), none is kept. The unit tests keep none, and make no folder.
        #[cfg(not(test))]
        let stills = crate::installation::content_subfolder("stills").unwrap_or_default();
        #[cfg(test)]
        let stills = std::path::PathBuf::new();
        Self { expired_closes: Vec::new(), calm: true, in_frame: false, stills, pictures: Default::default(), root: nil, top: nil, top_size: (0., 0.), area: (0., 0., 0., 0.), area_host: 0., layers: HashMap::new(), focused: None, focused_at: 0, opened: 0, text: Default::default(), discard: false, zoom: 1., window: (0., 0.), shadow: None, trace: Trace::new(), opens: Opens::default(), preview: None, claimed: HashMap::new(), #[cfg(test)] unbraked: false, #[cfg(test)] immediate_close_ack: false }
    }

    pub fn zoom(&self) -> f32 {
        self.zoom
    }

    /// The window's zoom changed: every layer is placed again, in points, and every browser
    /// tab sized again in its own.
    pub fn set_zoom(&mut self, zoom: f32) {
        if zoom == self.zoom {
            return;
        }
        self.zoom = zoom;
        self.area = (0., 0., 0., 0.);
        for layer in self.layers.values_mut() {
            layer.placed = None;
            layer.sent = (0, 0);
            layer.framed = None;
        }
    }

    /// The window's size, which each app page answers its media queries for (surfaces/media.ts).
    pub fn set_window(&mut self, width: f32, height: f32) {
        self.window = (width.round(), height.round());
    }

    /// How many of its page's units a logical pixel is: one CSS pixel for the app's pages,
    /// the zoom in points for a browser tab's.
    fn units(&self, id: &str) -> f32 {
        if self.layers.get(id).is_some_and(|l| l.page) { 1. } else { self.zoom }
    }

    pub fn has(&self, id: &str) -> bool {
        self.layers.get(id).is_some_and(|l| !l.close.pending())
    }

    /// Whether a surface is one of the app's own pages, which take the app's zoom.
    pub fn is_page(&self, id: &str) -> bool {
        self.layers.get(id).is_some_and(|l| l.page)
    }

    /// Whether the page rests (its window hidden, its frames stopped: `rest`).
    pub fn is_resting(&self, id: &str) -> bool {
        self.layers.get(id).is_some_and(|l| l.sight == SurfaceSight::Away)
    }

    /// A page's generation (`Layer::opened`), if it is there.
    pub fn generation(&self, id: &str) -> Option<u64> {
        self.layers.get(id).filter(|l| !l.close.pending()).map(|l| l.opened)
    }

    /// The band generation in the context this physical page was actually told, even without keys.
    pub(crate) fn told_band_generation(&self, id: &str) -> Option<u64> {
        self.layers.get(id)?.told.as_ref()?.get("composer")?.get("bandGeneration")?.as_u64()
    }

    /// A page as the keyboard's owner is worked out from (keyboard.rs): its generation, ready
    /// (its context there), placed in the last frame.
    pub fn page(&self, id: &str) -> Option<crate::keyboard::Page> {
        self.layers.get(id).filter(|l| !l.close.pending()).map(|l| crate::keyboard::Page { generation: l.opened, ready: l.ready && l.context != 0, placed: l.placed.is_some() })
    }

    pub fn is_ready(&self, id: &str) -> bool {
        self.layers.get(id).is_some_and(|l| !l.close.pending() && l.ready && l.context != 0)
    }

    pub fn cursor(&self, id: &str) -> Option<&str> {
        self.layers.get(id).map(|l| l.cursor.as_str()).filter(|c| !c.is_empty())
    }

    /// Whether a surface may be opened now: not one opened again and again in a burst
    /// (surface_watch.rs `Opens`), whatever asks for it. Said once each time it begins; a look is
    /// asked for when it may be opened again (`watch`).
    fn may_open(&mut self, id: &str) -> bool {
        #[cfg(test)]
        if self.unbraked {
            return true;
        }
        let now = std::time::Instant::now();
        match self.opens.ask(id, now) {
            Ask::Open => true,
            Ask::Held { until, first } => {
                if let Some((opens, within)) = first {
                    let (within, wait) = (within.as_millis().min(i32::MAX as u128) as i32, until.saturating_duration_since(now).as_millis().min(i32::MAX as u128) as i32);
                    self.trace.note(id, What::Refrained, opens as i32, wait);
                    self.trace.say(|| format!("Shell: {id} was opened {opens} times in {within} ms; it is not opened again for {wait} ms"));
                }
                false
            }
        }
    }

    /// The person pressed a key or a button in the window: the surfaces opened for it are not
    /// held as a burst (surface_watch.rs `Opens::acted`).
    pub fn acted(&mut self) {
        self.opens.acted(std::time::Instant::now());
    }

    /// Opens a renderer surface with layout area. The local lazy helper queues it until ready.
    /// Paired pages wait for their own admitted helper. Frequent reopens use `may_open`.
    pub fn open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32)) {
        if self.layers.contains_key(id) || !helper.accepts_open(id) {
            return;
        }
        // Rounded as every later size is, so the page's word on what it drew matches.
        let sent = (size.0.round() as i32, size.1.round() as i32);
        if sent.0 <= 0 || sent.1 <= 0 || !self.may_open(id) {
            return;
        }
        self.opened += 1;
        self.layers.insert(id.to_string(), Layer { sent, page: true, opened: self.opened, ..Default::default() });
        self.trace.note(id, What::Opened, sent.0, sent.1);
        helper.set_epoch(id, 0);
        helper.send(&ToHelper::Open { id: id.to_string(), query, width: sent.0 as f32, height: sent.1 as f32 });
    }

    /// Whether this request can be served, including a page waiting for its old close receipt.
    pub fn try_open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32)) -> bool {
        self.open(helper, id, query, size);
        self.layers.contains_key(id) && helper.accepts_open(id)
    }

    /// Shows a browser tab's page as a surface.
    /// `url` opens the page there if the browser host does not have it open (after a restart).
    pub fn open_browser(&mut self, helper: &Helper, id: &str, tab_id: &str, conversation_id: &str, url: Option<String>, size: (f32, f32)) {
        if self.layers.contains_key(id) || !helper.accepts_open(id) {
            return;
        }
        let sent = ((size.0 * self.zoom).round() as i32, (size.1 * self.zoom).round() as i32);
        if sent.0 <= 0 || sent.1 <= 0 || !self.may_open(id) {
            return;
        }
        self.opened += 1;
        self.layers.insert(id.to_string(), Layer { sent, opened: self.opened, browser: Some(tab_id.to_string()), ..Default::default() });
        self.trace.note(id, What::Opened, sent.0, sent.1);
        helper.set_epoch(id, 0);
        helper.send(&ToHelper::Browser {
            id: id.to_string(),
            tab_id: tab_id.to_string(),
            conversation_id: conversation_id.to_string(),
            url,
            width: sent.0 as f32,
            height: sent.1 as f32,
        });
    }

    /// What an open surface shows: the browser host's page by its id, or none for the app's
    /// own page; nothing when it is not open.
    pub fn browser_of(&self, id: &str) -> Option<Option<&str>> {
        self.layers.get(id).filter(|l| !l.close.pending()).map(|l| l.browser.as_deref())
    }

    /// Whether a closed surface's last picture is kept, to stand in its place.
    pub fn has_still(&self, id: &str) -> bool {
        !crate::remote_tab::is_browser(id) && !self.stills.as_os_str().is_empty() && self.still_path(id).exists()
    }

    pub fn decoded_stills(&mut self) -> futures::channel::mpsc::UnboundedReceiver<stills::Decoded> {
        self.pictures.listen()
    }

    /// Only acknowledgements for this run's own stills may warm the first-frame thumbnails.
    pub fn captured_still(&mut self, id: &str, path: &str) {
        if !self.stills.as_os_str().is_empty() && !crate::remote_tab::is_browser(id) && self.still_path(id) == std::path::Path::new(path) {
            self.pictures.capture(id, std::path::Path::new(path));
        }
    }

    /// The image holds a unique request number. A late decode cannot paint a new generation
    /// or replace a page that has already drawn. Only a currently placed clip needs a frame.
    pub fn decoded_still(&mut self, decoded: stills::Decoded) -> bool {
        let layer = self.layers.get_mut(&decoded.id).filter(|l| l.showing_still && l.clip.is_some());
        if layer.as_ref().is_some_and(|l| l.still_request == Some(decoded.ticket)) {
            let layer = layer.unwrap();
            layer.still_request = None;
            put_still(layer, &decoded.image);
            return layer.placed.is_some();
        }
        let Some(image) = self.pictures.store(decoded) else { return false };
        if let Some(layer) = layer.filter(|l| !l.still_set) {
            put_still(layer, image);
            return layer.placed.is_some();
        }
        false
    }

    fn still_path(&self, id: &str) -> std::path::PathBuf {
        self.stills.join(format!("{}.png", id.replace([':', '#', '/'], "_")))
    }

    /// Closes a surface, keeping its picture first: the helper runs one surface's messages
    /// in order, so the picture is taken before the page goes.
    pub fn close_keeping_still(&mut self, helper: &Helper, id: &str) {
        self.close_keeping_still_at(helper, id, Instant::now());
    }

    fn close_keeping_still_at(&mut self, helper: &Helper, id: &str, now: Instant) {
        if self.layers.get(id).is_none_or(|l| l.close != Close::Open) { return; }
        // Only to a destination the rule allows (installation.rs `destination`): without a folder
        // of its own, no picture is kept.
        if self.is_ready(id) && !crate::remote_tab::is_browser(id)
            && let Some(to) = crate::installation::destination(&self.still_path(id))
        {
            helper.send(&ToHelper::Capture { id: id.to_string(), path: to.path, folder: to.folder });
        }
        self.close_at(helper, id, now);
    }

    pub fn mark_tab_home(&mut self, id: &str) {
        if let Some(layer) = self.layers.get_mut(id).filter(|l| l.page && l.close == Close::Open) {
            layer.empty_tab_home = true;
        }
    }

    /// Hand a disposable home back before its site takes the same logical slot. If an
    /// ordinary close is already in flight, identify the replacement on the original wire.
    pub fn replace_tab_home(&mut self, helper: &Helper, id: &str) {
        let Some(layer) = self.layers.get_mut(id).filter(|l| l.empty_tab_home && !l.replacing_home) else { return };
        layer.replacing_home = true;
        if layer.close.pending() {
            helper.send(&ToHelper::CloseHome { id: id.into(), replace_home: true });
        } else {
            layer.close = Close::Open;
            self.close_keeping_still(helper, id);
        }
    }

    /// Read-ahead and the Panoramica protect a tab's page without making its chat current.
    /// Keep measuring from the departure, even if the protection outlasts the grace.
    pub fn keep_tab(&mut self, id: &str, in_front: bool, now: Instant) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.unused.deadline(in_front, now, Duration::ZERO);
        }
    }

    /// Release an unused page once. A keyboard owner keeps its document; any real input
    /// routed since dismissal extends the return window. An absent page arms nothing.
    pub fn close_unused(&mut self, helper: &Helper, id: &str, used: bool, now: Instant, delay: Duration, last_input: Option<Instant>) -> Option<Instant> {
        let layer = self.layers.get_mut(id)?;
        let retry = match layer.close {
            Close::RetryAt(_) if used => { layer.close = Close::Open; None }
            Close::RetryAt(at) => Some(at),
            Close::Open => None,
            _ => return None,
        };
        let mut due = layer.unused.deadline(used, now, delay)?;
        if let Some(at) = retry { due = due.max(at); }
        if self.focused.as_deref() == Some(id) { return None; }
        if let Some(input) = last_input { due = due.max(input + delay); }
        if due > now { return Some(due); }
        layer.close = Close::Open;
        self.close_keeping_still_at(helper, id, now);
        None
    }

    pub fn close(&mut self, helper: &Helper, id: &str) {
        self.close_at(helper, id, Instant::now());
    }

    fn close_at(&mut self, helper: &Helper, id: &str, now: Instant) {
        let Some(layer) = self.layers.get(id).filter(|l| l.close == Close::Open) else { return };
        // Browser views return synchronously to their host; the viewer and visual islands have
        // their own reserved pool/ACK. Every other app page goes through the helper's settle.
        let settles = layer.page && !crate::column::is_composer_page(id) && id != crate::side::SIDE_COMPOSER
            && id != crate::timeline::islands::VIEWER_SURFACE &&
            (!id.starts_with("island:") || id == crate::timeline::islands::DIFF_SURFACE || id.starts_with("island:edit:"));
        let awaiting = settles.then(|| helper.generation(id)).flatten();
        if known(id) { self.trace.note(id, What::Closed, 0, 0); }
        if self.focused.as_deref() == Some(id) { self.focus(helper, None); }
        self.drop_echo(id);
        self.drop_layer(&pointer_id(id));
        if let Some(generation) = awaiting {
            self.layers.get_mut(id).unwrap().close = Close::Awaiting { generation, until: now + CLOSE_ACK_GUARD };
        } else {
            self.drop_layer(id);
        }
        if self.layers.get(id).is_some_and(|l| l.replacing_home) {
            helper.send(&ToHelper::CloseHome { id: id.into(), replace_home: true });
        } else {
            helper.send(&ToHelper::Close { id: id.into() });
        }
        #[cfg(test)]
        if self.immediate_close_ack && let Some(generation) = awaiting {
            assert!(self.closed(&format!("{id}#{generation}")));
        }
    }

    /// A new explicit close by the person may settle a previously kept editor again.
    pub fn close_tab(&mut self, helper: &Helper, id: &str) {
        if let Some(layer) = self.layers.get_mut(id).filter(|l| matches!(l.close, Close::Kept | Close::Unconfirmed(_))) { layer.close = Close::Open; }
        self.close(helper, id);
    }

    pub fn pending_close(&self, id: &str) -> Option<u64> {
        match self.layers.get(id)?.close { Close::Awaiting { generation, .. } => Some(generation), _ => None }
    }

    pub fn closing_generation(&self, id: &str) -> Option<u64> { self.layers.get(id)?.close.generation() }

    pub fn next_close_guard(&self) -> Option<Instant> {
        self.layers.values().filter_map(|l| match l.close { Close::Awaiting { until, .. } => Some(until), _ => None }).min()
    }

    /// The helper already checked and unwrapped the generation of surface.kept. Retain its
    /// original context, layer host, keyboard generation and last drawn state. Background
    /// expiry must not repeat a refused save on every frame.
    #[cfg(test)]
    pub fn kept(&mut self, id: &str) -> bool { self.kept_at(id, Instant::now()) }

    pub fn kept_at(&mut self, id: &str, now: Instant) -> bool {
        let Some(layer) = self.layers.get_mut(id).filter(|l| l.close.generation().is_some()) else { return false };
        // A preceding ordinary close may refuse before the explicit home replacement
        // acknowledges. Only the definitive release allows the site to open.
        if layer.replacing_home { return false; }
        layer.close = if matches!(id, crate::keyboard::SETTINGS | crate::timeline::islands::DIFF_SURFACE) {
            Close::RetryAt(now + crate::surface_policy::policy().settings_away)
        } else { Close::Kept };
        true
    }

    /// Unlike kept, a confirmed close names the raw wire id (also used by the island pool).
    pub fn closed(&mut self, wire: &str) -> bool {
        let Some((id, generation)) = wire.rsplit_once('#') else { return false };
        if self.closing_generation(id).is_none_or(|g| generation.parse::<u64>() != Ok(g)) { return false; }
        self.drop_echo(id);
        self.drop_layer(&pointer_id(id));
        self.drop_layer(id);
        true
    }

    pub fn ids(&self) -> impl Iterator<Item = &String> {
        self.layers.iter().filter(|(_, l)| !l.close.pending()).map(|(id, _)| id)
    }

    // What the helper says.

    pub fn layers(&mut self, id: &str, context: u32) {
        self.trace.note(id, What::Layers, context as i32, 0);
        for id in [id.to_string(), echo_id(id)] {
            let Some(layer) = self.layers.get_mut(&id) else { continue };
            layer.context = context;
            if let Some(host) = layer.host {
                transaction(|| unsafe {
                    let _: () = msg_send![host as id, setContextId: context];
                });
            }
        }
    }

    /// The layers to host over a browser tab's page (`surface.overlay`): the agent's pointer. 0 takes them away.
    pub fn overlay(&mut self, id: &str, context: u32) {
        let Some(layer) = self.layers.get_mut(id) else { return };
        layer.overlay_context = context;
        let pointer = pointer_id(id);
        if context == 0 {
            self.drop_layer(&pointer);
        } else if let Some(layer) = self.layers.get_mut(&pointer) {
            layer.context = context;
            if let Some(host) = layer.host {
                transaction(|| unsafe {
                    let _: () = msg_send![host as id, setContextId: context];
                });
            }
        }
    }

    pub fn ready(&mut self, helper: &Helper, id: &str) {
        // A new document or a thaw may have missed the last placement. Replay even if unchanged.
        if let Some(layer) = self.layers.get(id) {
            helper.send(&ToHelper::SurfaceSight { id: id.into(), sight: layer.sight });
        }
        self.trace.note(id, What::Ready, 0, 0);
        for id in [id.to_string(), echo_id(id)] {
            if let Some(layer) = self.layers.get_mut(&id) {
                layer.ready = layer.sight != SurfaceSight::Away;
            }
        }
    }

    /// The page went away (its renderer crashed or was killed): it is opened again when
    /// next placed.
    pub fn gone(&mut self, id: &str) {
        self.trace.note(id, What::Gone, 0, 0);
        // Its keyboard goes with it: the page made again is told it has it anew (Shell's
        // settle_keyboard, once it is ready), never assumed to know.
        if self.focused.as_deref() == Some(id) {
            self.focused = None;
            self.focused_at = 0;
            self.discard |= self.text.composing();
            self.text.reset();
        }
        self.drop_echo(id);
        self.drop_layer(&pointer_id(id));
        if let Some(layer) = self.layers.remove(id) {
            if let Some(clip) = layer.clip {
                transaction(|| unsafe {
                    let _: () = msg_send![clip as id, removeFromSuperlayer];
                });
            }
        }
    }

    /// Only the pages of this Mac's lost helper are gone. A paired Computer's helper still
    /// owns its pages, including any editor whose close it refused.
    pub fn reset_local(&mut self, helper: &Helper) {
        let lost: Vec<_> = self.layers.keys().filter(|id| known(id) && helper.other_for(id).is_none() && !helper.opened_after_loss(id)).cloned().collect();
        for id in lost { self.gone(&id); }
    }

    /// The page drew at a size, in its units (`surface.drawn`), in the state named by `epoch` and
    /// `revision`: a word for an earlier state (a probe begun before the last context or size)
    /// certifies nothing, so the net still sees a page that has not drawn the state it is in.
    /// `size` None: a page still loading, which cannot be checked and is taken at its word, its
    /// ground not known yet (what is under it stays). A page that answered with no ground is
    /// clear now (a chat gone floating, a translucent theme): the colour under it goes.
    pub fn drawn(&mut self, id: &str, size: Option<(f32, f32)>, ground: Option<[f32; 4]>, epoch: u64, revision: u64) {
        let Some(layer) = self.layers.get_mut(id) else { return };
        if (epoch, revision) != (layer.epoch, layer.revision) {
            self.trace.note(id, What::Stale, epoch.min(i32::MAX as u64) as i32, revision.min(i32::MAX as u64) as i32);
            return;
        }
        let size = size.map(|(w, h)| (w.round() as i32, h.round() as i32));
        layer.drawn = Some(size.unwrap_or(layer.sent));
        layer.painted = size.map(|size| (epoch, revision, size));
        if size.is_some() {
            layer.ground = ground;
        }
        let (a, b) = size.unwrap_or((-1, -1));
        self.trace.note(id, What::Drawn, a, b);
    }

    /// The helper held a message for a surface behind another for so long (its queue).
    pub fn held(&mut self, id: &str, ms: u32) {
        self.trace.note(id, What::Held, ms as i32, 0);
    }

    /// The helper saw a state of this surface's that should never last: said, and the traces
    /// written to the log (within the dumps' own limits).
    pub fn anomaly(&mut self, id: &str, what: &str) {
        self.trace.say(|| format!("Shell: {id}: {what}"));
        if self.trace.may_dump(std::time::Instant::now()) {
            eprint!("{}", self.trace.dump(&format!("{id}: {what}")));
        }
    }

    pub fn set_cursor(&mut self, id: &str, cursor: String) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.cursor = cursor;
        }
    }

    pub fn set_caret(&mut self, id: &str, rect: Option<[f32; 4]>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.caret = rect;
        }
    }

    /// Its page's element for a screen reader, made from the helper's token.
    pub fn set_accessible(&mut self, id: &str, element: Option<StrongPtr>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.accessible = element;
        }
    }

    pub fn accessible(&self, id: &str) -> Option<&StrongPtr> {
        self.layers.get(id).and_then(|l| l.accessible.as_ref())
    }

    // Placing, frame by frame.

    fn root(&mut self, view: id) -> id {
        if self.root == nil {
            unsafe {
                let host: id = msg_send![view, layer];
                let root: id = msg_send![class!(CALayer), layer];
                let _: () = msg_send![root, setGeometryFlipped: YES];
                let _: () = msg_send![root, setAnchorPoint: NSPoint::new(0., 0.)];
                let _: () = msg_send![root, setMasksToBounds: YES];
                let _: () = msg_send![host, addSublayer: root];
                self.root = root;
                let top: id = msg_send![class!(CALayer), layer];
                let _: () = msg_send![top, setGeometryFlipped: YES];
                let bounds: NSRect = msg_send![host, bounds];
                let _: () = msg_send![top, setFrame: bounds];
                // kCALayerWidthSizable | kCALayerHeightSizable
                let _: () = msg_send![top, setAutoresizingMask: 2u32 | 16u32];
                let _: () = msg_send![host, addSublayer: top];
                self.top = top;
            }
        }
        self.root
    }

    /// The part of the window surfaces may show in, for this frame.
    pub fn area(&mut self, view: id, area: (f32, f32, f32, f32)) {
        let root = self.root(view);
        // GPUI's layer is not flipped: its y counts from the window's bottom, so the area's
        // top is the layer's height less the area's bottom. Set at the area's y, it sat the
        // window's bottom margin lower than the shell places its pages.
        let host_h: f64 = unsafe {
            let host: id = msg_send![view, layer];
            let bounds: NSRect = msg_send![host, bounds];
            bounds.size.height
        };
        // The layer over everything (Settings, the overlay) is the window's size, set here as
        // the area's root is rather than left to autoresizing.
        let host_size: (f64, f64) = unsafe {
            let host: id = msg_send![view, layer];
            let bounds: NSRect = msg_send![host, bounds];
            (bounds.size.width, bounds.size.height)
        };
        if self.top != nil && self.top_size != host_size {
            self.top_size = host_size;
            let top = self.top;
            transaction(|| unsafe {
                let _: () = msg_send![top, setFrame: NSRect::new(NSPoint::new(0., 0.), NSSize::new(host_size.0, host_size.1))];
            });
        }
        if self.area != area || self.area_host != host_h {
            self.area = area;
            self.area_host = host_h;
            let z = self.zoom as f64;
            let bottom = host_h - (area.1 as f64 + area.3 as f64) * z;
            transaction(|| unsafe {
                let _: () = msg_send![root, setBounds: NSRect::new(NSPoint::new(0., 0.), NSSize::new(area.2 as f64 * z, area.3 as f64 * z))];
                let _: () = msg_send![root, setPosition: NSPoint::new(area.0 as f64 * z, bottom)];
            });
        }
    }

    /// A surface out of sight that may be shown any moment (a tab or a chat read ahead of a
    /// swipe, an active chat): asked every frame it is wanted, it does not rest meanwhile, and
    /// one resting wakes once nothing moves, as `place` wakes it. No longer asked, it rests
    /// `after` later, as one that left the screen.
    pub fn keep_awake(&mut self, id: &str) {
        if let Some(layer) = self.layers.get_mut(id) { layer.wanted_awake = true; }
    }

    /// Resize the existing list in the background when a sibling tab goes full
    /// or back. No new document, no recurring wake and no debounce on clicks.
    pub(crate) fn prepare_agents(&mut self, helper: &Helper, id: &str, size: (f32, f32), showing: bool, now: Instant) -> bool {
        let Some(layer) = self.layers.get_mut(id) else { return true };
        if !layer.page || layer.placed.is_some() {
            layer.agents_resize = None;
            return true;
        }
        let before = layer.sent;
        layer.resize(helper, id, size, self.zoom, &mut self.trace);
        if before != layer.sent {
            layer.wanted_awake = true;
            layer.agents_resize = Some(AgentsResize::Parked);
        }
        let Some(resize) = layer.agents_resize else { return true };
        if layer.painted == Some((layer.epoch, layer.revision, layer.sent)) {
            layer.agents_resize = None;
            return true;
        }
        if !showing { return false; }
        let started = match resize {
            AgentsResize::Parked => {
                layer.agents_resize = Some(AgentsResize::Returning(now));
                now
            }
            AgentsResize::Returning(since) => since,
        };
        if now.duration_since(started) >= Duration::from_millis(250) {
            layer.agents_resize = None;
            return true;
        }
        // Let Chromium render at full priority, but keep the old layer off screen
        // and out of hit testing until a *sized* draw for this revision arrives.
        layer.shown_elsewhere = true;
        layer.switching_to = true;
        false
    }

    pub(crate) fn prepare_switch(&mut self, helper: &Helper, id: &str, size: (f32, f32)) {
        self.resize(helper, id, size);
        if let Some(layer) = self.layers.get_mut(id) {
            layer.wanted_awake = true;
            layer.switching_to = true;
        }
    }

    pub fn read_ahead(&mut self, id: &str, until: Option<Instant>) {
        if let Some(at) = until {
            if let Some(layer) = self.layers.get_mut(id) {
                layer.wanted_until = Some(layer.wanted_until.map_or(at, |old| old.max(at)));
            }
        } else { self.keep_awake(id); }
    }

    pub fn shown_elsewhere(&mut self, id: &str) {
        if let Some(layer) = self.layers.get_mut(id) { layer.shown_elsewhere = true; }
    }

    /// Puts a surface where this frame has it; its size goes to Chromium when it changes. A browser
    /// tab with layers to host over its page (the agent's pointer) has them placed with it, just above.
    pub fn place(&mut self, view: id, helper: &Helper, id: &str, place: Place) {
        let overlay = self.layers.get(id).filter(|l| l.browser.is_some()).map_or(0, |l| l.overlay_context);
        self.place_layer(view, helper, id, place);
        if overlay != 0 {
            let pointer = pointer_id(id);
            // Not a page the helper knows: its size is never sent (`sent` is its size already: a
            // page's units are its points), and its page alone owns the sight level.
            self.layers.entry(pointer.clone()).or_insert_with(|| Layer { page: true, ready: true, ..Default::default() });
            let window = self.window;
            let layer = self.layers.get_mut(&pointer).unwrap();
            layer.context = overlay;
            layer.ready = true;
            layer.sent = (place.size.0.round() as i32, place.size.1.round() as i32);
            layer.window = Some(window);
            self.place_layer(view, helper, &pointer, Place { z: place.z + 0.01, ..place });
        }
    }

    /// Attach extra cutout holes to a surface placed this frame (cleared on every `place`).
    /// Applied to a browser tab's pointer overlay layer as well so both share one mask.
    pub fn set_extra_holes(&mut self, id: &str, holes: Vec<ExtraHole>) {
        let holes: Vec<ExtraHole> = holes.into_iter().filter(ExtraHole::finite).collect();
        let overlay = self.layers.get(id).filter(|l| l.browser.is_some()).map_or(0, |l| l.overlay_context);
        if let Some(layer) = self.layers.get_mut(id) {
            layer.holes_wanted = holes.clone();
        }
        if overlay != 0 {
            if let Some(layer) = self.layers.get_mut(&pointer_id(id)) {
                layer.holes_wanted = holes;
            }
        }
    }

    fn place_layer(&mut self, view: id, helper: &Helper, id: &str, mut place: Place) {
        // A place that is not one (a motion dividing by a width of nothing) is no place: the
        // surface is out of sight this frame, as one the frame did not place.
        if !place.finite() {
            return;
        }
        // A window's own picture leaves out remote layers drawn untransformed, and keeps
        // transformed ones; checks that need to see the pages scale them by a hair.
        if crate::switches::shell_picture().is_some() {
            place.scale *= crate::switches::shell_picture().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.9999);
            place.radius = place.radius.max(0.5);
        }
        let root = self.root(view);
        let (parent, origin) = if place.top { (self.top, (0., 0.)) } else { (root, (self.area.0, self.area.1)) };
        let zoom = self.zoom;
        let Some(layer) = self.layers.get_mut(id) else { return };
        let trace = &mut self.trace;
        if layer.clip.is_none() {
            unsafe {
                let scale: f64 = msg_send![root, contentsScale];
                let clip: id = msg_send![class!(CALayer), layer];
                let _: () = msg_send![clip, setAnchorPoint: NSPoint::new(0., 0.)];
                let _: () = msg_send![clip, setMasksToBounds: YES];
                let _: () = msg_send![clip, setContentsScale: scale];
                let host: id = msg_send![class!(CALayerHost), layer];
                let _: () = msg_send![host, setAnchorPoint: NSPoint::new(0., 0.)];
                let _: () = msg_send![host, setPosition: NSPoint::new(0., 0.)];
                if layer.context != 0 {
                    let _: () = msg_send![host, setContextId: layer.context];
                }
                let _: () = msg_send![clip, addSublayer: host];
                let _: () = msg_send![clip, setHidden: YES];
                let _: () = msg_send![parent, addSublayer: clip];
                layer.clip = Some(clip as usize);
                layer.host = Some(host as usize);
            }
        }
        layer.fresh = true;
        layer.hole_wanted = Some((place, zoom as f64));
        layer.holes_wanted.clear();
        // Until the page has drawn, its last picture stands in its place, if there is one.
        let wants_still = layer.close.pending() || !(layer.ready && layer.context != 0);
        if wants_still != layer.showing_still {
            layer.showing_still = wants_still;
            layer.still_request = None;
            if known(id) {
                trace.note(id, What::Still, wants_still as i32, 0);
            }
            let clip = layer.clip.unwrap() as id;
            layer.still_set = false;
            transaction(|| unsafe {
                let _: () = msg_send![clip, setContents: nil];
            });
            if wants_still && !self.stills.as_os_str().is_empty() && !crate::remote_tab::is_browser(id) {
                // A recently captured thumbnail goes directly into this frame. The full-size
                // still is decoded off the window thread and wakes it on completion.
                #[cfg(feature = "frame-probe")]
                let clock = crate::sidebar::timing::surfaces::start();
                let thumbnail = self.pictures.thumbnail(id);
                #[cfg(feature = "frame-probe")]
                let hit = thumbnail.is_some();
                if let Some(image) = thumbnail { put_still(layer, image); }
                let path = self.stills.join(format!("{}.png", id.replace([':', '#', '/'], "_")));
                let pixels = (place.size.0.max(place.size.1) * place.scale * zoom * 2.).ceil() as usize;
                layer.still_request = self.pictures.read(id, &path, pixels);
                #[cfg(feature = "frame-probe")]
                crate::sidebar::timing::surfaces::picture(clock, hit, layer.still_request.is_some());
            }
        }
        // Hosted again once the page that woke has drawn; its picture stands in until then.
        let unhosted = layer.close.pending() || layer.sight == SurfaceSight::Away || !layer.ready && layer.host_hidden;
        if unhosted != layer.host_hidden {
            layer.host_hidden = unhosted;
            if known(id) {
                trace.note(id, What::Hosted, !unhosted as i32, 0);
            }
            if crate::switches::shell_debug().is_some() {
                eprintln!("surface {id}: {}", if unhosted { "unhosted, its picture shown" } else { "hosted again" });
            }
            let host = layer.host.unwrap() as id;
            transaction(|| unsafe {
                let _: () = msg_send![host, setHidden: if unhosted { YES } else { NO }];
            });
        }
        let rearrange = std::mem::take(&mut layer.rearrange);
        if layer.placed != Some(place) || layer.origin != origin || rearrange {
            let shown = layer.placed.is_some() && !rearrange;
            layer.placed = Some(place);
            layer.origin = origin;
            let (clip, host) = (layer.clip.unwrap() as id, layer.host.unwrap() as id);
            arrange(clip, host, &place, origin, zoom, !shown);
            if !shown && known(id) {
                let (_, _, w, h) = place.shown();
                trace.note(id, What::Shown, w.round() as i32, h.round() as i32);
            }
        }
        // The column's top fade over what shows of it (an island scrolled under the header, a
        // chat's page under its fade), and the fade into the composer (an island going on under
        // it), in this placing's own transaction: it moves with it.
        let (top, foot) = (layer.fade.take(), layer.foot.take());
        let fade = fade_on_host(top.as_ref(), foot.as_ref(), &place);
        if fade != layer.fade_set {
            layer.fade_set = fade;
            let host = layer.host.unwrap() as id;
            transaction(|| unsafe { set_fade(host, fade) });
        }
        // The page's own ground under its layers: where a frame late for a new size does not
        // reach yet (a divider dragged, the panel opened) or a page between two contexts shows
        // nothing, its colour shows, not what lies under the page (docs/shell.md, "Surfaces that
        // must show").
        if layer.ground != layer.ground_set {
            layer.ground_set = layer.ground;
            let clip = layer.clip.unwrap() as id;
            transaction(|| unsafe { set_ground(clip, layer.ground) });
        }
        // An app page answers its media queries for the window, as in the app's one page.
        if layer.page && self.window.0 > 0. && layer.window != Some(self.window) {
            layer.window = Some(self.window);
            // A context like any other: a state of its own, and a frame of it awaited.
            if known(id) {
                layer.epoch += 1;
                layer.drawn = None;
                helper.set_epoch(id, layer.epoch);
            }
            helper.send(&ToHelper::Context { id: id.to_string(), context: serde_json::json!({ "window": [self.window.0, self.window.1] }) });
        }
        layer.resize(helper, id, place.size, zoom, trace);
    }

    /// The net (surface_watch.rs), once a frame after `hide_unplaced`, and again when a wait it
    /// asked for is over. Each page the helper holds that should show (placed this frame, not
    /// faded out, not resting) and has shown no frame of the size it was placed at (its first
    /// frame, its context, its word that it drew at `sent`) for `LATE` gets, on the shell's side,
    /// its layers arranged again and its host told its context again, and on the helper's its
    /// size and a repaint (`surface.repaint`): a few times, each wait twice the last. Cheap while
    /// all is well: a few comparisons a page, nothing sent, nothing made.
    pub fn watch(&mut self, helper: &Helper) -> Looked {
        let now = std::time::Instant::now();
        let mut looked = Looked::default();
        let mut anomaly: Option<String> = None;
        let soonest = |a: Option<std::time::Duration>, b: Option<std::time::Duration>| match (a, b) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let trace = &mut self.trace;
        for (id, layer) in self.layers.iter_mut() {
            if !known(id) {
                continue;
            }
            let due = layer.placed.is_some_and(|p| p.opacity > 0.01) && !layer.close.pending() && layer.sight != SurfaceSight::Away;
            let composer = crate::column::is_composer_page(id) || id == crate::side::SIDE_COMPOSER;
            // A loading acknowledgement cannot prove an editor has drawn.
            let sound = layer.ready && layer.context != 0 && layer.drawn == Some(layer.sent)
                && (!composer || layer.painted == Some((layer.epoch, layer.revision, layer.sent)));
            if layer.placed.is_some_and(|p| p.opacity > 0.01) {
                let live = layer.ready && layer.context != 0 && !layer.host_hidden;
                layer.frames[0] += 1;
                layer.frames[1] += (live && layer.drawn.is_some_and(|d| d != layer.sent)) as u32;
                layer.frames[2] += (!live && !layer.still_set) as u32;
            }
            let ms = |w: &Watch| w.lasted(now).map_or(0, |d| d.as_millis().min(i32::MAX as u128) as i32);
            match layer.watch.step(now, due, sound) {
                Verdict::Fine => {}
                Verdict::Wait(next) => looked.next = soonest(looked.next, next),
                Verdict::Act(tries, next) if crate::switches::surface_net() == Some("0") => {
                    // Watching only: said once, at the first try, and timed on.
                    looked.next = soonest(looked.next, Some(next));
                    if tries == 1 {
                        let lasted = ms(&layer.watch);
                        trace.note(id, What::Acted, 0, lasted);
                        let (sent, ready, context, drawn, hosted) = (layer.sent, layer.ready, layer.context, layer.drawn, !layer.host_hidden);
                        trace.say(|| format!("Shell: {id} has shown no frame of its size {}x{} for {lasted} ms (ready {ready}, context {context}, drawn {drawn:?}, hosted {hosted}); the net is off", sent.0, sent.1));
                    }
                }
                Verdict::Act(tries, next) => {
                    looked.next = soonest(looked.next, Some(next));
                    looked.insisted |= tries >= 2;
                    let lasted = ms(&layer.watch);
                    trace.note(id, What::Acted, tries as i32, lasted);
                    let (sent, ready, context, drawn, hosted) = (layer.sent, layer.ready, layer.context, layer.drawn, !layer.host_hidden);
                    trace.say(|| format!("Shell: {id} has shown no frame of its size {}x{} for {lasted} ms (ready {ready}, context {context}, drawn {drawn:?}, hosted {hosted}); its place and size again, a repaint asked (try {tries})", sent.0, sent.1));
                    layer.rearrange = true;
                    layer.window = None;
                    if let Some(host) = layer.host {
                        let (context, hidden) = (layer.context, layer.host_hidden);
                        transaction(|| unsafe {
                            if context != 0 {
                                let _: () = msg_send![host as id, setContextId: context];
                            }
                            let _: () = msg_send![host as id, setHidden: if hidden { YES } else { NO }];
                        });
                    }
                    // A draw asked anew: only the word that answers it counts.
                    layer.revision += 1;
                    layer.drawn = None;
                    helper.send(&ToHelper::Repaint { id: id.clone(), width: layer.sent.0 as f32, height: layer.sent.1 as f32, revision: layer.revision });
                }
                Verdict::Spent => {
                    let lasted = ms(&layer.watch);
                    trace.note(id, What::Spent, 0, lasted);
                    let (sent, ready, context, drawn) = (layer.sent, layer.ready, layer.context, layer.drawn);
                    let reopen = composer && crate::switches::surface_net() != Some("0");
                    if reopen {
                        looked.reopen.push(id.clone());
                        // A paired page may still be waiting on its network. If the
                        // owner defers replacement, give it another repaint cycle.
                        layer.watch = Watch::default();
                        looked.next = soonest(looked.next, Some(crate::surface_watch::LATE));
                    }
                    let action = if reopen { "requesting a fresh composer" } else { "the net leaves it" };
                    trace.say(|| format!("Shell: {id} still shows no frame of its size {}x{} after {lasted} ms and {} repaints (ready {ready}, context {context}, drawn {drawn:?}); {action}", sent.0, sent.1, crate::surface_watch::TRIES));
                    anomaly = Some(format!("{id} gave the net up"));
                }
                Verdict::Recovered(after, tries) => {
                    let after = after.as_millis().min(i32::MAX as u128) as i32;
                    trace.note(id, What::Recovered, tries as i32, after);
                    trace.say(|| format!("Shell: {id} {} after {after} ms ({tries} repaints asked)", if due { "shows a frame of its size again" } else { "went out of sight without one" }));
                }
            }
            if due && !sound && layer.watch.anomaly(now) {
                let lasted = ms(&layer.watch);
                trace.note(id, What::Anomaly, 0, lasted);
                anomaly.get_or_insert_with(|| format!("{id} showed no frame of its size for {lasted} ms"));
            }
        }
        if let Some(why) = anomaly
            && self.trace.may_dump(now)
        {
            eprint!("{}", self.trace.dump(&why));
        }
        // A surface held back from opening is asked for again when it may be (`may_open`).
        looked.next = soonest(looked.next, self.opens.next(now));
        looked
    }

    /// What the shell believes of each page it holds against what the page last said, for the
    /// checks: placed or not, the size sent and the size drawn, ready, context, resting, hosted.
    pub fn beliefs(&mut self) -> String {
        let mut ids: Vec<String> = self.layers.keys().filter(|id| known(id)).cloned().collect();
        ids.sort();
        ids.into_iter()
            .map(|id| {
                let frames = std::mem::take(&mut self.layers.get_mut(&id).unwrap().frames);
                let l = &self.layers[&id];
                let placed = l.placed.map_or("unplaced".to_string(), |p| {
                    let (x, y, w, h) = p.shown();
                    format!("at {x:.0},{y:.0} {w:.0}x{h:.0} o{:.2}", p.opacity)
                });
                let drawn = l.drawn.map_or("none".to_string(), |(w, h)| format!("{w}x{h}"));
                let ground = l.ground.map_or("none".to_string(), |[r, g, b, _]| format!("#{:02x}{:02x}{:02x}", (r * 255.) as u8, (g * 255.) as u8, (b * 255.) as u8));
                format!(
                    "{id}: {placed} sent {}x{} drawn {drawn} ready {} context {} resting {} hosted {} still {} ground {ground} frames {}/{}/{} state {}.{} episode {} sight {}",
                    l.sent.0,
                    l.sent.1,
                    l.ready,
                    l.context,
                    l.sight == SurfaceSight::Away,
                    !l.host_hidden,
                    l.still_set,
                    frames[0],
                    frames[1],
                    frames[2],
                    l.epoch,
                    l.revision,
                    l.watch.lasted(std::time::Instant::now()).map_or("-".to_string(), |d| format!("{} ms", d.as_millis())),
                    l.sight.as_str(),
                )
            })
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// The shadow of a card the window draws itself, cast on the pages under it (the floating
    /// chat, seen through a hole in its tab: GPUI draws under every page, so what CSS's
    /// `box-shadow` draws past the card is a layer of its own over them): `rect` (x, y, width,
    /// height, corner radius, in the window's points) at `z` and `opacity`, the card's own
    /// inside left clear. `shadow` is CSS's: x and y offsets, blur radius, alpha of black.
    /// Hidden after a frame that does not cast it.
    pub fn shadow(&mut self, view: id, rect: [f32; 5], shadow: (f32, f32, f32, f32), z: f32, opacity: f32) {
        // A rectangle that is not one casts nothing this frame (`Place::finite` says why).
        if !rect.iter().chain(&[shadow.0, shadow.1, shadow.2, shadow.3, z, opacity]).all(|v| v.is_finite()) {
            return;
        }
        let root = self.root(view);
        let zoom = self.zoom as f64;
        let [x, y, w, h, r] = rect.map(|v| v as f64 * zoom);
        let (dx, dy, blur, alpha) = (shadow.0 as f64 * zoom, shadow.1 as f64 * zoom, shadow.2 as f64 * zoom, shadow.3);
        if self.shadow.is_none() {
            unsafe {
                let layer: id = msg_send![class!(CALayer), layer];
                let _: () = msg_send![layer, setAnchorPoint: NSPoint::new(0., 0.)];
                let caster: id = msg_send![class!(CALayer), layer];
                let _: () = msg_send![caster, setAnchorPoint: NSPoint::new(0., 0.)];
                let black = CGColorCreateGenericRGB(0., 0., 0., 1.);
                let _: () = msg_send![caster, setShadowColor: black];
                CGColorRelease(black);
                let _: () = msg_send![layer, addSublayer: caster];
                let mask: id = msg_send![class!(CAShapeLayer), layer];
                let rule: id = msg_send![class!(NSString), stringWithUTF8String: c"even-odd".as_ptr()];
                let _: () = msg_send![mask, setFillRule: rule];
                let _: () = msg_send![mask, setAnchorPoint: NSPoint::new(0., 0.)];
                let _: () = msg_send![layer, setMask: mask];
                let _: () = msg_send![root, addSublayer: layer];
                self.shadow = Some((layer as usize, caster as usize, true));
            }
        }
        let Some((layer, caster, fresh)) = self.shadow.as_mut() else { return };
        *fresh = true;
        let (layer, caster) = (*layer as id, *caster as id);
        // Room round the card for the blur (CSS's blur radius is twice Core Animation's, whose
        // tail reaches further) and the offset.
        let m = blur * 1.5 + dx.abs().max(dy.abs()) + 2.;
        let origin = (self.area.0 as f64 * zoom, self.area.1 as f64 * zoom);
        let bounds = NSRect::new(NSPoint::new(0., 0.), NSSize::new(w + 2. * m, h + 2. * m));
        let card = NSRect::new(NSPoint::new(m, m), NSSize::new(w, h));
        let r = r.min(w / 2.).min(h / 2.).max(0.);
        transaction(|| unsafe {
            let _: () = msg_send![layer, setBounds: bounds];
            let _: () = msg_send![layer, setPosition: NSPoint::new(x - m - origin.0, y - m - origin.1)];
            let _: () = msg_send![layer, setZPosition: z as f64];
            let _: () = msg_send![layer, setOpacity: opacity];
            let _: () = msg_send![caster, setFrame: bounds];
            let _: () = msg_send![caster, setShadowOpacity: alpha];
            let _: () = msg_send![caster, setShadowRadius: blur / 2.];
            let _: () = msg_send![caster, setShadowOffset: NSSize::new(dx, dy)];
            let path = CGPathCreateMutable();
            CGPathAddRoundedRect(path, std::ptr::null(), card, r, r);
            let _: () = msg_send![caster, setShadowPath: path];
            CGPathRelease(path);
            let mask: id = msg_send![layer, mask];
            let path = CGPathCreateMutable();
            CGPathAddRect(path, std::ptr::null(), bounds);
            CGPathAddRoundedRect(path, std::ptr::null(), card, r, r);
            let _: () = msg_send![mask, setFrame: bounds];
            let _: () = msg_send![mask, setPath: path];
            CGPathRelease(path);
            let _: () = msg_send![layer, setHidden: NO];
        });
    }

    /// The picture standing in a page's place, when that is what the window shows there now
    /// (the page not hosted, or not drawn yet): the clip's contents, a CGImage the layer holds.
    pub fn still_shown(&self, id: &str) -> Option<*mut std::ffi::c_void> {
        let layer = self.layers.get(id)?;
        if layer.ready && layer.context != 0 && !layer.host_hidden {
            return None;
        }
        let contents: id = unsafe { msg_send![layer.clip? as id, contents] };
        (contents != nil).then_some(contents as *mut std::ffi::c_void)
    }

    /// What the window shows of each page it placed, for the checks (`picture` in script.rs):
    /// the page itself, its picture (its still in its place, the page not hosted or not drawn
    /// yet) or nothing, at what size it is shown and laid out, and the still's own size.
    pub fn state(&self) -> String {
        let mut ids: Vec<&String> = self.layers.iter().filter(|(_, l)| l.placed.is_some()).map(|(id, _)| id).collect();
        ids.sort();
        let mut out = Vec::new();
        for id in ids {
            let layer = &self.layers[id];
            let Some(place) = layer.placed else { continue };
            let (still, size): (bool, Option<(usize, usize)>) = match layer.clip {
                Some(clip) => unsafe {
                    let contents: id = msg_send![clip as id, contents];
                    let size = (contents != nil).then(|| crate::shot::image_size(contents as *mut std::ffi::c_void));
                    (contents != nil, size)
                },
                None => (false, None),
            };
            let shows = match (layer.host_hidden, still) {
                (false, _) if layer.ready && layer.context != 0 => "live",
                (_, true) => "picture",
                (false, false) if layer.context != 0 => "unready",
                _ => "nothing",
            };
            let (_, _, w, h) = place.shown();
            out.push(format!(
                "{id}: {shows} {w:.0}x{h:.0} laid {}x{} ready {} resting {} hosted {}{}",
                layer.sent.0,
                layer.sent.1,
                layer.ready,
                layer.sight == SurfaceSight::Away,
                !layer.host_hidden,
                size.map_or(String::new(), |(w, h)| format!(" still {w}x{h}px")),
            ));
        }
        out.join("; ")
    }

    /// A second host of a page's layers, placed apart from its own: what of the page shows
    /// there is `place.window`, and the page's size is never sent from it (the helper knows no
    /// such surface). The composer surface shows the footer of the chat a switch is leaving so,
    /// beside the one coming, out of the same page. Hidden when a frame does not place it.
    pub fn echo(&mut self, view: id, helper: &Helper, id: &str, place: Place) {
        let Some((context, ready)) = self.layers.get(id).map(|l| (l.context, l.ready)) else { return };
        if place.finite() { self.shown_elsewhere(id); }
        let echo = echo_id(id);
        let layer = self.layers.entry(echo.clone()).or_insert_with(|| Layer { page: true, ..Default::default() });
        layer.context = context;
        layer.ready = ready;
        layer.takes = None;
        layer.band = None;
        layer.sent = (place.size.0 as i32, place.size.1 as i32);
        layer.window = Some(self.window);
        self.place(view, helper, &echo, place);
    }

    fn drop_echo(&mut self, id: &str) {
        self.drop_layer(&echo_id(id));
    }

    /// A layer the helper does not know (an echo, a pointer over a tab) taken away.
    fn drop_layer(&mut self, id: &str) {
        if let Some(clip) = self.layers.remove(id).and_then(|l| l.clip) {
            transaction(|| unsafe {
                let _: () = msg_send![clip as id, removeFromSuperlayer];
            });
        }
    }

    /// What a page has said of itself (nothing, for a page not open or made again since).
    pub fn said(&self, id: &str) -> Said {
        self.layers.get(id).map(|l| l.said).unwrap_or_default()
    }

    /// Only a local app page placed this frame can host a live detail. If two galleries
    /// are side by side the last detail opened gets the slot.
    pub fn preview_host(&self) -> Option<&str> {
        self.layers.iter().filter_map(|(id, layer)| {
            let asked = layer.said.artifact_preview?;
            let placed = layer.placed?;
            (layer.page && layer.fresh && !layer.close.pending() && placed.opacity > 0.
                && (id == "chat:new" || id == crate::column::COMPOSER || id.starts_with("tab:"))).then_some((asked, id.as_str()))
        }).max().map(|(_, id)| id)
    }

    pub fn artifacts_open(&self) -> bool {
        self.layers.get("chat:new").and_then(|l| l.told.as_ref()).is_some_and(|c| c["artifacts"] == true)
    }

    /// A page's word about itself, kept on its layer; false when it changed nothing, or the page
    /// is not open (what a page no longer there says is dropped).
    pub fn say(&mut self, id: &str, word: impl FnOnce(&mut Said)) -> bool {
        let Some(layer) = self.layers.get_mut(id) else { return false };
        let before = layer.said;
        word(&mut layer.said);
        layer.said != before
    }

    /// Whether a page shown says something of its own is open over it (a menu, a dialog).
    pub fn occluding(&self) -> bool {
        self.layers.values().any(|l| l.said.occluded && l.placed.is_some())
    }

    /// The top fade of the column the page lies over (veil.rs), none to take it off: given at its
    /// next placing, as its host's mask.
    pub fn set_fade(&mut self, id: &str, fade: Option<crate::poses::TopFade>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.fade = fade;
        }
    }

    /// The fade into the composer of the timeline the page lies in (poses.rs `FootFade`), none
    /// to take it off: given at its next placing, with the top fade, as its host's mask.
    pub fn set_foot(&mut self, id: &str, foot: Option<crate::poses::FootFade>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.foot = foot;
        }
    }

    /// The host mask a page has for its fade, as last given (for the checks).
    #[cfg(test)]
    pub fn fade_given(&self, id: &str) -> Option<[f32; 3]> {
        self.layers.get(id).and_then(|l| l.fade_set)
    }

    /// Where the pointer is the page's, in its own points; none for wherever it shows.
    pub fn set_takes(&mut self, id: &str, regions: Option<Vec<[f32; 4]>>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.band = None;
            layer.takes = regions;
        }
    }

    /// Whether a point of the window is the surface's: where it shows, and within what it takes.
    pub fn takes(&self, id: &str, x: f32, y: f32) -> bool {
        if let Some(layer) = self.layers.get(id).filter(|l| l.close.pending()) {
            return layer.placed.is_some_and(|p| p.contains(x, y));
        }
        self.has(id) && (self.host_takes(id,x,y) || self.band_takes(id,x,y))
    }

    pub fn set_band_takes(&mut self,id:&str,chat:crate::front::ChatKey,exposure:u64,rects:Vec<[f32;4]>) {
        if let Some(layer) = self.layers.get_mut(&echo_id(id)) {
            layer.band = Some((chat,exposure));
            layer.takes = Some(rects);
        }
    }

    pub(crate) fn mark_host_band(&mut self, id: &str, chat: crate::front::ChatKey, exposure: u64) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.band = Some((chat, exposure));
        }
    }

    pub(crate) fn host_band(&self, id: &str) -> Option<&(crate::front::ChatKey, u64)> {
        let layer = self.layers.get(id)?;
        layer.placed?;
        layer.band.as_ref()
    }

    pub(crate) fn band_painted(&self, id: &str) -> bool {
        self.layers.get(id).is_some_and(|layer| layer.ready && layer.placed.is_some()
            && layer.painted == Some((layer.epoch, layer.revision, layer.sent)))
    }

    pub fn drawn_band(&self,id:&str) -> Option<&(crate::front::ChatKey,u64)> {
        self.layers.get(&echo_id(id))?.band.as_ref()
    }

    pub(crate) fn band_place(&self,id:&str) -> Option<Place> { self.placed(&echo_id(id)) }

    pub fn band_takes(&self,id:&str,x:f32,y:f32) -> bool {
        if !id.starts_with("composer@") {return false;}
        let echo = echo_id(id);
        self.layers.get(&echo).is_some_and(|l| l.takes.is_some()) && self.host_takes(&echo,x,y)
    }

    fn host_takes(&self, id: &str, x: f32, y:f32) -> bool {
        let Some(layer) = self.layers.get(id) else { return false };
        let Some(place) = layer.placed.filter(|p| p.contains(x, y)) else { return false };
        let Some(regions) = layer.takes.as_ref() else { return true };
        let (ox, oy) = place.origin();
        let (px, py) = ((x - ox) / place.scale, (y - oy) / place.scale);
        regions.iter().any(|[rx, ry, rw, rh]| px >= *rx && py >= *ry && px < rx + rw && py < ry + rh)
    }

    pub fn set_scrollers(&mut self, id: &str, rects: Vec<[f32; 4]>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.scrollers = rects;
        }
    }

    pub fn set_vscrollers(&mut self, id: &str, list: Vec<([f32; 4], bool, bool)>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.vscrollers = list;
        }
    }

    /// Whether what scrolls up and down under a point of the window, in a surface, can move as
    /// two fingers travelling `dy` would move it (`dy` > 0: towards its top), as it last said.
    pub fn can_scroll(&self, id: &str, x: f32, y: f32, dy: f32) -> bool {
        let (Some(layer), Some((x, y))) = (self.layers.get(id), self.point_in(id, x, y)) else { return false };
        layer.vscrollers.iter().rev().any(|([rx, ry, rw, rh], up, down)| x >= *rx && y >= *ry && x < rx + rw && y < ry + rh && if dy > 0. { *up } else { *down })
    }

    /// Whether a point of the window is over something in the surface that scrolls sideways
    /// (its page says where, in its own units).
    pub fn over_scroller(&self, id: &str, x: f32, y: f32) -> bool {
        let (Some(layer), Some((x, y))) = (self.layers.get(id), self.point_in(id, x, y)) else { return false };
        layer.scrollers.iter().any(|[rx, ry, rw, rh]| x >= *rx && y >= *ry && x < rx + rw && y < ry + rh)
    }

    /// The old IME commit and the context handing the keyboard to the next band travel on the same line, in this order.
    pub fn publish_composer_bands(&mut self, helper: &Helper, id: &str, changed_band: bool, keyboard: Option<&str>, generation: u64, context: serde_json::Value) {
        if changed_band && self.focused.as_deref() == Some(id) {
            self.finish_composition(helper, id);
            self.text.reset();
        }
        helper.set_band(id, keyboard, generation);
        self.context(helper, id, context);
    }

    /// Tells the page what it is for now: the keys that changed since it was last told, which
    /// the page merges with what it knew. Several parts of the window may each tell their own.
    /// What a surface has been told so far, for the tests.
    #[cfg(test)]
    pub fn told(&self, id: &str) -> Option<&serde_json::Value> {
        self.layers.get(id)?.told.as_ref()
    }

    pub fn context(&mut self, helper: &Helper, id: &str, context: serde_json::Value) {
        let Some(layer) = self.layers.get_mut(id) else { return };
        let (Some(given), told) = (context.as_object(), layer.told.get_or_insert_with(|| serde_json::json!({}))) else { return };
        let changed: serde_json::Map<String, serde_json::Value> = given.iter().filter(|(k, v)| told.get(k.as_str()) != Some(*v)).map(|(k, v)| (k.clone(), v.clone())).collect();
        if changed.is_empty() {
            return;
        }
        if let Some(told) = told.as_object_mut() {
            told.extend(changed.clone());
        }
        // A new state of the page: every message for it from here carries its epoch, and until the
        // page says it drew in it (the helper asks it, as after a size) it is not taken as showing
        // what it should. The Usage panel was laid out in the overlay's page and took clicks, and
        // its frame never came.
        if known(id) {
            layer.epoch += 1;
            layer.drawn = None;
            helper.set_epoch(id, layer.epoch);
        }
        helper.send(&ToHelper::Context { id: id.to_string(), context: serde_json::Value::Object(changed) });
    }

    /// A surface at rest at its own size: its window goes where the person sees it, so
    /// Chromium's own popups (a select's menu, autofill) open in place. `window` is the
    /// shell's window origin on screen.
    pub fn frame_at_rest(&mut self, helper: &Helper, id: &str, window: (f32, f32)) {
        let Some(layer) = self.layers.get_mut(id) else { return };
        let Some(place) = layer.placed else { return };
        if (place.scale - 1.).abs() > 1e-4 || place.opacity < 1. {
            return;
        }
        let z = self.zoom;
        let (x, y) = place.origin();
        let frame = [window.0 + x * z, window.1 + y * z, place.size.0 * place.scale * z, place.size.1 * place.scale * z];
        if frame[2] > 0. && frame[3] > 0. && layer.framed != Some(frame) {
            layer.framed = Some(frame);
            helper.send(&ToHelper::Frame { id: id.to_string(), x: frame[0], y: frame[1], width: frame[2], height: frame[3] });
        }
    }

    /// Where a surface is on screen, if this frame placed it.
    pub fn placed(&self, id: &str) -> Option<Place> {
        self.layers.get(id).and_then(|l| l.placed)
    }

    /// Whether a page placed so far this frame shows in the workspace (not one over the whole
    /// window): what the sidebar's edge passes over, or carries, as the chrome moves.
    pub fn shows_in_workspace(&self) -> bool {
        self.layers.values().any(|l| l.fresh && l.placed.is_some_and(|p| !p.top && p.opacity > 0.))
    }

    /// After a frame: the surfaces it did not place go out of sight.
    pub fn hide_unplaced(&mut self) {
        let mut hide = Vec::new();
        for (id, layer) in self.layers.iter_mut() {
            let holes_wanted = std::mem::take(&mut layer.holes_wanted);
            if let (true, Some(wanted), Some(clip)) = (layer.fresh, layer.hole_wanted.take(), layer.clip) {
                let (cut, had) = (wanted.0.hole.is_some(), layer.hole_cut.is_some_and(|(p, _)| p.hole.is_some()));
                if (cut || had) && (layer.hole_cut != Some(wanted) || layer.holes_cut != holes_wanted) {
                    transaction(|| unsafe { set_hole(clip as id, &wanted.0, wanted.1, &holes_wanted) });
                }
                layer.hole_cut = Some(wanted);
                layer.holes_cut = holes_wanted;
            }
            if !layer.fresh && layer.placed.is_some() {
                layer.placed = None;
                if known(id) {
                    self.trace.note(id, What::Hidden, 0, 0);
                }
                if let Some(clip) = layer.clip {
                    hide.push(clip);
                }
            }
            layer.fresh = false;
        }
        if let Some((layer, _, fresh)) = self.shadow.as_mut() {
            if !std::mem::take(fresh) {
                hide.push(*layer);
            }
        }
        if !hide.is_empty() {
            transaction(|| unsafe {
                for clip in hide {
                    let _: () = msg_send![clip as id, setHidden: YES];
                }
            });
        }
    }

    /// Every change to the surfaces' layers from here to `end_frame` is one commit, so the
    /// window server never composes a frame between two of them (a page's picture cleared
    /// before its page is shown, a hole taken away and cut again).
    /// A new frame: what the last one's askers had of the surfaces is forgotten (`claim`).
    pub fn new_frame(&mut self) {
        self.claimed.clear();
    }

    /// Whether a row has a tab's surface for this frame, among the chats not in front: the
    /// first row that asks has it, and asks again as often as it likes; another row of the same
    /// id (another chat's tab) does not, until the next frame.
    pub fn claim(&mut self, id: &str, row: &cadrega_core_client::WorkspaceTab) -> bool {
        match self.claimed.get(id) {
            Some(had) => had == row,
            None => {
                self.claimed.insert(id.to_string(), row.clone());
                true
            }
        }
    }

    pub fn begin_frame(&mut self) {
        if !self.in_frame {
            self.in_frame = true;
            self.new_frame();
            unsafe {
                let _: () = msg_send![class!(CATransaction), begin];
                let _: () = msg_send![class!(CATransaction), setDisableActions: YES];
            }
        }
    }
    pub fn end_frame(&mut self) {
        if std::mem::take(&mut self.in_frame) {
            unsafe {
                let _: () = msg_send![class!(CATransaction), commit];
            }
        }
    }

    /// A page's size, told whether or not it is placed this frame (one out of sight keeps the
    /// size it will show at, so showing it resizes nothing).
    pub fn resize(&mut self, helper: &Helper, id: &str, size: (f32, f32)) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.resize(helper, id, size, self.zoom, &mut self.trace);
        }
    }

    /// Decide sight once, after all placements and keyboard routing. Transport, stills and
    /// the local layer host all use this level. Return the first absolute deadline still pending.
    pub fn sight(&mut self, helper: &Helper, now: Instant, after: Duration) -> Option<Instant> {
        self.apply_sight(helper, now, after, true)
    }

    /// No placement pass ran. In particular, do not consume one-frame read-ahead or echo
    /// claims as if an empty frame had replaced the last real one.
    pub fn sight_between_frames(&mut self, helper: &Helper, now: Instant, after: Duration) -> Option<Instant> {
        self.apply_sight(helper, now, after, false)
    }

    fn apply_sight(&mut self, helper: &Helper, now: Instant, after: Duration, placed_frame: bool) -> Option<Instant> {
        let mut next = None;
        for (id, layer) in self.layers.iter_mut().filter(|(id, _)| known(id)) {
            if let Close::Awaiting { generation, until } = layer.close && now >= until {
                eprintln!("surface {id}#{generation}: close unconfirmed after {CLOSE_ACK_GUARD:?}");
                layer.close = Close::Unconfirmed(generation);
                self.expired_closes.push((id.clone(), generation));
                // Also answers 'closed' for an absent document. A late kept or closed
                // still names exactly this generation. No second open goes on the wire.
                if layer.replacing_home {
                    helper.send(&ToHelper::CloseHome { id: id.clone(), replace_home: true });
                } else {
                    helper.send(&ToHelper::Close { id: id.clone() });
                }
            }
            if placed_frame {
                layer.last_demand = SightDemand {
                    shown: std::mem::take(&mut layer.shown_elsewhere) || layer.placed.is_some(),
                    keep_near: std::mem::take(&mut layer.wanted_awake),
                    warm_until: layer.wanted_until.take(),
                };
            }
            let shown = layer.last_demand.shown;
            let focused = self.focused.as_ref() == Some(id);
            let switching_to = placed_frame && std::mem::take(&mut layer.switching_to);
            let near = layer.last_demand.keep_near || focused || answers_at_once(id);
            let walking = layer.last_demand.warm_until.filter(|due| *due > now);
            let level = if shown || near || walking.is_some() {
                if !shown && !near {
                    let due = walking.unwrap();
                    next = Some(next.map_or(due, |earlier: Instant| earlier.min(due)));
                    layer.away.get_or_insert(now);
                } else { layer.away = None; }
                // Keep the still during motion rather than waking many hidden windows together.
                if layer.sight == SurfaceSight::Away && !self.calm && !focused && !switching_to {
                    SurfaceSight::Away
                } else if shown { SurfaceSight::Shown } else { SurfaceSight::Near }
            } else {
                let due = layer.away.get_or_insert(now).checked_add(after);
                match due {
                    Some(due) if due <= now => SurfaceSight::Away,
                    Some(due) => {
                        next = Some(next.map_or(due, |earlier: Instant| earlier.min(due)));
                        SurfaceSight::Near
                    }
                    None => SurfaceSight::Near,
                }
            };
            if level == layer.sight { continue; }
            if level == SurfaceSight::Away {
                // A close already sent owns its own capture, if any. In particular
                // an expired, never-claimed + page must leave no file behind.
                if !layer.close.pending() && layer.ready && layer.context != 0 && !crate::remote_tab::is_browser(id)
                    && let Some(to) = crate::installation::destination(&self.stills.join(format!("{}.png", id.replace([':', '#', '/'], "_"))))
                {
                    helper.send(&ToHelper::Capture { id: id.clone(), path: to.path, folder: to.folder });
                }
                layer.ready = false;
                self.trace.note(id, What::Rested, 0, 0);
            } else if layer.sight == SurfaceSight::Away {
                self.trace.note(id, What::Woke, 0, 0);
            }
            #[cfg(feature = "frame-probe")]
            crate::sidebar::timing::surfaces::level(layer.sight == SurfaceSight::Away);
            layer.sight = level;
            helper.send(&ToHelper::SurfaceSight { id: id.clone(), sight: level });
        }
        next
    }

    // Input.

    /// A point in the window, in a surface's own coordinates (its place and its scale) and
    /// units (CSS pixels of the app's page, points of a tab's).
    pub fn point_in(&self, id: &str, x: f32, y: f32) -> Option<(f32, f32)> {
        if !self.has(id) { return None; }
        let place = if self.band_takes(id,x,y) {self.placed(&echo_id(id))} else {self.placed(id)}?;
        let (ox, oy) = place.origin();
        let units = self.units(id);
        Some(((x - ox) / place.scale * units, (y - oy) / place.scale * units))
    }

    /// `point_in`, held inside the page: a point past one of its edges is put on that edge. A pinch
    /// whose pointer left its page goes on there (pinch.rs): Chromium's view hears only a point on
    /// it, and one past it reached no page at all.
    pub fn point_held_in(&self, id: &str, x: f32, y: f32) -> Option<(f32, f32)> {
        let (px, py) = self.point_in(id, x, y)?;
        let (w, h) = self.placed(id)?.size;
        let units = self.units(id);
        Some((px.clamp(0., (w * units - 1.).max(0.)), py.clamp(0., (h * units - 1.).max(0.))))
    }

    /// Two fingers on a surface: their phases, as AppKit had them, go back with them, so
    /// Chromium scrolls, rubber-bands and coasts as in a browser. GPUI says when fingers
    /// touch and lift; what moves after they lifted is momentum.
    pub fn scroll(&mut self, helper: &Helper, id: &str, phase: gpui::TouchPhase, dx: f32, dy: f32, x: f32, y: f32) {
        self.scroll_with_modifiers(helper, id, phase, dx, dy, x, y, &gpui::Modifiers::default());
    }

    pub fn scroll_with_modifiers(&mut self, helper: &Helper, id: &str, phase: gpui::TouchPhase, dx: f32, dy: f32, x: f32, y: f32, modifiers: &gpui::Modifiers) {
        let Some(layer) = self.layers.get_mut(id) else { return };
        // kCGScrollPhase: began 1, changed 2, ended 4; kCGMomentumScrollPhase: begin 1, continue 2, end 3.
        let mut end_coast = false;
        let (scroll, momentum) = match phase {
            gpui::TouchPhase::Started => {
                end_coast = std::mem::replace(&mut layer.coasting, false);
                layer.touching = true;
                (1, 0)
            }
            gpui::TouchPhase::Ended => {
                layer.touching = false;
                (4, 0)
            }
            gpui::TouchPhase::Moved if layer.touching => (2, 0),
            gpui::TouchPhase::Moved => (0, if std::mem::replace(&mut layer.coasting, true) { 2 } else { 1 }),
        };
        let modifiers = crate::remote_tab::is_browser(id).then(|| crate::remote_tab::browser::modifiers(modifiers));
        let id = id.to_string();
        // The fingers' travel in points, as AppKit had it.
        let (dx, dy) = (dx * self.zoom, dy * self.zoom);
        if end_coast {
            helper.send(&ToHelper::Scroll { id: id.clone(), phase: 0, momentum: 3, dx: 0., dy: 0., x, y, modifiers: modifiers.clone() });
        }
        helper.send(&ToHelper::Scroll { id, phase: scroll, momentum, dx, dy, x, y, modifiers });
    }

    /// Chromium must keep drawing the selected composer while the shell owns
    /// Panoramica's keys. Send the handoff before blur, including for a new page.
    pub fn composer_preview(&mut self, helper: &Helper, selected: Option<&str>) {
        let selected = selected.filter(|id| crate::column::is_composer_page(id))
            .and_then(|id| self.generation(id).map(|generation| (id, generation)));
        if self.preview.as_ref().map(|(id, g)| (id.as_str(), *g)) == selected { return; }
        if let Some((id, generation)) = self.preview.take()
            && self.generation(&id) == Some(generation)
        {
            self.context(helper, &id, serde_json::json!({ "composerPreview": false }));
        }
        if let Some((id, generation)) = selected {
            self.context(helper, id, serde_json::json!({ "composerPreview": true }));
            self.preview = Some((id.to_string(), generation));
        }
    }

    /// Gives a surface the keyboard (the others lose it). A composition in the one that
    /// had it is committed as it stands, as Chrome does when the focus moves.
    /// The focus messages for a change of the keyboard's owner: only `keyboard::Keyboard` calls
    /// this (every other caller goes through it). Sent once per page and generation.
    pub fn focus(&mut self, helper: &Helper, id: Option<&str>) {
        let at = id.and_then(|i| self.generation(i)).unwrap_or(0);
        if self.focused.as_deref() == id && self.focused_at == at {
            return;
        }
        self.focused_at = at;
        if let Some(old) = self.focused.take() {
            self.finish_composition(helper, &old);
            self.text.reset();
            helper.send(&ToHelper::Focus { id: old, focused: false });
        }
        if let Some(id) = id {
            helper.send(&ToHelper::Focus { id: id.to_string(), focused: true });
            self.focused = Some(id.to_string());
        }
    }

    /// A composition the page has is committed as it stands, and the input method lets go
    /// of it: the person pressed elsewhere, or the keyboard went to another surface.
    pub fn finish_composition(&mut self, helper: &Helper, id: &str) {
        self.discard |= self.text.composing();
        if let Some(edit) = self.text.unmark() {
            send_edit(helper, id, edit);
        }
    }

    /// Finish a composition while its original document and input target still hold.
    /// Revocation discards the local mark without committing it in the new document.
    pub fn finish_bound_field(&mut self, helper: &Helper, page: &str, original: bool) {
        if self.focused.as_deref() != Some(page) { return; }
        if original {
            self.finish_composition(helper, page);
        } else {
            self.discard |= self.text.composing();
        }
        self.text.reset();
        self.set_caret(page, None);
    }

    /// The caret of the focused surface, in the window, for the input method's candidates.
    pub fn caret(&self) -> Option<(f32, f32, f32, f32)> {
        let layer = self.layers.get(self.focused.as_ref()?)?;
        self.in_window(layer.caret?)
    }

    /// A rectangle of the focused surface, in the surface's units, in the window.
    pub fn in_window(&self, rect: [f32; 4]) -> Option<(f32, f32, f32, f32)> {
        let id = self.focused.as_ref()?;
        let place = self.layers.get(id)?.placed?;
        let [x, y, w, h] = rect.map(|v| v / self.units(id));
        let (ox, oy) = place.origin();
        Some((ox + x * place.scale, oy + y * place.scale, w * place.scale, h * place.scale))
    }
}

// The stills are pictures of this run's pages (its chats, its browser tabs): they go with its own
// content folder at its end, removed by what it holds (installation.rs `content_folder`), never by
// a path here. A run that is killed leaves them in the data folder's `run/shell/`.

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPathCreateMutable() -> *mut std::ffi::c_void;
    fn CGPathCreateWithRect(rect: NSRect, transform: *const std::ffi::c_void) -> *mut std::ffi::c_void;
    fn CGPathMoveToPoint(path: *mut std::ffi::c_void, transform: *const std::ffi::c_void, x: f64, y: f64);
    fn CGPathAddLineToPoint(path: *mut std::ffi::c_void, transform: *const std::ffi::c_void, x: f64, y: f64);
    fn CGPathAddArcToPoint(path: *mut std::ffi::c_void, transform: *const std::ffi::c_void, x1: f64, y1: f64, x2: f64, y2: f64, radius: f64);
    fn CGPathCloseSubpath(path: *mut std::ffi::c_void);
    fn CGPathAddRect(path: *mut std::ffi::c_void, transform: *const std::ffi::c_void, rect: NSRect);
    fn CGPathAddRoundedRect(path: *mut std::ffi::c_void, transform: *const std::ffi::c_void, rect: NSRect, width: f64, height: f64);
    fn CGPathCreateCopyBySubtractingPath(path: *const std::ffi::c_void, mask_path: *const std::ffi::c_void, eo_fill: bool) -> *mut std::ffi::c_void;
    #[cfg(test)]
    fn CGPathContainsPoint(path: *const std::ffi::c_void, transform: *const std::ffi::c_void, point: NSPoint, eo_fill: bool) -> bool;
    fn CGPathRelease(path: *mut std::ffi::c_void);
    fn CGColorCreateGenericRGB(r: f64, g: f64, b: f64, a: f64) -> *mut std::ffi::c_void;
    fn CGColorRelease(color: *mut std::ffi::c_void);
}

/// A rectangle path with independent top (`min_y`) and bottom (`max_y`) corner radii.
unsafe fn rounded_rect_path(rect: NSRect, top_r: f64, bottom_r: f64) -> *mut std::ffi::c_void {
    let w = rect.size.width.max(0.);
    let h = rect.size.height.max(0.);
    let mut tr = top_r.clamp(0., (w / 2.).min(h));
    let mut br = bottom_r.clamp(0., (w / 2.).min(h));
    if tr + br > h && tr + br > 0. {
        let scale = h / (tr + br);
        tr *= scale;
        br *= scale;
    }
    unsafe {
        if (tr - br).abs() < 1e-4 {
            if tr < 1e-4 {
                return CGPathCreateWithRect(rect, std::ptr::null());
            }
            let path = CGPathCreateMutable();
            CGPathAddRoundedRect(path, std::ptr::null(), rect, tr, tr);
            return path;
        }
        let (x0, y0) = (rect.origin.x, rect.origin.y);
        let (x1, y1) = (x0 + w, y0 + h);
        let path = CGPathCreateMutable();
        CGPathMoveToPoint(path, std::ptr::null(), x0 + tr, y0);
        if tr > 0. {
            CGPathAddArcToPoint(path, std::ptr::null(), x1, y0, x1, y0 + tr, tr);
        } else {
            CGPathAddLineToPoint(path, std::ptr::null(), x1, y0);
        }
        if br > 0. {
            CGPathAddArcToPoint(path, std::ptr::null(), x1, y1, x1 - br, y1, br);
        } else {
            CGPathAddLineToPoint(path, std::ptr::null(), x1, y1);
        }
        if br > 0. {
            CGPathAddArcToPoint(path, std::ptr::null(), x0, y1, x0, y1 - br, br);
        } else {
            CGPathAddLineToPoint(path, std::ptr::null(), x0, y1);
        }
        if tr > 0. {
            CGPathAddArcToPoint(path, std::ptr::null(), x0, y0, x0 + tr, y0, tr);
        } else {
            CGPathAddLineToPoint(path, std::ptr::null(), x0, y0);
        }
        CGPathCloseSubpath(path);
        path
    }
}

/// Build the visible mask path: `shown` less `main` and each `extra` cutout. When `extra` is
/// empty this keeps the single-path even-odd fast path; with extra cutouts it uses CoreGraphics
/// boolean subtraction so touching or overlapping holes never flip back to opaque.
unsafe fn build_hole_path(shown: NSRect, main: (NSRect, f64), extra: &[(NSRect, f64, f64)]) -> *mut std::ffi::c_void {
    unsafe {
        if extra.is_empty() {
            let path = CGPathCreateMutable();
            CGPathAddRect(path, std::ptr::null(), shown);
            CGPathAddRoundedRect(path, std::ptr::null(), main.0, main.1, main.1);
            return path;
        }
        let mut path = CGPathCreateWithRect(shown, std::ptr::null());
        for &(rect, tr, br) in std::iter::once(&(main.0, main.1, main.1)).chain(extra.iter()) {
            if rect.size.width <= 0. || rect.size.height <= 0. {
                continue;
            }
            let cut = rounded_rect_path(rect, tr, br);
            let next = CGPathCreateCopyBySubtractingPath(path, cut, false);
            CGPathRelease(cut);
            if !next.is_null() {
                CGPathRelease(path);
                path = next;
            }
        }
        path
    }
}

/// The place's hole as the clip's mask: everything it shows, less the hole, by the even-odd
/// rule. No hole, no mask. `z` is the window's zoom: the clip is in points.
/// A clip and the layer in it (a page's host) where `place` has them,
/// in the view's points from `origin`; shown if it was hidden.
fn arrange(clip: id, host: id, place: &Place, origin: (f32, f32), zoom: f32, show: bool) {
    let z = zoom as f64;
    let [px, py, pw, ph] = place.part();
    transaction(|| unsafe {
        // In the view's points: the page's own layers are already at the zoom.
        let page = NSRect::new(NSPoint::new(0., 0.), NSSize::new(place.size.0 as f64 * z, place.size.1 as f64 * z));
        let visible = NSRect::new(NSPoint::new(0., 0.), NSSize::new(pw as f64 * z, ph as f64 * z));
        let _: () = msg_send![clip, setBounds: visible];
        let _: () = msg_send![host, setBounds: page];
        // The gradient can keep the same stops when only the width or the zoom changes.
        let mask: id = msg_send![host, mask];
        if mask != nil {
            let _: () = msg_send![mask, setFrame: page];
        }
        // What is above and left of the part that shows goes out of sight: the cut, or the window's corner.
        let _: () = msg_send![host, setPosition: NSPoint::new(-px as f64 * z, -py as f64 * z)];
        let _: () = msg_send![clip, setZPosition: place.z as f64];
        let _: () = msg_send![clip, setPosition: NSPoint::new((place.at.0 - origin.0) as f64 * z, (place.at.1 - origin.1) as f64 * z)];
        let _: () = msg_send![clip, setTransform: CATransform3D::scale(place.scale as f64)];
        let _: () = msg_send![clip, setOpacity: place.opacity];
        let _: () = msg_send![clip, setCornerRadius: (place.radius / place.scale.max(0.01)) as f64 * z];
        if show {
            let _: () = msg_send![clip, setHidden: NO];
        }
    });
}

/// A page's own ground under its layers (`Layer::ground`), none for a clear page.
unsafe fn set_ground(clip: id, ground: Option<[f32; 4]>) {
    unsafe {
        match ground {
            Some([r, g, b, a]) if a > 0. => {
                let color = CGColorCreateGenericRGB(r as f64, g as f64, b as f64, a as f64);
                let _: () = msg_send![clip, setBackgroundColor: color];
                CGColorRelease(color);
            }
            _ => {
                let _: () = msg_send![clip, setBackgroundColor: std::ptr::null_mut::<std::ffi::c_void>()];
            }
        }
    }
}

unsafe fn set_hole(clip: id, place: &Place, z: f64, extra: &[ExtraHole]) {
    let Some([x, y, w, h, r]) = place.hole else {
        let _: () = unsafe { msg_send![clip, setMask: nil] };
        return;
    };
    let s = place.scale.max(0.01) as f64;
    let [_, _, pw, ph] = place.part();
    let shown = NSRect::new(NSPoint::new(0., 0.), NSSize::new(pw as f64 * z, ph as f64 * z));
    let hole = NSRect::new(NSPoint::new((x - place.at.0) as f64 * z / s, (y - place.at.1) as f64 * z / s), NSSize::new(w as f64 * z / s, h as f64 * z / s));
    let r = (r as f64 * z / s).min(hole.size.width / 2.).min(hole.size.height / 2.).max(0.);
    let extra_rects: Vec<(NSRect, f64, f64)> = extra
        .iter()
        .filter(|e| e.finite())
        .map(|e| {
            let [ex, ey, ew, eh] = e.rect;
            let rect = NSRect::new(
                NSPoint::new((ex - place.at.0) as f64 * z / s, (ey - place.at.1) as f64 * z / s),
                NSSize::new(ew as f64 * z / s, eh as f64 * z / s),
            );
            (rect, (e.top_r as f64 * z / s).max(0.), (e.bottom_r as f64 * z / s).max(0.))
        })
        .collect();
    unsafe {
        let path = build_hole_path(shown, (hole, r), &extra_rects);
        let mut mask: id = msg_send![clip, mask];
        if mask == nil {
            mask = msg_send![class!(CAShapeLayer), layer];
            let rule: id = msg_send![class!(NSString), stringWithUTF8String: c"even-odd".as_ptr()];
            let _: () = msg_send![mask, setFillRule: rule];
            let _: () = msg_send![mask, setAnchorPoint: NSPoint::new(0., 0.)];
            let _: () = msg_send![clip, setMask: mask];
        }
        let _: () = msg_send![mask, setFrame: shown];
        let _: () = msg_send![mask, setPath: path];
        CGPathRelease(path);
    }
}

/// A column's fades on a page placed at `place`, as its host's mask wants them: the top fade's
/// zero and the foot of the fade into the composer in the page's own points (the host is the
/// whole page, its shown part `window`/`cut` inside it; past the page's ends, -∞ and +∞, for
/// either it does not reach) and the page's height; none if what shows of it lies wholly past
/// both.
pub(crate) fn fade_on_host(top: Option<&crate::poses::TopFade>, foot: Option<&crate::poses::FootFade>, place: &Place) -> Option<[f32; 3]> {
    let (_, y, _, h) = place.shown();
    let [_, py, _, _] = place.part();
    let s = place.scale.max(0.01);
    let top = top.and_then(|f| f.local(y, h)).map(|local| local.top / s + py);
    let foot = foot.filter(|f| y + h > f.start()).map(|f| (f.foot - y) / s + py);
    if top.is_none() && foot.is_none() {
        return None;
    }
    Some([top.unwrap_or(f32::NEG_INFINITY), foot.unwrap_or(f32::INFINITY), place.size.1])
}

/// The host's mask for a fade: a vertical gradient of the content's visibility (poses.rs), in
/// the host's points; none, no mask. The clip's mask (a hole) and corners are the clip's own.
unsafe fn set_fade(host: id, fade: Option<[f32; 3]>) {
    let Some([top, foot, height]) = fade else {
        let _: () = unsafe { msg_send![host, setMask: nil] };
        return;
    };
    let local = crate::poses::LocalFade { top, from: top, foot: foot.is_finite().then_some(foot) };
    let stops = local.stops(height);
    unsafe {
        let mut mask: id = msg_send![host, mask];
        let gradient = class!(CAGradientLayer);
        let is_gradient: bool = mask != nil && { let yes: cocoa::base::BOOL = msg_send![mask, isKindOfClass: gradient]; yes != cocoa::base::NO };
        if !is_gradient {
            mask = msg_send![gradient, layer];
            let _: () = msg_send![mask, setAnchorPoint: NSPoint::new(0., 0.)];
            let _: () = msg_send![mask, setStartPoint: NSPoint::new(0.5, 0.)];
            let _: () = msg_send![mask, setEndPoint: NSPoint::new(0.5, 1.)];
            let _: () = msg_send![host, setMask: mask];
        }
        let colors: id = msg_send![class!(NSMutableArray), arrayWithCapacity: stops.len()];
        let locations: id = msg_send![class!(NSMutableArray), arrayWithCapacity: stops.len()];
        for (at, alpha) in &stops {
            let color = CGColorCreateGenericRGB(0., 0., 0., *alpha as f64);
            let _: () = msg_send![colors, addObject: color as id];
            CGColorRelease(color);
            let number: id = msg_send![class!(NSNumber), numberWithDouble: *at as f64];
            let _: () = msg_send![locations, addObject: number];
        }
        let _: () = msg_send![mask, setColors: colors];
        let _: () = msg_send![mask, setLocations: locations];
        let bounds: NSRect = msg_send![host, bounds];
        let _: () = msg_send![mask, setFrame: bounds];
    }
}

/// The id of a page's second host (`Surfaces::echo`): not a surface the helper knows.
fn echo_id(id: &str) -> String {
    format!("{id}~echo")
}

/// The id of the layers hosted over a browser tab's page (`Surfaces::overlay`): not a surface the
/// helper knows; the page below owns the sight level.
pub fn pointer_id(id: &str) -> String {
    format!("pointer~{id}")
}

/// An edit of the field, to the page that has it.
pub fn send_edit(helper: &Helper, id: &str, edit: crate::ime::Edit) {
    helper.send(&edit_message(id, edit));
}

/// An edit of the field as the message that carries it to the page.
fn edit_message(id: &str, edit: crate::ime::Edit) -> ToHelper {
    let id = id.to_string();
    let range = |r: Option<std::ops::Range<usize>>| r.map(|r| [r.start, r.end]);
    let field = |of: &Option<crate::ime::Of>| of.as_ref().map(|o| o.field);
    let was = |of: Option<crate::ime::Of>| of.and_then(|o| o.was);
    match edit {
        crate::ime::Edit::Compose { text, start, end, replace, of, seq } => ToHelper::Compose { id, text, start, end, replace: range(replace), field: field(&of), was: was(of), seq },
        crate::ime::Edit::Commit { text, replace, of, seq } => ToHelper::Commit { id, text, replace: range(replace), field: field(&of), was: was(of), seq },
    }
}

/// Layer changes with no implicit animation: the motion is ours, frame by frame.
fn put_still(layer: &mut Layer, image: &crate::shot::Image) {
    let clip = layer.clip.unwrap() as id;
    layer.still_set = true;
    transaction(|| unsafe {
        let _: () = msg_send![clip, setContents: image.0 as id];
        let gravity: id = msg_send![class!(NSString), stringWithUTF8String: c"resizeAspectFill".as_ptr()];
        let _: () = msg_send![clip, setContentsGravity: gravity];
    });
}

fn transaction(f: impl FnOnce()) {
    unsafe {
        let _: () = msg_send![class!(CATransaction), begin];
        let _: () = msg_send![class!(CATransaction), setDisableActions: YES];
    }
    f();
    unsafe {
        let _: () = msg_send![class!(CATransaction), commit];
    }
}

/// GPUI's names for keys, as Electron's `sendInputEvent` has them.
pub fn key_code(key: &str) -> String {
    match key {
        "enter" => "Enter".into(),
        "backspace" => "Backspace".into(),
        "delete" => "Delete".into(),
        "tab" => "Tab".into(),
        "escape" => "Escape".into(),
        "space" => "Space".into(),
        "left" => "Left".into(),
        "right" => "Right".into(),
        "up" => "Up".into(),
        "down" => "Down".into(),
        "home" => "Home".into(),
        "end" => "End".into(),
        "pageup" => "PageUp".into(),
        "pagedown" => "PageDown".into(),
        other => other.to_string(),
    }
}

#[cfg(test)]
impl Surfaces {
    /// The same clip/host tree as a window's, attached to a standalone layer for tests.
    /// The test holds the owning reference for the duration of all placements.
    pub fn test_layer_tree(&mut self) -> StrongPtr {
        unsafe {
            self.root = msg_send![class!(CALayer), new];
            self.top = self.root;
            StrongPtr::new(self.root)
        }
    }

    pub fn test_still_folder(&mut self, dir: std::path::PathBuf) { self.stills = dir; }

    /// In fixtures with no responding helper, give every clean close its ordinary wire ACK.
    pub fn test_ack_clean_closes(&mut self) { self.immediate_close_ack = true; }

    /// The brake on a surface opened again and again taken off (`may_open`): baseline.rs holds
    /// every decision of this build to the main line's, and the brake, which only ever leaves
    /// an opening out, would stop the comparison at the sixth.
    pub fn test_unbraked(&mut self) {
        self.unbraked = true;
    }

    /// A page opened (its message to the helper), ready and placed, as after its first frame.
    pub fn test_open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery) {
        self.open(helper, id, query, (1., 1.));
        let layer = self.layers.get_mut(id).expect("opened");
        layer.ready = true;
        layer.context = 1;
        layer.placed = Some(Place::at_home(0., 0., 1., 1.));
    }
    /// Shown in the last frame or not.
    pub fn test_place(&mut self, id: &str, placed: bool) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.placed = placed.then(|| Place::at_home(0., 0., 1., 1.));
        }
    }
    /// Its place, as a frame would give it.
    pub fn test_place_at(&mut self, id: &str, place: Option<Place>) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.placed = place;
        }
    }
    /// The helper acknowledges the current size, epoch and revision.
    pub(crate) fn test_paint(&mut self, id: &str) {
        let layer = self.layers.get(id).expect("opened");
        self.drawn(id, Some((layer.sent.0 as f32, layer.sent.1 as f32)), None, layer.epoch, layer.revision);
    }

    /// Its page ready or not.
    pub fn test_ready(&mut self, id: &str, ready: bool) {
        if let Some(layer) = self.layers.get_mut(id) {
            layer.ready = ready;
        }
    }
}

// The main line's own way to open and close a tab's surface, for baseline.rs to hold this build's to.
#[cfg(test)]
#[path = "baseline_c809cb2b_surfaces.rs"]
pub(crate) mod main_line;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_follows_the_latest_placed_gallery_and_not_a_parked_or_foreign_page() {
        let (helper, _wire) = Helper::piped();
        let mut s = Surfaces::new();
        let now = Instant::now();
        for (i, id) in ["chat:new", "tab:gallery", "chat:other", "composer@other"].iter().enumerate() {
            s.test_open(&helper, id, SurfaceQuery::Composer);
            s.layers.get_mut(*id).unwrap().fresh = true;
            s.say(id, |said| said.artifact_preview = Some(now + Duration::from_millis(i as u64)));
        }
        assert_eq!(s.preview_host(), Some("tab:gallery"));
        s.layers.get_mut("tab:gallery").unwrap().fresh = false;
        assert_eq!(s.preview_host(), Some("chat:new"));
        s.context(&helper, "chat:new", serde_json::json!({"artifacts":true}));
        s.context(&helper, "chat:new", serde_json::json!({"visible":false}));
        assert!(s.artifacts_open());
        s.test_place("chat:new", false);
        assert_eq!(s.preview_host(), None);
        s.context(&helper, "chat:new", serde_json::json!({"artifacts":false}));
        assert!(!s.artifacts_open());
    }

    /// The column's top fade on a page over it (an island, a chat's page): in the page's own
    /// points, moving with the page's place as the list scrolls it, gone once it lies past the
    /// fade; given and changed without a word to the page (no scroll offset is ever sent).
    #[test]
    fn a_column_fade_on_a_page_follows_its_place_and_says_nothing_to_the_page() {
        use std::io::Read;
        let column = crate::motion::Rect { x: 0., y: 50., w: 800., h: 700. };
        let fade = crate::poses::TopFade::of(crate::poses::Pose::NormalFull, column, 0.).unwrap();
        // An island 200 tall scrolled from under the column's top to past the fade.
        let at = |y: f32| Place { window: Some([0., 0., 400., 200.]), ..Place::at_home(100., y, 400., 200.) };
        let on = |p: &Place| fade_on_host(Some(&fade), None, p);
        assert_eq!(on(&at(30.)), Some([-30., f32::INFINITY, 200.]));
        assert_eq!(on(&at(-20.)), Some([20., f32::INFINITY, 200.]));
        assert_eq!(on(&at(63.)), None, "past the fade: no mask");
        assert_eq!(on(&at(-300.)), None, "wholly above where content may go");
        // The part shown begins lower in a page laid out larger: its zero is in the page's points.
        let cut = Place { window: Some([0., 120., 400., 200.]), ..Place::at_home(100., 10., 400., 600.) };
        assert_eq!(on(&cut), Some([-10. + 120., f32::INFINITY, 600.]));
        // Going on under the composer: the foot in the page's points, with or without the top's.
        let foot = crate::poses::FootFade::of(700., 90.);
        assert_eq!(fade_on_host(None, Some(&foot), &at(600.)), Some([f32::NEG_INFINITY, 718. - 600., 200.]));
        assert_eq!(fade_on_host(None, Some(&foot), &at(400.)), None, "wholly above the foot's ramp: no mask");
        let tall = Place { window: Some([0., 0., 400., 700.]), ..Place::at_home(100., 30., 400., 700.) };
        assert_eq!(fade_on_host(Some(&fade), Some(&foot), &tall), Some([-30., 688., 700.]));
        let stops = crate::poses::LocalFade { top: -30., from: -30., foot: Some(688.) }.stops(700.);
        assert!((stops[0].1 - crate::poses::visibility(30.)).abs() < 1e-5);
        assert!((stops.last().unwrap().1 - 0.07).abs() < 1e-5, "7 % under the composer");
        assert!(stops.iter().any(|s| (s.1 - 1.).abs() < 1e-6), "whole between the two fades");
        // Set and changed on an open page: nothing goes to it.
        let (helper, mut wire) = Helper::piped();
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, "island:x", SurfaceQuery::Composer);
        wire.set_nonblocking(true).unwrap();
        let mut drained = Vec::new();
        let _ = wire.read_to_end(&mut drained);
        for _ in 0..20 {
            surfaces.set_fade("island:x", Some(fade));
            surfaces.set_fade("island:x", None);
        }
        let mut said = Vec::new();
        let _ = wire.read_to_end(&mut said);
        assert!(said.is_empty(), "a fade is the window's own: {}", String::from_utf8_lossy(&said));
        assert_eq!(surfaces.fade_given("island:x"), None, "given at its next placing, in that transaction");
    }
    use std::time::{Duration, Instant};

    #[test]
    fn refused_close_reuses_the_same_ready_document_and_rejects_old_answers() {
        use std::io::{BufRead, BufReader};
        let (helper, peer) = Helper::piped();
        let mut s = Surfaces::new();
        let id = "tab:editor";
        let query = || SurfaceQuery::Tab { tab: "editor".into(), conversation: "a".into() };
        s.test_open(&helper, id, query());
        s.sight(&helper, Instant::now(), Duration::from_secs(10));
        let opened = s.generation(id).unwrap();
        let wire = helper.generation(id).unwrap();
        let name = format!("{id}#{wire}");
        s.close(&helper, id);
        assert_eq!(s.pending_close(id), Some(wire));
        assert!(!s.is_ready(id));
        for _ in 0..2 { s.open(&helper, id, query(), (1., 1.)); }
        assert_eq!(helper.generation(id), Some(wire));
        assert!(!s.closed(&format!("{id}#{}", wire+1)));
        assert!(s.kept(id));
        s.open(&helper, id, query(), (1., 1.));
        assert_eq!(s.generation(id), Some(opened));
        assert!(s.is_ready(id) && s.placed(id).is_some());
        assert_eq!(s.layers[id].context, 1);
        assert_eq!(s.close_unused(&helper, id, false, Instant::now(), Duration::ZERO, None), None);
        assert!(s.has(id), "background expiry cannot repeat a refused save");
        assert!(!s.closed(&name));
        s.close_tab(&helper, id);
        assert!(s.closed(&name));
        helper.forget_closed(&name);
        s.open(&helper, id, query(), (1., 1.));
        assert_ne!(s.generation(id), Some(opened));
        assert_ne!(helper.generation(id), Some(wire));
        assert!(!s.closed(&name) && !s.kept(id));
        helper.forget_closed(&name);
        assert!(helper.generation(id).is_some());
        drop(helper);
        let said: Vec<serde_json::Value> = BufReader::new(peer).lines().map(|s| serde_json::from_str(&s.unwrap()).unwrap()).collect();
        assert_eq!(said.iter().filter(|m| m["type"] == "surface.open").count(), 2);
        assert_eq!(said.iter().filter(|m| m["type"] == "surface.close").count(), 2);
    }

    #[test]
    fn local_disconnect_preserves_a_paired_helpers_kept_editor_and_keyboard() {
        let (ours, _socket) = Helper::piped();
        let (remote, _peer) = Helper::piped();
        let id = "tab@KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK/a/media";
        ours.hold_page(id, std::sync::Arc::new(remote));
        let mut s = Surfaces::new();
        s.test_open(&ours, "settings", SurfaceQuery::Settings { section: None });
        s.test_open(&ours, id, crate::remote_tab::page_query(id).unwrap().1);
        s.close(&ours, id);
        assert!(s.kept(id));
        s.focused = Some(id.into());
        let generation = s.generation(id);
        s.reset_local(&ours);
        assert!(!s.has("settings"));
        assert_eq!(s.generation(id), generation);
        assert_eq!(s.focused.as_deref(), Some(id));
        assert!(s.is_ready(id));
    }

    #[test]
    fn what_a_page_said_goes_with_it_and_a_page_made_again_says_it_anew() {
        // Reviews N5 and T1: a crashed page's menu report, or the notch's outline, must not
        // outlive it; the new page starts with nothing said.
        use crate::protocol::SurfaceQuery;
        let (helper, _theirs) = Helper::piped();
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        surfaces.test_open(&helper, "notch", SurfaceQuery::Notch);
        assert!(surfaces.say("composer", |s| s.occluded = true));
        assert!(surfaces.say("notch", |s| s.shape = Some([1., 2., 3., 4.])));
        assert!(!surfaces.say("composer", |s| s.occluded = true));
        assert!(surfaces.occluding());
        // Gone (a crash) and made again: nothing said yet.
        surfaces.gone("composer");
        assert!(!surfaces.occluding());
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        assert_eq!(surfaces.said("composer"), Said::default());
        assert!(!surfaces.occluding());
        // A page not shown does not count; one not open says nothing.
        surfaces.say("composer", |s| s.occluded = true);
        surfaces.test_place("composer", false);
        assert!(!surfaces.occluding());
        assert!(!surfaces.say("nobody", |s| s.occluded = true));
        // The helper lost: every page's word with it.
        surfaces.reset_local(&helper);
        assert_eq!(surfaces.said("notch"), Said::default());
    }

    #[test]
    fn a_page_that_went_takes_its_keyboard_along_so_the_one_made_again_is_told_anew() {
        // Astra's `a_reopened_overlay_needs_a_new_focus_message`: `focus` sends only when the
        // holder changes, so a page gone must not stay the holder.
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("overlay".into(), Layer { page: true, ..Default::default() });
        surfaces.layers.insert("composer".into(), Layer { page: true, ..Default::default() });
        surfaces.focus(&helper, Some("overlay"));
        surfaces.gone("overlay");
        assert_eq!(surfaces.focused, None);
        // Another page's going leaves the holder alone.
        surfaces.focus(&helper, Some("composer"));
        surfaces.gone("overlay");
        assert_eq!(surfaces.focused.as_deref(), Some("composer"));
    }

    #[test]
    fn a_composition_under_way_is_committed_in_its_chat_before_the_keyboard_goes_to_a_layer() {
        // Astra: prove an input method's commit during a change of focus together with
        // codex/shell-superfici's keys that name their chat. The composer types for A, a word is
        // being composed; the widget viewer opens and the keyboard settles on the overlay.
        use crate::protocol::SurfaceQuery;
        use std::io::{BufRead, BufReader};
        let (helper, theirs) = Helper::piped();
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        surfaces.test_open(&helper, "overlay", SurfaceQuery::Overlay);
        helper.set_chat("composer", "A");
        // The keyboard's owner, by the real caller: the composer of A, then the layer.
        let mut keyboard = crate::keyboard::Keyboard::default();
        let mut scene = crate::keyboard::Scene { read_only: false, layer: false, settings: false, pano: false, front: "A", composer: "composer", bot: None , composer_meant: true };
        keyboard.settle(&scene, &mut surfaces, &helper);
        assert_eq!(surfaces.focused.as_deref(), Some("composer"));
        let edit = surfaces.text.compose(None, "かな", None);
        send_edit(&helper, "composer", edit);
        scene.layer = true;
        keyboard.settle(&scene, &mut surfaces, &helper);
        assert_eq!(surfaces.focused.as_deref(), Some("overlay"));
        drop(helper);
        let said: Vec<String> = BufReader::new(theirs)
            .lines()
            .map(|l| serde_json::from_str::<serde_json::Value>(&l.unwrap()).unwrap())
            // The openings, and the helper's quit as it is dropped, are not what this is about.
            .filter(|v| v["type"] != "surface.open" && v["type"] != "quit")
            .map(|v| {
                let id = v["id"].as_str().unwrap_or_default().split('#').next().unwrap_or_default().to_string();
                let chat = v.get("chat").and_then(|c| c.as_str()).map(|c| format!(" for {c}")).unwrap_or_default();
                let on = v.get("focused").map(|f| format!(" {f}")).unwrap_or_default();
                format!("{} {id}{on}{chat}", v["type"].as_str().unwrap_or_default())
            })
            .collect();
        assert_eq!(
            said,
            [
                "surface.focus composer true",
                "surface.compose composer for A",
                // The word as it stood, in A, before the composer is told it lost the keyboard.
                "surface.commit composer for A",
                "surface.focus composer false",
                "surface.focus overlay true",
            ]
        );
        assert_eq!(surfaces.focused.as_deref(), Some("overlay"));
        assert!(!surfaces.text.composing());
    }

    #[test]
    fn the_old_band_commits_before_the_next_context_and_presses_name_each_visit() {
        use serde_json::{Value, json};
        use std::io::{BufRead, BufReader};
        use std::sync::Arc;

        let (helper, _local_socket) = Helper::piped();
        let (remote, socket) = Helper::piped();
        let id = "composer@KKKKKKKKKKKK";
        helper.hold_page(id, Arc::new(remote));
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, id, crate::protocol::SurfaceQuery::Composer);
        surfaces.focus(&helper, Some(id));
        for (chat, generation) in [("parent", 1), ("child", 2), ("parent", 3)] {
            let context = json!({"composer":{"front":"parent","keyboard":chat,"bandGeneration":generation}});
            surfaces.publish_composer_bands(&helper, id, true, Some(chat), generation, context);
            helper.send(&ToHelper::Input { id: id.into(), event: json!({"type":"mouseDown","x":1,"y":1}) });
            if generation == 1 {
                let edit = surfaces.text.compose(None, "かな", None);
                send_edit(&helper, id, edit);
            }
        }
        assert!(!surfaces.text.composing());
        helper.release_page(id);
        let received: Vec<_> = BufReader::new(socket).lines().map(|line| serde_json::from_str::<Value>(&line.unwrap()).unwrap())
            .filter_map(|m| {
                let kind = m["type"].as_str()?;
                let (chat, generation) = match kind {
                    "surface.context" => (&m["context"]["composer"]["keyboard"], &m["context"]["composer"]["bandGeneration"]),
                    "surface.compose" | "surface.commit" | "surface.input" => (&m["chat"], &m["bandGeneration"]),
                    _ => return None,
                };
                assert_eq!(m["id"], "composer@KKKKKKKKKKKK#1");
                Some((kind.to_string(), chat.as_str().unwrap().to_string(), generation.as_u64().unwrap()))
            }).collect();
        let expected = [("surface.context","parent",1), ("surface.input","parent",1), ("surface.compose","parent",1),
            ("surface.commit","parent",1), ("surface.context","child",2), ("surface.input","child",2),
            ("surface.context","parent",3), ("surface.input","parent",3)];
        assert_eq!(received, expected.map(|(kind, chat, gen_id)| (kind.to_string(), chat.to_string(), gen_id)));
    }

    #[test]
    fn pages_out_of_sight_rest_unless_wanted_awake_or_one_of_the_window() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        let now = Instant::now();
        let after = Duration::from_secs(10);
        let ordinary = ["tab:canvas", "chat:behind", "bot:b", "tab:site", "settings", "preview", "activity", "island:x", "island:diff", "activity@K/x", "tab@K/chat/media"];
        let immediate = ["composer", "composer:side", "composer@K", "overlay", "notch"];
        for id in ordinary.into_iter().chain(immediate).chain(["tab:shown", "chat:ahead", "island:field"]) {
            surfaces.layers.insert(id.into(), Layer { page: id != "tab:site", ..Default::default() });
        }
        surfaces.test_place("tab:shown", true);
        surfaces.focused = Some("island:field".into());
        for at in [now, now + after - Duration::from_nanos(1), now + after] {
            surfaces.keep_awake("chat:ahead");
            let due = surfaces.sight(&helper, at, after);
            assert_eq!(due, (at < now + after).then_some(now + after));
            for id in ordinary { assert_eq!(surfaces.is_resting(id), at == now + after, "{id}"); }
            for id in immediate.into_iter().chain(["island:field", "chat:ahead"]) {
                assert_eq!(surfaces.layers[id].sight, SurfaceSight::Near, "{id}");
            }
            assert_eq!(surfaces.layers["tab:shown"].sight, SurfaceSight::Shown);
        }
        // The read-ahead and the keyboard lose their protection on this frame, even after a long idle.
        surfaces.focused = None;
        assert_eq!(surfaces.sight(&helper, now + 2 * after, after), Some(now + 3 * after));
        assert_eq!(surfaces.sight(&helper, now + 3 * after, after), None);
        assert!(surfaces.is_resting("chat:ahead") && surfaces.is_resting("island:field"));
    }

    #[test]
    fn a_permanent_page_opened_after_placement_stays_near_through_covered_deadlines() {
        let (helper, _wire) = Helper::piped();
        let mut surfaces = Surfaces::new();
        let now = Instant::now();
        surfaces.sight(&helper, now, Duration::ZERO);
        // A permanent page can open after the frame-end sight pass. Covering
        // the window right then leaves no following placement for that generation.
        for id in ["composer", "overlay", "notch"] {
            surfaces.open(&helper, id, SurfaceQuery::Composer, (100., 100.));
        }
        assert_eq!(surfaces.sight_between_frames(&helper, now + Duration::from_secs(10), Duration::ZERO), None);
        for layer in surfaces.layers.values() { assert_eq!(layer.sight, SurfaceSight::Near); }
    }

    #[test]
    fn a_ready_document_gets_the_current_level_again_on_its_own_helper() {
        use std::io::{BufRead, BufReader};
        use std::sync::Arc;
        let (helper, local) = Helper::piped();
        let (other, remote) = Helper::piped();
        let page = "composer@another";
        helper.hold_page(page, Arc::new(other));
        let mut surfaces = Surfaces::new();
        surfaces.open(&helper, page, SurfaceQuery::Composer, (400., 300.));
        let now = Instant::now();
        surfaces.ready(&helper, page);
        surfaces.shown_elsewhere(page);
        surfaces.sight(&helper, now, Duration::ZERO);
        surfaces.ready(&helper, page);
        surfaces.ready(&helper, page);
        surfaces.shown_elsewhere(page);
        surfaces.sight(&helper, now, Duration::ZERO);
        surfaces.sight(&helper, now, Duration::ZERO);
        assert!(surfaces.beliefs().contains("sight near"));
        drop(helper);
        let levels = |socket| BufReader::new(socket).lines().map(|s| serde_json::from_str::<serde_json::Value>(&s.unwrap()).unwrap())
            .filter(|m| m["type"] == "surface.sight").map(|m| (m["id"].as_str().unwrap().to_owned(), m["sight"].as_str().unwrap().to_owned())).collect::<Vec<_>>();
        assert_eq!(levels(remote), ["near", "shown", "shown", "shown", "near"].map(|s| (format!("{page}#1"), s.to_owned())));
        assert!(levels(local).is_empty());
    }

    #[test]
    fn the_pointer_over_a_tab_is_a_layer_the_helper_does_not_know_and_never_rests() {
        let pointer = pointer_id("tab:abc");
        assert_eq!(pointer, "pointer~tab:abc");
        // Placed as a page of its own (its size is its points): never one that rests.
        assert!(!known(&pointer));
        assert!(known("tab:abc"));
        assert!(known("tab@K/chat/media"));
        // Taken away with its tab, and when the helper says there is no pointer any more.
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:abc".into(), Layer { browser: Some("abc".into()), ..Default::default() });
        surfaces.layers.insert(pointer.clone(), Layer { page: true, ..Default::default() });
        surfaces.overlay("tab:abc", 7);
        assert_eq!(surfaces.layers["tab:abc"].overlay_context, 7);
        assert!(surfaces.layers.contains_key(&pointer));
        surfaces.overlay("tab:abc", 0);
        assert!(!surfaces.layers.contains_key(&pointer));
        surfaces.layers.insert(pointer.clone(), Layer { page: true, ..Default::default() });
        surfaces.close(&helper, "tab:abc");
        assert!(!surfaces.layers.contains_key(&pointer));
    }

    #[test]
    fn a_place_with_a_number_that_is_none_is_no_place() {
        let home = Place::at_home(10., 20., 300., 200.);
        assert!(home.finite());
        assert!(Place { hole: Some([1., 2., 3., 4., 5.]), window: Some([0., 0., 10., 10.]), ..home }.finite());
        assert!(!Place { scale: f32::NAN, ..home }.finite());
        assert!(!Place { at: (f32::INFINITY, 0.), ..home }.finite());
        assert!(!Place { size: (300., f32::NEG_INFINITY), ..home }.finite());
        assert!(!Place { hole: Some([1., 2., f32::NAN, 4., 5.]), ..home }.finite());
        assert!(!Place { window: Some([0., f32::NAN, 10., 10.]), ..home }.finite());
    }

    #[test]
    fn the_job_waits_for_a_sized_frame_of_the_current_band() {
        let mut surfaces = Surfaces::new();
        let id = "composer:side";
        surfaces.layers.insert(id.into(), shown(None));
        let layer = &surfaces.layers[id];
        let (epoch, revision) = (layer.epoch, layer.revision);
        surfaces.drawn(id, None, None, epoch, revision);
        assert!(!surfaces.band_painted(id), "a loading frame only answers the repaint watchdog");
        surfaces.test_paint(id);
        assert!(surfaces.band_painted(id));
        surfaces.layers.get_mut(id).unwrap().epoch += 1;
        assert!(!surfaces.band_painted(id), "same size, different context");
    }

    /// A page placed at home at 400 by 300, ready, its layers known, drawn at `drawn`.
    fn shown(drawn: Option<(i32, i32)>) -> Layer {
        Layer { page: true, ready: true, context: 7, sent: (400, 300), drawn, placed: Some(Place::at_home(0., 0., 400., 300.)), ..Default::default() }
    }

    #[test]
    fn spent_composer_repaints_escalate_for_every_composer_page_only() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        for id in ["composer", crate::side::SIDE_COMPOSER, "composer@pin", "tab:ordinary"] {
            let mut layer = shown(None);
            let mut now = Instant::now() - Duration::from_secs(30);
            layer.watch.step(now, true, false);
            for _ in 0..crate::surface_watch::TRIES {
                now += Duration::from_secs(4);
                assert!(matches!(layer.watch.step(now, true, false), Verdict::Act(..)));
            }
            surfaces.layers.insert(id.into(), layer);
        }
        let mut looked = surfaces.watch(&helper);
        looked.reopen.sort();
        assert_eq!(looked.reopen, ["composer", crate::side::SIDE_COMPOSER, "composer@pin"]);
        assert!(looked.next.is_some());
    }

    #[test]
    fn a_page_that_shows_a_frame_of_its_size_is_left_alone() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:t".into(), shown(Some((400, 300))));
        let looked = surfaces.watch(&helper);
        assert!(looked.next.is_none() && !looked.insisted);
        assert!(!surfaces.layers["tab:t"].rearrange);
        assert_eq!(surfaces.trace.len(), 0, "nothing noted while all is well");
    }

    #[test]
    fn a_page_late_for_its_size_is_placed_again_and_asked_to_repaint_then_recovers() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:t".into(), shown(Some((300, 300))));
        // The episode began half a second ago: past `LATE`.
        let past = Instant::now() - Duration::from_millis(500);
        surfaces.layers.get_mut("tab:t").unwrap().watch.step(past, true, false);
        let looked = surfaces.watch(&helper);
        assert!(surfaces.layers["tab:t"].rearrange, "arranged and shown again at its next placing");
        assert!(looked.next.is_some_and(|n| n <= Duration::from_millis(800)), "a look asked for when the next try is due");
        assert!(surfaces.trace.lines().iter().any(|l| l.ends_with("tab:t Acted try 1 after 500 ms")), "{:?}", surfaces.trace.lines());
        // The repaint is a request of its own: a word for the one before it does not count.
        assert_eq!(surfaces.layers["tab:t"].revision, 1);
        surfaces.drawn("tab:t", Some((400., 300.)), Some([1., 1., 1., 1.]), 0, 0);
        assert_eq!(surfaces.layers["tab:t"].drawn, None);
        // The page says it drew at its size for the repaint, with its ground: right again, the ground under it.
        surfaces.drawn("tab:t", Some((400., 300.)), Some([1., 1., 1., 1.]), 0, 1);
        let looked = surfaces.watch(&helper);
        assert!(looked.next.is_none());
        assert_eq!(surfaces.layers["tab:t"].ground, Some([1., 1., 1., 1.]));
        assert!(surfaces.trace.lines().iter().any(|l| l.contains("tab:t Recovered")), "{:?}", surfaces.trace.lines());
    }

    #[test]
    fn only_pages_that_should_show_are_watched() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        let past = Instant::now() - Duration::from_secs(5);
        for (id, layer) in [
            ("tab:unplaced", Layer { placed: None, ..shown(None) }),
            ("tab:resting", Layer { sight: SurfaceSight::Away, ..shown(None) }),
            ("tab:faded", Layer { placed: Some(Place { opacity: 0., ..Place::at_home(0., 0., 400., 300.) }), ..shown(None) }),
            ("composer~echo", shown(None)),
            ("pointer~tab:x", shown(None)),
        ] {
            surfaces.layers.insert(id.into(), layer);
            surfaces.layers.get_mut(id).unwrap().watch.step(past, true, false);
        }
        surfaces.watch(&helper);
        assert!(surfaces.layers.values().all(|l| !l.rearrange));
        assert!(!surfaces.trace.lines().iter().any(|l| l.contains("Acted")));
    }

    #[test]
    fn a_page_not_drawn_yet_is_late_and_a_page_loading_is_taken_at_its_word() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:first".into(), Layer { ready: false, context: 0, ..shown(None) });
        surfaces.watch(&helper);
        assert!(surfaces.layers["tab:first"].watch.lasted(Instant::now()).is_some(), "its first frame awaited");
        // A site still loading cannot be checked: it said so, and is taken at its word.
        surfaces.layers.insert("tab:site".into(), shown(None));
        surfaces.drawn("tab:site", None, None, 0, 0);
        assert_eq!(surfaces.layers["tab:site"].drawn, Some((400, 300)));
    }

    #[test]
    fn a_page_told_something_new_is_in_a_new_state_and_must_say_it_drew_in_it() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("overlay".into(), shown(Some((400, 300))));
        surfaces.layers.insert("settings".into(), Layer { placed: None, ..shown(Some((400, 300))) });
        surfaces.context(&helper, "overlay", serde_json::json!({ "overlay": { "kind": "usage" } }));
        surfaces.context(&helper, "settings", serde_json::json!({ "section": "general" }));
        assert_eq!(surfaces.layers["overlay"].drawn, None, "the Usage panel is not taken as shown until the page drew after it");
        assert_eq!((surfaces.layers["overlay"].epoch, surfaces.layers["settings"].epoch), (1, 1), "each context a state of its own");
        assert_eq!(surfaces.layers["settings"].drawn, None, "out of sight too: its word was for the state before");
        // Its word for that state counts; the same context again is nothing new.
        surfaces.drawn("overlay", Some((400., 300.)), None, 1, 0);
        surfaces.context(&helper, "overlay", serde_json::json!({ "overlay": { "kind": "usage" } }));
        assert_eq!(surfaces.layers["overlay"].drawn, Some((400, 300)));
        assert_eq!(surfaces.layers["overlay"].epoch, 1);
    }

    /// Copied from the review of 9e36ed18 (review-tests/surface-state.generated.rs), on the real
    /// `Surfaces`: the context's invalidation is `Surfaces::context` itself (the review set `drawn`
    /// to None by hand), and the page's words carry the epoch and revision they answer (the
    /// older reply names epoch 0, the state before the context).
    #[test]
    fn a_context_invalidated_frame_cannot_be_revalidated_by_an_older_same_size_reply() {
        let (helper, _said) = Helper::none();
        let mut s = Surfaces::new();
        s.layers.insert("overlay".into(), Layer { sent: (600, 300), ..Default::default() });
        let t = Instant::now();
        let mut w = Watch::default();
        s.drawn("overlay", Some((600., 300.)), None, 0, 0);
        // Actual Surfaces::context invalidation: a new state, epoch 1.
        s.context(&helper, "overlay", serde_json::json!({ "overlay": { "kind": "image" } }));
        assert_eq!(w.step(t, true, false), Verdict::Wait(Some(crate::surface_watch::LATE)));
        // The previous context's outstanding probe answers. The newer probe has no frame.
        s.drawn("overlay", Some((600., 300.)), None, 0, 0);
        let l = &s.layers["overlay"];
        assert!(matches!(w.step(t + Duration::from_millis(100), true, l.drawn == Some(l.sent)), Verdict::Wait(_)), "old reply disables the safety net for the still-undrawn new context");
        // The newer probe's own answer does certify it.
        s.drawn("overlay", Some((600., 300.)), None, 1, 0);
        let l = &s.layers["overlay"];
        assert_eq!(l.drawn, Some(l.sent));
    }

    /// Copied from the review of 9e36ed18, its words with their epoch and revision (both 0 here).
    #[test]
    fn opaque_to_transparent_must_clear_the_previous_ground() {
        let mut s = Surfaces::new();
        s.layers.insert("overlay".into(), Layer { sent: (600, 300), ..Default::default() });
        s.drawn("overlay", Some((600., 300.)), Some([1., 1., 1., 1.]), 0, 0);
        // Helper omits ground when the page is now transparent: this is a completed probe, not a loading reply.
        s.drawn("overlay", Some((600., 300.)), None, 0, 0);
        assert_eq!(s.layers["overlay"].ground, None, "the previous white ground still covers the native drawing");
        // A page still loading says nothing of its ground: what is there stays.
        s.drawn("overlay", Some((600., 300.)), Some([0., 0., 0., 1.]), 0, 0);
        s.drawn("overlay", None, None, 0, 0);
        assert_eq!(s.layers["overlay"].ground, Some([0., 0., 0., 1.]));
    }

    /// The grey flash of a new tab (a panel's «Nuova scheda», a chat's Immagini): a page just opened
    /// puts no colour of its own on its clip, so until it has drawn in the person's look what shows is
    /// the shell's ground, already in the window's palette. Its first, still clear frame (index.html
    /// keeps it so until its look is on: renderer surfaces/firstLook.ts) leaves none either; its
    /// looked frame then gives its own, light or dark, never a grey the shell chose.
    #[test]
    fn a_new_page_has_no_ground_until_it_draws_in_its_look() {
        let (helper, _peer) = Helper::piped();
        for (id, looked) in [("tab:new", [0.02, 0.02, 0.02, 1.]), ("tab:imagine", [0.98, 0.98, 0.98, 1.])] {
            let mut s = Surfaces::new();
            s.open(&helper, id, SurfaceQuery::Tab { tab: "t".into(), conversation: "c".into() }, (400., 300.));
            assert_eq!(s.layers[id].ground, None, "{id}: a fresh clip has a colour of its own");
            // Loading: no size, no ground said.
            s.drawn(id, None, None, 0, 0);
            assert_eq!(s.layers[id].ground, None);
            // Drawn, still clear before its look.
            s.drawn(id, Some((400., 300.)), None, 0, 0);
            assert_eq!(s.layers[id].ground, None, "{id}: a clear first frame gave a ground");
            s.drawn(id, Some((400., 300.)), Some(looked), 0, 0);
            assert_eq!(s.layers[id].ground, Some(looked));
        }
    }

    #[test]
    fn a_parked_orchestra_is_sized_once_and_never_resurfaces_as_a_stretched_old_frame() {
        let (helper, _) = Helper::none();
        let mut s = Surfaces::new();
        let (id, split, full, now) = ("tab:list", (400., 300.), (1100., 300.), Instant::now());
        s.layers.insert(id.into(), Layer { placed: None, ..shown(Some((400, 300))) });
        assert!(s.prepare_agents(&helper, id, split, true, now));
        assert!(!s.prepare_agents(&helper, id, full, false, now));
        assert!(s.layers[id].wanted_awake);
        s.layers.get_mut(id).unwrap().wanted_awake = false;
        assert!(!s.prepare_agents(&helper, id, full, false, now));
        assert!(!s.layers[id].wanted_awake);
        assert_eq!(s.layers[id].revision, 1);
        s.drawn(id, Some(full), None, 0, 0);
        assert!(!s.prepare_agents(&helper, id, full, true, now));
        s.drawn(id, None, None, 0, 1);
        assert!(!s.prepare_agents(&helper, id, full, true, now));
        s.drawn(id, Some(full), None, 0, 1);
        assert!(s.prepare_agents(&helper, id, full, true, now));
        assert!(!s.prepare_agents(&helper, id, split, true, now));
        assert!(s.prepare_agents(&helper, id, split, true, now + Duration::from_secs(1)));
    }

    #[test]
    fn a_size_asked_names_its_revision_and_only_its_answer_counts() {
        let (helper, _said) = Helper::none();
        let mut s = Surfaces::new();
        s.layers.insert("tab:t".into(), shown(Some((400, 300))));
        s.resize(&helper, "tab:t", (420., 300.));
        assert_eq!(s.layers["tab:t"].revision, 1);
        // A word for the size before (revision 0) does not count, though its size were right.
        s.drawn("tab:t", Some((420., 300.)), None, 0, 0);
        assert_eq!(s.layers["tab:t"].drawn, Some((400, 300)));
        assert!(s.trace.lines().iter().any(|l| l.ends_with("tab:t Stale epoch 0 revision 0")));
        s.drawn("tab:t", Some((420., 300.)), None, 0, 1);
        assert_eq!(s.layers["tab:t"].drawn, Some((420, 300)));
    }

    #[test]
    fn a_new_size_gives_the_page_its_own_time_to_draw() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:t".into(), shown(Some((400, 300))));
        let past = Instant::now() - Duration::from_millis(500);
        surfaces.layers.get_mut("tab:t").unwrap().watch.step(past, true, false);
        // A size told now (a divider dragged): the page's time starts again, so no act yet.
        surfaces.resize(&helper, "tab:t", (420., 300.));
        assert_eq!(surfaces.layers["tab:t"].sent, (420, 300));
        surfaces.watch(&helper);
        assert!(!surfaces.layers["tab:t"].rearrange);
        assert!(surfaces.trace.lines().iter().any(|l| l.ends_with("tab:t Sized 420x300")));
    }

    #[test]
    fn the_frames_a_page_showed_late_or_nothing_are_counted_for_the_checks() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        surfaces.layers.insert("tab:behind".into(), shown(Some((300, 300))));
        surfaces.layers.insert("tab:empty".into(), Layer { ready: false, context: 0, ..shown(None) });
        surfaces.layers.insert("tab:still".into(), Layer { ready: false, still_set: true, ..shown(None) });
        for _ in 0..3 {
            surfaces.watch(&helper);
        }
        assert_eq!(surfaces.layers["tab:behind"].frames, [3, 3, 0]);
        assert_eq!(surfaces.layers["tab:empty"].frames, [3, 0, 3]);
        assert_eq!(surfaces.layers["tab:still"].frames, [3, 0, 0], "its picture stands in: not a hole");
        let beliefs = surfaces.beliefs();
        assert!(beliefs.contains("tab:behind: at 0,0 400x300 o1.00 sent 400x300 drawn 300x300"), "{beliefs}");
        assert!(beliefs.contains("frames 3/0/3"), "{beliefs}");
        assert_eq!(surfaces.layers["tab:empty"].frames, [0, 0, 0], "counted afresh after each look");
    }

    /// What a look of the net costs a frame while all is well, with twenty pages held and twelve
    /// placed (the window's busiest: chats kept, tabs, the composer, islands). Run by hand:
    /// `cargo test --release -p cadrega-shell -- --ignored the_net_costs`.
    #[test]
    #[ignore]
    fn the_net_costs_little_while_all_is_well() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        for i in 0..20 {
            let layer = if i < 12 { shown(Some((400, 300))) } else { Layer { placed: None, ..shown(Some((400, 300))) } };
            surfaces.layers.insert(format!("tab:{i:032}"), layer);
        }
        let rounds = 100_000;
        let start = Instant::now();
        for _ in 0..rounds {
            std::hint::black_box(surfaces.watch(&helper));
        }
        let each = start.elapsed() / rounds;
        eprintln!("the net: {each:?} a frame for 20 pages, 12 placed");
        assert_eq!(surfaces.trace.len(), 0);
    }

    #[test]
    fn the_far_swipe_read_ahead_expires_without_waiting_for_an_unrelated_draw() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        let id = "chat:far";
        let now = Instant::now();
        let after = Duration::from_secs(10);
        s.open(&helper, id, SurfaceQuery::Chat { conversation:"far".into() }, (200.,200.));
        s.read_ahead(id, Some(now + after));
        assert_eq!(s.sight(&helper, now, after), Some(now + after));
        assert!(!s.is_resting(id));
        assert_eq!(s.sight(&helper, now + after, after), None);
        assert!(s.is_resting(id));
        s.read_ahead(id, Some(now + 2 * after));
        s.keep_awake(id); // a space or the neighbour of the chat in front
        assert_eq!(s.sight(&helper, now + after, after), None);
        assert!(!s.is_resting(id));
    }

    #[test]
    fn a_bot_switch_wakes_just_its_target_before_the_slide() {
        let (helper, _peer) = Helper::piped();
        let mut surfaces = Surfaces::new();
        let now = Instant::now();
        for id in ["chat:bot", "chat:neighbour"] {
            surfaces.open(&helper, id, SurfaceQuery::Chat { conversation: id.into() }, (700., 600.));
        }
        surfaces.sight(&helper, now, Duration::ZERO);
        assert!(surfaces.is_resting("chat:bot"));
        surfaces.calm = false;
        surfaces.keep_awake("chat:neighbour");
        surfaces.prepare_switch(&helper, "chat:bot", (900., 650.));
        surfaces.sight(&helper, now, Duration::ZERO);
        assert!(!surfaces.is_resting("chat:bot"));
        assert!(surfaces.is_resting("chat:neighbour"));
        assert_eq!(surfaces.layers["chat:bot"].sent, (900, 650));
    }

    #[test]
    fn wanted_awake_again_a_resting_page_wakes_once_nothing_moves() {
        let (helper, _said) = Helper::none();
        let mut surfaces = Surfaces::new();
        let long_ago = Instant::now().checked_sub(Duration::from_secs(30)).unwrap();
        surfaces.layers.insert("chat:c".into(), Layer { page: true, away: Some(long_ago), ..Default::default() });
        let now = Instant::now();
        let after = Duration::from_secs(10);
        assert_eq!(surfaces.sight(&helper, now, after), None);
        assert!(surfaces.is_resting("chat:c"));
        surfaces.calm = false;
        surfaces.keep_awake("chat:c");
        surfaces.sight(&helper, now, after);
        assert!(surfaces.is_resting("chat:c"), "not while something moves");
        surfaces.calm = true;
        surfaces.keep_awake("chat:c");
        assert_eq!(surfaces.sight(&helper, now, after), None);
        assert!(!surfaces.is_resting("chat:c"));
        assert_eq!(surfaces.sight(&helper, now, after), Some(now + after));
        assert!(!surfaces.is_resting("chat:c"));
    }
    #[test]
    fn lettura_p4_the_stuck_composer_is_opened_again_at_once() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        s.test_open(&helper, crate::column::COMPOSER, SurfaceQuery::Composer);
        let first = helper.generation(crate::column::COMPOSER);
        s.close(&helper, crate::column::COMPOSER);
        s.open(&helper, crate::column::COMPOSER, SurfaceQuery::Composer, (800., 200.));
        eprintln!("LETTURA P4: composer generation before {first:?}, after the watchdog's reopen {:?}, pending {:?}",
            helper.generation(crate::column::COMPOSER), s.pending_close(crate::column::COMPOSER));
        assert_ne!(helper.generation(crate::column::COMPOSER), first, "the watchdog's new page is opened in the same frame, as on the base");
    }

    #[test]
    fn an_explicit_close_after_a_timeout_must_still_wait_for_unsaved_edits() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        let now = Instant::now();
        let id = "tab:editor";
        s.test_open(&helper, id, SurfaceQuery::Tab { tab: "editor".into(), conversation: "c".into() });
        let wire = helper.generation(id).unwrap();
        s.close_at(&helper, id, now);
        s.sight(&helper, now + CLOSE_ACK_GUARD, Duration::from_secs(10));
        assert!(s.pending_close(id).is_none());
        s.close_tab(&helper, id);
        assert_eq!(s.pending_close(id), Some(wire));
        assert!(s.kept(id));
        assert!(s.is_ready(id));
    }

    #[test]
    fn lettura_p3b_a_close_never_answered_holds_its_name_for_ever() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        let t0 = Instant::now();
        let after = Duration::from_secs(10);
        s.test_open(&helper, "settings", SurfaceQuery::Settings { section: None });
        let wire = helper.generation("settings");
        s.close_unused(&helper, "settings", false, t0, Duration::ZERO, None);
        assert!(s.pending_close("settings").is_some());
        let mut deadlines = Vec::new();
        for minutes in [0u64, 1, 10, 60, 600] {
            let at = t0 + Duration::from_secs(60 * minutes);
            s.open(&helper, "settings", SurfaceQuery::Settings { section: None }, (800., 600.));
            s.test_place("settings", true);
            s.sight(&helper, at, after);
            deadlines.push(s.next_close_guard());
            assert!(s.takes("settings", 0.5, 0.5), "the returning still consumes the press");
            if at < t0 + CLOSE_ACK_GUARD {
                assert!(!s.has("settings") && !s.is_ready("settings") && s.page("settings").is_none());
                assert!(s.point_in("settings", 0.5, 0.5).is_none());
            }
            assert_eq!(helper.generation("settings"), wire, "no new opening");
        }
        assert_eq!(deadlines, [Some(t0 + CLOSE_ACK_GUARD), None, None, None, None]);
        assert!(s.pending_close("settings").is_none());
        assert_eq!(s.expired_closes, [("settings".to_string(), wire.unwrap())], "the failure is reported once");
        let expected = format!("settings#{}", wire.unwrap());
        assert!(s.closed(&expected), "even a late definitive reply releases the original generation");
        helper.forget_closed(&expected);
        s.open(&helper, "settings", SurfaceQuery::Settings { section: None }, (800.,600.));
        assert_ne!(helper.generation("settings"), wire);
        assert!(!s.closed(&expected));
    }

    #[test]
    fn lettura_p3a_a_settings_close_refused_once_is_tried_again_after_the_next_dismissal() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        let away = Duration::from_secs(300);
        let t0 = Instant::now();
        s.test_open(&helper, "settings", SurfaceQuery::Settings { section: None });
        assert_eq!(s.close_unused(&helper, "settings", false, t0, away, None), Some(t0 + away));
        assert_eq!(s.close_unused(&helper, "settings", false, t0 + away, away, None), None);
        assert!(s.pending_close("settings").is_some());
        assert!(s.kept("settings"));
        // Reopened, used, dismissed again; an hour later.
        let t1 = t0 + 2 * away;
        s.close_unused(&helper, "settings", true, t1, away, None);
        let t2 = t1 + Duration::from_secs(60);
        let due = s.close_unused(&helper, "settings", false, t2, away, None);
        let later = s.close_unused(&helper, "settings", false, t2 + Duration::from_secs(3600), away, None);
        eprintln!("LETTURA P3a: after a refusal, due after the next dismissal {due:?}, an hour later pending {:?}", s.pending_close("settings"));
        assert!(due.is_some() || later.is_none() && s.pending_close("settings").is_some(),
            "a refused Settings is never closed again: it lives for the session");
    }

    #[test]
    fn settings_and_diff_retry_on_the_same_generation_until_used_or_released() {
        let (helper, _peer) = Helper::piped();
        let mut s = Surfaces::new();
        let policy = crate::surface_policy::policy();
        for (id, delay) in [(crate::keyboard::SETTINGS, policy.settings_away), (crate::timeline::islands::DIFF_SURFACE, policy.diff_away)] {
            let now = Instant::now();
            s.test_open(&helper, id, SurfaceQuery::Settings { section: None });
            let wire = helper.generation(id).unwrap();
            s.close_unused(&helper, id, false, now, Duration::ZERO, None);
            for i in 0..2 {
                let at = now + policy.settings_away * i;
                assert!(s.kept_at(id, at));
                let due = at + policy.settings_away;
                assert_eq!(s.close_unused(&helper, id, false, due - Duration::from_millis(1), delay, None), Some(due));
                s.close_unused(&helper, id, false, due, delay, None);
                assert_eq!(s.pending_close(id), Some(wire));
            }
            let back = now + 2 * policy.settings_away;
            assert!(s.kept_at(id, back));
            s.open(&helper, id, SurfaceQuery::Settings { section: None }, (1.,1.));
            assert_eq!(s.close_unused(&helper, id, true, back, delay, None), None);
            assert_eq!(helper.generation(id), Some(wire));
            let left = back + 6 * policy.settings_away;
            assert_eq!(s.close_unused(&helper, id, false, left, delay, None), Some(left + delay));
        }
    }

    #[test]
    fn multi_hole_subtraction_keeps_margins_visible_and_unions_overlaps() {
        assert!(!ExtraHole { rect: [f32::NAN, 0., 10., 10.], top_r: 0., bottom_r: 0. }.finite());
        assert!(!ExtraHole { rect: [0., 0., 0., 10.], top_r: 0., bottom_r: 0. }.finite());
        assert!(!ExtraHole { rect: [0., 0., 10., -1.], top_r: 0., bottom_r: 0. }.finite());
        assert!(ExtraHole { rect: [13., 400., 674., 45.], top_r: 21., bottom_r: 0. }.finite());

        let shown = NSRect::new(NSPoint::new(0., 0.), NSSize::new(1000., 800.));
        // Card with 2 px outer ring overlapping the tray's flat bottom at y = 600.
        let card = NSRect::new(NSPoint::new(100., 598.), NSSize::new(700., 94.));
        let tray = NSRect::new(NSPoint::new(113., 555.), NSSize::new(674., 45.));
        let pill = NSRect::new(NSPoint::new(343., 512.), NSSize::new(214., 34.));
        let has = |path: *mut std::ffi::c_void, x: f64, y: f64| unsafe {
            CGPathContainsPoint(path, std::ptr::null(), NSPoint::new(x, y), true)
        };
        unsafe {
            let path = build_hole_path(shown, (card, 27.), &[(tray, 21., 0.), (pill, 17., 17.)]);
            assert!(!path.is_null());
            // Tab visible away from cutouts.
            assert!(has(path, 50., 50.));
            // Tab visible inside the 13 px margin beside the inset tray ear.
            assert!(has(path, 105., 575.), "left margin beside tray ear stays visible");
            assert!(has(path, 795., 575.), "right margin beside tray ear stays visible");
            // Tray ear itself cut out, with top-left corner rounded and bottom-left square.
            assert!(!has(path, 450., 575.), "tray ear interior cut out");
            assert!(has(path, 115., 557.), "tray top-left rounded corner stays visible");
            assert!(!has(path, 115., 597.), "tray bottom-left square corner cut out");
            // Overlap seam (y = 599 is inside both tray [555..600] and card [598..692]) stays cut!
            assert!(!has(path, 450., 599.), "overlapping seam must not flip opaque under even-odd");
            // Card interior cut out.
            assert!(!has(path, 450., 645.));
            // LiveDiff pill cut out, with margins beside it and gap below it visible.
            assert!(!has(path, 450., 529.), "centred live-diff pill interior cut out");
            assert!(has(path, 200., 529.), "left margin beside live-diff pill stays visible");
            assert!(has(path, 700., 529.), "right margin beside live-diff pill stays visible");
            assert!(has(path, 450., 550.), "gap between live-diff pill and tray stays visible");
            CGPathRelease(path);
        }
    }

}
