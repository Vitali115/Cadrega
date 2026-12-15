//! The side chats in the Panoramica (docs/shell.md, "The side chats in the Panoramica").
//!
//! The Panoramica takes the panel apart: every tab is a window. A web tab is its page, scaled
//! by the window server. A side chat is drawn natively, and GPUI cannot scale an element: so,
//! as the chat in front does (timeline/pictures.rs), each side chat shows there by a picture
//! of its timeline kept on the GPU, under its header drawn at the window's scale. Ten chats
//! open are ten textures: the window draws them for nothing, and what they cost is taking them.
//!
//! - **The side chat in front** is pictured from the screen once it has been still a moment,
//!   as the chat in front is; opening the Panoramica on one that just changed waits for its
//!   picture where it is, at most `pictures::WAIT`.
//! - **A chat at rest** has drawn nothing: the camera, a timeline that follows no chat, lays
//!   it out out of sight from one read of its page (timeline/native/camera.rs) and paints it
//!   once, for the picture alone. One at a time, a few milliseconds a frame, in the round's
//!   order (side_round.rs): once after the chat changes, never again until it does.
//! - **A chat at work** the Panoramica shows is alive in its window (`side_follow`). It has
//!   a timeline of its own there, as at home (side.rs `Lens`: the same one, if it was the side
//!   chat in sight, and the one that shows it when its window is chosen), which follows its
//!   chat and is quiet: what it hears asks the window for no frame. The Panoramica steps the
//!   followed timelines itself, at a pace (`side_pace`): a frame every so often while one
//!   has something new, `LENS_A_FRAME` of them stepped and pictured in it, the one pictured
//!   longest ago first, none more often than its rate and all together no more than a budget
//!   a second; only while nothing moves. How many are followed, how often each is pictured
//!   and the budget are the person's (`Quality`: Settings › Moveset, as a game's graphics;
//!   "balanced" follows eight, ten times a second each, forty in all: 2 ms a picture,
//!   measured, is what the budget is for). The chats at work past those followed are pictured
//!   again by the camera, four pictures a second in all. With no chat at work the pace stops.
//! - **Its composer** is not in its window: the one of the side chat in front fades as the
//!   Panoramica opens and comes back as it closes on it; the timeline keeps the place it has
//!   at home, the footer's band left to the window's ground, so nothing moves on the way back.
use crate::kit::fonts::Tracking;
use crate::kit::text::Typeset;
use crate::motion::Rect;
use crate::shell::Shell;
use crate::side::SIDE_HEADER;
use crate::side_round::{self as round, GIVE_UP, Next, Round, Stamp};
use crate::sidebar::style::kind;
use crate::timeline::layout::Rect as TRect;
use crate::timeline::native::{self, NativeTimeline};
use crate::timeline::pictures::{Arrived, Book, Take};
use gpui::{AnyElement, Context, IntoElement, ParentElement, Styled, Window, div, prelude::FluentBuilder, px};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// At home keep the panel's pictures. While browsing, allow the previous grids to
/// share the spare slots with adjacent grids up to the same hard limit.
pub const KEPT: usize = 12;
pub const KEPT_MOST: usize = 24;

fn picture_room(open: bool, tabs: usize) -> usize {
    if open { KEPT_MOST } else { tabs.clamp(KEPT, KEPT_MOST) }
}
/// How much shorter than its place a picture may be and still stand for the chat (its
/// composer was taller when it was taken from the screen: a message being typed): it shows
/// from the bottom, and is not taken again for that.
const SHORTER: f32 = 240.;
/// How long a picture waits for the images its chat's blocks asked for. The wait lies inside
/// `GIVE_UP` (side_round.rs), the whole budget of one picture from its read asked: a read and a
/// layout that take more than `GIVE_UP - IMAGES` leave the images' wait cut short by it, and the
/// picture is given up (and tried again after `BACK_OFF`) rather than taken without its images.
/// Left so: the bound is the whole picture's, and a chat that slow is tried again later.
const IMAGES: Duration = Duration::from_millis(1500);
/// What laying a chat out for its picture may spend in a frame: little while something moves
/// (the frame is the motion's), more at rest.
const MOVING_MS: f64 = 1.5;
const RESTING_MS: f64 = 3.;
/// The followed chats' pace is a frame no more often than this, and no more seldom than
/// `TICK_MOST` while one has something new to show (the frames the window draws anyway count:
/// the pace asks for one only where none came).
const TICK_LEAST: Duration = Duration::from_millis(16);
const TICK_MOST: Duration = Duration::from_millis(100);
/// How many followed chats are stepped and pictured in a frame. Each is about 2 ms of the main
/// thread (its step, its painting, the picture's replay and encoding: measured 2026-11-13).
const LENS_A_FRAME: usize = 2;
/// How long the first one's step may have taken for a second to follow in the same frame.
const LENS_LIGHT: Duration = Duration::from_micros(1200);

/// The Panoramica's quality as the person set it (Settings › Moveset; packages/contracts
/// `panoramicaSchema`), in the pace's own terms. What the Panoramica spends on the chats that
/// write is the budget, and does not grow with them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Quality {
    /// How many side chats at work are followed at once (none: every window is a picture
    /// the camera takes again).
    pub live: usize,
    /// A followed chat is pictured again no sooner than this after its last picture.
    pub every: Duration,
    /// All of them together are pictured no more than this many times a second.
    pub a_second: f32,
    /// A frame this often while one has something new to show.
    pub tick: Duration,
}

impl Quality {
    /// From the appearance's numbers, each brought within its bounds; "max" without them.
    pub(crate) fn of(set: Option<&cadrega_core_client::Panoramica>) -> Quality {
        let within = |value: Option<f64>, least: f32, most: f32, usual: f32| value.filter(|v| v.is_finite()).map_or(usual, |v| (v as f32).clamp(least, most));
        let live = within(set.map(|s| s.live), 0., 16., 16.).round() as usize;
        let rate = within(set.map(|s| s.rate), 1., 30., 30.);
        let budget = within(set.map(|s| s.budget), 4., 120., 120.);
        // Often enough for each chat's rate and for the budget, `LENS_A_FRAME` to a frame.
        // In whole microseconds: a tenth of a second is 100 ms, not the 100.000001 a float makes.
        let micros = |seconds: f32| Duration::from_micros((seconds * 1e6).round() as u64);
        let tick = micros((1. / rate).min(LENS_A_FRAME as f32 / budget)).clamp(TICK_LEAST, TICK_MOST);
        Quality { live, every: micros(1. / rate), a_second: budget, tick }
    }
}
/// The footer's height taken for a side chat until a side composer's page has said one. A
/// number that does not move: taken from the chat in front's footer, every line typed there
/// changed the height the side chats are laid out at, and all their pictures were taken again.
const FOOTER: f32 = 112.;

