//! The Bots' rail (BotRail.tsx, chrome.css `.cc-rail`): Codex's left rail, 64 wide, its
//! squares of 43 on a 53 pitch from 10 px under the titlebar, "+" after the last Bot, the
//! arrow that moves the Bots into the sidebar and Settings where Codex keeps "?" and the
//! account. What does not fit goes under "⋯". A right click is the Bots' menu.
use crate::kit::Theme;
use crate::motion::Rect;
use crate::shell::Shell;
use crate::tips::{Side as TipSide, Tip, tipped};
use crate::sidebar::bots::{Listed, face};
use crate::sidebar::cards::Card;
use crate::sidebar::menu::{Entry, Item, Side};
use crate::sidebar::style::{Marks, rail as r};
use crate::sidebar::{Event, Placed, element_id, event, placed};
use cadrega_core_client::{BotsPlace, Conversation};
use cadrega_sidebar::SidebarOp;
use gpui::{
    AnyElement, Bounds, ClickEvent, Context, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, ParentElement, StatefulInteractiveElement, Styled, Window, div,
    prelude::FluentBuilder, px, size,
};

/// What the rail is drawn from.
pub struct Scene<'a> {
    pub conversations: &'a [Conversation],
    pub pinned: &'a [String],
    pub front: Option<&'a crate::front::ChatKey>,
    pub paired: &'a [crate::broker::model::ComputerEntry],
    pub view: &'a crate::computers_view::ComputersView,
    /// Its place: under the titlebar, down the window's left edge.
    pub rect: Rect,
    /// Faded while the chrome moves (chromeMotion.ts), and the Bots whose faces are in flight
    /// meanwhile (their squares show none).
    pub opacity: f32,
    pub carried: &'a [String],
}

/// How many of `count` Bots a rail `h` tall shows, the k-th one's square's top `r::TOP + k ×
/// r::PITCH` under the rail's, and "⋯"'s top when some do not fit. Immagini sits over the move
/// arrow, a pitch higher: the Bots have that much less room.
pub fn room(count: usize, h: f32) -> (usize, Option<f32>) {
    let bottom = h - 90. - 21.5 - r::PITCH;
    let room = ((bottom - r::TOP) / r::PITCH).floor().max(0.) as usize;
    let fits = if count < room { count } else { room.saturating_sub(2).min(count) };
    (fits, (fits < count).then_some(r::TOP + fits as f32 * r::PITCH))
}

/// One of the rail's squares that is not a Bot (`.cc-ri`): 43 square, corners of 10.5, the
/// titlebar's ink, the squares' ground under the pointer, and while on its ring too.
fn rail_square(id: &'static str, glyph: &'static str, size: Option<f32>, on: bool, muted: bool, theme: &Theme) -> gpui::Stateful<gpui::Div> {
    let (ground, ring, ink) = (theme.chrome.square, theme.chrome.square_edge, theme.chrome.ink);
    div()
        .id(id)
        .size(px(r::SQUARE))
        .rounded(px(r::RADIUS))
        .flex()
        .items_center()
        .justify_center()
        .text_color(if muted { ink.opacity(0.55) } else { ink })
        .when(on, |d| d.bg(ground).border_1().border_color(ring))
        .hover(move |s| {
            let s = s.bg(ground);
            if muted { s.text_color(ink) } else { s }
        })
        .child(match size {
            Some(size) => crate::kit::icon(glyph).size(px(size)),
            None => crate::kit::icon(glyph),
        })
}

/// The rail's tips: to its right, 2 away, on the sidebar board's look (BotRail.tsx).
fn side_tip(text: &'static str) -> Tip {
    Tip::new(text).side(TipSide::Right).gap(2.).board()
}

/// The Bots in the rail, one run as the sidebar's one section has them: the pinned ones of
/// every Computer, then the others (sidebar/bots.rs `shown`).
pub(crate) fn listed<'a>(chats: &'a [Conversation], pinned: &[String], entries: &'a [crate::broker::model::ComputerEntry], view: &crate::computers_view::ComputersView) -> Vec<Listed<'a>> {
    crate::sidebar::bots::shown(chats, pinned, entries, view).run()
}

