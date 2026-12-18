//! The chat's header, in the titlebar's row over the chat's column (App.tsx `.pane-header`):
//! the chat's title, a pill that opens the chat's menu under it (ChatMenu.tsx) and holds the field
//! its title is renamed in, or New Chat and Immagini on the new chat's page; at its end the pinned
//! summary's switch, and while the panel is closed the tabs' box. A Bot's chat has its name in a
//! pill instead, which opens its panel (bot.rs).
pub(crate) mod pictures;

use crate::kit::fonts::Tracking;
use crate::kit::text::Typeset;
use crate::kit::{Theme, icon};
use crate::layout::HEADER;
use crate::model::Panel;
use crate::motion::Rect;
use crate::shell::Shell;
use crate::sidebar::menu::{Entry, Item, Side};
use crate::sidebar::style::kind;
use crate::sidebar::{Event, Placed, event, placed};
use crate::textfield::{FieldEvent, FieldStyle, TextField};
use crate::tips::{Side as TipSide, Tip, tipped};
use cadrega_core_client::Conversation;
use cadrega_sidebar::SidebarOp;
use gpui::{
    AnyElement, AppContext as _, ClickEvent, Context, Entity, Focusable, Hsla, InteractiveElement, IntoElement, KeyDownEvent, MouseButton, ParentElement, SharedString,
    StatefulInteractiveElement, Styled, Window, div, prelude::FluentBuilder, px,
};

/// What the header keeps of its own.
#[derive(Default)]
pub struct Header {
    /// The applications "Apri con" offers, installed on this Mac.
    pub openers: Vec<Opener>,
    opener_folder: Option<String>,
    /// What a fork made from the chat's menu does with the chats the chat started: the
    /// setting's `forkChats` as the menu opens, then the person's choice in «Crea un fork».
    pub fork_chats: cadrega_core_client::ForkChats,
    /// The title of the chat in front, edited in its pill («Rinomina», ⌥⌘R).
    pub(crate) rename: Option<TitleRename>,
}

/// A chat's title edited in place: the chat, the field with its title, selected whole as it
/// opens. Enter saves it, Escape or the keys going elsewhere leave it as it was.
pub(crate) struct TitleRename {
    pub chat: String,
    pub field: Entity<TextField>,
    _events: gpui::Subscription,
}

/// The title's pill and the field it is renamed in: one capsule (`R = h / 2`), as high as the
/// circles at the header's end (`ACTION`), so the header's controls begin and end on one line;
/// 10 of padding either side, so the title's text stays where it is at rest (the header's own
/// 20) while the pill opens round it.
const PILL_H: f32 = ACTION;
const PILL_PAD: f32 = 10.;
/// One of the header's actions, a glyph alone: a circle of 32, 1:1 (`kit::elements::circle`),
/// 9 from the row's top and foot as the titlebar's own (`titlebar::TOOL`, `TOOL_TOP`) and the
/// tabs' strip's beside it (`strip_layout::BUTTON`).
pub(crate) const ACTION: f32 = 32.;
/// The header's padding at its end, and how far its actions reach back into it: their last
/// circle ends 9 from the column's end, where the strip's own last circle ends in its strip
/// (`strip::PAD`), so the control at the window's end stays where it is as the panel opens (it
/// was 9.5, half a point off the strip's).
const END_PAD: f32 = 12.;
pub(crate) const ACTIONS_END: f32 = 3.;
/// The field: no narrower than this, no wider than this beside the title it was opened on, and
/// never past the column (it shrinks with it).
const FIELD_MIN: f32 = 240.;
const FIELD_MAX: f32 = 640.;
/// The room past the title's end in the field, to type in.
const FIELD_ROOM: f32 = 72.;

/// The pill's ground under the pointer and while its menu is open, and its hairline: veils of
/// white on a dark theme, of black on a light one, over the fade the rows go under (veil.rs).
fn pill_ink(theme: &Theme) -> (Hsla, Hsla, Hsla) {
    match theme.mode {
        crate::kit::Mode::Dark => (gpui::white().opacity(0.08), gpui::white().opacity(0.11), gpui::white().opacity(0.05)),
        crate::kit::Mode::Light => (gpui::black().opacity(0.055), gpui::black().opacity(0.08), gpui::black().opacity(0.06)),
    }
}

/// What a title's field saves: what it says without the blanks round it, 200 characters at most
/// (RenameDialog.tsx `maxLength`); nothing when it says nothing, or the title the chat has.
fn title_to_save(typed: &str, was: &str) -> Option<String> {
    let title: String = typed.trim().chars().take(200).collect();
    (!title.is_empty() && title != was).then_some(title)
}

/// The rename field's ground, nearly solid over the rows under the header.
fn field_ground(theme: &Theme) -> Hsla {
    match theme.mode {
        crate::kit::Mode::Dark => gpui::Rgba { r: 24. / 255., g: 26. / 255., b: 30. / 255., a: 0.94 }.into(),
        crate::kit::Mode::Light => gpui::white().opacity(0.96),
    }
}


/// An application "Apri con" offers (the desktop's `installedOpeners`), with its icon.
pub struct Opener {
    pub id: String,
    pub name: String,
    pub icon: Option<std::sync::Arc<gpui::Image>>,
}

impl Opener {
    fn from(o: crate::protocol::Opener) -> Self {
        use base64::Engine;
        let icon = o
            .icon
            .as_deref()
            .and_then(|url| url.strip_prefix("data:image/png;base64,"))
            .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
            .map(|bytes| std::sync::Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Png, bytes)));
        Self { id: o.id, name: o.name, icon }
    }
}

/// `color-mix(in srgb, ink 42%, transparent)`: the choice not in front, and under the pointer 66%.
fn mix(ink: Hsla, part: f32) -> Hsla {
    Hsla { a: ink.a * part, ..ink }
}

pub(crate) fn origin_words(chat: &Conversation) -> Option<String> {
    let origin = chat.job_origin.as_ref()?;
    let name = origin.asking_name.trim();
    let name = if name.is_empty() { cadrega_i18n::t("shell.header.anotherComputer") } else { name };
    let title = origin.asking_title.trim();
    Some(if title.is_empty() { cadrega_i18n::tf("shell.header.delegated", &[("name", &(name).to_string())]) } else { cadrega_i18n::tf("shell.header.delegatedTitle", &[("name", &(name).to_string()), ("title", &(title).to_string())]) })
}