/// A side chat's window in the Panoramica this frame: where, its scale, how faded.
#[derive(Clone, Debug)]
pub struct SideWindow {
    /// The panel that placed the miniature, even for a pinned chat shared by two panels.
    pub owner: crate::front::Front,
    pub chat: String,
    pub body: Rect,
    pub rect: Rect,
    pub scale: f32,
    pub opacity: f32,
}

/// A side chat of the panel at home: where its timeline is laid out, and its column (width,
/// how much narrower its rows are, its view's height).
#[derive(Clone, Debug)]
pub(crate) struct SideTab {
    pub chat: String,
    pub rect: TRect,
    pub column: (f32, f32, f32),
    /// Where its rows' column starts (the place's left, moved as the side composer's page
    /// moves its footer).
    pub left: f32,
}

/// A picture on its way: the chat, when its page was asked (ms), where it is laid out, and
/// whether it has been painted (the GPU has it, or its picture already showed it).
struct Shot {
    chat: String,
    asked: f64,
    started: Instant,
    rect: TRect,
    column: (f32, f32, f32),
    left: f32,
    painted: bool,
    /// Since when it waits for the images its blocks asked for, and whether it was laid out
    /// again once they came.
    images: Option<Instant>,
    reflowed: bool,
}

#[derive(Default)]
pub struct Pictures {
    /// What each side chat's picture stands for, and the pictures kept on the GPU.
    pub(crate) book: Option<Rc<RefCell<Book>>>,
    pub(crate) kept: HashMap<String, gpui::KeptPicture>,
    round: Round,
    shot: Option<Shot>,
    /// The side chats' windows the Panoramica laid out this frame (shell.rs `pano_windows`).
    pub(crate) windows: Vec<SideWindow>,
    /// When the round is next looked at by its timer.
    due: Option<Instant>,
    /// The side chat live in sight this frame, and its timeline's size.
    pub(crate) live: Option<(String, (f32, f32))>,
    /// The panel's side chats as the round was last told them.
    told: Vec<String>,
    /// Side chats are followed in the Panoramica this frame, and the pace that steps them runs.
    following: bool,
    pacing: bool,
    /// A followed chat's picture came back since the last frame: the pace's next frame shows it.
    fresh: bool,
    /// When the followed chats were last looked at in a frame, and the pictures they may still
    /// take (a bucket filled by the quality's budget, two frames' worth at most).
    framed: Option<Instant>,
    allowance: f32,
    /// The footer's height at rest, the rows' narrowing and their shift a side composer's page
    /// said, and the zoom it said them at.
    pub(crate) metrics: Option<(f32, f32, f32)>,
    metrics_zoom: f32,
}

impl Pictures {
    /// A picture is on its way: the camera lays its chat out, and is kept.
    pub fn shooting(&self) -> bool {
        self.shot.is_some()
    }

    /// The side composer's page said its footer: the other side chats are laid out for their
    /// pictures above the footer at rest, the lowest it has said at this zoom. One that grows
    /// as a message is typed is not the height they have when they come in front.
    pub(crate) fn footer_said(&mut self, footer: f32, narrow: f32, shift: f32, zoom: f32) {
        let lowest = match self.metrics {
            Some((was, ..)) if self.metrics_zoom == zoom => was.min(footer),
            _ => footer,
        };
        self.metrics = Some((lowest, narrow, shift));
        self.metrics_zoom = zoom;
    }

    /// The core is elsewhere now: the picture on its way was asked of a connection that is gone.
    pub(crate) fn forget_shot(&mut self) {
        self.shot = None;
    }

    /// The side chat in sight was pictured from the screen as the chats' list says it now.
    pub(crate) fn noted(&mut self, chat: &str, as_listed: &cadrega_core_client::Conversation, look: u64, now: Instant) {
        self.round.noted(chat, stamp_of(as_listed, look), now);
    }
}

/// Whether a followed chat's timeline is to be stepped and pictured now: it has something new
/// and was not pictured within `every` (the quality's rate), give or take half a tick. A chat
/// is looked at on the ticks, and its last picture was taken a little into one: held to the
/// whole of `every`, the tick it was due on came a moment too soon every other time, and
/// three chats at ten a second each were drawn seven times (2026-11-13).
fn lens_due(lens: &crate::side::Lens, quality: &Quality, now: Instant, cx: &gpui::App) -> bool {
    let every = quality.every.saturating_sub(quality.tick / 2);
    lens.pictured.is_none_or(|at| now.duration_since(at) >= every) && (lens.stale || lens.entity.read(cx).is_stale())
}

/// What a followed chat's timeline gives the pace (`side_has_reason`).
struct LensReason {
    /// Awake, and not the side chat in sight (which asks for its own frames).
    followed: bool,
    /// Something still to step: a push not drawn, an end not shown, an animation of its own.
    stale: bool,
    running: bool,
}

/// The pace lives while the Panoramica is shown in sight and a followed timeline has a turn
/// running or something still to step; otherwise it ends, and nothing is left running.
fn pace_has_reason(shown: bool, lenses: impl IntoIterator<Item = LensReason>) -> bool {
    shown && lenses.into_iter().any(|l| l.followed && (l.stale || l.running))
}

fn stamp_of(chat: &cadrega_core_client::Conversation, look: u64) -> Stamp {
    Stamp { updated: chat.updated_at.to_bits(), run: chat.run_id.clone(), look }
}

/// Whether a picture stands for a chat at `size`: of its width, and no taller than its place
/// nor more than `SHORTER` shorter.
fn stands_for(held: &crate::timeline::pictures::Held, size: (f32, f32)) -> bool {
    (held.size.0 - size.0).abs() <= 2. && held.size.1 <= size.1 + 2. && held.size.1 >= size.1 - SHORTER
}

