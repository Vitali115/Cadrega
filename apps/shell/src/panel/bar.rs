//! The Panoramica's bar (docs/moveset.md, "Bar"; moveset.css `.mv-bar`, Moveset.tsx `label`):
//! its spaces (`Shell::spaces`: the active chats and the new chats "+" made, which up and down
//! walk), in the titlebar's row over the workspace, as tabs on their own ground with the
//! strip's hairline, 260 wide (200 to 300), the one in front in white. A new chat's has a ×
//! under the pointer, as a desktop's in Spaces: its space goes.
//! Each gives what Activity's rows give, on one line: its state first, the title (which gives
//! way first), then project | agent's mark | how long ago. A Bot at work is its face and its
//! whole name. Past what the row holds it scrolls sideways rather than squeezing them; "+"
//! at the top right brings in a new chat, the tabs' box at the bar's right a new tab of the chat
//! in front (a paired chat's: what its strip's "+" offers).
use crate::front::Front;
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::{ButtonKind, IconButton, paint_surface};
use crate::kit::fonts::Tracking;
use crate::kit::text::{Type, Typeset};
use crate::motion::Rect;
use crate::shell::Shell;
use crate::sidebar::rows::status_glyph;
use crate::sidebar::style::text_width;
use super::ellipsized;
use cadrega_core_client::Conversation;
use cadrega_sidebar::{SidebarStatus, own_status, relative_time, row_status};
use gpui::{
    AnyElement, Context, FontWeight, IntoElement, MouseButton, ParentElement, ScrollWheelEvent, SharedString, Styled, canvas, div, prelude::*,
    px,
};

/// The bar: the titlebar's 50 high, its chips from 12 in from the workspace's left (the strip's
/// tabs' gutter), "+" right after the last (12 from it), the tabs' box at its right, 12 in;
/// chips 34 high and 260 wide (`.mv-bar .mv-chip`), 10 apart.
/// Where chips go on past either side, a fade of 36 over them.
const PAD: f32 = 12.;
const HEIGHT: f32 = 50.;
/// Its buttons, 30 square with 18 px glyphs: "+" a new chat, right after the chips (12 from
/// them), and the tabs' box a new tab of the chat in front (a window more), always at the
/// bar's right, 12 in; the chips stop 12 short of what the two need.
const BUTTON: f32 = 30.;
const BUTTONS: f32 = 2. * BUTTON + BUTTONS_GAP;
const BUTTONS_GAP: f32 = 12.;
const FADE: f32 = 36.;
const CHIP_W: f32 = 260.;
const CHIP_H: f32 = 34.;
const CHIP_GAP: f32 = 10.;
/// A chip's title (`.mv-label-title`, 14/18) and its meta (`.mv-label-meta`, 12/16).
const TITLE: Type = Type { size: 14., line: 18., weight: FontWeight(400.), tracking: Tracking::Body };
const META: Type = Type { size: 12., line: 16., weight: FontWeight(400.), tracking: Tracking::Body };

impl Shell {
    /// The same catalog row the sidebar presents, qualified before looking up its bare id.
    pub(crate) fn conversation_rows(&self, front: &Front) -> &[Conversation] {
        match front.paired() {
            Some(pin) => self.paired_entry(pin).map_or(&[], |entry| entry.rows.as_slice()),
            None => self.model.as_ref().map_or(&[], |m| m.state.conversations.as_slice()),
        }
    }

    pub(crate) fn conversation_row(&self, front: &Front) -> Option<&Conversation> {
        let key = front.chat()?;
        if key.computer().is_here() { self.model.as_ref()?.state.conversation(key.id()) } else { self.paired_row(key) }
    }

    pub(crate) fn pano_chip(&mut self, front: &Front, cx: &mut Context<Self>) {
        if !self.pano_is_open() || !self.spaces.contains(front) { return }
        if front != &self.current && !self.may_come_in(front) {
            if let Some(pin) = front.paired() {
                self.sidebar_event(crate::sidebar::Event::Try(pin.clone()), cx);
            }
            return;
        }
        let drawn = self.drawn_spaces();
        let dir = match (drawn.iter().position(|f| f == front), drawn.iter().position(|f| f == &self.current)) {
            (Some(to), Some(from)) if to < from => -1.,
            _ => 1.,
        };
        self.pano_preview(front.clone(), dir, false, cx);
    }