pub fn rail(scene: Scene, theme: &Theme, marks: &Marks, placed_at: &Placed, open_menu: Option<&str>, imagine: bool, cx: &mut Context<Shell>) -> AnyElement {
    let h = scene.rect.h;
    let bots = listed(scene.conversations, scene.pinned, scene.paired, scene.view);
    let (fits, _) = room(bots.len(), h);
    let (shown, more) = bots.split_at(fits);
    let more_items: Vec<_> = more.iter().map(|bot| (bot.label(), bot.open(), bot.confirmed)).collect();
    let at = |top: f32| div().absolute().left(px(r::LEFT)).top(px(top));
    let button = |id: &'static str, glyph: &'static str| rail_square(id, glyph, None, false, false, theme);
    let (add, tip) = if bots.is_empty() {
        (rail_square("rail-add", "inline/bot-empty", Some(34.), false, true, theme), cadrega_i18n::t("shell.sidebar.createYourFirstBot"))
    } else {
        (button("rail-add", "inline/cc/plus"), cadrega_i18n::t("shell.sidebar.newBot"))
    };
    let (square, ring, back) = (theme.chrome.square, theme.chrome.square_edge, theme.chrome.rail);
    div()
        .id("rail")
        .absolute()
        .left(px(scene.rect.x))
        .top(px(scene.rect.y))
        .w(px(scene.rect.w))
        .h(px(h))
        .when(scene.opacity < 1., |d| d.opacity(scene.opacity))
        // Clear on a translucent window: the chrome's layer is under it (chrome.css).
        .when(!theme.glass.translucent, |d| d.bg(back))
        .on_mouse_down(MouseButton::Right, cx.listener(|shell: &mut Shell, e: &MouseDownEvent, window, cx| shell.open_rail_menu(None, e.position, window, cx)))
        .children(shown.iter().enumerate().map(|(k, bot)| {
            let Listed { key, chat: c, entry, confirmed, .. } = bot;
            let active = scene.front == Some(key);
            let full = key.text();
            let open = open_menu == Some(format!("rail-menu:{full}").as_str());
            let running = bot.running();
            let unread = bot.unread(active);
            let local = entry.is_none();
            // A face in flight (chromeMotion.ts) is not in its square: it asks the engine for nothing here.
            let carried = local && scene.carried.contains(&full);
            let behind = if active || open { square } else { back };
            let (hover_id, menu_id) = (full.clone(), full.clone());
            let select = bot.open();
            let paired_menu = entry.filter(|_| *confirmed).and_then(|e| crate::sidebar::menu::OwnerRow::from(e,c)).map(|o| crate::sidebar::rows::RowMenu {
                key:key.clone(), archive:vec![], leaves_front:false, owner:Some(o),
            });
            let dot = |top: bool, color| {
                div().absolute().right(px(1.)).when(top, |d| d.top(px(2.))).when(!top, |d| d.bottom(px(2.))).size(px(12.)).rounded_full().bg(behind).flex().items_center().justify_center().child(
                    div().size(px(8.)).rounded_full().bg(color),
                )
            };
            at(r::TOP + k as f32 * r::PITCH).child(
                div()
                    .id(element_id("rail", &full))
                    .relative()
                    .size(px(r::SQUARE))
                    .rounded(px(r::RADIUS))
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(active || open, |d| d.bg(square).border_1().border_color(ring))
                    .when(!active && !open, |d| d.hover(move |s| s.bg(square)))
                    .child(div().relative().size(px(r::FACE)).flex().items_center().justify_center().when(carried, |d| d.invisible()).child(
                        if local { face(c, scene.conversations, r::FACE_SIZE, theme.mode, (!carried).then(|| (format!("rail:{full}"),false))).into_any_element() }
                        else { crate::sidebar::bots::paired_face(c, r::FACE_SIZE, theme.mode) }))
                    .when(running, |d| d.child(dot(false, marks.live)))
                    .when(unread, |d| d.child(dot(true, marks.unread)))
                    .child(placed(placed_at, &format!("rail:{full}")))
                    .on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| shell.hover_card(Card::RailBot(hover_id.clone()), *hovered, window, cx)))
                    .on_mouse_down(MouseButton::Right, cx.listener(move |shell: &mut Shell, e: &MouseDownEvent, window, cx| {
                        cx.stop_propagation();
                        if local { shell.open_rail_menu(Some(menu_id.clone()), e.position, window, cx); }
                        else if let Some(menu) = &paired_menu { shell.open_row_menu(&format!("rail-menu:{menu_id}"), &format!("rail:{menu_id}"), menu, window, cx); }
                    }))
                    .when(*confirmed, |d| d.on_click(event(cx, select))).when(!*confirmed, |d| d.opacity(crate::sidebar::style::metrics::BOT_UNCONFIRMED)),
            )
        }))
        .when(!more.is_empty(), |d| {
            d.child(
                at(r::TOP + fits as f32 * r::PITCH).child(div().relative().child(placed(placed_at, "rail-more")).child(tipped(button("rail-more", "inline/cc/railDots").on_click(cx.listener(
                    move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                        let entries = more_items.iter().map(|(label,open,confirmed)| {
                                let item = Item::new(label.clone());
                                if *confirmed { item.says(open.clone()).entry() } else { item.disabled().entry() }
                            })
                            .chain([Entry::Separator, Item::new(cadrega_i18n::t("shell.header.deletedBots")).says(Event::Settings("deleted-bots")).entry()])
                            .collect();
                        shell.open_menu("rail-more", entries, Side::Right, window, cx);
                    },
                )), "rail-more", side_tip(cadrega_i18n::t("shell.header.moreBots")), placed_at, cx))),
            )
        })
        .child(
            at(r::TOP + (fits + usize::from(!more.is_empty())) as f32 * r::PITCH)
                .child(tipped(add.on_click(event(cx, Event::Overlay(serde_json::json!({ "kind": "bot.create" })))), "rail-add", side_tip(tip), placed_at, cx)),
        )
        .child(at(h - 143. - 21.5).child(tipped(
            rail_square("rail-images", "sidebar/imagine", Some(20.), imagine, false, theme).on_click(event(cx, Event::Imagine)),
            "rail-images",
            side_tip(cadrega_i18n::t("shell.menu.images")).keys("⌘I"),
            placed_at,
            cx,
        )))
        .child(at(h - 90. - 21.5).child(tipped(
            button("rail-move", "inline/cc/right").on_click(event(cx, Event::Arrange(SidebarOp::SetBots { bots: BotsPlace::Sidebar }))),
            "rail-move",
            side_tip(cadrega_i18n::t("shell.header.moveBotsToSidebar")),
            placed_at,
            cx,
        )))
        .child(at(h - 37. - 21.5).child(tipped(
            rail_square("rail-settings", "sidebar/settings", Some(20.), false, false, theme).on_click(event(cx, Event::Settings("appearance"))),
            "rail-settings",
            side_tip(cadrega_i18n::t("shell.sidebar.settings")),
            placed_at,
            cx,
        )))
        .into_any_element()
}