impl Shell {
    /// The side chats' pictures, kept on the GPU, noted as the GPU finishes them.
    pub(crate) fn side_pictures_start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.side.pictures.book.is_some() {
            return;
        }
        let (send, mut arrivals) = futures::channel::mpsc::unbounded();
        self.side.pictures.book = Some(Rc::new(RefCell::new(Book::new(send).keeping(KEPT))));
        cx.spawn_in(window, async move |this, cx| {
            use futures::StreamExt;
            while let Some(arrived) = arrivals.next().await {
                if this.update_in(cx, |shell, window, cx| shell.side_picture(arrived, window, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    /// A side chat's picture is finished: kept, the one it replaces and those past the budget
    /// let go; the Panoramica waiting for it goes on.
    fn side_picture(&mut self, arrived: Arrived, window: &mut Window, cx: &mut Context<Self>) {
        let Some(book) = self.side.pictures.book.clone() else { return };
        let now = Instant::now();
        let Arrived { chat, owner, ticket, held, picture } = arrived;
        // A later request is on its way: this one is let go, and that one not held back.
        let superseded = book.borrow().chats.get(&chat).is_none_or(|e| e.owner != owner || e.ticket != ticket);
        let (kept, gone) = book.borrow_mut().arrived(&chat, owner, ticket, held, picture.is_some(), now);
        if let Some(picture) = picture {
            let old = if kept { self.side.pictures.kept.insert(chat.clone(), picture) } else { Some(picture) };
            if let Some(old) = old {
                window.release_kept_picture(old);
            }
        }
        for chat in gone {
            if let Some(old) = self.side.pictures.kept.remove(&chat) {
                window.release_kept_picture(old);
            }
        }
        if book.borrow().log {
            eprintln!("picture {:.1} side {chat}: {} {:.0}×{:.0}", native::epoch_ms(), if kept { "back" } else { "lost" }, held.size.0, held.size.1);
        }
        // One that came back with nothing (the GPU had no room for it) is left alone a while,
        // not asked again forty milliseconds later for as long as that lasts.
        if !kept && !superseded {
            self.side.pictures.round.failed(&chat, now);
        }
        self.pano_release(now);
        // While chats are followed the pace's next frame shows it: a frame for each picture
        // that comes back would be a frame more for each one taken.
        if self.side.pictures.pacing && self.side.pictures.following && !self.pano_holding(now) {
            self.side.pictures.fresh = true;
        } else {
            cx.notify();
        }
    }

    /// Whether the Panoramica waits for the side chat in sight to be pictured: it draws
    /// something its picture does not show.
    pub(crate) fn side_waits(&self) -> bool {
        let Some((chat, size)) = self.side.pictures.live.as_ref() else { return false };
        self.side.pictures.book.as_ref().is_some_and(|b| !b.borrow().ready(chat, *size, Instant::now()))
    }

    /// The footer's height and the rows' narrowing a side chat is laid out with: what a side
    /// composer's page said at rest, else a usual one.
    fn side_metrics(&self) -> (f32, f32, f32) {
        self.side.pictures.metrics.unwrap_or((FOOTER, 0., 0.))
    }

    /// The Panoramica's quality as the person set it.
    pub(crate) fn side_quality(&self) -> Quality {
        Quality::of(self.model.as_ref().and_then(|m| m.appearance.as_ref()).map(|a| &a.panoramica))
    }

    /// The look the side chats are drawn in, as one number: the theme's mode, the style's
    /// revision, and of the appearance what a timeline is drawn from (its colours, its font,
    /// the chats' views; not the moveset's own settings, nor the providers' order). A picture
    /// taken in another is taken again.
    pub(crate) fn side_look(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        self.style_rev.hash(&mut h);
        cadrega_i18n::locale_gen().hash(&mut h);
        (self.theme.mode == crate::kit::Mode::Dark).hash(&mut h);
        if let Some(mut drawn) = self.model.as_ref().and_then(|m| m.appearance.as_ref()).and_then(|a| serde_json::to_value(a).ok()) {
            if let Some(fields) = drawn.as_object_mut() {
                for other in ["panoramica", "doubleCommand", "movesetWalk", "providers", "canvasToolbar"] {
                    fields.remove(other);
                }
            }
            drawn.to_string().hash(&mut h);
        }
        h.finish()
    }

    /// The side chats of the chat in front's panel, each with its timeline's place at home.
    pub(crate) fn side_tabs(&self) -> Vec<SideTab> {
        self.side_tabs_for(&self.current)
    }

    fn side_tabs_for(&self, front: &crate::front::Front) -> Vec<SideTab> {
        // Side chats are this Mac's (S1): none beside a paired Computer's chat.
        if !self.column.on || front.here_chat().is_none() || self.is_bot(front) {
            return Vec::new();
        }
        let (mut frame, panel) = self.frame_for(front);
        frame.moving = None;
        frame.panel_open = true;
        let Some(body) = frame.regions().body else { return Vec::new() };
        let (footer, narrow, shift) = self.side_metrics();
        if body.w <= 1. {
            return Vec::new();
        }
        let mut tabs: Vec<SideTab> = Vec::new();
        for chat in panel.tabs.iter().filter_map(|t| self.side_chat_of(t)) {
            if front.here_chat() != Some(chat.as_str()) && !tabs.iter().any(|t| t.chat == chat) {
                let header = self.side_header_height(&chat);
                let h = body.h - header - footer;
                if h <= 1. { continue; }
                tabs.push(SideTab { chat, rect: TRect { x: body.x, y: body.y + header, w: body.w, h }, column: (body.w, narrow, h), left: body.x + shift });
            }
        }
        tabs
    }

    /// Something moves that a picture should not cost a frame of: a switch, a resize, a hold.
    fn side_moving(&self) -> bool {
        self.pending_chat().is_some() || !self.crossing_chats().is_empty() || !self.moveset_rests()
    }

    /// The round looked at: the next picture asked for if one is due and none is on its way,
    /// or one timer for when one will be. `live`: the side chat in sight, pictured from the
    /// screen.
    pub(crate) fn side_round(&mut self, tabs: &[SideTab], live: Option<&str>, followed: &[String], window: &mut Window, cx: &mut Context<Self>) {
        let now = Instant::now();
        let open = self.pano_showing();
        self.side.pictures.round.note_open(open, now);
        // Never schedule more pictures than can fit. During a crossing both grids
        // are drawn in the same frame and have identical last-use times.
        let room = picture_room(open, tabs.len());
        let tabs = &tabs[..tabs.len().min(room)];
        let chats: Vec<String> = tabs.iter().map(|t| t.chat.clone()).collect();
        if let Some(book) = self.side.pictures.book.as_ref() {
            for chat in book.borrow_mut().keep_panel(room, &chats) {
                if let Some(old) = self.side.pictures.kept.remove(&chat) {
                    window.release_kept_picture(old);
                }
            }
        }
        // The panel's side chats changed: what was read and remembered for the others goes
        // (a chat whose picture is kept is remembered with it).
        if chats != self.side.pictures.told {
            let kept = &self.side.pictures.kept;
            self.side.pictures.round.keep(|chat| kept.contains_key(chat) || chats.iter().any(|c| c == chat));
            if let Some(camera) = self.side.camera.clone() {
                camera.update(cx, |t, _| t.camera_keep(&chats));
            }
            self.side.pictures.told = chats;
        }
        // Start during opening as soon as the front is ready, within the camera's
        // smaller moving-frame budget. A swipe gives the destination priority.
        let prepare = self.pano_is_open() && self.pano_cross_from().is_none() && !self.side_moving();
        if self.side.pictures.shot.as_ref().is_some_and(|s| !s.painted && !self.side.pictures.told.contains(&s.chat)
            && !prepare) {
            self.side.pictures.forget_shot();
        }
        if self.side.pictures.shot.is_some() || (tabs.is_empty() && !open) {
            return;
        }
        let Some(model) = self.model.as_ref() else { return };
        let calm = !self.side_moving() && !self.pano_moving();
        let spare = room.saturating_sub(self.side.pictures.kept.len());
        let can_prepare = prepare && spare > 0 && self.column.on
            && model.workspace.as_ref().is_some_and(|w| w.tabs.iter().any(|t| t.kind == cadrega_core_client::TabKind::Chat));
        if tabs.is_empty() && !can_prepare { return }
        let book = self.side.pictures.book.clone();
        // The side chat whose tab the pointer is over: about to be chosen.
        let wanted = self.panel.strip.hovered().and_then(|id| {
            self.panel_of(&self.current).tabs.iter().find(|t| t.id == id).and_then(|t| self.side_chat_of(t))
        });
        let look = self.side_look();
        let mut seen: Vec<round::Tab> = tabs
            .iter()
            .filter(|t| Some(t.chat.as_str()) != live)
            .filter_map(|t| {
                let chat = model.state.conversation(&t.chat)?;
                let held = book.as_ref().and_then(|b| b.borrow().held(&t.chat)).filter(|_| self.side.pictures.kept.contains_key(&t.chat));
                let fits = held.as_ref().is_some_and(|h| stands_for(h, (t.rect.w, t.rect.h)));
                Some(round::Tab { chat: t.chat.clone(), stamp: stamp_of(chat, look), running: model.picture_moves(chat), pictured: held.is_some(), fits, wanted: wanted.as_deref() == Some(t.chat.as_str()), followed: followed.contains(&t.chat) })
            })
            .collect();
        let mut next = self.side.pictures.round.next(&seen, open, calm, now);
        let mut ahead = Vec::new();
        // Use the ordinary, paced camera only when the current panel is ready. No
        // live readers or refreshes for neighbours and no eviction to make room.
        if can_prepare && !matches!(next, Next::Shoot(_)) && seen.iter().all(|t| t.pictured && t.fits) {
            for tab in self.pano_neighbours().flat_map(|f| self.side_tabs_for(f)) {
                if self.side.pictures.kept.contains_key(&tab.chat) || self.side.pictures.told.contains(&tab.chat)
                    || seen.iter().any(|t| t.chat == tab.chat) { continue }
                let Some(chat) = model.state.conversation(&tab.chat) else { continue };
                seen.push(round::Tab { chat: tab.chat.clone(), stamp: stamp_of(chat, look), running: false,
                    pictured: false, fits: false, wanted: false, followed: false });
                ahead.push(tab);
                if ahead.len() == spare { break }
            }
            if !ahead.is_empty() {
                next = self.side.pictures.round.next(&seen, open, calm, now);
            }
        }
        match next {
            Next::Shoot(chat) => {
                let (Some(tab), Some(stamp)) = (tabs.iter().chain(&ahead).find(|t| t.chat == chat), seen.iter().find(|t| t.chat == chat).map(|t| t.stamp.clone())) else { return };
                let Some(entity) = self.side_camera(window, cx) else { return };
                let asked = native::epoch_ms();
                if !entity.update(cx, |t, cx| t.camera_read(&chat, cx)) {
                    return;
                }
                if self.side.pictures.book.as_ref().is_some_and(|b| b.borrow().log) {
                    eprintln!("picture {asked:.1} side {chat}: read asked");
                }
                self.side.pictures.round.asked(&chat, stamp, now);
                self.side.pictures.shot = Some(Shot { chat, asked, started: now, rect: tab.rect, column: tab.column, left: tab.left, painted: false, images: None, reflowed: false });
                // A read that never answers, or a picture that never comes back, brings no
                // frame: one is asked for when it is given up, so the round goes on.
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(GIVE_UP + Duration::from_millis(30)).await;
                    let _ = this.update(cx, |shell, cx| {
                        if shell.side.pictures.shooting() {
                            cx.notify();
                        }
                    });
                })
                .detach();
            }
            Next::Wait(wait) => {
                let at = now + wait;
                if self.side.pictures.due.is_none_or(|d| d <= now || d > at + Duration::from_millis(5)) {
                    self.side.pictures.due = Some(at);
                    cx.spawn(async move |this, cx| {
                        cx.background_executor().timer(wait + Duration::from_millis(4)).await;
                        let _ = this.update(cx, |shell, cx| {
                            shell.side.pictures.due = None;
                            cx.notify();
                        });
                    })
                    .detach();
                }
            }
            Next::Nothing => {}
        }
    }

    /// The side chats at work the Panoramica shows this frame, each with its place at home:
    /// those followed, as many as the quality says at most, in the windows' order.
    pub(crate) fn side_followed(&self, windows: &[SideWindow], tabs: &[SideTab], cx: &gpui::App) -> Vec<SideTab> {
        let Some(model) = self.model.as_ref() else { return Vec::new() };
        let live = self.side_quality().live;
        let mut followed: Vec<SideTab> = Vec::new();
        for w in windows {
            if followed.len() >= live {
                break;
            }
            let running = model.state.conversation(&w.chat).is_some_and(|c| model.picture_moves(c));
            // One whose turn just ended is followed until its timeline has shown the end:
            // let go of at once, its last words were read again by the camera.
            let ending = !running && self.side.lenses.iter().any(|l| l.chat == w.chat && l.asleep.is_none() && l.entity.read(cx).is_stale());
            if (running || ending)
                && !followed.iter().any(|t| t.chat == w.chat)
                && let Some(tab) = tabs.iter().find(|t| t.chat == w.chat)
            {
                followed.push(tab.clone());
            }
        }
        followed
    }

    /// The followed side chats, this frame: each has its timeline, awake and quiet (one made a
    /// frame); while nothing moves, those with something new are stepped and painted for their
    /// pictures, the one pictured longest ago first, within the frame's share; and the pace
    /// that brings the next frame runs while there are any.
    pub(crate) fn side_follow(&mut self, followed: &[SideTab], window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        self.side.pictures.following = !followed.is_empty();
        if followed.is_empty() {
            return Vec::new();
        }
        let calm = !self.side_moving() && !self.pano_moving();
        let mut made = false;
        for tab in followed {
            if !self.side.lenses.iter().any(|l| l.chat == tab.chat) {
                // A timeline made is a connection opened and a page read: one a frame, at rest.
                if made || !calm {
                    continue;
                }
                made = true;
            }
            if let Some(entity) = self.side_lens(&tab.chat, window, cx) {
                entity.update(cx, |t, _| {
                    t.set_quiet(true);
                    t.wake();
                });
            }
        }
        self.side_pace(cx);
        self.side.pictures.fresh = false;
        // What they may take this frame: filled by the time since the last one.
        let now = Instant::now();
        let quality = self.side_quality();
        let since = self.side.pictures.framed.replace(now).map_or(quality.tick, |at| now.duration_since(at));
        self.side.pictures.allowance = (self.side.pictures.allowance + since.as_secs_f32() * quality.a_second).min(2. * LENS_A_FRAME as f32);
        let Some(book) = self.side.pictures.book.clone().filter(|_| calm) else { return Vec::new() };
        // Those with something new and not just pictured, the one pictured longest ago first.
        let mut due: Vec<(Option<Instant>, &SideTab, gpui::Entity<NativeTimeline>)> = followed
            .iter()
            .filter_map(|tab| {
                let lens = self.side.lenses.iter().find(|l| l.chat == tab.chat)?;
                lens_due(lens, &quality, now, cx).then(|| (lens.pictured, tab, lens.entity.clone()))
            })
            .collect();
        due.sort_by_key(|(pictured, ..)| *pictured);
        let mut elements = Vec::new();
        let started = Instant::now();
        for (_, tab, entity) in due.into_iter().take(LENS_A_FRAME) {
            // A second one only if the first was light (a chat that writes one endless block is not).
            if self.side.pictures.allowance < 1. || (!elements.is_empty() && started.elapsed() > LENS_LIGHT) {
                break;
            }
            self.side.pictures.allowance -= 1.;
            let places = [(tab.chat.clone(), tab.rect, (tab.left, tab.column.0, tab.column.1))];
            let more = self.side_prepare(&entity, &tab.chat, false, &places, &[], window, cx);
            entity.update(cx, |t, _| t.stepped(more));
            let settled = entity.read(cx).settled(&tab.chat);
            let now = Instant::now();
            if let Some(lens) = self.side.lenses.iter_mut().find(|l| l.chat == tab.chat) {
                lens.stale = false;
                lens.used = now;
                if settled {
                    lens.pictured = Some(now);
                }
            }
            if !settled {
                continue;
            }
            // Its picture stands for the chat as it is listed now: the camera has nothing to catch up with.
            let look = self.side_look();
            if let Some(chat) = self.model.as_ref().and_then(|m| m.state.conversation(&tab.chat)) {
                self.side.pictures.round.noted(&tab.chat, stamp_of(chat, look), now);
            }
            elements.push(NativeTimeline::picture_element(&entity, &tab.chat, tab.rect, crate::timeline::native::Watch { book: book.clone(), key: tab.chat.clone() }, Take { force: false }, false));
        }
        elements
    }

    /// Whether following still has a reason, the one place the pace is decided: the window in
    /// sight, the Panoramica on screen, and a followed timeline (awake, not the side chat in
    /// sight) with a turn running or something still to step: a push it has not drawn, the end
    /// of a turn it has not shown, a spinner or a number of its own (its `is_stale`).
    fn side_has_reason(&self, cx: &gpui::App) -> bool {
        let Some(model) = self.model.as_ref() else { return false };
        let live = self.side.pictures.live.as_ref().map(|(chat, _)| chat.as_str());
        pace_has_reason(
            self.in_sight() && self.pano_showing(),
            self.side.lenses.iter().map(|l| LensReason {
                followed: l.asleep.is_none() && Some(l.chat.as_str()) != live,
                stale: l.stale || l.entity.read(cx).is_stale(),
                running: model.state.conversation(&l.chat).is_some_and(|c| model.picture_moves(c)),
            }),
        )
    }

    /// The pace of the followed chats: while there are any, every tick of the quality a frame is
    /// asked for if one has something new to show and is due, or a picture came back. A followed timeline
    /// is quiet, so nothing else brings the frame; with none followed (no chat at work in the
    /// Panoramica, or the Panoramica closed) the pace ends, and nothing is left running.
    fn side_pace(&mut self, cx: &mut Context<Self>) {
        if self.side.pictures.pacing {
            return;
        }
        self.side.pictures.pacing = true;
        let mut tick = self.side_quality().tick;
        cx.spawn(async move |this, cx| {
            // Each tick at its own time, not a tick after the last one was dealt with: late
            // every time by what dealing with it took, sixty a second were fifty-five, and a
            // quality gave nine tenths of what it says (2026-11-13).
            let mut due = Instant::now() + tick;
            loop {
                cx.background_executor().timer(due.saturating_duration_since(Instant::now())).await;
                let going = this.update(cx, |shell, cx| {
                    // The quality as it is now: changed in Settings, it holds from the next tick.
                    let quality = shell.side_quality();
                    tick = quality.tick;
                    // Its reason may have gone with no frame to say so (the window hidden or
                    // covered draws none, and the last chat's turn may end meanwhile): then the
                    // followed timelines sleep here, and the pace ends. Decided here only, by
                    // `side_has_reason`: while one of them is stale or due, the pace lives.
                    if !(shell.side.pictures.following && shell.side_has_reason(cx)) {
                        if shell.side.pictures.following {
                            shell.side.pictures.following = false;
                            let live = shell.side.pictures.live.as_ref().map(|(chat, _)| chat.clone());
                            let now = Instant::now();
                            for lens in shell.side.lenses.iter_mut().filter(|l| l.asleep.is_none() && Some(&l.chat) != live.as_ref()) {
                                lens.asleep = Some(now);
                                lens.entity.update(cx, |t, _| {
                                    t.set_quiet(false);
                                    t.sleep();
                                });
                            }
                            cx.notify();
                        }
                        shell.side.pictures.pacing = false;
                        return false;
                    }
                    // A frame the window drew meanwhile looked at them already.
                    // Only the followed ones (awake): one asleep has nothing new to show.
                    let now = Instant::now();
                    let framed = shell.side.pictures.framed.is_some_and(|at| now.duration_since(at) < quality.tick * 3 / 4);
                    if !framed && (shell.side.pictures.fresh || shell.side.lenses.iter().any(|l| l.asleep.is_none() && lens_due(l, &quality, now, cx))) {
                        cx.notify();
                    }
                    true
                });
                if !matches!(going, Ok(true)) {
                    break;
                }
                // The next one a tick after this one was due; a tick from now when that is
                // past already (the app held up): none is made up for.
                let now = Instant::now();
                due += tick;
                if due <= now {
                    due = now + tick;
                }
            }
        })
        .detach();
    }

    /// A side chat's timeline read and stepped for a frame, `front` the chat it shows ("new"
    /// for the camera: nothing is in front, it only lays out for pictures). Answers whether it
    /// wants another frame at once.
    /// `footers`: how far its rows go on under its composer (the side chat shown, its page's
    /// band there), through the fade into it (poses.rs `FootFade`), drawn in its column's ground.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn side_prepare(&self, entity: &gpui::Entity<NativeTimeline>, front: &str, labels_on_screen: bool, places: &[(String, TRect, (f32, f32, f32))], footers: &[(String, f32)], window: &mut Window, cx: &mut Context<Self>) -> bool {
        let model = self.model.as_ref();
        let appearance = model.and_then(|m| m.appearance.as_ref());
        let style = model.and_then(|m| m.style.as_ref());
        let run = model.and_then(|m| m.state.conversation(front)).and_then(|c| c.run_id.clone());
        let activity = run.as_deref().and_then(|r| model.map(|m| m.run_activity(front, r))).unwrap_or_default();
        let mode = self.theme.mode;
        let look_key = format!("{}:{}", self.style_rev, cadrega_i18n::locale_gen());
        let icons = appearance.is_some_and(|a| a.timeline_icons);
        let make_look = move || {
            let kit_appearance: Option<crate::kit::Appearance> = appearance.and_then(|a| serde_json::to_value(a).ok()).and_then(|v| serde_json::from_value(v).ok());
            let kit_style: crate::kit::style::StyleDoc = style.and_then(|s| serde_json::to_value(s).ok()).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_else(|| crate::kit::style::StyleDoc::fume().clone());
            crate::timeline::worklog::WorkLook::new(mode, &kit_style, kit_appearance.as_ref(), icons)
        };
        let window_size = (self.frame.width.round(), self.frame.height.round());
        let moving = self.pending_chat().is_some() || !self.crossing_chats().is_empty();
        let chats_rev = model.map_or((0, 0), |m| m.chats_rev());
        let accounts = || model.map(|m| m.accounts()).unwrap_or_default();
        let ground = crate::veil::column_foot_ground(&self.theme);
        let unders: Vec<(String, gpui::Hsla)> = places.iter().map(|(id, ..)| (id.clone(), ground)).collect();
        // Its pages in the list (a page an agent showed) stay their stills unless the window
        // shows this timeline: only then does the window's owner of pages open any
        // (shell/timeline.rs `place_pages`).
        entity.update(cx, |t, cx| {
            t.reference_context(&self.references.names, self.native_reference_visit());
            t.prepare(
                native::Frame { front, run: run.as_deref(), activity, approvals: model.map_or(&[], |m| &m.state.approvals), labels_on_screen, appearance, look_key: &look_key, make_look: &make_look, neighbours: &[], places, clips: &[], unders: &unders, window: window_size, now: native::epoch_ms(), moving, ahead: &[], chats_rev, accounts_rev: model.map_or(0, |m| m.state.accounts_revision()), accounts: &accounts, docked: &[], underlaps: &[], footers },
                window,
                cx,
            )
        })
    }

    /// The picture on its way, this frame: its page read, a share of its layout, and once all
    /// it shows is laid out, its timeline painted for the picture alone.
    pub(crate) fn side_shoot(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let now = Instant::now();
        let (chat, asked, started, rect, column, left, painted, images, reflowed) = self.side.pictures.shot.as_ref().map(|s| (s.chat.clone(), s.asked, s.started, s.rect, s.column, s.left, s.painted, s.images, s.reflowed))?;
        let (Some(entity), Some(book)) = (self.side.camera.clone(), self.side.pictures.book.clone()) else {
            self.side.pictures.shot = None;
            return None;
        };
        if now.duration_since(started) > GIVE_UP {
            self.side.pictures.round.failed(&chat, now);
            self.side.pictures.shot = None;
            cx.notify();
            return None;
        }
        if painted {
            // Asked of the GPU (its arrival says so), or its picture already showed what it drew.
            if !book.borrow().asking(&chat, now) {
                // Neither: it was lost on its way. Left alone a while, as a read that failed.
                if !self.side.pictures.kept.contains_key(&chat) {
                    self.side.pictures.round.failed(&chat, now);
                }
                self.side.pictures.shot = None;
                cx.notify();
            }
            return None;
        }
        // Its answer brings a frame.
        if !entity.read(cx).camera_read_at(&chat).is_some_and(|at| at >= asked) {
            return None;
        }
        let fallback = Default::default();
        let appearance = self.model.as_ref().and_then(|m| m.appearance.as_ref()).unwrap_or(&fallback);
        let view = cadrega_transcript::views::view_of(appearance, Some(&chat));
        let rests = self.model.as_ref().and_then(|m| {
            let run = m.state.conversation(&chat)?.run_id.as_deref()?;
            Some(m.run_activity(&chat, run).rests())
        }).unwrap_or(false);
        let busy = self.side_moving() || self.pano_moving();
        let budget = if busy { MOVING_MS } else { RESTING_MS };
        let ready = entity.update(cx, |t, _| {
            let ready = t.camera_lay_out(&chat, column, view, native::epoch_ms(), budget, rests);
            // Placed from its first frame: what is placed is not let go of while it is laid out.
            t.place(&chat, rect, (left, column.0, column.1));
            ready
        });
        if !ready {
            window.request_animation_frame();
            return None;
        }
        // The images its blocks asked for are read by the camera's next frames, and each one
        // read brings a frame: pictured once they are all there (laid out again at their
        // sizes), or after a while without them.
        if !entity.read(cx).pictures_settled() && images.is_none_or(|since| now.duration_since(since) < IMAGES) {
            if images.is_none() {
                if let Some(shot) = self.side.pictures.shot.as_mut() {
                    shot.images = Some(now);
                }
                // Images that never come bring no frame: one is asked for once the wait is
                // over, so the picture is taken without them rather than given up at
                // `GIVE_UP`. Once per picture, on the first frame that waits.
                let waited = chat.clone();
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(IMAGES + Duration::from_millis(10)).await;
                    let _ = this.update(cx, |shell, cx| {
                        if shell.side.pictures.shot.as_ref().is_some_and(|s| s.chat == waited && s.images == Some(now)) {
                            cx.notify();
                        }
                    });
                })
                .detach();
            }
            return None;
        }
        if images.is_some() && !reflowed {
            entity.update(cx, |t, _| t.camera_reflow(&chat));
            if let Some(shot) = self.side.pictures.shot.as_mut() {
                shot.reflowed = true;
            }
            window.request_animation_frame();
            return None;
        }
        if let Some(shot) = self.side.pictures.shot.as_mut() {
            shot.painted = true;
        }
        window.request_animation_frame();
        Some(NativeTimeline::picture_element(&entity, &chat, rect, crate::timeline::native::Watch { book, key: chat.clone() }, Take { force: true }, false))
    }