    /// A window of the Panoramica under its page: the ground, hairline and shadow the app's
    /// windows have (moveset.css), at the window's scale as the transform scales them; and the
    /// chat's header over its page (`header::picture`).
    pub(crate) fn pano_frame(&self, laid: &crate::pano::Laid, window: &gpui::Window) -> AnyElement {
        let (ink, r) = (&self.theme.bar, laid.rect);
        let k = laid.scale;
        let shadow = |color, y: f32, blur: f32, spread: f32| gpui::BoxShadow { color, offset: gpui::point(px(0.), px(y * k)), blur_radius: px(blur * k), spread_radius: px(spread * k) };
        // Its header, drawn once by one owner (pano_morph.rs): on the way the full view's chat tab
        // riding to it is its header (the morph draws it); at rest, and for a chat leaving in a
        // crossing, that same tab where it landed; else its own header.
        let header = laid.header.as_ref().filter(|front| !self.morph_carries_header(front)).and_then(|front| {
            if let Some((_, landed)) = self.chat_tab_landed(front, laid, window) {
                return Some(landed);
            }
            // Its picture taken at home, scaled with the window (header/pictures.rs): laid out as
            // text at each frame's scale, the title trembled as the window grew or shrank.
            self.pano_header(front, laid, window)
        });
        // A browser tab's row, as the header: its picture scaled with the window (header/pictures.rs).
        let row = laid.row.as_ref().and_then(|(tab, full)| self.pano_browser_row(tab, *full, laid, window));
        let media = crate::remote_tab::parse(&laid.id).map(|(tab, _)| {
            // Under its page, and all there is in a window whose page is in another's (a chat's
            // Subagenti tabs are one page, shell.rs `page_tab`): the tab's own title, a subagent's name.
            let ready = tab.surface_name().is_some_and(|page| self.surfaces.is_ready(&page));
            let words = if tab.kind.beside() || matches!(tab.kind, crate::remote_tab::Kind::Browser(_)) || ready {
                self.remote_tab_title(&tab)
            } else {
                self.remote_words(&Front::Chat(tab.owner), &laid.id)
            };
            div().flex().size_full().items_center().justify_center().text_color(self.theme.muted).child(words)
        });
        div()
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(px(r.h))
            .rounded(px(laid.radius))
            .bg(ink.window)
            .opacity(laid.opacity)
            .shadow(vec![shadow(ink.window_edge, 0., 0., 1.), shadow(ink.window_shadow, 18., 44., 0.)])
            .children(header)
            .children(row)
            .children(media)
            .into_any_element()
    }