/// The header over `column`: the chat's column, or with the panel over the workspace, all of it.
/// With the sidebar put away its title starts 220 px into the window, past the titlebar's tools.
#[allow(clippy::too_many_arguments)]
pub fn header(
    column: Rect,
    front: &crate::front::Front,
    chat: Option<&Conversation>,
    all: &[Conversation],
    pill: crate::bot::Pill<'_>,
    imagine: bool,
    // Artefatti in the new chat's place (Artefatti v3), never with `imagine`.
    artifacts: bool,
    panel: &Panel,
    inset: f32,
    theme: &Theme,
    placed_at: &Placed,
    menu_open: bool,
    // The title edited in place (`Shell::title_field`): its field, and how wide it is drawn.
    rename: Option<(Entity<TextField>, f32)>,
    // The panel's controls in the header, as every owner's are drawn (`Actions`).
    panel_actions: Actions,
    cx: &mut Context<Shell>,
) -> AnyElement {
    let ink = theme.chrome.ink_strong;
    // A chat an agent started (docs/orchestra.md): where it comes from, first, in the folder's
    // grey; a press brings its starter back.
    let starter = chat.and_then(|c| c.orchestra.as_ref()).and_then(|o| all.iter().find(|s| s.id == o.parent));
    let title: AnyElement = match chat {
        Some(c) if c.bot.is_some() => crate::bot::pill(front, c, all, pill, theme, placed_at, cx),
        Some(c) => div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(10.))
            .when_some(starter, |d, s| {
                let (rest, hover) = (theme.header.project, theme.header.title);
                let back = div()
                    .id("hd-starter")
                    .relative()
                    .flex()
                    .flex_shrink()
                    .min_w(px(60.))
                    .max_w(px(240.))
                    .items_center()
                    .gap(px(5.))
                    .text_color(rest)
                    .hover(move |st| st.text_color(hover))
                    .child(placed(placed_at, "hd-starter"))
                    .child(div().flex_none().child(icon("back").size(px(16.))))
                    // Orchestra's mark: the way back goes to the chat whose agent started this
                    // one, and works while its chats do.
                    .child(crate::orchestra_mark::mark(format!("header:{}", s.id), 14., rest).working(s.chats_animating))
                    .child(div().min_w_0().truncate().child(s.title.clone()))
                    .on_click(event(cx, Event::Select(s.id.clone())));
                d.child(tipped(back, "hd-starter", Tip::new(SharedString::from(cadrega_i18n::tf("shell.header.returnToWhichStartedThis", &[("value", &(s.title).to_string())]))), placed_at, cx))
                    .child(div().flex_none().w(px(1.)).h(px(14.)).bg(theme.header.sep))
            })
            // The title: a pill as wide as its text and its chevron, so the row beside it still
            // moves the window; a press opens the chat's menu under its left edge (ChatMenu.tsx).
            // Its text stays where the header's own inset puts it, the pill opening round it;
            // after the way back to a starter it begins past the rule.
            .child(match rename {
                Some((field, width)) => title_field(field, width, if starter.is_some() { -4. } else { -PILL_PAD }, theme),
                None => title_pill(c, menu_open, if starter.is_some() { -4. } else { -PILL_PAD }, theme, placed_at, cx),
            })
            .when_some(origin_words(c), |d, words| d.child(div().min_w_0().truncate().text_color(theme.header.project).child(words)))
            .into_any_element(),
        None => div()
            .flex_1()
            .flex()
            .items_center()
            .gap(px(12.))
            .children([
                (cadrega_i18n::t("shell.sidebar.newChatTitle"), !imagine && !artifacts, Event::NewChat(None), "hd-new"),
                (cadrega_i18n::t("shell.menu.images"), imagine, Event::Imagine, "hd-imagine"),
                (cadrega_i18n::t("shell.menu.artifacts"), artifacts, Event::Artifacts, "hd-artifacts"),
            ].map(|(label, on, said, id)| {
                div()
                    .id(id)
                    .relative()
                    .child(placed(placed_at, id))
                    .py(px(3.))
                    .text_color(if on { ink } else { mix(ink, 0.42) })
                    .when(!on, |d| d.hover(move |s| s.text_color(mix(ink, 0.66))))
                    .child(label)
                    .on_click(event(cx, said))
            }))
            .into_any_element(),
    };
    // Voce & Chiamate 3.5: no phone up here, on a chat nor on a Bot's: a call starts from the
    // composer's own round (Grok's two separate buttons), and lives in its Floating Call Pill.
    let is_bot = chat.is_some_and(|c| c.bot.is_some());
    let actions = (!is_bot).then(|| div().flex().items_center().mr(px(-ACTIONS_END)).children(panel_actions.draw(panel, theme, placed_at, cx)));
    div()
        .absolute()
        .left(px(column.x))
        .top_0()
        .w(px(column.w))
        .h(px(HEADER))
        .flex()
        .items_center()
        .gap(px(7.))
        // A Bot's pill is centred on the column (`.bot-pill-header`: 12 on either side).
        .pl(px(if is_bot { 12. } else { inset }))
        .pr(px(END_PAD))
        .window_control_area(gpui::WindowControlArea::Drag)
        .text_color(theme.header.title)
        .typeset(kind(14., 20., 400., Tracking::Body), theme.font)
        .child(title)
        .children(actions)
        .into_any_element()
}

/// The chat's title as its pill: its text cut where the column ends, 6 on, a chevron of 12. At
/// rest the text and the chevron alone, over the fade the rows go under; under the pointer a
/// veil with a hairline round them; lit while its menu is open (`menu_open`), the ink crisp.
/// `lead`: its left margin, its own padding taken back so the text keeps its place.
fn title_pill(c: &Conversation, menu_open: bool, lead: f32, theme: &Theme, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    let (hover, open, hairline) = pill_ink(theme);
    let (ink, chevron, lit) = (theme.chrome.ink_strong, theme.header.project, theme.header.title);
    let id = c.id.clone();
    div()
        .id("hd-title")
        .group("hd-title")
        .relative()
        .flex_shrink()
        .min_w_0()
        .h(px(PILL_H))
        .ml(px(lead))
        // The hairline is the pill's own border: one point of its padding.
        .px(px(PILL_PAD - 1.))
        .flex()
        .items_center()
        .gap(px(6.))
        .rounded_full()
        .border_1()
        .border_color(gpui::transparent_black())
        .when(menu_open, |d| d.bg(open).border_color(hairline).text_color(ink))
        .hover(move |s| s.bg(if menu_open { open } else { hover }).border_color(hairline).text_color(ink))
        // Where the menu hangs: the pill's whole box, and 3 under it (the menu opens 2.5 under
        // its anchor, sidebar/menu.rs `beside`: 5.5 under the pill).
        .child(div().absolute().left(px(-1.)).right(px(-1.)).top(px(-1.)).bottom(px(-4.)).child(placed(placed_at, "chat-menu")))
        .child(div().min_w_0().truncate().child(c.title.clone()))
        .child(div().flex_none().text_color(if menu_open { ink } else { chevron }).group_hover("hd-title", move |s| s.text_color(if menu_open { ink } else { lit })).child(icon("down").size(px(12.))))
        .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
            cx.stop_propagation();
            shell.open_chat_menu(&id, window, cx);
        }))
        .into_any_element()
}

/// The field the title is renamed in, in the pill's place: the pill's own capsule (its height,
/// its padding, its round ends: the shape does not change as the title is taken up to be
/// written), a nearly solid ground and the accent's ring round it, 1.5 thick; `width` wide, less
/// in a column that has no room for it.
fn title_field(field: Entity<TextField>, width: f32, lead: f32, theme: &Theme) -> AnyElement {
    let mut ring = title_field_box(width, lead)
        .bg(field_ground(theme))
        .border_color(theme.accent)
        // A press on it is the field's alone: it neither moves the window's focus to the shell's
        // own (which a press anywhere else does, and ends the rename) nor reaches what is under.
        .on_mouse_down(MouseButton::Left, |_, window, cx| {
            window.prevent_default();
            cx.stop_propagation();
        })
        // ⌥← and ⌥→ alone are the window's while no page has the keys (the Bots to the rail and
        // back, shell.rs `bots_key`), and the field binds neither: here they stop, a word's step
        // in a field rather than the sidebar moving. Every other key goes on as it does: stopped
        // here, a letter would never reach the field's input (the window gives a key to the
        // input only once nothing took it).
        .on_key_down(|e: &KeyDownEvent, _, cx| {
            let m = &e.keystroke.modifiers;
            if m.alt && !m.platform && !m.control && !m.shift && matches!(e.keystroke.key.as_str(), "left" | "right") {
                cx.stop_propagation();
            }
        })
        .child(field);
    let edge = Some(px(1.5).into());
    ring.style().border_widths = gpui::EdgesRefinement { top: edge, right: edge, bottom: edge, left: edge };
    ring.into_any_element()
}