impl Shell {
    /// The rail's menu: a Bot's own choices when it was on one, then the rail's.
    fn open_rail_menu(&mut self, bot: Option<String>, at: gpui::Point<gpui::Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        let mut entries = Vec::new();
        // The Bot's own, as on its row (BotRail's `botMenuItems`).
        if let Some(c) = bot.as_deref().and_then(|id| self.model.as_ref()?.state.conversation(id)) {
            let pinned = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned.contains(&c.id));
            entries.extend(crate::sidebar::bots::bot_menu(c, pinned));
            entries.push(Entry::Separator);
        }
        entries.extend([
            Item::new(cadrega_i18n::t("shell.sidebar.newBot")).says(Event::Overlay(serde_json::json!({ "kind": "bot.create" }))).entry(),
            Item::new(cadrega_i18n::t("shell.header.deletedBots")).says(Event::Settings("deleted-bots")).entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.header.moveBotsToSidebar")).says(Event::Arrange(SidebarOp::SetBots { bots: BotsPlace::Sidebar })).entry(),
        ]);
        // Opened at the pointer, as a right click opens a menu.
        let key = format!("rail-menu:{}", bot.unwrap_or_default());
        self.sidebar.placed.borrow_mut().insert(key.clone(), Bounds::new(at, size(px(0.), px(0.))));
        self.open_menu(&key, entries, Side::At, window, cx);
    }
}