    /// The bar of chats over the Panoramica, faded by `opacity` and `dy` over its place as it
    /// opens and closes (pano_morph.rs: it comes down from above, cut to its band, and rises away).
    pub(crate) fn pano_bar(&mut self, opacity: f32, dy: f32, workspace: Rect, window: &gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let current = self.current.clone();
        let mut chats = self.spaces.clone();
        if !chats.contains(&current) {
            chats.push(current.clone());
        }
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_millis() as f64);
        let attention = self.model.as_ref().map(|m| m.attention()).unwrap_or_default();
        // Selection is indicated by the chip itself. Its activity is the sidebar's.
        let held = &self.sidebar.held;
        let no_attention = Default::default();
        // Each chip's width (a Bot's is its face and name, at most 320), and where each starts.
        let widths: Vec<f32> = chats
            .iter()
            .map(|front| match self.conversation_row(front).and_then(|c| c.bot.as_ref().map(|b| (c, b))) {
                Some((c, b)) => {
                    let name = if b.name.is_empty() { &c.title } else { &b.name };
                    let computer = front.paired().and_then(|pin| self.paired_entry(pin));
                    let mac_width = computer.map_or(0., |e| 14. + 16. + text_width(window, &e.name, META, theme.font));
                    (2. * 11. + 22. + 8. + text_width(window, name, Type { weight: FontWeight(500.), ..TITLE }, theme.font) + mac_width).ceil().min(320.)
                }
                None => CHIP_W,
            })
            .collect();
        let starts: Vec<f32> = widths.iter().scan(0., |at, w| Some(std::mem::replace(at, *at + w + CHIP_GAP))).collect();
        let content = widths.iter().sum::<f32>() + CHIP_GAP * (widths.len().max(1) - 1) as f32;
        // The chips take what they need, the buttons right after them (as the strip's "+" after
        // its last tab); with more than the row holds, the buttons stand at its right and the
        // chips scroll under the fades.
        // Reserve the titlebar controls on the same curve as the chips.
        let left = crate::titlebar::inset(self.frame.phase(), PAD, false);
        let width = content.min((workspace.w - left - PAD - BUTTONS - BUTTONS_GAP).max(0.));
        // Another space in front (up and down, "+"): its chip comes into sight.
        if self.panel.pano_front.as_ref() != Some(&current) {
            self.panel.pano_front = Some(current.clone());
            if let Some(i) = chats.iter().position(|c| *c == current) {
                let (left, right) = (starts[i], starts[i] + widths[i]);
                let scroll = &mut self.panel.pano_scroll;
                if left < *scroll {
                    *scroll = left;
                } else if right > *scroll + width {
                    *scroll = right - width;
                }
            }
        }
        let most = (content - width).max(0.);
        let scroll = self.panel.pano_scroll.clamp(0., most);
        self.panel.pano_scroll = scroll;
        // A fade over the chips only on a side where more of them are out of sight, in what is
        // under the bar: the titlebar's ground (chrome.rs `grounds`).
        let ground = match theme.glass.sidebar {
            Some(fill) if theme.glass.translucent => theme.chrome.rail.opacity(fill),
            _ => theme.chrome.rail,
        };
        let fade = |to_right: bool| {
            let (from, to) = if to_right { (ground.opacity(0.), ground) } else { (ground, ground.opacity(0.)) };
            div().absolute().top_0().h_full().w(px(FADE)).bg(gpui::linear_gradient(90., gpui::linear_color_stop(from, 0.), gpui::linear_color_stop(to, 1.)))
        };
        let chips: Vec<AnyElement> = chats
            .iter()
            .map(|front| {
                let chat = self.conversation_row(front);
                let remote = front.paired().and_then(|pin| self.paired_entry(pin));
                let phase = chat.map_or(SidebarStatus::Inactive, |c| match remote {
                    Some(e) if e.waiting.contains(&c.id) => SidebarStatus::Attention,
                    Some(_) => own_status(c, &no_attention, &cadrega_sidebar::NothingHeld),
                    None => own_status(c, &attention, held),
                });
                self.chip(front, chat, phase, *front == current, now, &theme, window, cx)
            })
            .collect();
        self.record_drawn_spaces(chats);
        let bar = div()
            .absolute()
            .left_0()
            .top(px(dy))
            .w(px(workspace.w))
            .h(px(HEIGHT))
            .opacity(opacity)
            .child(
                div()
                    .id("pano-bar")
                    .absolute()
                    .left(px(left))
                    .top_0()
                    .w(px(width))
                    .h_full()
                    .overflow_hidden()
                    .on_scroll_wheel(cx.listener(move |this, e: &ScrollWheelEvent, _, cx| {
                        if content > width && let Some(dx) = this.pano_bar_delta(e) {
                            cx.stop_propagation();
                            this.panel.pano_scroll -= dx;
                            cx.notify();
                        } else {
                            this.wheel(e, cx);
                        }
                    }))
                    .child(
                        // From the start, as the strip's tabs: the buttons have the right.
                        div().absolute().top_0().h_full().left(px(-scroll)).flex().items_center().gap(px(CHIP_GAP)).children(chips),
                    )
                    .when(scroll > 0.5, |d| d.child(fade(false).left_0()))
                    .when(scroll < most - 0.5, |d| d.child(fade(true).right_0())),
            )
            .child(
                div()
                    .absolute()
                    .left(px(left + width + BUTTONS_GAP))
                    .top_0()
                    .h_full()
                    .flex()
                    .items_center()
                    .child(self.bar_button("pano-new", "plus", cadrega_i18n::t("shell.sidebar.newChat"), cx.listener(|this, _, _, cx| this.new_space(cx)), cx)),
            )
            // A local chat's new tab; a paired chat's, what its "+" offers (`open_remote_chooser`).
            .when(current.local().is_some() || self.remote_owner(&current).is_some(), |d| d.child(
                div()
                    .absolute()
                    .right(px(PAD))
                    .top_0()
                    .h_full()
                    .flex()
                    .items_center()
                    .child(self.bar_button("pano-tab", "tabsBox", cadrega_i18n::t("shell.panel.newTab"), cx.listener(|this, _, window, cx| {
                        if this.current.local().is_some() {
                            this.pano_new_tab(cx);
                        } else { this.open_remote_chooser("pano-tab", true, window, cx) }
                    }), cx)),
            ));
        // Its band, cut while it slides (at rest nothing is cut: its tips and menus stand free).
        div()
            .absolute()
            .left(px(workspace.x))
            .top_0()
            .w(px(workspace.w))
            .h(px(HEIGHT))
            .when(dy != 0., |d| d.overflow_hidden())
            .child(bar)
            .into_any_element()
    }

    /// One of the bar's buttons, its tip under it.
    fn bar_button(&self, id: &'static str, glyph: &'static str, tip: &'static str, click: impl Fn(&gpui::ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static, cx: &mut Context<Self>) -> AnyElement {
        let button = div()
            .id(SharedString::from(format!("tip-{id}")))
            .when(id == "pano-tab", |d| d.on_hover(cx.listener(|this, over: &bool, _, cx| {
                if *over { this.prepare_new_tab(cx); }
            })))
            .relative()
            .child(crate::sidebar::placed(&self.sidebar.placed, id))
            .child(IconButton::new(id, glyph, ButtonKind::Panel, &self.theme).size(BUTTON).glyph(18.).on_click(click));
        crate::tips::tipped(button, id, crate::tips::Tip::new(tip), &self.sidebar.placed, cx).into_any_element()
    }

    #[allow(clippy::too_many_arguments)]
    fn chip(&self, front: &Front, chat: Option<&Conversation>, phase: SidebarStatus, current: bool, now: f64, theme: &Theme, window: &gpui::Window, cx: &mut Context<Self>) -> AnyElement {
        let ink = &theme.bar;
        let ground = ink.chip.clone();
        let mut hover_ground = ground.clone();
        for s in hover_ground.shadows.iter_mut().filter(|s| s.inset) {
            s.color = ink.chip_hover_ring;
        }
        let corners = theme.corners;
        let bot = chat.and_then(|c| c.bot.as_ref());
        let id = front.text();
        let go = front.clone();
        let computer = front.paired().and_then(|pin| self.paired_entry(pin));
        let mac = |entry: &crate::broker::model::ComputerEntry| {
            let kind = crate::sidebar::merged::kind_of(entry.machine);
            icon(crate::sidebar::computer_mark::glyph(kind)).size(px(14.)).color(ink.meta)
        };
        // A new chat "+" made: a × under the pointer closes its space.
        let closable = front.local().is_some_and(|id| self.drafts.iter().any(|d| d.id == id));
        let close_id = id.to_string();
        let label: AnyElement = match (chat, bot) {
            (Some(c), Some(b)) => div()
                .flex()
                .items_center()
                .gap(px(8.))
                .min_w_0()
                .child({
                    let all = self.conversation_rows(front);
                    crate::sidebar::bots::face(c, all, 22., theme.mode, Some((format!("pano:{front}"), false)))
                })
                .child(div().flex_none().min_w_0().truncate().font_weight(FontWeight(500.)).child(if b.name.is_empty() { c.title.clone() } else { b.name.clone() }))
                .when_some(computer, |d, e| d.child(mac(e)).child(div().min_w_0().truncate().typeset(META, theme.font).text_color(ink.meta).child(e.name.clone())))
                .into_any_element(),
            _ => {
                // Its state as Activity's rows lead with it, else the chat's bubble.
                let lead = match chat.and_then(|c| row_status(c, phase)) {
                    Some(status) => status_glyph(&status, &self.sidebar.marks),
                    None => icon("chatBubble").size(px(14.)).color(ink.lead).into_any_element(),
                };
                let title = chat.map_or_else(|| computer.map_or_else(|| cadrega_i18n::t("shell.sidebar.newChat").into(), |e| cadrega_i18n::tf("shell.panel.newChat", &[("value", &(e.name).to_string())])), |c| c.title.clone());
                // The title gives way first: what project | mark | age leave of the chip.
                let mut meta_w = 0.;
                let meta = chat.map(|c| {
                    let provider = c.running_provider.unwrap_or(c.provider);
                    let project = if let Some(e) = computer { e.name.clone() } else if c.projectless { cadrega_i18n::t("shell.menu.chat").to_string() } else { c.cwd.rsplit('/').find(|s| !s.is_empty()).unwrap_or(&c.cwd).to_string() };
                    let sep = || div().w(px(1.)).h(px(9.)).rounded(px(1.)).bg(ink.meta).opacity(0.45);
                    let name = format!("{provider:?}").to_lowercase();
                    let age = relative_time(c.updated_at, now);
                    meta_w = text_width(window, &project, META, theme.font) + 4. * 6. + 2. + 16. + text_width(window, &age, META, theme.font);
                    if computer.is_some() { meta_w += 20.; }
                    let mark = crate::sidebar::marks::mark(&name, ink.meta, 16.);
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(px(6.))
                        .typeset(META, theme.font)
                        .text_color(ink.meta)
                        .when_some(computer, |d, e| d.child(mac(e)))
                        .child(div().min_w_0().truncate().child(project))
                        .child(sep())
                        .child(mark)
                        .child(sep())
                        .child(age)
                });
                let room = (CHIP_W - 2. * 11. - 16. - 8. - if chat.is_some() { 10. + meta_w } else { 0. }).max(24.);
                let title = ellipsized(window, &title, room, TITLE, theme.font);
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .w_full()
                    .min_w_0()
                    .child(div().flex().flex_none().items_center().justify_center().size(px(16.)).child(lead))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(10.))
                            .min_w_0()
                            .child(div().flex_none().overflow_hidden().whitespace_nowrap().typeset(TITLE, theme.font).child(title))
                            .children(meta),
                    )
                    .into_any_element()
            }
        };
        let text = if current { ink.current } else { ink.idle };
        let hover_text = if current { ink.current } else { ink.hover };
        div()
            .id(SharedString::from(format!("chip-{id}")))
            .when(crate::shield::enabled(), |d| d.child(crate::sidebar::placed(&self.sidebar.placed, &format!("pano.space:{front}"))))
            .group("pano-chip")
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .when(bot.is_none(), |d| d.w(px(CHIP_W)))
            .when(bot.is_some(), |d| d.max_w(px(320.)))
            .h(px(CHIP_H))
            .px(px(11.))
            .text_color(text)
            .hover(move |s| s.text_color(hover_text))
            .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &ground, corners, w)).absolute().inset_0())
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .opacity(0.)
                    .group_hover("pano-chip", |s| s.opacity(1.))
                    .child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &hover_ground, corners, w)).size_full()),
            )
            .child(div().relative().w_full().min_w_0().flex().items_center().child(label))
            .when(closable, |d| {
                d.child(
                    div()
                        .id(SharedString::from(format!("chip-close-{id}")))
                        .absolute()
                        .right(px(6.))
                        .top(px(7.))
                        .invisible()
                        .group_hover("pano-chip", |s| s.visible())
                        // Its press is not the chip's, which would bring the space in first.
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .when(crate::shield::enabled(), |d| d.child(crate::sidebar::placed(&self.sidebar.placed, &format!("pano.close:{front}"))))
                        .child(
                            IconButton::new(SharedString::from(format!("close-{id}")), "close", ButtonKind::Panel, theme).size(20.).glyph(12.).on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.close_space(&close_id, cx);
                            })),
                        ),
                )
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, _, cx| {
                    this.pano_chip(&go, cx);
                }),
            )
            .into_any_element()
    }
}