/// The panel's controls in a chat's header (panel/controls.rs, `Spot::Header`), drawn alike for
/// every owner of a panel, this Mac's chat and a paired Computer's: the summary's pin, and with
/// the panel folded a rule, the full view (with tabs worth counting) and the tabs' box. Each is
/// pressed through `Shell::panel_press`, a Computer panel's while the tab it was drawn for
/// (`target`) is still the one shown.
pub(crate) struct Actions {
    pub controls: Vec<crate::panel::controls::Control>,
    pub front: crate::front::Front,
    pub target: Option<crate::remote_tab::Target>,
    /// Where a screen reader finds each, by its name: a Computer panel's controls.
    pub bounds: Vec<(&'static str, AnyElement)>,
}

impl Actions {
    /// The controls of `front`'s panel, as `shell` has them now.
    pub(crate) fn of(shell: &Shell, front: &crate::front::Front, panel: &Panel) -> Actions {
        // Where the card floats (a narrow column) the pin is its switch, as over a full tab.
        let controls: Vec<_> = crate::panel::controls::controls(panel, shell.panel_caps(front, panel))
            .into_iter().map(|c| shell.summary_control(front, c)).collect();
        let target = shell.remote_target(front);
        let bounds = target.as_ref().map_or_else(Vec::new, |t| controls.iter().filter(|c| c.spot == crate::panel::controls::Spot::Header).map(|c| (c.id, shell.accessibility.bounds(t.control_id(c.id)).into_any_element())).collect());
        Actions { controls, front: front.clone(), target, bounds }
    }

    pub(crate) fn draw(mut self, panel: &Panel, theme: &Theme, placed_at: &Placed, cx: &mut Context<Shell>) -> Vec<AnyElement> {
        use crate::panel::controls::{Act, Spot};
        let count = tab_count(panel);
        let mut out = Vec::new();
        let mut ruled = false;
        let header: Vec<_> = self.controls.iter().filter(|c| c.spot == Spot::Header).cloned().collect();
        for c in header.iter().cloned() {
            // Folded, a rule after the summary's pin.
            if c.act != Act::Pin && !panel.open && !std::mem::replace(&mut ruled, true) && header.iter().any(|c| c.act == Act::Pin) {
                out.push(div().w(px(1.)).h(px(18.)).mx(px(7.)).bg(theme.header.sep).into_any_element());
            }
            let (front, target, change, name) = (self.front.clone(), self.target.clone(), c.change.clone(), c.id);
            let press = cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                if c.act == Act::Tabs {
                    shell.close_tabs_menu(cx);
                }
                shell.panel_press(&front, target.as_ref(), change.clone(), name, window, cx);
            });
            let face: AnyElement = match c.act {
                Act::Tabs => tabs_box_face(c.id, count, theme, press).into_any_element(),
                Act::Full => chat_button(c.id, c.glyph, 22., theme).on_click(press).into_any_element(),
                _ => chat_button(c.id, c.glyph, 17., theme).on_click(press).into_any_element(),
            };
            // This Mac's tabs' box opens its menu as the pointer rests on it: the open tabs with a
            // count, the ways to open one on the new chat's "+" (panel/tabs_menu.rs).
            let face: AnyElement = if c.act == Act::Tabs && self.target.is_none() {
                let new_chat = self.front.local().is_some_and(crate::model::is_draft);
                let (hovers, counted) = (count.is_some() || new_chat, count.is_some());
                let prepare = panel.tabs.is_empty();
                div().id("tabs-box").relative().on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
                    if *hovered && prepare { shell.prepare_new_tab(cx); }
                    shell.tabs_box_hover(*hovered, hovers, counted, window, cx)
                })).child(face).into_any_element()
            } else {
                face
            };
            let bounds = self.bounds.iter().position(|(id, _)| *id == c.id).map(|i| self.bounds.remove(i).1);
            let wrapped = div().id(SharedString::from(format!("tip-{}", c.id))).relative().when(c.act == Act::Full, |d| d.mr(px(7.)))
                .child(placed(placed_at, c.id))
                .child(face)
                .children(bounds);
            let tip = match c.keys { Some(keys) => Tip::new(c.label).keys(keys), None => Tip::new(c.label) };
            // The tabs' box with a count says so to its left, as WorkspacePanel's.
            let tip = if c.act == Act::Tabs && count.is_some() { tip.side(TipSide::Left) } else { tip };
            out.push(tipped(wrapped, c.id, tip, placed_at, cx).into_any_element());
        }
        out
    }
}


/// The chat's menu as its tab at full view opens it with a right click (panel/strip.rs
/// `chat_tab`): this Mac's ChatMenu, or a paired chat's own rows; none for a Bot's chat.
pub(crate) enum ChatTabMenu {
    Local(String),
    Paired(crate::sidebar::menu::OwnerRow),
}

impl Shell {
    pub(crate) fn chat_tab_menu(&self, front: &crate::front::Front) -> Option<ChatTabMenu> {
        let chat = self.conversation_row(front).filter(|c| c.bot.is_none())?;
        match front.paired() {
            Some(pin) => crate::sidebar::menu::OwnerRow::from(self.paired_entry(pin)?, chat).map(ChatTabMenu::Paired),
            None => Some(ChatTabMenu::Local(chat.id.clone())),
        }
    }

    /// The chat's menu, hung from its tab (`chat-menu`), as its header's title opens it.
    pub(crate) fn open_chat_tab_menu(&mut self, menu: &ChatTabMenu, window: &mut Window, cx: &mut Context<Shell>) {
        match menu {
            ChatTabMenu::Local(id) => self.open_chat_menu(id, window, cx),
            ChatTabMenu::Paired(owner) => self.open_menu("chat-menu", owner.entries(), Side::Below, window, cx),
        }
    }
}

/// The capsule the title is renamed in, before its ink: `title_pill`'s height and round ends.
fn title_field_box(width: f32, lead: f32) -> gpui::Stateful<gpui::Div> {
    div().id("hd-rename").flex_shrink().min_w_0().w(px(width)).h(px(PILL_H)).ml(px(lead)).px(px(PILL_PAD - 1.5)).flex().items_center().rounded_full()
}

/// The chat's controls (`.chat-actions .icon-button`): circles of 32, 1:1 (`ACTION`), grey
/// glyphs on their ground while hovered. The summary's switch keeps the grey while it is on:
/// the header's rule outranks the switch's own (`.activity-toggle[aria-pressed]`).
struct ChatButton {
    id: &'static str,
    glyph: &'static str,
    size: f32,
    ink: crate::kit::theme::HeaderInk,
}

fn chat_button(id: &'static str, glyph: &'static str, size: f32, theme: &Theme) -> ChatButton {
    ChatButton { id, glyph, size, ink: theme.header.clone() }
}

impl ChatButton {
    /// Its circle with its glyph, before what a press does.
    fn face(self) -> gpui::Stateful<gpui::Div> {
        let (ground, hover, rest) = (self.ink.button_ground, self.ink.button_hover, self.ink.button);
        crate::kit::elements::circle(self.id, ACTION)
            .text_color(rest)
            .hover(move |s| s.bg(ground).text_color(hover))
            .child(icon(self.glyph).size(px(self.size)).in_button(ACTION, ACTION))
    }

    fn on_click(self, f: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static) -> gpui::Stateful<gpui::Div> {
        self.face().on_click(f)
    }
}

/// The tabs' box (TabsBox) pressed by `press`: "+" while the chat has no tabs worth counting
/// (`count` none), else their count over it.
pub(crate) fn tabs_box_face(id: &'static str, count: Option<usize>, theme: &Theme, press: impl Fn(&ClickEvent, &mut Window, &mut gpui::App) + 'static) -> gpui::Div {
    let glyph = if count.is_none() { "tabsBox" } else { "tabsBoxEmpty" };
    div().relative().child(chat_button(id, glyph, 16., theme).on_click(press)).when_some(count, |d, count| {
        let (label, size, tracking) = match count {
            0..=9 => (count.to_string(), 10.0, Tracking::Body),
            10..=99 => (count.to_string(), 8.5, Tracking::Display),
            _ => ("99+".into(), 7.0, Tracking::Display),
        };
        d.child(
            div()
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .pt(px(0.5))
                .typeset(kind(size, size, 600., tracking), theme.font)
                .text_color(theme.button_icon)
                .child(label),
        )
    })
}