    /// A side chat's picture at `to` (its timeline's place, scaled or at home), from the
    /// bottom: one of another size than its place keeps the width and shows what fits.
    pub(crate) fn side_picture_element(&mut self, chat: &str, to: Rect, opacity: f32, now: Instant) -> Option<AnyElement> {
        let held = self.side.pictures.book.as_ref()?.borrow_mut().shown(&chat.to_string(), now)?;
        let picture = self.side.pictures.kept.get(chat)?.clone();
        let (pw, ph) = held.size;
        if pw <= 0. || ph <= 0. || to.w <= 0. || to.h <= 0. {
            return None;
        }
        let k = to.w / pw;
        // Within a pixel of its own size: drawn pixel for pixel, the list it stands for.
        let k = if (k * pw - pw).abs() < 1. { 1. } else { k };
        let shown = (to.h / k).min(ph);
        let (sx, sy) = (picture.width as f32 / pw, picture.height as f32 / ph);
        let part = gpui::Bounds { origin: gpui::point(0., (ph - shown) * sy), size: gpui::size(pw * sx, shown * sy) };
        let (w, h) = (pw * k, shown * k);
        Some(
            div()
                .absolute()
                .left(px(to.x))
                .top(px(to.y + to.h - h))
                .w(px(w))
                .h(px(h))
                .opacity(opacity)
                .child(gpui::canvas(|_, _, _| {}, move |bounds, _, window, _| window.paint_kept_picture(bounds, part, gpui::Corners::all(px(0.)), &picture)).size_full())
                .into_any_element(),
        )
    }

