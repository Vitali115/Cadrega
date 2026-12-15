//! A Bot's panel beside its chat (BotPanel.tsx, bots/panel.css), in place of the tabs: at the
//! workspace's right from the window's top, its own row of buttons in the titlebar's. The edge,
//! chat and pill share one sample of the slide. In a window of 1050 points or less it
//! comes over the chat instead. The page is the panel's body (`bot:<id>`, surfaces/BotSurface.tsx);
//! its edge, its motion and the pill that opens it are drawn here.
//!
//! Open or closed and the width are kept where the web build keeps them, by the page: a Bot's
//! page says what it found when it opens, which counts until the person changes something
//! here; whatever the shell has then is told to every Bot's page, which writes it.
use crate::kit::Theme;
use crate::kit::fonts::Tracking;
use crate::kit::elements::paint_surface;
use crate::kit::icon;
use crate::kit::text::Typeset;
use crate::layout::Regions;
use crate::motion::{Rect, bezier};
use crate::protocol::SurfaceQuery;
use crate::shell::Shell;
use crate::sidebar::bots::{face, name};
use crate::sidebar::style::kind;
use crate::surfaces::Place;
use cadrega_core_client::Conversation;
use cocoa::base::id;
use gpui::{
    AnyElement, ClickEvent, Context, DispatchPhase, Hsla, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ParentElement,
    StatefulInteractiveElement, Styled, canvas, div, prelude::FluentBuilder, px,
};
use std::time::{Duration, Instant};

/// panel.css and BotPanel.tsx: its width as it starts, the least it keeps, and below what a
/// drag of its edge closes it.
pub const DEFAULT_WIDTH: f32 = 360.;
const MIN_WIDTH: f32 = 300.;
const CLOSE_BELOW: f32 = 264.;
/// The slide, on `cubic-bezier(0.2, 0, 0, 1)`; after a close the pill's chevron waits as long.
const SLIDE: Duration = Duration::from_millis(300);
const CURVE: [f32; 4] = [0.2, 0., 0., 1.];
/// Bound the wait for a cold profile or transcript. A stalled Computer must
/// still reach its normal unavailable state and the walk can always move on.
pub(crate) const COLD_HOLD: Duration = Duration::from_millis(650);
/// At this window width or less the panel comes over the chat (`@media (max-width: 1050px)`).
const NARROW: f32 = 1050.;
/// `.bp-resize`: the edge that resizes, along the panel's left.
const HANDLE: f32 = 10.;

#[derive(Default)]
struct PanelState {
    // The pill can choose open or closed before the first page reports its saved width.
    open: Option<bool>,
    width: Option<f32>,
}

struct Slide {
    from: f32,
    at: Instant,
    waiting: bool,
}

impl Slide {
    fn sample(&mut self, now: Instant, target: f32, ready: bool) -> f32 {
        if self.waiting {
            if !ready && now.saturating_duration_since(self.at) < COLD_HOLD { return self.from; }
            self.at = now;
            self.waiting = false;
        }
        let duration = SLIDE.as_secs_f32() * (target - self.from).abs().sqrt();
        let elapsed = now.saturating_duration_since(self.at).as_secs_f32();
        if elapsed >= duration { return target; }
        self.from + (target - self.from) * bezier(CURVE, elapsed / duration)
    }
}

#[derive(Default)]
pub struct BotPanel {
    pub(crate) form: Option<visit::Form>,
    /// Open or closed, and the width asked for: unknown until a Bot's page or the person says.
    known: PanelState,
    /// Fraction on screen this frame. A reversal starts here, even during a cold open.
    visible: f32,
    slide: Option<Slide>,
    /// Up to two recent remote bubble chats, even across a visit to a local Bot.
    recent: Vec<crate::front::ChatKey>,
    /// Its edge under the pointer.
    drag: Option<Drag>,
    /// The pointer over the pill: on or off, since when, and how far its hover had come then.
    hover: Option<(bool, Instant, f32)>,
}

pub(crate) mod visit;

/// The pill's hover (panel.css): its tint fades in (120 ms) and its chevron slides in, widens
/// and fades in (140 ms, `cubic-bezier(0.22, 1, 0.36, 1)`), one way or back from where it is.
const HOVER: Duration = Duration::from_millis(140);
fn hover_at(hover: Option<(bool, Instant, f32)>, now: Instant) -> f32 {
    let Some((on, at, from)) = hover else { return 0. };
    let t = (now.duration_since(at).as_secs_f32() / HOVER.as_secs_f32()).min(1.);
    let q = 1. - (1. - t).powi(3);
    let to = if on { 1. } else { 0. };
    from + (to - from) * q
}