/// The header's actions as a window of the Panoramica draws them (`picture`): the summary's
/// switch, and with the panel folded a rule, the full view (with tabs) and the tabs' box; `u`
/// scales a size. `_menu` said the chat's "⋯", which the header no longer has (the title opens
/// the menu): kept for its caller in paired.rs.
pub(crate) fn picture_actions(_menu: bool, panel: &Panel, u: impl Fn(f32) -> gpui::Pixels, theme: &Theme) -> gpui::Div {
    let ink = &theme.header;
    let glyph = |name: &'static str, size: f32| div().flex_none().size(u(ACTION)).flex().items_center().justify_center().text_color(ink.button).child(icon(name).size(u(size)));
    let count = tab_count(panel);
    div()
        .flex()
        .items_center()
        .mr(u(-ACTIONS_END))
        .child(glyph("environmentList", 17.))
        .when(!panel.open, |d| {
            d.child(div().w(u(1.)).h(u(18.)).mx(u(7.)).bg(ink.sep))
                .when(count.is_some(), |d| d.child(glyph("expandCorners", 22.).mr(u(7.))))
                .child(glyph(if count.is_none() { "tabsBox" } else { "tabsBoxEmpty" }, 16.))
        })
}

/// The header as a window of the Panoramica shows it (Moveset.tsx lays the chat's pane out,
/// header included, and scales it): what `header` draws for `chat`, its sizes times `k`, at
/// `(x, y)` over a column `w` wide; a picture, as the window takes the click.
/// `moving`: its scale moves (the Panoramica opening, closing, crossing): its text's size snaps
/// meanwhile (`kit::text::moving_text`).
pub fn picture(chat: &Conversation, (x, y, w): (f32, f32, f32), k: f32, moving: bool, panel: &Panel, theme: &Theme) -> AnyElement {
    let u = |v: f32| px(v * k);
    let ink = &theme.header;
    div()
        .absolute()
        .left(px(x))
        .top(px(y))
        .w(px(w * k))
        .h(u(HEADER))
        .flex()
        .items_center()
        .gap(u(7.))
        .pl(u(20.))
        .pr(u(END_PAD))
        .overflow_hidden()
        .text_color(ink.title)
        .typeset(kind(crate::kit::text::moving_text(14. * k, moving), 20. * k, 400., Tracking::Body), theme.font)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(u(10.))
                // The title as its pill at rest (`title_pill`): its text, then its chevron.
                .child(
                    div()
                        .flex_shrink()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap(u(6.))
                        .pr(u(PILL_PAD))
                        .child(div().min_w_0().truncate().child(chat.title.clone()))
                        .when(chat.bot.is_none(), |d| d.child(div().flex_none().text_color(ink.project).child(icon("down").size(u(12.))))),
                )
                .when_some(origin_words(chat), |d, words| d.child(div().min_w_0().truncate().text_color(ink.project).child(words))),
        )
        .when(chat.bot.is_none(), |d| d.child(picture_actions(false, panel, u, theme)))
        .into_any_element()
}

/// How many tabs the box counts: none while the chat has none, or only an empty new one
/// (`tabCount`).
pub(crate) fn tab_count(panel: &Panel) -> Option<usize> {
    // A Computer's page (`tab@…`) is never a new tab here: it counts.
    let new_tab = |t: &cadrega_core_client::WorkspaceTab| !t.id.starts_with(crate::remote_tab::PREFIX) && t.kind == cadrega_core_client::TabKind::Browser && t.browser.as_ref().and_then(|b| b.tab_id.as_ref()).is_none();
    match panel.tabs.as_slice() {
        [] => None,
        [only] if new_tab(only) => None,
        tabs => Some(tabs.len()),
    }
}

impl Shell {
    /// The pinned summary over the chat in front's corner, open or closed: the chat's page
    /// draws it.
    pub(crate) fn toggle_activity(&mut self, cx: &mut Context<Self>) {
        self.apply_panel_op(&self.current.clone(), crate::remote_tab::Change::PinSummary, cx);
    }

    /// A chat's summary open or closed, from the header's switch or a shortcut: that chat's
    /// alone, in its panel's layout in the core's workspace (`activity.set`), where the pages
    /// read it too (their own copy of the workspace, ActivityPanel.tsx `useActivityOpen`).
    ///
    /// Each chat remembers its own Riepilogo state independently, so switching or swiping
    /// between chats never overwrites another chat's open/closed choice.
    pub(crate) fn toggle_activity_of(&mut self, chat: &str, cx: &mut Context<Self>) {
        let open = !self.activity_open_of(chat);
        self.workspace_op(crate::workspace::WorkspaceOp::ActivitySet { owner: chat.to_string(), open }, cx);
        cx.notify();
    }

    /// The summaries the shell kept in `activity.json` (until 2026-11-07) go to the core's
    /// workspace once, and the file is put aside (`activity.json.moved`), not deleted.
    pub(crate) fn move_activity_file(&mut self, cx: &mut Context<Self>) {
        let Some(data) = crate::core::data_dir() else { return };
        let path = data.join("activity.json");
        let Ok(bytes) = std::fs::read(&path) else { return };
        let open: Vec<String> = serde_json::from_slice(&bytes).unwrap_or_default();
        for owner in open {
            self.workspace_op(crate::workspace::WorkspaceOp::ActivitySet { owner, open: true }, cx);
        }
        if crate::core::data_dir().is_some() && let Err(error) = std::fs::rename(&path, path.with_extension("json.moved")) {
            eprintln!("Shell: activity.json not put aside ({error})");
        }
    }

    /// Whether a chat's summary is pinned open (each chat its own; closed until opened).
    pub(crate) fn activity_open(&self, chat: &crate::front::Front) -> bool {
        if let Some(owner) = chat.local() { return self.activity_open_of(owner); }
        chat.chat().and_then(|key| self.sidebar.computers.panel(key)).is_some_and(|panel| panel.summary_pinned)
    }

    /// The same, of an owner of this Mac's workspace.
    pub(crate) fn activity_open_of(&self, chat: &str) -> bool {
        self.model.as_ref().and_then(|m| m.workspace.as_ref()).and_then(|w| w.layouts.as_ref()).and_then(|l| l.get(chat)).and_then(|l| l.activity).unwrap_or(false)
    }

    /// The chat's tabs beside it again (a new one if it has none); `full`, over the whole
    /// window; `new`, a new tab beside it.
    pub(crate) fn show_tabs(&mut self, how: Option<&str>, cx: &mut Context<Self>) {
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        let id = if how == Some("new") { self.next_tab_id(&owner) } else { new_id() };
        let op = match how {
            Some("full") => serde_json::json!({ "type": "view.set", "owner": owner, "view": "full", "id": id }),
            Some(_) => serde_json::json!({ "type": "tab.new", "owner": owner, "id": id, "view": "side" }),
            None => serde_json::json!({ "type": "tabs.show", "owner": owner, "id": id }),
        };
        self.apply(vec![op], cx);
    }