    /// A side chat's window in the Panoramica, over its ground (`pano_frame`): its header at
    /// the window's scale, its timeline's picture where the timeline is at home, and its real
    /// native composer picture at the foot.
    pub(crate) fn side_window(
        &mut self,
        w: &SideWindow,
        now: Instant,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Vec<AnyElement> {
        let (r, k) = (w.rect, w.scale);
        let composer = if crate::composer::host::enabled() {
            self.side_composer_picture(w, window, cx)
        } else {
            None
        };
        let (footer, composer_el) = match composer {
            Some((h, el)) => (h, el),
            None => (self.side_metrics().0, None),
        };
        // The tab names the chat at home. Once the strip recedes, give its
        // miniature a readable caption, even while the job is queued. Crop
        // from the top of the picture, never relayout its timeline or footer.
        let caption = self.side_header_height(&w.chat) == 0.;
        let progress = if caption { self.pano_drawn().unwrap_or(0.).clamp(0., 1.) } else { 1. };
        let scale = if caption { k.max(0.72) } else { k };
        let inset = SIDE_HEADER * scale * progress;
        let mut elements = Vec::new();
        if progress > 0. { elements.push(self.side_header_picture(&w.chat, r, scale, w.opacity * progress)); }
        let to = Rect { x: r.x, y: r.y + inset, w: r.w, h: (r.h - inset - footer * k).max(0.) };
        let picture = self.side_picture_element(&w.chat, to, w.opacity, now);
        if self.side.pictures.book.as_ref().is_some_and(|b| b.borrow().log) {
            eprintln!("picture {:.1} side {}: {} at {:.1},{:.1} {:.1}×{:.1} scale {k:.3} opacity {:.2}", native::epoch_ms(), w.chat, if picture.is_some() { "shown" } else { "NONE" }, to.x, to.y, to.w, to.h, w.opacity);
        }
        elements.extend(picture);
        elements.extend(composer_el);
        elements
    }

    /// The side chat's header as its window in the Panoramica shows it: what `side_header`
    /// draws, its sizes times `k`; a picture, as the window takes the click.
    fn side_header_picture(&self, id: &str, r: Rect, k: f32, opacity: f32) -> AnyElement {
        let theme = &self.theme;
        let u = |v: f32| px(v * k);
        let chat = self.model.as_ref().and_then(|m| m.state.conversation(id));
        let provider = chat.and_then(|c| serde_json::to_value(c.provider).ok()).and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        let title = chat.map(|c| c.title.clone()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| cadrega_i18n::t("shell.menu.chat").into());
        let state = chat.and_then(crate::side::state_word);
        div()
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(u(SIDE_HEADER))
            .opacity(opacity)
            .flex()
            .items_center()
            .gap(u(8.))
            .pl(u(16.))
            .pr(u(10.))
            .overflow_hidden()
            .border_b(px(k.max(0.5)))
            .border_color(theme.header.sep)
            .text_color(theme.header.title)
            .typeset(kind(crate::kit::text::moving_text(14. * k, self.pano_moving()), 20. * k, 400., Tracking::Body), theme.font)
            .child(crate::sidebar::marks::mark(crate::sidebar::marks::of_started(Some(&provider)), theme.header.title, 16. * k))
            .child(div().min_w_0().flex_shrink().truncate().child(title))
            .when_some(state, |d, s| d.child(div().flex_none().text_color(theme.header.project).child(s)))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadrega_core_client::{Panoramica, PanoramicaPreset};
    use crate::timeline::pictures::Held;

    fn capture(book: &mut Book, id: &String, owner: u64, now: Instant) -> Vec<String> {
        let held = Held { picture: owner, screen: None, size: (600., 800.) };
        assert!(book.drawn(id, owner, owner, false, held.size, Take { force: true }, now).is_some());
        let ticket = book.chats[id].ticket;
        book.arrived(id, owner, ticket, held, true, now).1
    }

    #[test]
    fn two_dense_grids_survive_a_return_and_shrink_at_home() {
        let mut book = Book::new(futures::channel::mpsc::unbounded().0).keeping(KEPT);
        let now = Instant::now();
        let ids: Vec<_> = (0..32).map(|i| format!("child-{i}")).collect();
        for panel in [&ids[..11], &ids[11..17]] {
            assert!(book.keep_panel(picture_room(true, panel.len()), panel).is_empty());
            for id in panel { assert!(capture(&mut book, id, 1, now).is_empty()); }
        }
        assert!(ids[..17].iter().all(|id| book.shown(id, now).is_some()));
        // Both panels were painted at the same time. A late capture from the first
        // must never push a visible child of the next one out of the full cache.
        let panel = &ids[8..];
        book.keep_panel(picture_room(true, panel.len()), panel);
        for id in &ids[17..] { capture(&mut book, id, 1, now); }
        capture(&mut book, &ids[0], 2, now + Duration::from_millis(5));
        assert!(panel.iter().all(|id| book.pictured(id)));
        assert_eq!(ids.iter().filter(|id| book.pictured(id)).count(), KEPT_MOST);
        assert_eq!(book.keep_panel(picture_room(false, 6), &ids[8..14]).len(), KEPT_MOST - KEPT);
        assert!(ids[8..14].iter().all(|id| book.pictured(id)));
    }

    #[test]
    fn a_side_camera_handoff_keeps_only_the_same_child_until_its_new_picture() {
        let mut book = Book::new(futures::channel::mpsc::unbounded().0);
        let now = Instant::now();
        let id = String::from("a");
        book.keep_panel(KEPT, std::slice::from_ref(&id));
        capture(&mut book, &id, 1, now);
        let previous = book.held(&id).unwrap();
        let old_ticket = book.chats[&id].ticket;
        book.seen(&id, 2, 99, now);
        assert!(!book.current(&id, previous.size));
        assert_eq!(book.shown(&id, now), Some(previous));
        assert_eq!(book.shown(&"b".into(), now), None);
        assert!(!book.arrived(&id, 1, old_ticket, previous, true, now).0);
        capture(&mut book, &id, 2, now);
        assert_eq!(book.shown(&id, now).unwrap().picture, 2);
    }

    // The second review of d33fdf22 (Astra, review-tests/run-edges-v2.py): a followed chat whose
    // turn has ended, its lens's mark cleared after its last picture, whose timeline still has
    // something to step keeps the pace alive. Adapted: `side_has_reason`'s decision is its pure
    // part (`pace_has_reason`), the shell's reading of in_sight, pano_showing and the lenses
    // left out; the harness ran it on a stand-in shell.
    #[test]
    fn ended_turn_with_undrawn_content_keeps_the_overview_pace_alive() {
        let lens = |followed, stale, running| LensReason { followed, stale, running };
        assert!(pace_has_reason(true, [lens(true, true, false)]), "the only pacer stops with unread/unfinished quiet timeline work after the turn ended");
        // Nothing left to step and no turn: the pace ends.
        assert!(!pace_has_reason(true, [lens(true, false, false)]));
        // Out of sight, or only the side chat in sight (it asks for its own frames), or asleep.
        assert!(!pace_has_reason(false, [lens(true, true, true)]));
        assert!(!pace_has_reason(true, [lens(false, true, true)]));
        assert!(pace_has_reason(true, [lens(false, true, true), lens(true, false, true)]));
    }

    fn set(live: f64, rate: f64, budget: f64) -> Panoramica {
        Panoramica { preset: PanoramicaPreset::Custom, live, rate, budget }
    }

    #[test]
    fn the_quality_is_the_person_s_numbers_within_their_bounds() {
        let balanced = Quality::of(Some(&set(8., 10., 40.)));
        assert_eq!((balanced.live, balanced.every, balanced.a_second, balanced.tick), (8, Duration::from_millis(100), 40., Duration::from_millis(50)));
        // Still: no chat followed, the camera alone.
        assert_eq!(Quality::of(Some(&set(0., 1., 4.))).live, 0);
        // The frames follow what is asked: often enough for each chat's rate and for the budget,
        // two pictures to a frame, never more often than the display's half nor more seldom
        // than ten a second.
        let max = Quality::of(Some(&set(16., 30., 120.)));
        assert_eq!(max, Quality::of(None));
        assert_eq!(max, Quality::of(Some(&Panoramica::default())));
        assert_eq!((max.live, max.a_second), (16, 120.));
        assert!(max.tick >= TICK_LEAST && max.tick <= Duration::from_millis(17) && max.every < Duration::from_millis(34));
        assert_eq!(Quality::of(Some(&set(4., 5., 16.))).tick, TICK_MOST);
        // Numbers out of their bounds, or none at all, are brought back into them.
        let wild = Quality::of(Some(&set(900., -3., f64::NAN)));
        assert_eq!((wild.live, wild.every, wild.a_second), (16, Duration::from_secs(1), 120.));
    }
}