#[derive(Clone, Copy)]
struct Drag {
    x0: f32,
    w0: f32,
    /// Where the pointer says the edge is, and the width shown (BotPanel's `next` and `width`).
    next: f32,
    width: f32,
}

/// What the header's pill shows of the panel.
#[derive(Clone, Copy, Default)]
pub struct Pill<'a> {
    /// The front chat's notice when the sidebar that normally shows it is closed.
    pub notice: Option<&'a str>,
    #[cfg(test)]
    pub open: bool,
    /// The chevron slides in under the pointer: not while the panel is open, nor just after it closed.
    pub reveal: bool,
    /// How far its hover has come, 0 to 1.
    pub hover: f32,
}

pub fn surface_id(conversation: &str) -> String {
    format!("bot:{conversation}")
}

pub(crate) fn panel_page(front: &crate::front::Front) -> String {
    front.chat().and_then(|key| crate::remote_tab::Kind::Bot.name(key)).unwrap_or_else(|| surface_id(&front.text()))
}

pub(crate) fn chat_page(front: &crate::front::Front) -> String {
    front.chat().and_then(|key| crate::remote_tab::Kind::BotChat.name(key)).unwrap_or_else(|| crate::shell::chat_surface(&front.text()))
}

impl Shell {
    pub(crate) fn is_bot(&self, front: &crate::front::Front) -> bool {
        self.conversation_row(front).is_some_and(|c| c.bot.is_some())
    }

    pub(crate) fn bot_open(&self) -> bool {
        self.bot.known.open.unwrap_or(false)
    }

    /// Its width on screen: as asked (or as dragged), within what the window leaves.
    fn bot_width(&self) -> f32 {
        let asked = self.bot.drag.map(|d| d.width).or(self.bot.known.width).unwrap_or(DEFAULT_WIDTH);
        if self.frame.width <= NARROW {
            asked.min(self.frame.width - 40.)
        } else {
            asked.min((self.frame.width - self.frame.sidebar - 440.).max(MIN_WIDTH))
        }
    }

    /// What the panel takes from a chat's column: a Bot's, open, in a window wide enough.
    pub(crate) fn bot_aside(&self, conversation: &crate::front::Front) -> f32 {
        if self.frame.width > NARROW && self.is_bot(conversation) { self.bot_width() * self.bot.visible } else { 0. }
    }

    /// One layout at the destination width. Chromium would otherwise reflow a
    /// frame behind the moving edge, especially on a long conversation.
    pub(crate) fn bot_landing(&self, front: &crate::front::Front, shown: f32) -> Option<f32> {
        let slide = self.bot.slide.as_ref()?;
        if slide.waiting || self.frame.width <= NARROW || !self.is_bot(front) { return None; }
        let target = if self.bot_open() { self.bot_width() } else { 0. };
        Some((shown + self.bot_width() * self.bot.visible - target).max(1.))
    }

    pub(crate) fn bot_pill_hole(&self, front: &crate::front::Front, dx: f32) -> Option<[f32;5]> {
        let b = self.sidebar.placed.borrow().get(&format!("bot-pill:{front}")).copied()?;
        let h = f32::from(b.size.height);
        // The last measured bounds already included the previous swipe offset.
        // Reuse only the size and centre the cutout on this frame's column.
        let chat = self.frame_for(front).0.regions().chat?;
        let w = f32::from(b.size.width);
        Some([chat.x + dx + (chat.w - w) / 2., f32::from(b.origin.y), w, h, h / 2.])
    }

    /// Where the panel is, at rest: the workspace's right, from the window's top.
    fn bot_rect(&self, workspace: Rect) -> Rect {
        let w = self.bot_width();
        Rect { x: workspace.x + workspace.w - w, y: 0., w, h: workspace.y + workspace.h }
    }

    /// How far out of its place it is, as a part of its width: 0 open, 1 gone; none once gone.
    fn bot_out(&self) -> Option<f32> {
        (self.bot.visible > 0.).then_some(1. - self.bot.visible)
    }

    pub(crate) fn step_bot(&mut self, now: Instant) {
        let target = if self.bot_open() { 1. } else { 0. };
        let Some(slide) = self.bot.slide.as_mut() else { return };
        let ready = !slide.waiting || self.surfaces.is_ready(&panel_page(&self.current));
        self.bot.visible = slide.sample(now, target, ready);
        if self.bot.visible == target { self.bot.slide = None; }
    }