    /// The chat's menu, under its title in the header (ChatMenu.tsx): Rinomina, Fissa (then «Per dopo», «Ricordamelo ›» and
    /// «Nota…», sidebar/later.rs), Archivia; Condividi, Copia; Vista
    /// trascrizione; Nuova chat laterale, Crea un fork, Aggiungi attività programmata…; Apri
    /// con, Apri in una nuova finestra. What the native window cannot do yet stays in its
    /// place, dimmed, as Codex dims its own unavailable rows.
    pub(crate) fn open_chat_menu(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = self.model.as_ref().and_then(|m| m.state.conversation(id)).cloned() else { return };
        let state = self.model.as_ref().and_then(|m| m.sidebar.clone()).unwrap_or_default();
        let (pinned, archived) = (state.pinned.contains(&c.id), state.archived.contains(&c.id));
        let copy = |label: &str, text: String| Item::new(label.to_string()).on(move |_, _, cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string(text.clone()))).entry();
        // Chats its agent started that are still its own (detached ones are the person's, a
        // fork's memories the original's): the fork can bring copies of them, or leave them.
        let forks = self.fork_entries(&c, cx);
        let id = c.id.clone();
        // Claude's "Vista trascrizione": this chat only; the default is in Settings.
        let views = {
            use cadrega_core_client::TranscriptView as V;
            let appearance = self.model.as_ref().and_then(|m| m.appearance.clone()).unwrap_or_default();
            let view = appearance.transcript_views.get(&c.id).copied().unwrap_or(appearance.transcript_view);
            let label = |v: V| match v {
                V::Compact => cadrega_i18n::t("shell.header.compact"),
                V::Reasoning => cadrega_i18n::t("shell.header.reasoning"),
                V::Detailed => cadrega_i18n::t("shell.header.detailed"),
            };
            let mut entries: Vec<Entry> = [V::Compact, V::Reasoning, V::Detailed]
                .into_iter()
                .map(|v| {
                    let id = c.id.clone();
                    Item::new(label(v)).checked(view == v).on(move |shell, _, cx| shell.transcript_view(Some(&id), v, cx)).entry()
                })
                .collect();
            if view != appearance.transcript_view {
                entries.push(Entry::Separator);
                entries.push(Item::new(cadrega_i18n::tf("shell.header.makeTheDefault", &[("value", &(label(view)).to_string())])).on(move |shell, _, cx| shell.transcript_view(None, view, cx)).entry());
            }
            entries
        };
        let side = c.clone();
        let rename = c.id.clone();
        let mut entries = vec![
            // In the title itself while the header shows it, else the app's dialog (`rename_chat`).
            Item::new(cadrega_i18n::t("shell.sidebar.rename")).glyph("cxPencil").shortcut("⌥⌘R").on(move |shell, window, cx| shell.rename_chat(&rename, window, cx)).entry(),
            crate::sidebar::menu::retitle_entry(&c.id, self.sidebar.retitling.contains(&c.id)),
            Item::new(if pinned { cadrega_i18n::t("shell.sidebar.unpin") } else { cadrega_i18n::t("shell.sidebar.pin") }).glyph("cxPin").shortcut("⌥⌘P").says(Event::Arrange(SidebarOp::PinChat { id: c.id.clone(), pinned: !pinned })).entry(),
            Item::new(if archived { cadrega_i18n::t("shell.header.unarchive") } else { cadrega_i18n::t("shell.sidebar.archive") })
                .glyph("cxArchive")
                .shortcut("⇧⌘A")
                .on(move |shell, _, cx| {
                    shell.sidebar_event(Event::Arrange(SidebarOp::ArchiveChat { id: id.clone(), archived: !archived }), cx);
                    // Codex leaves an archived chat for a new one.
                    if !archived {
                        shell.sidebar_event(Event::NewChat(None), cx);
                    }
                })
                .entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.header.share")).glyph("cxShare").disabled().entry(),
            Item::new(cadrega_i18n::t("common.copy"))
                .glyph("cxCopy")
                .submenu(vec![copy(cadrega_i18n::t("shell.header.copyTitle"), c.title.clone()), copy(cadrega_i18n::t("shell.header.copyFolderPath"), c.cwd.clone()), copy(cadrega_i18n::t("shell.sidebar.copyConversationID"), c.id.clone())])
                .entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.header.transcriptView")).glyph("cxPageLines").submenu(views).entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.header.newSideChat")).glyph("codexSideChat").shortcut("⌥⌘S").on(move |shell, _, cx| shell.side_chat(&side, cx)).entry(),
            Item::new(cadrega_i18n::t("shell.header.fork")).glyph("cxBranch").submenu(forks).entry(),
            Item::new(cadrega_i18n::t("shell.header.addScheduledTask")).glyph("cxClock").disabled().entry(),
            Entry::Separator,
            {
                let item = Item::new(cadrega_i18n::t("shell.header.openWith")).glyph("cxArrowUpRight");
                if self.header.openers.is_empty() {
                    let path = c.cwd.clone();
                    item.stays().on(move |shell, window, cx| shell.query_openers(&path, window, cx)).entry()
                } else { item.submenu(self.open_with_entries(&c.cwd)).entry() }
            },
            Item::new(cadrega_i18n::t("shell.header.openInNewWindow")).glyph("cxWindow").disabled().entry(),
        ];
        if let Some(item) = crate::sidebar::orchestra::sidebar_entry(&c) {
            entries.insert(3, item);
        }
        // «Per dopo», «Ricordamelo ›» and «Nota…» right after «Fissa», as in the row's menu.
        entries = crate::sidebar::later::after_pin(entries, self.later_entries(Some(&c.id)));
        self.open_menu_wide("chat-menu", entries, Side::Below, Some(280.), window, cx);
    }

    /// «Rinomina» of this Mac's chat `id` (the header's menu, ⌥⌘R): in its title, in the header,
    /// while that is the title drawn; else in the app's dialog, as a sidebar's row asks for it
    /// (overlay/dialog.rs).
    pub(crate) fn rename_chat(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.rename_in_title(id, window, cx) {
            self.sidebar_event(Event::Overlay(serde_json::json!({ "kind": "rename", "args": { "conversationId": id } })), cx);
        }
    }

    /// Whether the header draws the title of this Mac's chat `id` now (chrome.rs): the chat in
    /// front, not a Bot's, with nothing over the window (a layer, Settings, the Panoramica) and
    /// its row not the full view's strip.
    fn title_drawn(&self, id: &str) -> bool {
        if self.current.here_chat() != Some(id) || self.modal() || self.pano_showing() {
            return false;
        }
        let panel = self.panel_of(&self.current);
        self.conversation_row(&self.current).is_some_and(|c| c.bot.is_none()) && !(panel.open && panel.full)
    }

    /// The title of the chat in front put in a field, in its pill's place, all of it selected,
    /// with the keys: false where the header does not draw that title.
    fn rename_in_title(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if !self.title_drawn(id) {
            return false;
        }
        let Some(title) = self.conversation_row(&self.current).map(|c| c.title.clone()) else { return false };
        self.close_popovers(cx);
        let field = match self.header.rename.as_ref().filter(|r| r.chat == id) {
            // Asked again while it is edited: what is typed stays, selected whole.
            Some(rename) => {
                let field = rename.field.clone();
                field.update(cx, |field, cx| {
                    let typed = field.text().to_string();
                    field.set_text(typed, cx);
                });
                field
            }
            None => {
                let ink = self.theme.chrome.ink_strong;
                let style = FieldStyle { text: ink, placeholder: mix(ink, 0.42), caret: ink, selection: self.theme.accent.opacity(0.38), size: 14. };
                let field = cx.new(|cx| TextField::new(cadrega_i18n::t("shell.header.chatTitle"), style, cx));
                field.update(cx, |field, cx| field.set_text(title, cx));
                let events = cx.subscribe_in(&field, window, |shell, field, event: &FieldEvent, window, cx| {
                    if !shell.header.rename.as_ref().is_some_and(|r| &r.field == field) {
                        return;
                    }
                    match event {
                        FieldEvent::Submit(typed) => shell.end_title_rename(Some(typed.clone()), window, cx),
                        FieldEvent::Cancel => shell.end_title_rename(None, window, cx),
                        // The field is as wide as what is typed (`title_field`).
                        FieldEvent::Changed { .. } => cx.notify(),
                        _ => {}
                    }
                });
                self.header.rename = Some(TitleRename { chat: id.to_string(), field: field.clone(), _events: events });
                field
            }
        };
        // The keys are the field's while it is there: no page has them and no composer takes
        // them back (keyboard.rs `Pressed::Root`, as a paired browser's address: panel/
        // remote_browser.rs), and the window's focus is not sent to the shell's own for it
        // (`Follow::root`, said here so the frame that follows finds it said).
        if let Some(page) = self.surfaces.focused.clone() {
            self.surfaces.finish_composition(&self.helper, &page);
        }
        self.keyboard.choose_root(self.keyboard_names.press_scope().to_owned());
        self.settle_keyboard();
        self.keyboard_follow.root();
        window.focus(&field.read(cx).focus_handle(cx));
        cx.notify();
        true
    }

    /// The field the title in front is renamed in, and how wide the header draws it: what is
    /// typed and room to type more, between `FIELD_MIN` and `FIELD_MAX`.
    pub(crate) fn title_field(&self, window: &Window, cx: &gpui::App) -> Option<(Entity<TextField>, f32)> {
        let rename = self.header.rename.as_ref()?;
        let typed = crate::sidebar::style::text_width(window, rename.field.read(cx).text(), kind(14., 20., 400., Tracking::Body), self.theme.font);
        Some((rename.field.clone(), (typed + 2. * PILL_PAD + FIELD_ROOM).clamp(FIELD_MIN, FIELD_MAX)))
    }

    /// Once a frame, before the header is drawn (chrome.rs): the title's field stays while the
    /// header draws that chat's title (`title_drawn`) and the field has the keys. Another chat
    /// in front, the full view or the Panoramica, a layer over the window, a press anywhere
    /// else: the title is left as it was.
    pub(crate) fn title_rename_follows(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(rename) = self.header.rename.as_ref() else { return };
        if self.title_drawn(&rename.chat) && rename.field.read(cx).focus_handle(cx).is_focused(window) {
            return;
        }
        self.end_title_rename(None, window, cx);
    }

    /// The title's field closed. With `typed` (Enter), what it says is the chat's title when it
    /// says one, and another than it had (`conversation.rename`, RenameDialog.tsx `save`: 200
    /// characters at most); without (Escape, the keys gone elsewhere), nothing is saved. The keys
    /// go back where they go without the field, unless a press has taken them since.
    pub(crate) fn end_title_rename(&mut self, typed: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(rename) = self.header.rename.take() else { return };
        if let Some(typed) = typed
            && let Some(model) = self.model.as_ref()
            && let Some(title) = model.state.conversation(&rename.chat).and_then(|c| title_to_save(&typed, &c.title))
        {
            let call = model.client.call("conversation.rename", serde_json::json!({ "conversationId": rename.chat, "title": title }));
            cx.spawn(async move |this, cx| {
                if let Err(error) = call.await {
                    let _ = this.update(cx, |shell, cx| {
                        shell.alert(cadrega_i18n::t("shell.header.titleNotSaved"), &error.to_string());
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        // Held for the field (`Pressed::Root`): let go, where no press has replaced it.
        self.keyboard.forget_remote_tab();
        self.settle_keyboard();
        self.keyboard_follow.again();
        if rename.field.read(cx).focus_handle(cx).is_focused(window) {
            window.focus(&self.focus);
        }
        cx.notify();
    }

    /// «Crea un fork»'s submenu for `c` (the header's menu and a row's): with or without the chats
    /// it started when it has some, then in place or in a new worktree.
    pub(crate) fn fork_entries(&mut self, c: &cadrega_core_client::Conversation, cx: &mut Context<Self>) -> Vec<Entry> {
        let has_chats = self.model.as_ref().is_some_and(|m| cadrega_sidebar::Orchestras::new(&m.state.conversations).indicator(&c.id).is_some());
        let fork = |label: &str, mode: &'static str| {
            let id = c.id.clone();
            Item::new(label.to_string()).on(move |shell, _, cx| {
                let chats = has_chats.then_some(shell.header.fork_chats);
                shell.fork(&id, mode, chats, cx)
            })
            .entry()
        };
        {
            use cadrega_core_client::ForkChats;
            let setting = self.model.as_ref().and_then(|m| m.orchestra_settings.as_ref()).map(|s| s.fork_chats).unwrap_or_default();
            self.header.fork_chats = setting;
            // Asked again for the next time: Settings may have changed it meanwhile.
            self.read_orchestra_settings(cx);
            let choice = |label: &str, value: ForkChats| Item::new(label.to_string()).checked(setting == value).stays().on(move |shell, _, _| shell.header.fork_chats = value).entry();
            let mut forks = Vec::new();
            if has_chats {
                forks.extend([choice(cadrega_i18n::t("shell.header.includeStartedChats"), ForkChats::Copy), choice(cadrega_i18n::t("shell.header.excludeStartedChats"), ForkChats::Leave), Entry::Separator]);
            }
            forks.extend([fork(cadrega_i18n::t("shell.header.locally"), "current"), fork(cadrega_i18n::t("shell.header.inANewWorktree"), "worktree")]);
            forks
        }
    }

    /// The applications that open `cwd` («Apri con», «Apri in»), installed on this Mac, with
    /// their icons; none when it found none.
    pub(crate) fn open_with_entries(&self, cwd: &str) -> Vec<Entry> {
        if self.header.openers.is_empty() {
            let path = cwd.to_owned();
            return vec![Item::new(cadrega_i18n::t("shell.header.searchApplications")).stays().on(move |shell, window, cx| {
                shell.query_openers(&path, window, cx);
            }).entry()];
        }
        self.header
            .openers
            .iter()
            .map(|o| {
                let (id, path) = (o.id.clone(), cwd.to_string());
                let item = Item::new(o.name.clone()).image(o.icon.clone());
                let item = if o.icon.is_none() { item.glyph("folder") } else { item };
                item.on(move |_, _, cx| {
                    let (id, path) = (id.clone(), path.clone());
                    cx.background_executor().spawn(async move {
                        if let Err(message) = crate::platform::openers::open_with(&id, &path) {
                            eprintln!("Apri con: {message}");
                        }
                    }).detach();
                }).entry()
            })
            .collect()
    }

    fn query_openers(&mut self, cwd: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, anchor)) = self.sidebar.menu.anchor() else { return };
        self.sidebar.placed.borrow_mut().insert("openers".into(), anchor);
        self.open_menu_wide("openers", vec![Item::new(cadrega_i18n::t("shell.header.searchingApplications")).disabled().entry()], Side::Below, None, window, cx);
        if self.header.opener_folder.replace(cwd.to_owned()).is_some() { return }
        let discovery = cx.background_executor().spawn(async { crate::platform::openers::list() });
        cx.spawn_in(window, async move |this, cx| {
            let openers = discovery.await;
            let _ = this.update_in(cx, |shell, window, cx| shell.heard_openers(openers, window, cx));
        }).detach();
    }

    /// The local list of the applications "Apri con" offers.
    pub(crate) fn heard_openers(&mut self, openers: Vec<crate::protocol::Opener>, window: &mut Window, cx: &mut Context<Self>) {
        self.header.openers = openers.into_iter().map(Opener::from).collect();
        if let Some(path) = self.header.opener_folder.take() && self.sidebar.menu.is_open("openers")
            && let Some((key, anchor)) = self.sidebar.menu.anchor() {
            self.sidebar.placed.borrow_mut().insert(key, anchor);
            self.sidebar.menu.close(cx);
            let entries = if self.header.openers.is_empty() {
                vec![Item::new(cadrega_i18n::t("shell.header.noApplicationsAvailable")).disabled().entry()]
            } else { self.open_with_entries(&path) };
            self.open_menu_wide("openers", entries, Side::Below, None, window, cx);
        }
    }

    /// How a chat's transcript opens (`chooseChatView`), or with no chat the default for all
    /// (`chooseDefaultView`: the chats that had picked that view follow it again, the others
    /// keep their own): Settings › Appearance, written whole as the web build writes it; the
    /// chat's page hears the push.
    fn transcript_view(&mut self, chat: Option<&str>, view: cadrega_core_client::TranscriptView, cx: &mut Context<Self>) {
        use cadrega_transcript::views::{with_chat_view, with_default_view};
        let Some(model) = self.model.as_mut() else { return };
        let mut appearance = model.appearance.clone().unwrap_or_default();
        match chat {
            Some(id) => appearance.transcript_views = with_chat_view(&appearance, id, view),
            None => (appearance.transcript_view, appearance.transcript_views) = with_default_view(&appearance, view),
        }
        model.appearance = Some(appearance.clone());
        let call = model.client.call("appearance.save", serde_json::json!({ "appearance": appearance, "clientId": "shell" }));
        cx.spawn(async move |_, _| {
            if let Err(error) = call.await {
                eprintln!("core: appearance.save: {error}");
            }
        })
        .detach();
        cx.notify();
    }

    /// "Nuova chat laterale" (`createSideChat`): a chat in the same folder with the same
    /// provider and model, opened as a tab beside this one.
    pub(crate) fn side_chat(&mut self, chat: &Conversation, cx: &mut Context<Self>) {
        let Some(client) = self.model.as_ref().map(|m| m.client.clone()) else { return };
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        let chat = chat.clone();
        cx.spawn(async move |this, cx| {
            let made = client
                .call("conversation.create", serde_json::json!({ "cwd": chat.cwd, "provider": chat.provider, "providerInstanceId": chat.provider_instance_id }))
                .await;
            let Some(created) = made.ok().and_then(|m| m["id"].as_str().map(str::to_string)) else {
                eprintln!("side chat: the core made none");
                return;
            };
            if !chat.model.is_empty() {
                let configure = serde_json::json!({
                    "conversationId": created, "provider": chat.provider, "providerInstanceId": chat.provider_instance_id,
                    "model": chat.model, "effort": chat.effort.clone().unwrap_or_default(), "fast": chat.fast.unwrap_or(false),
                });
                if let Err(error) = client.call("conversation.configure", configure).await {
                    eprintln!("side chat: conversation.configure: {error}");
                }
            }
            let _ = this.update(cx, |shell, cx| {
                shell.apply(vec![serde_json::json!({ "type": "chat.open", "owner": owner, "conversationId": created, "title": cadrega_i18n::t("shell.header.sideChat"), "id": new_id() })], cx);
            });
        })
        .detach();
    }

    /// Orchestra's settings, read again (`Model::orchestra_settings`); a staged scene's stay.
    pub(crate) fn read_orchestra_settings(&mut self, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref().filter(|m| !m.staged.contains_key("orchestra.settings.get")) else { return };
        let call = model.client.call("orchestra.settings.get", serde_json::json!({}));
        cx.spawn(async move |this, cx| {
            let Ok(answer) = call.await else { return };
            // The answer is the settings, or carries them under `settings`.
            let read = |v: &serde_json::Value| serde_json::from_value::<cadrega_core_client::OrchestraSettings>(v.clone()).ok();
            let Some(settings) = answer.get("settings").and_then(read).or_else(|| read(&answer)) else { return };
            let _ = this.update(cx, |shell, _| {
                if let Some(model) = shell.model.as_mut() {
                    model.orchestra_settings = Some(settings);
                }
            });
        })
        .detach();
    }

    /// "Crea un fork": the chat goes on from its latest completed turn, in place or in a new
    /// worktree (forkLatest in ChatMenu.tsx); the fork comes to the front. `chats`, for a chat
    /// that started chats: copies of them come along, or they stay with the original.
    fn fork(&mut self, id: &str, mode: &'static str, chats: Option<cadrega_core_client::ForkChats>, cx: &mut Context<Self>) {
        let Some(client) = self.model.as_ref().map(|m| m.client.clone()) else { return };
        let id = id.to_string();
        cx.spawn(async move |this, cx| {
            let turns = client.call("turns.list", serde_json::json!({ "conversationId": id, "limit": 30 })).await;
            let turn = turns.ok().and_then(|t| {
                t.as_array()?.iter().rev().find(|t| t["status"] == "completed" && !t["checkpoint"].is_null()).and_then(|t| t["id"].as_str().map(str::to_string))
            });
            let Some(turn) = turn else {
                eprintln!("fork: a completed turn with a session checkpoint is needed");
                return;
            };
            let mut params = serde_json::json!({ "conversationId": id, "turnId": turn, "requestId": new_id(), "mode": mode });
            if let Some(chats) = chats {
                params["orchestra"] = serde_json::json!(chats);
            }
            let made = client.call("fork.create", params).await;
            match made.map(|m| m["conversation"]["id"].as_str().map(str::to_string)) {
                Ok(Some(fork)) => {
                    let _ = this.update(cx, |shell, cx| shell.sidebar_event(Event::Select(fork), cx));
                }
                Ok(None) => {}
                Err(error) => eprintln!("fork: {error}"),
            }
        })
        .detach();
    }
}

/// A fresh id for what an operation makes (a tab).
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::front::Front;
    use gpui::{TestAppContext, VisualTestContext};
    use serde_json::json;
    use std::time::Duration;

    /// A window with this Mac's chats `alpha` (in front) and `beta` and a Bot's, the app's keys and
    /// a field's bound as at its start (overlay/tests.rs `shell_window`).
    fn shell_window(app: &mut TestAppContext) -> (Entity<Shell>, &mut VisualTestContext, std::os::unix::net::UnixStream) {
        app.update(|cx| {
            crate::app::init_test(cx);
            cx.bind_keys(crate::app::bindings());
            cx.bind_keys(crate::textfield::bindings());
        });
        let (helper, wire) = crate::helper::Helper::piped();
        let (shell, cx) = app.add_window_view(|_, cx| {
            let mut shell = Shell::new(helper, cx);
            let fixture = serde_json::from_value(json!({
                "bootstrap": { "conversations": [
                    { "id": "alpha", "title": "Alpha plan", "cwd": "/work/app", "provider": "demo", "state": "completed", "updatedAt": 10 },
                    { "id": "beta", "title": "Beta notes", "cwd": "/work/site", "provider": "demo", "state": "completed", "updatedAt": 30 },
                    { "id": "bot", "title": "Bot chat", "cwd": "/bots/ada", "provider": "demo", "state": "completed", "updatedAt": 5, "bot": { "name": "Ada" } }
                ], "approvals": [], "providers": [], "defaultCwd": "/work/app" },
                "selected": "alpha"
            }))
            .unwrap();
            shell.load_fixture(fixture);
            shell.core = Some(("http://127.0.0.1:9".into(), "test".into()));
            shell
        });
        cx.update(|window, cx| window.focus(&shell.read(cx).focus));
        (shell, cx, wire)
    }

    fn frames(cx: &mut VisualTestContext, shell: &Entity<Shell>, count: usize) {
        for _ in 0..count {
            shell.update(cx, |_, cx| cx.notify());
            cx.executor().advance_clock(Duration::from_millis(16));
            cx.run_until_parked();
        }
    }

    /// The title being renamed: its chat, what its field says, whether the field has the keys.
    fn renaming(shell: &Entity<Shell>, cx: &mut VisualTestContext) -> Option<(String, String, bool)> {
        cx.update(|window, cx| {
            let rename = shell.read(cx).header.rename.as_ref()?;
            let field = rename.field.read(cx);
            Some((rename.chat.clone(), field.text().to_string(), field.focus_handle(cx).is_focused(window)))
        })
    }

    fn title_of(shell: &Entity<Shell>, cx: &mut VisualTestContext, id: &str) -> String {
        shell.read_with(cx, |shell, _| shell.model.as_ref().unwrap().state.conversation(id).unwrap().title.clone())
    }

    fn no_layer(shell: &Entity<Shell>, cx: &mut VisualTestContext) -> bool {
        shell.read_with(cx, |shell, _| shell.overlay.is_none() && shell.native_overlay.layer().is_none())
    }

    #[test]
    fn a_title_s_field_saves_a_title_that_is_one_and_another() {
        assert_eq!(title_to_save("  Nuovo titolo ", "Alpha plan"), Some("Nuovo titolo".into()));
        assert_eq!(title_to_save("Alpha plan", "Alpha plan"), None, "the title it has");
        assert_eq!(title_to_save(" Alpha plan  ", "Alpha plan"), None, "blanks round it are not a change");
        assert_eq!(title_to_save("   ", "Alpha plan"), None, "nothing");
        assert_eq!(title_to_save(&"à".repeat(300), "Alpha plan").map(|t| t.chars().count()), Some(200), "200 characters at most");
    }

    /// The header's forms follow the grammar (a sheet holds, a capsule groups or acts with
    /// words, a circle acts with a glyph alone): each of its actions is a circle, 1:1, where it
    /// was 32 square with corners of 8; its title's pill and the field the title is renamed in
    /// are one capsule, where the field had corners of 9; all as high as each other, on the
    /// titlebar's own line.
    #[test]
    fn header_its_actions_are_circles_and_its_title_a_capsule_on_the_titlebar_s_line() {
        use crate::kit::elements::shapes::{drawn, is_capsule, is_circle};
        let theme = Theme::flat_dark();
        for (glyph, size) in [("environmentList", 17.), ("expandCorners", 22.), ("tabsBox", 16.), ("tabsBoxEmpty", 16.)] {
            assert!(is_circle(&mut chat_button("action", glyph, size, &theme).face(), ACTION), "{glyph}");
        }
        assert!(is_capsule(&mut title_field_box(240., -PILL_PAD), PILL_H));
        assert_eq!(drawn(&mut title_field_box(240., -PILL_PAD)).0, Some(240.), "the field keeps its width: a capsule, not a circle");
        // One height for the capsule and the circles, 9 from the row's top and foot: the
        // titlebar's tools' and the strip's buttons', on the line the window's lights are on (25).
        assert_eq!((ACTION, PILL_H), (32., 32.));
        assert_eq!(((HEADER - ACTION) / 2., ACTION), (crate::titlebar::TOOL_TOP, crate::titlebar::TOOL));
        assert_eq!(ACTION, crate::panel::strip_layout::BUTTON);
        // The last of them ends 9 from the column's end, on whole points.
        assert_eq!(END_PAD - ACTIONS_END, 9.);
    }

    #[test]
    fn header_the_title_in_front_is_renamed_in_its_pill_and_keeps_the_keys() {
        let mut app = TestAppContext::single();
        let (shell, cx, _wire) = shell_window(&mut app);
        frames(cx, &shell, 3);
        // The pill is where the chat's menu hangs: at the header's left, the title's text 20 in.
        let pill = shell.read_with(cx, |shell, _| shell.sidebar.placed.borrow().get("chat-menu").copied()).expect("the title's pill is drawn");
        let column = shell.read_with(cx, |shell, _| shell.pano_home(&shell.current.clone()).2);
        assert!((f32::from(pill.origin.x) - (column.x + 20. - PILL_PAD)).abs() < 0.5, "the pill opens round a title that stays 20 in: {pill:?} in {column:?}");
        assert!(f32::from(pill.size.width) < 240. && column.w > 480., "as wide as its title and its chevron, not the row: {pill:?} in {column:?}");
        // As high as the header's circles, centred in its row; the menu's anchor reaches 3 under it.
        assert!((f32::from(pill.origin.y) - (HEADER - PILL_H) / 2.).abs() < 0.5 && (f32::from(pill.size.height) - (PILL_H + 3.)).abs() < 0.5, "{pill:?}");
        // ⌥⌘R: the title in a field in the pill's place, all of it selected, with the keys; no dialog.
        cx.simulate_keystrokes("alt-cmd-r");
        frames(cx, &shell, 4);
        assert_eq!(renaming(&shell, cx), Some(("alpha".into(), "Alpha plan".into(), true)), "the field keeps the keys frame after frame");
        assert!(no_layer(&shell, cx), "the dialog is not asked for the chat in front");
        shell.read_with(cx, |shell, _| assert!(shell.surfaces.focused.is_none(), "no page has the keys meanwhile"));
        // Typing replaces the selection: a letter reaches the field's input.
        cx.simulate_input("Piano b");
        frames(cx, &shell, 2);
        assert_eq!(renaming(&shell, cx), Some(("alpha".into(), "Piano b".into(), true)));
        // ⌥← stays in the field: the Bots do not move to the rail under what is typed.
        let bots = |shell: &Entity<Shell>, cx: &mut VisualTestContext| shell.read_with(cx, |shell, _| shell.model.as_ref().and_then(|m| m.sidebar.as_ref()).map(|s| s.bots).unwrap_or_default());
        let before = bots(&shell, cx);
        cx.simulate_keystrokes("alt-left");
        frames(cx, &shell, 2);
        assert_eq!(bots(&shell, cx), before, "the window's ⌥← is not taken from the field");
        assert_eq!(renaming(&shell, cx), Some(("alpha".into(), "Piano b".into(), true)));
        // Asked again while it is edited: what is typed stays.
        cx.simulate_keystrokes("alt-cmd-r");
        frames(cx, &shell, 2);
        assert_eq!(renaming(&shell, cx), Some(("alpha".into(), "Piano b".into(), true)));
        // Escape: the title as it was, the field gone, the keys back to the window.
        cx.simulate_keystrokes("escape");
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx), None);
        assert_eq!(title_of(&shell, cx, "alpha"), "Alpha plan");
        assert!(no_layer(&shell, cx));
        // Without the field the same key is the window's again.
        cx.simulate_keystrokes("alt-left");
        frames(cx, &shell, 2);
        assert_ne!(bots(&shell, cx), before, "⌥← moves the Bots once the field is gone");
        // The same title, Invio: closed, the core asked nothing (no notice of a failed save).
        cx.simulate_keystrokes("alt-cmd-r");
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx).map(|r| r.2), Some(true));
        cx.simulate_keystrokes("enter");
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx), None);
        assert!(no_layer(&shell, cx));
        app.quit();
    }

    #[test]
    fn header_the_rename_in_place_ends_when_the_keys_or_the_chat_leave_and_the_dialog_stays_for_the_others() {
        let mut app = TestAppContext::single();
        let (shell, cx, _wire) = shell_window(&mut app);
        frames(cx, &shell, 3);
        // The keys gone elsewhere (a press in the window): the title is left as it was.
        cx.simulate_keystrokes("alt-cmd-r");
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx).map(|r| r.2), Some(true));
        cx.update(|window, cx| window.focus(&shell.read(cx).focus));
        frames(cx, &shell, 2);
        assert_eq!(renaming(&shell, cx), None, "a field without the keys is no rename");
        // Another chat in front.
        cx.simulate_keystrokes("alt-cmd-r");
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx).map(|r| r.0), Some("alpha".into()));
        shell.update(cx, |shell, cx| {
            shell.set_current(Front::here("beta").unwrap(), cx);
        });
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx), None, "the title renamed was the chat's that left");
        assert_eq!(title_of(&shell, cx, "alpha"), "Alpha plan");
        // A chat that is not in front (a sidebar row's «Rinomina»): the app's dialog, as before.
        cx.update(|window, cx| shell.update(cx, |shell, cx| shell.rename_chat("alpha", window, cx)));
        frames(cx, &shell, 3);
        assert_eq!(renaming(&shell, cx), None);
        assert!(!no_layer(&shell, cx), "the dialog shows for a chat whose title the header does not draw");
        cx.simulate_keystrokes("escape");
        frames(cx, &shell, 3);
        assert!(no_layer(&shell, cx));
        // A Bot's chat has no title to rename there.
        cx.update(|window, cx| shell.update(cx, |shell, cx| assert!(!shell.rename_in_title("bot", window, cx))));
        app.quit();
    }
}