    /// Whether the panel is sliding: the window draws every frame meanwhile.
    pub(crate) fn bot_moving(&self, now: Instant) -> bool {
        self.bot.slide.is_some()
            || self.bot.drag.is_some()
            // A few frames past its end: the page's hole round the pill is where the pill was
            // the frame before (shell.rs `place_home`), and catches up with its last width.
            || self.bot.hover.is_some_and(|(_, at, _)| now.duration_since(at) < HOVER + Duration::from_millis(60))
    }

    /// The pill's state, for the header.
    pub(crate) fn bot_pill(&self) -> Pill<'_> {
        let notice = self.sidebar.notice.as_ref()
            .filter(|(key, _)| !self.frame.sidebar_open && key.as_ref().is_some_and(|key| self.current.is(key)))
            .map(|(_, words)| words.as_str());
        Pill {
            notice,
            #[cfg(test)]
            open: self.bot_open(),
            reveal: !self.bot_open() && self.bot.slide.is_none(),
            hover: hover_at(self.bot.hover, Instant::now()),
        }
    }

    /// The pointer onto the pill or off it: its hover goes on from where it is.
    pub(crate) fn pill_hovered(&mut self, on: bool, cx: &mut Context<Self>) {
        if self.bot.hover.is_some_and(|(was, ..)| was == on) {
            return;
        }
        let now = Instant::now();
        self.bot.hover = Some((on, now, hover_at(self.bot.hover, now)));
        cx.notify();
    }

    /// Only keep pages the person actually visited. Their streams park and
    /// their old presentation reports expire. Never start another helper here.
    pub(crate) fn left_bot(&mut self, from: &crate::front::Front) {
        if self.paired_bot_transcript(from) {
            self.surfaces.say(&chat_page(from), |said| said.presented_outcome = None);
        }
        if !self.is_bot(&self.current) {
            self.bot.recent.clear();
            return;
        }
        let pin = self.current.paired();
        self.bot.recent.retain(|key| !self.current.is(key) && !from.is(key)
            && pin.is_none_or(|p| key.computer().pin() == Some(p)));
        if let Some(key) = from.chat().filter(|_| self.paired_bot_transcript(from) && from != &self.current
            && (pin.is_none() || pin == from.paired())) {
            self.bot.recent.insert(0, key.clone());
            self.bot.recent.truncate(2);
        }
    }

    pub(crate) fn parked_bot(&self, key: &crate::front::ChatKey) -> bool {
        self.bot.recent.contains(key) && self.is_bot(&self.current)
    }

    // Bot transcripts run under the header. Size a pending page for its own
    // column, even when leaving a narrow split or a chat on another Computer.
    pub(crate) fn bot_page_size(&self, front: &crate::front::Front, fallback: (f32, f32)) -> (f32, f32) {
        let Some(r) = self.frame_for(front).0.page_frame().regions().chat else { return fallback };
        (self.bot_landing(front, r.w).unwrap_or(r.w), r.h + r.y.min(crate::layout::HEADER))
    }

    /// The Bot's pages kept: the chat in front's and those coming and going, so the panel is
    /// drawn when it opens; the others close. Each hears the panel's state, once known.
    pub(crate) fn keep_bots(&mut self, chat_size: (f32, f32)) {
        let mut fronts: Vec<crate::front::Front> = vec![self.current.clone()];
        fronts.extend(self.crossing_chats());
        fronts.extend(self.pano_cross_from().cloned().filter(|front| front.paired().is_some()));
        let wanted: Vec<_> = fronts.into_iter().filter(|f| self.is_bot(f)).collect();
        let size = (self.bot_width(), self.frame.page_frame().regions().workspace.h + crate::layout::HEADER);
        for front in &wanted {
            let page = panel_page(front);
            if let Some(id) = front.local() {
                self.surfaces.open(&self.helper, &page, SurfaceQuery::Bot { conversation: id.into() }, size);
            } else {
                if self.paired_bot_transcript(front) {
                    let chat = chat_page(front);
                    let size = self.bot_page_size(front, chat_size);
                    self.ensure_remote_page(&chat, size);
                    if self.pending.as_ref().is_some_and(|p| p.to == *front) {
                        self.surfaces.resize(&self.helper, &chat, size);
                    }
                    self.surfaces.keep_awake(&chat);
                }
                // ensure_remote_page also permits a parked panel to restore this window's initial state.
                self.ensure_remote_page(&page, size);
            }
            self.surfaces.keep_awake(&page);
        }
        for key in &self.bot.recent {
            if let Some(page) = crate::remote_tab::Kind::BotChat.name(key) {
                self.surfaces.keep_awake(&page);
            }
        }
        let open: Vec<_> = self.surfaces.ids().filter(|id| id.starts_with("bot:")).cloned().collect();
        for id in open {
            if !wanted.iter().any(|f| panel_page(f) == id) {
                self.surfaces.close(&self.helper, &id);
            }
        }
    }

    pub(crate) fn needs_paired_bot_panel(&self, owner: &crate::front::ChatKey) -> bool {
        // The current profile can be prepared after the transcript arrives.
        // While hidden it cannot take focus or issue a panel command.
        self.bot_open() || self.bot_out().is_some() || self.current.is(owner)
            && (self.bot.known.width.is_none() || self.surfaces.has(&panel_page(&self.current))
                || self.switch.is_none() && self.pending.is_none() && self.surfaces.is_ready(&chat_page(&self.current)))
    }

    pub(crate) fn bot_context(&self, page: &str, visible: bool) -> serde_json::Value {
        let mut context = serde_json::json!({ "visible": visible, "remotePanel":self.remote_panel_context(page) });
        if let Some(width) = self.bot.known.width {
            context["botPanel"] = serde_json::json!({ "open": self.bot_open(), "width": width.round() });
        }
        context
    }

    pub(crate) fn paired_bot_context(&self, tab: &crate::remote_tab::RemoteTab, shown: bool) -> serde_json::Value {
        let front = crate::front::Front::Chat(tab.owner.clone());
        let mut context = if tab.kind == crate::remote_tab::Kind::Bot {
            self.bot_context(&panel_page(&front), shown && self.bot_open())
        } else {
            let visible = shown && self.bot_transcript_shown(&chat_page(&front));
            let bottom = self.bot_transcript_inset(&front);
            serde_json::json!({ "visible": visible, "inset": { "bottom": bottom } })
        };
        self.tell_window_look(&mut context);
        context
    }

    /// Puts a Bot's panel beside its chat, as the chat goes (`dx`, `opacity`).
    pub(crate) fn place_bot(&mut self, view: id, conversation: &crate::front::Front, regions: &Regions, dx: f32, opacity: f32) {
        if !self.is_bot(conversation) { return; }
        let Some(out) = self.bot_out() else { return };
        let r = self.bot_rect(regions.workspace);
        let place = Place { opacity, z: 1., ..Place::at_home(r.x + dx + out * r.w, r.y, r.w, r.h) };
        self.surfaces.place(view, &self.helper, &panel_page(conversation), place);
    }

    /// Leave the native placeholder visible through the column's hosted layers while a
    /// paired panel is opening. The transcript and footer keep their full layout widths.
    pub(crate) fn waiting_bot_clip(&self, front: &crate::front::Front, regions: &Regions, dx: f32) -> Option<Rect> {
        if front.paired().is_none() || !self.is_bot(front) || self.surfaces.is_ready(&panel_page(front)) { return None; }
        let chat = regions.chat?;
        let panel = self.bot_rect(regions.workspace);
        let left = panel.x + self.bot_out()? * panel.w;
        (left < chat.x + chat.w).then(|| Rect { x: chat.x + dx, w: (left - chat.x).max(0.), ..chat })
    }

    pub(crate) fn bot_placeholders(&self, front: &crate::front::Front, regions: &Regions, dx: f32, opacity: f32) -> Vec<AnyElement> {
        if front.paired().is_none() || !self.is_bot(front) { return Vec::new(); }
        let mut placeholders = Vec::new();
        let chat = regions.chat.filter(|_| self.paired_bot_transcript(front)).map(|r| {
            let (_, h) = self.column_timeline_size(front, (r.w, r.h));
            (chat_page(front), Rect { h, ..r })
        });
        let panel = self.bot_out().map(|out| {
            let r = self.bot_rect(regions.workspace);
            (panel_page(front), Rect { x: r.x + out * r.w, ..r })
        });
        for (page, r) in chat.into_iter().chain(panel) {
            if !self.surfaces.is_ready(&page) {
                placeholders.push(div().occlude().absolute().left(px(r.x + dx)).top(px(r.y)).w(px(r.w)).h(px(r.h))
                    .flex().items_center().justify_center().opacity(opacity).bg(self.theme.bg).text_color(self.theme.muted)
                    .child(self.remote_words(front, &page)).into_any_element());
            }
        }
        placeholders
    }

    /// The panel's page asks: closed by its Chiudi or Escape, or what it found kept.
    pub(crate) fn bot_request(&mut self, open: bool, width: f32, saved: bool, cx: &mut Context<Self>) {
        if saved && self.bot.known.width.is_some() { return; }
        self.bot.known.width = Some(width.max(MIN_WIDTH));
        let open = if saved { self.bot.known.open.unwrap_or(open) } else { open };
        self.set_bot_open(open, !saved, cx);
    }

    fn set_bot_open(&mut self, open: bool, animate: bool, cx: &mut Context<Self>) {
        let was = self.bot_open();
        self.bot.known.open = Some(open);
        if was != open {
            self.summary_exposure_changed();
            let target = if open { 1. } else { 0. };
            if animate && self.bot.visible != target {
                let waiting = open && self.bot.visible == 0. && !self.surfaces.is_ready(&panel_page(&self.current));
                self.bot.slide = Some(Slide { from: self.bot.visible, at: Instant::now(), waiting });
            } else {
                self.bot.visible = target;
                self.bot.slide = None;
            }
        }
        cx.notify();
    }

    /// The pill: the panel open, or closed.
    pub(crate) fn toggle_bot_panel(&mut self, cx: &mut Context<Self>) {
        self.set_bot_open(!self.bot_open(), true, cx);
    }

    /// The panel's edge, which resizes it (and closes it when dragged nearly shut), and the
    /// panel's part of the titlebar's row, which is its page's.
    pub(crate) fn bot_chrome(&mut self, regions: &Regions, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if !self.is_bot(&self.current) || self.bot_out() != Some(0.) {
            // Its edge is not drawn (closed by Escape, another chat in front): a hold on it is over.
            self.bot_let_be();
            return Vec::new();
        }
        let r = self.bot_rect(regions.workspace);
        let theme = &self.theme;
        let line = |a: f32| Hsla { a, ..theme.text };
        let lit = self.bot.drag.is_some();
        let mut out = vec![self.surface_input("bot-titlebar", (r.x, 0., r.w, crate::layout::HEADER), cx).into_any_element()];
        out.push(
            div()
                .id("bot-edge")
                .occlude()
                .absolute()
                .left(px(r.x))
                .top(px(r.y))
                .w(px(HANDLE))
                .h(px(r.h))
                .cursor_col_resize()
                .group("bot-edge")
                .child(div().absolute().left_0().top_0().w(px(0.5)).h_full().bg(line(if lit { 0.22 } else { 0.06 })).group_hover("bot-edge", move |d| d.bg(line(0.22))))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|shell, e: &MouseDownEvent, _, cx| {
                        let w0 = shell.bot_width();
                        shell.bot.drag = Some(Drag { x0: f32::from(e.position.x), w0, next: w0, width: w0 });
                        cx.stop_propagation();
                        cx.notify();
                    }),
                )
                .into_any_element(),
        );
        if self.bot.drag.is_some() {
            out.push(self.bot_drag_tracking(cx));
        }
        out
    }

    /// A hold on the edge called off, the panel as wide as it was: what tracks it is not drawn
    /// (here, or under the Panoramica or Settings, windows.rs), so its release would never be
    /// heard, and the window would draw every frame for it (`bot_moving`).
    pub(crate) fn bot_let_be(&mut self) {
        self.bot.drag = None;
    }

    /// The edge let go, whatever said so (the release, or a move with the button no longer
    /// down): the width it reached is kept, or the panel closes if it was dragged nearly shut.
    fn bot_drag_end(&mut self, cx: &mut Context<Self>) {
        let Some(drag) = self.bot.drag.take() else { return };
        if drag.next < CLOSE_BELOW {
            self.set_bot_open(false, true, cx);
        } else {
            self.bot_request(true, drag.next, false, cx);
        }
    }

    /// While the edge is held, the pointer is the panel's wherever it goes.
    fn bot_drag_tracking(&self, cx: &mut Context<Self>) -> AnyElement {
        let shell = cx.entity().downgrade();
        let up = shell.clone();
        canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    cx.stop_propagation();
                    let _ = shell.update(cx, |shell, cx| {
                        // A release the window never heard: let go here.
                        if crate::shell::let_go_unheard(e) {
                            return shell.bot_drag_end(cx);
                        }
                        let max = (shell.frame.width - 640.).max(MIN_WIDTH);
                        let Some(drag) = shell.bot.drag.as_mut() else { return };
                        drag.next = (drag.w0 - (f32::from(e.position.x) - drag.x0)).round();
                        if drag.next >= MIN_WIDTH {
                            drag.width = drag.next.min(max);
                        }
                        cx.notify();
                    });
                });
                let up = up.clone();
                window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                    if phase != DispatchPhase::Capture {
                        return;
                    }
                    cx.stop_propagation();
                    let _ = up.update(cx, |shell, cx| shell.bot_drag_end(cx));
                });
            },
        )
        .absolute()
        .size_full()
        .into_any_element()
    }
}

/// A Bot's chat: its face and name in a pill at the top centre of its column (BotPill.tsx,
/// `.bp-pill`); under the pointer it tints and a chevron slides in, unless the panel is open;
/// a click opens or closes the panel.
pub fn pill(front: &crate::front::Front, c: &Conversation, all: &[Conversation], state: Pill<'_>, theme: &Theme, placed_at: &crate::sidebar::Placed, cx: &mut Context<Shell>) -> AnyElement {
    // Its face moves as the rail's and the sidebar's (faces.rs): the engine's clips while the Bot
    // works, turned to the pointer over the pill (BotTranscript's avatar follows it so).
    let face_key = format!("pill:{front}");
    let (moved, left) = (face_key.clone(), face_key.clone());
    // `--bp-hover` over the pill's ground, and the chevron in `--bp-text3`.
    let (ground, corners, tint) = (theme.bot_pill.clone(), theme.corners, theme.bot_pill_hover);
    let chevron = Hsla { a: theme.text.a * 0.54, ..theme.text };
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .justify_center()
        .child(
            div()
                .id("bot-pill")
                .relative()
                .flex()
                .items_center()
                .gap(px(8.))
                .h(px(40.))
                .max_w_full()
                .pl(px(if c.group.is_some() { 9.5 } else { 7.5 }))
                // Under the pointer the pill widens by the chevron's 8 and its gap: its right
                // padding grows, the chevron standing in it (laying the chevron out among the
                // others narrowed the pill half way).
                .pr(px(13.5 + if state.reveal { 16. * state.hover } else { 0. }))
                // Where it is: a Bot's chat page goes on under the header round it (shell.rs
                // `place_home`).
                .child(crate::sidebar::placed(placed_at, &format!("bot-pill:{front}")))
                // The style's button (Fumé's rim and all), and the tint fading in over it.
                .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
                .child(div().absolute().inset_0().rounded_full().bg(tint).opacity(state.hover))
                .on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, _, cx| {
                    if !*hovered {
                        shell.face_pointer(&left, None, cx);
                    }
                    shell.pill_hovered(*hovered, cx);
                }))
                .on_mouse_move(cx.listener(move |shell: &mut Shell, e: &gpui::MouseMoveEvent, _, cx| shell.face_pointer(&moved, Some(e.position), cx)))
                .child(
                    div()
                        .relative()
                        .flex_none()
                        .size(px(24.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(crate::sidebar::placed(placed_at, &format!("face:{face_key}")))
                        .child(face(c, all, 24., theme.mode, front.paired().is_none().then(|| (face_key.clone(), true)))),
                )
                .child(div().flex_none().max_w(px(320.)).truncate().text_color(theme.text).typeset(kind(16., 22., 500., Tracking::Body), theme.font).child(name(c)))
                .when_some(state.notice, |d, words| d.child(div().min_w_0().truncate().text_color(theme.muted).child(words.to_owned())))
                .when(state.reveal && state.hover > 0., |d| {
                    // As `.bp-pill-chevron` (max-width 0 to 8, margin-left -8 to 0 after the name's
                    // 8 gap): its box ends at the right padding and widens leftwards, 8 after the
                    // name once open; it fades in, its glyph sliding in from 6 to the left.
                    let q = state.hover;
                    d.child(
                        div()
                            .absolute()
                            .top_0()
                            .bottom_0()
                            .right(px(13.5))
                            .w(px(8. * q))
                            .flex()
                            .items_center()
                            .opacity(q)
                            .overflow_hidden()
                            .text_color(chevron)
                            .child(div().relative().flex_none().left(px(-2. - 6. * (1. - q))).child(icon("chevronRight").size(px(12.)).strokes(2.6))),
                    )
                })
                .on_click(cx.listener(|shell: &mut Shell, _: &ClickEvent, _, cx| shell.toggle_bot_panel(cx))),
        )
        .into_any_element()
}
