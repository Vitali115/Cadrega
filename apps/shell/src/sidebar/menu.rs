//! Menus as Cadrega's sheet draws them (CxMenu.tsx, cx.css) in native popovers: a project's
//! "⋯", the list's "Organizza chat", the rail's, a chat's "⋯" in its header. One open at a
//! time, with one submenu beside it; a press elsewhere, Escape, or a choice closes them, and
//! so does its anchor gone or moved, the window losing the focus (chrome.rs, `close_popovers`).
use super::Event;
use super::style::{Marks, kind, text_width};
use crate::kit::elements::{separator, surface};
use crate::kit::fonts::Tracking;
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::popover::{self, Place};
use crate::shell::Shell;
use cadrega_core_client::SidebarFilter;
use cadrega_sidebar::{direction_labels, filter_labels, group_labels, sort_labels, SidebarOp, ViewPatch, filter_label, group_label, sort_label};
use gpui::{
    AppContext as _,
    AnyWindowHandle, App, Bounds, ClickEvent, Context, DispatchPhase, InteractiveElement, IntoElement, KeyDownEvent, MouseDownEvent, ParentElement, Pixels, Render,
    SharedString, StatefulInteractiveElement, Styled, Task, WeakEntity, Window, div, prelude::FluentBuilder, px,
};
use std::rc::Rc;
use std::time::Duration;

/// What a choice does, in the window the menu belongs to.
pub type Action = Rc<dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>)>;

#[derive(Clone)]
pub enum Entry {
    Item(Item),
    Separator,
}

#[derive(Clone, Default)]
pub struct Item {
    /// Stable action identity for a scene that must pick this row after others move.
    pub(crate) action_id: Option<&'static str>,
    pub label: SharedString,
    pub glyph: Option<SharedString>,
    /// A picture in the icon's place (an application's, in "Apri con"): `.cx-item-image`.
    pub image: Option<std::sync::Arc<gpui::Image>>,
    pub shortcut: Option<SharedString>,
    /// A choice that is on or off; for a radio, one of a set.
    pub checked: Option<bool>,
    pub disabled: bool,
    pub action: Option<Action>,
    pub submenu: Vec<Entry>,
    /// A choice that sets something for the choices after it (the fork menu's «Con le chat
    /// avviate»): the menu stays open, and it is checked in place of the others of its run.
    pub stays: bool,
}

pub(crate) const BOT_PROFILE_ACTION: &str = "bot-profile";

fn scripted_index(entries: &[Entry], row: &str) -> Option<usize> {
    if row != BOT_PROFILE_ACTION { return row.parse().ok(); }
    let mut matches = entries.iter().enumerate().filter_map(|(i, entry)| match entry {
        Entry::Item(item) if item.action_id == Some(BOT_PROFILE_ACTION) => Some((i,item)),
        _ => None,
    });
    let (index, item) = matches.next()?;
    (matches.next().is_none() && !item.disabled && item.action.is_some()).then_some(index)
}

impl Item {
    pub fn new(label: impl Into<SharedString>) -> Self {
        Self { label: label.into(), ..Default::default() }
    }
    /// An icon in the menu's column, by its kit name (`icon(name)`).
    pub fn glyph(mut self, glyph: impl Into<SharedString>) -> Self {
        self.glyph = Some(glyph.into());
        self
    }
    pub fn image(mut self, image: Option<std::sync::Arc<gpui::Image>>) -> Self {
        self.image = image;
        self
    }
    pub fn shortcut(mut self, shortcut: impl Into<SharedString>) -> Self {
        self.shortcut = Some(shortcut.into());
        self
    }
    pub fn checked(mut self, on: bool) -> Self {
        self.checked = Some(on);
        self
    }
    pub fn disabled(mut self) -> Self {
        self.disabled = true;
        self
    }
    pub fn on(mut self, action: impl Fn(&mut Shell, &mut Window, &mut Context<Shell>) + 'static) -> Self {
        self.action = Some(Rc::new(action));
        self
    }
    /// A choice that says `event` to the window.
    pub fn says(self, event: Event) -> Self {
        self.on(move |shell, _, cx| shell.sidebar_event(event.clone(), cx))
    }
    pub fn submenu(mut self, entries: Vec<Entry>) -> Self {
        self.submenu = entries;
        self
    }
    /// Chosen, the menu stays open and this is checked among its run (see `stays`).
    pub fn stays(mut self) -> Self {
        self.stays = true;
        self
    }
    pub fn entry(self) -> Entry {
        Entry::Item(self)
    }
}

#[derive(Clone)]
pub(crate) struct OwnerRow {
    attachment: u64,
    owner: crate::broker::Identity,
    chat: String,
    through: u64,
    unread: bool,
    pinned: bool,
    archived: bool,
}

impl OwnerRow {
    pub(crate) fn from(entry: &crate::broker::model::ComputerEntry, chat: &cadrega_core_client::Conversation) -> Option<Self> {
        Some(Self { attachment: entry.attachment(), owner: crate::paired::readable(entry)?, chat: chat.id.clone(),
            through: chat.outcome, unread: chat.unseen(), pinned: entry.pinned.contains(&chat.id), archived: entry.archived.contains(&chat.id) })
    }

    /// Asks the owner for `op` on its row; a row that changed since it was read says so.
    fn ask(&self, op: crate::broker::protocol::Operation, shell: &mut Shell, cx: &mut Context<Shell>) {
        let Some(key) = crate::front::ChatKey::new(crate::front::Computer::Paired(self.owner.computer.clone()), &self.chat) else { return };
        if !shell.broker.as_mut().is_some_and(|b| b.write(self.attachment, self.owner.clone(), &self.chat, op, true)) {
            shell.sidebar.notice = Some((Some(key), cadrega_i18n::t("shell.sidebar.theRowChangedReopenThe").into()));
        } else if matches!(op, crate::broker::protocol::Operation::Read(_)) {
            if crate::shield::enabled() { eprintln!("c3.gesture {}", key.text()); }
            shell.reads.remember(key, self.through);
        }
        cx.notify();
    }

    fn action(&self, word: &str, op: crate::broker::protocol::Operation) -> Entry {
        let row = self.clone();
        Item::new(word.to_string()).on(move |shell, _, cx| row.ask(op, shell, cx)).entry()
    }

    /// Pinned or no longer, as its owner keeps it: what «Fissa» and «Rimuovi dai fissati» ask, and
    /// a paired Bot's pin under the pointer (sidebar/bots.rs).
    fn pin_op(&self) -> crate::broker::protocol::Operation {
        crate::broker::protocol::Operation::Flag(crate::broker::protocol::Flag::Pin, !self.pinned)
    }

    pub(crate) fn toggle_pin(&self, shell: &mut Shell, cx: &mut Context<Shell>) {
        self.ask(self.pin_op(), shell, cx);
    }

    /// A paired Computer's row's menu, in the order and the words of this Mac's chats' (Fissa,
    /// Segna come…; Archivia): what its owner can be asked.
    pub(crate) fn entries(&self) -> Vec<Entry> {
        use crate::broker::protocol::{Flag, Operation, ReadTo};
        let glyph = |entry: Entry, glyph: &str| match entry {
            Entry::Item(item) => item.glyph(glyph.to_string()).entry(),
            other => other,
        };
        let mut entries = vec![glyph(self.action(if self.pinned { cadrega_i18n::t("shell.sidebar.unpin") } else { cadrega_i18n::t("shell.sidebar.pin") }, self.pin_op()), "cxPin")];
        // Only a chat with an outcome can be read or marked to read.
        if self.through > 0 {
            entries.push(if self.unread { glyph(self.action(cadrega_i18n::t("shell.sidebar.readChat"), Operation::Read(ReadTo::Through { through: self.through })), "check") }
            else { glyph(self.action(cadrega_i18n::t("shell.sidebar.unreadChat"), Operation::Read(ReadTo::Unread { unread: true })), "bell") });
        }
        entries.push(Entry::Separator);
        entries.push(glyph(self.action(if self.archived { cadrega_i18n::t("shell.sidebar.restore") } else { cadrega_i18n::t("shell.sidebar.archive") }, Operation::Flag(Flag::Archive, !self.archived)), "cxArchive"));
        entries
    }
}

/// Where a menu opens against what opened it.
#[derive(Clone, Copy)]
pub enum Side {
    /// To its right, tops level (a row's "⋯", the rail's).
    Right,
    /// Under it, left edges level (the header's "⋯").
    Below,
    /// Over it, left edges level (the floating chat's, at the bottom of the window).
    Above,
    /// Its corner at the anchor's: a context menu at the pointer (a tab's).
    At,
    /// Over it, right edges level (a card's «⋯» at the card's bottom right, timeline/worklog/cards.rs).
    AboveEnd,
}

#[derive(Default)]
pub struct Menus {
    open: Option<Open>,
    pub(crate) scripted_choice: Option<usize>,
}

struct Open {
    key: String,
    anchor: Bounds<Pixels>,
    handle: AnyWindowHandle,
    /// Where the sheet is, in the window's points: left, top, width.
    at: (f32, f32, f32),
    sub: Option<(usize, AnyWindowHandle)>,
    waiting: Option<Task<()>>,
    /// One of the board's menus (`cc-menu`): its separators closer.
    board: bool,
    /// Opened beside a control of the chrome, which it goes with (chrome.rs,
    /// `popovers_follow`); not one opened at the pointer.
    follows: bool,
    /// A sheet that stays open while what is under it changes (the Orchestra dropdown): its
    /// control moved, it moves with it rather than closing; it is resized as it grows.
    live: bool,
    height: f32,
    /// The window the sheet belongs to.
    main: AnyWindowHandle,
    side: Side,
}

impl Menus {
    pub fn open_key(&self) -> Option<&str> {
        self.open.as_ref().map(|o| o.key.as_str())
    }
    pub fn is_open(&self, key: &str) -> bool {
        self.open_key() == Some(key)
    }
    /// The control the open menu was opened beside, and where it was then.
    pub fn anchor(&self) -> Option<(String, Bounds<Pixels>)> {
        self.open.as_ref().filter(|o| o.follows).map(|o| (o.key.clone(), o.anchor))
    }
    /// What closes the open menu on a press anywhere else in the window, or on Escape: to be
    /// run while the window paints. A press on the menu's own anchor is left to it: it toggles.
    pub fn dismissal(&self, cx: &mut Context<Shell>) -> Option<impl FnOnce(&mut Window) + 'static> {
        let anchor = self.open.as_ref()?.anchor;
        let shell = cx.entity().downgrade();
        Some(move |window: &mut Window| {
            let close = move |shell: &WeakEntity<Shell>, cx: &mut App| {
                let _ = shell.update(cx, |shell, cx| {
                    shell.sidebar.menu.close(cx);
                    cx.notify();
                });
            };
            let pressed = shell.clone();
            window.on_mouse_event(move |event: &MouseDownEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture && !anchor.contains(&event.position) {
                    close(&pressed, cx);
                }
            });
            window.on_key_event(move |event: &KeyDownEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture && event.keystroke.key == "escape" {
                    close(&shell, cx);
                    cx.stop_propagation();
                }
            });
        })
    }

    /// The open sheet's window, when it is a live one (`open_view`).
    pub fn live(&self) -> Option<(&str, AnyWindowHandle)> {
        self.open.as_ref().filter(|o| o.live).map(|o| (o.key.as_str(), o.handle))
    }

    /// The row in the popover's own logical coordinates, including its actual separators and rim.
    pub(crate) fn scripted_row(&self, row: &str, cx: &App) -> Option<(AnyWindowHandle, f32, f32, String)> {
        let open = self.open.as_ref()?;
        let view = popover::view::<MenuView>(open.handle, cx)?;
        let sheet = view.read(cx);
        let index = scripted_index(&sheet.entries, row)?;
        let Entry::Item(item) = sheet.entries.get(index)? else { return None };
        let bounds = sheet.script_bounds.borrow().get(&index.to_string()).copied()?;
        let center = bounds.center();
        Some((open.handle, f32::from(center.x), f32::from(center.y), item.label.to_string()))
    }

    /// A live sheet `height` tall now (None: as tall as it is), beside its control where it is
    /// drawn now (`anchor`): moved and resized, kept in the window.
    pub fn reshape(&mut self, anchor: Option<Bounds<Pixels>>, height: Option<f32>, window: &Window, cx: &mut App) {
        let Some(open) = self.open.as_mut().filter(|o| o.live) else { return };
        let anchor = anchor.unwrap_or(open.anchor);
        let w = open.at.2;
        let h = height.unwrap_or(open.height);
        let (left, top) = beside(anchor, open.side, (w, h), window);
        if open.anchor == anchor && open.at == (left, top, w) && open.height == h {
            return;
        }
        open.anchor = anchor;
        open.at = (left, top, w);
        open.height = h;
        popover::place(open.handle, window, Place { at: (left, top), size: (w, h), interactive: true, glass: None }, cx);
    }

    /// `reshape`, from outside the window's own turn (chrome.rs, `popovers_follow`).
    pub fn reshape_later(&mut self, anchor: Bounds<Pixels>, cx: &mut App) {
        let Some(main) = self.open.as_ref().filter(|o| o.live).map(|o| o.main) else { return };
        let _ = main.update(cx, |_, window, cx| self.reshape(Some(anchor), None, window, cx));
    }

    pub fn close(&mut self, cx: &mut App) {
        OPEN_KEY.with(|k| k.borrow_mut().take());
        if let Some(open) = self.open.take() {
            if let Some((_, sub)) = open.sub {
                popover::close(sub, cx);
            }
            popover::close(open.handle, cx);
        }
    }
}

thread_local! {
    /// The open menu's key, for what draws its anchor elsewhere (a card's «⋯» in the native
    /// timeline stays shown while its menu is open, timeline/worklog/cards.rs).
    static OPEN_KEY: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// The key of the menu open now, if any.
pub(crate) fn open_menu_key() -> Option<String> {
    OPEN_KEY.with(|k| k.borrow().clone())
}

/// A sheet's measures (cx.css): 4.5 inside, rows of 33, rules 1 + 2 × 4.5, 180 at least.
const PAD: f32 = 4.5;
const ROW: f32 = 33.;
/// A separator: its hairline and the space round it (`.cx-sep`: 4.5 above and below, 9 in); in
/// the board's menus, the rows' and the rail's, 4 and 8 (chrome.css `.cc-menu .cx-sep`).
const fn separator_room(board: bool) -> (f32, f32) {
    if board { (4., 8.) } else { (4.5, 9.) }
}
const MIN_WIDTH: f32 = 180.;
const MARGIN: f32 = 6.;

/// A sheet `full` tall in a window `window_h` tall: as tall as it is, or the window's height but
/// its margins, its rows scrolling (the «+» of the Bots with many paired Computers, every
/// menu that would run off the window); whether it scrolls.
fn fitted(full: f32, window_h: f32) -> (f32, bool) {
    let room = (window_h - 2. * MARGIN).max(ROW);
    (full.min(room), full > room)
}

/// A sheet's height: its rows, its padding, and the border its style gives it (Fumé's rim,
/// the glass's edge) round them.
fn height(entries: &[Entry], theme: &Theme, board: bool) -> f32 {
    let separator = 1. + 2. * separator_room(board).0;
    2. * (PAD + theme.menu_sheet.inset()) + entries.iter().map(|e| if matches!(e, Entry::Separator) { separator } else { ROW }).sum::<f32>()
}

fn width(entries: &[Entry], window: &Window, theme: &Theme) -> f32 {
    let icons = entries.iter().any(|e| matches!(e, Entry::Item(i) if i.glyph.is_some() || i.image.is_some()));
    let measure = |text: &str| text_width(window, text, Type::MENU, theme.font);
    let widest = entries
        .iter()
        .filter_map(|e| match e {
            Entry::Item(i) => Some(i),
            Entry::Separator => None,
        })
        .map(|i| {
            let mut w = 9. + measure(&i.label) + 10.;
            if icons {
                w += 20. + 8.5;
            }
            if i.checked.is_some() {
                w += 16. + 8.5;
            }
            if let Some(s) = &i.shortcut {
                w += 9.5 + measure(s) + 8.5;
            }
            if !i.submenu.is_empty() {
                w += 8. + 16. + 8.5;
            }
            w
        })
        .fold(0., f32::max);
    (widest + 2. * (PAD + theme.menu_sheet.inset())).ceil().max(MIN_WIDTH)
}

impl Shell {
    /// Opens one of the board's menus (the rows', the rail's: SidebarCards' `cc-menu`) beside
    /// `key`'s anchor, or closes it if it is the one open.
    pub(crate) fn open_menu(&mut self, key: &str, entries: Vec<Entry>, side: Side, window: &mut Window, cx: &mut Context<Self>) {
        self.open_sheet(key, entries, side, None, true, window, cx);
    }

    /// A menu of the app's own (CxMenu: the chat's "⋯", a tab's), at a width of its own rather
    /// than its widest row's (ChatMenu's 280).
    pub(crate) fn open_menu_wide(&mut self, key: &str, entries: Vec<Entry>, side: Side, wide: Option<f32>, window: &mut Window, cx: &mut Context<Self>) {
        self.open_sheet(key, entries, side, wide, false, window, cx);
    }

    #[allow(clippy::too_many_arguments)]
    fn open_sheet(&mut self, key: &str, entries: Vec<Entry>, side: Side, wide: Option<f32>, board: bool, window: &mut Window, cx: &mut Context<Self>) {
        let was = self.sidebar.menu.open_key().map(str::to_string);
        self.sidebar.menu.close(cx);
        // One menu at a time, whichever opened it: the browser's, the tabs box's.
        self.close_panel_menu(cx);
        self.close_tabs_menu(cx);
        self.sidebar.cards.remove(cx);
        self.tips.hide(cx);
        cx.notify();
        if was.as_deref() == Some(key) {
            return;
        }
        let Some(anchor) = self.sidebar.placed.borrow().get(key).copied() else { return };
        let w = wide.unwrap_or_else(|| width(&entries, window, &self.theme));
        let (h, scroll) = fitted(height(&entries, &self.theme, board), f32::from(window.viewport_size().height));
        let (left, top) = beside(anchor, side, (w, h), window);
        let view = MenuView { entries, theme: self.theme.clone(), marks: self.sidebar.marks, shell: cx.entity().downgrade(), main: window.window_handle(), level: 0, open: None, board, script_bounds: Default::default(), scroll };
        let place = Place { at: (left, top), size: (w, h), interactive: true, glass: self.theme.glass.menus.map(|g| g.blur) };
        let radius = self.theme.menu_sheet.radius;
        let squircle = self.theme.corners == crate::kit::style::Corners::Squircle;
        if let Some(handle) = popover::open_card(window, place, popover::CARD_PAD, radius, squircle, cx, |_, cx| cx.new(|_| view)) {
            let follows = !matches!(side, Side::At);
            self.sidebar.menu.open = Some(Open { key: key.to_string(), anchor, handle, at: (left, top, w), sub: None, waiting: None, board, follows, live: false, height: h, main: window.window_handle(), side });
            OPEN_KEY.with(|k| *k.borrow_mut() = Some(key.to_string()));
        }
    }

    /// A sheet of its own making in the menus' place (the Orchestra dropdown): opened beside
    /// `key`'s control, `size` big, closed as a menu is (a press elsewhere, Escape, the window's
    /// blur, a choice), or by a second press on its control. It stays open while what is under
    /// it changes (`Menus::reshape`). False when it closed, or could not open.
    pub(crate) fn open_view<V: Render + 'static>(&mut self, key: &str, size: (f32, f32), side: Side, window: &mut Window, cx: &mut Context<Self>, view: impl FnOnce(&mut Window, &mut App) -> gpui::Entity<V>) -> bool {
        let was = self.sidebar.menu.open_key().map(str::to_string);
        self.sidebar.menu.close(cx);
        self.close_panel_menu(cx);
        self.close_tabs_menu(cx);
        self.sidebar.cards.remove(cx);
        self.tips.hide(cx);
        cx.notify();
        if was.as_deref() == Some(key) {
            return false;
        }
        let Some(anchor) = self.sidebar.placed.borrow().get(key).copied() else { return false };
        let (left, top) = beside(anchor, side, size, window);
        let place = Place { at: (left, top), size, interactive: true, glass: self.theme.glass.menus.map(|g| g.blur) };
        let Some(handle) = popover::open(window, place, cx, view) else { return false };
        self.sidebar.menu.open =
            Some(Open { key: key.to_string(), anchor, handle, at: (left, top, size.0), sub: None, waiting: None, board: true, follows: true, live: true, height: size.1, main: window.window_handle(), side });
        true
    }

    /// The pointer in the open submenu: what a row crossed on the way asked (another submenu,
    /// or none) is called off.
    fn menu_sub_entered(&mut self) {
        if let Some(open) = self.sidebar.menu.open.as_mut() {
            open.waiting = None;
        }
    }

    /// The pointer onto a row of the open menu: its submenu beside it after 90 ms, or none.
    pub(crate) fn menu_row(&mut self, row: usize, top: f32, entries: Vec<Entry>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(open) = self.sidebar.menu.open.as_mut() else { return };
        if open.sub.as_ref().is_some_and(|(r, _)| *r == row) {
            open.waiting = None;
            return;
        }
        open.waiting = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(90)).await;
            let _ = this.update_in(cx, |shell, window, cx| {
                let theme = shell.theme.clone();
                let marks = shell.sidebar.marks;
                let Some(open) = shell.sidebar.menu.open.as_mut() else { return };
                let board = open.board;
                if let Some((_, sub)) = open.sub.take() {
                    popover::close(sub, cx);
                }
                if entries.is_empty() {
                    return;
                }
                // Beside its row, toward the side with room; its first row a hair lower.
                let (left, sheet_top, sheet_w) = open.at;
                let viewport = window.viewport_size();
                let (window_w, window_h) = (f32::from(viewport.width), f32::from(viewport.height));
                let full_height = height(&entries, &theme, board);
                // The remote archive may contain thousands of titles. Fit this picker to
                // the window and lay out only its visible choices.
                let archive = open.key.starts_with("computer-menu:");
                let (w, h) = if archive {
                    (320_f32.min((window_w - 2. * MARGIN).max(1.)), full_height.min((window_h - 2. * MARGIN).max(1.)))
                } else {
                    (width(&entries, window, &theme), full_height)
                };
                let right = left + sheet_w - 1.;
                let x = if right + w + MARGIN <= window_w { right } else { left - w + 1. };
                let x = if archive { x.max(MARGIN) } else { x };
                let y = (sheet_top + top - PAD + 1.5).min(window_h - h - MARGIN).max(MARGIN);
                let glass = theme.glass.menus.map(|g| g.blur);
                let radius = theme.menu_sheet.radius;
                let squircle = theme.corners == crate::kit::style::Corners::Squircle;
                let view = MenuView { entries, theme, marks, shell: cx.entity().downgrade(), main: window.window_handle(), level: 1, open: None, board, script_bounds: Default::default(), scroll: h < full_height };
                let place = Place { at: (x.round(), y.round()), size: (w, h), interactive: true, glass };
                let handle = popover::open_card(window, place, popover::CARD_PAD, radius, squircle, cx, |_, cx| cx.new(|_| view));
                if let (Some(open), Some(handle)) = (shell.sidebar.menu.open.as_mut(), handle) {
                    open.sub = Some((row, handle));
                }
            });
        }));
    }

    /// A choice that stays (`Item::stays`) in the open submenu: it is checked in its run there
    /// and in the menu's own copy of that submenu, so coming back to it shows it so; then it acts.
    fn menu_kept(&mut self, index: usize, action: Option<Action>, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(open) = self.sidebar.menu.open.as_ref()
            && let Some((row, _)) = open.sub
            && let Some(view) = popover::view::<MenuView>(open.handle, cx)
        {
            view.update(cx, |menu, cx| {
                if let Some(Entry::Item(item)) = menu.entries.get_mut(row) {
                    check_in_run(&mut item.submenu, index);
                }
                cx.notify();
            });
        }
        if let Some(action) = action {
            action(self, window, cx);
        }
        cx.notify();
    }

    fn menu_chosen(&mut self, index: usize, action: Option<Action>, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar.menu.close(cx);
        if let Some(action) = action {
            if crate::shield::enabled() { self.sidebar.menu.scripted_choice = Some(index); }
            action(self, window, cx);
        }
        cx.notify();
    }

    /// "Organizza chat" (SidebarViewMenu.tsx). With a pairing, the Computers too (§22, §23.4):
    /// «Per computer» among the groupings, «Filtra ▸ Computer», «Mostra ▸ <Computer>».
    pub(crate) fn open_view_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        use crate::computers_view::{Filter, Present};
        // The view as this window shows it (on another Computer, without «Per dopo»).
        let view = super::later::shown_view(self.model.as_ref().and_then(|m| m.sidebar.as_ref()), super::later::offered());
        let set = |patch: ViewPatch| Event::Arrange(SidebarOp::SetView { view: patch });
        let entries = self.paired_entries().to_vec();
        let paired: Vec<crate::front::Pin> = entries.iter().map(|e| e.pin.clone()).collect();
        let this_mac = if paired.is_empty() {
            String::new()
        } else {
            self.sidebar.this_mac.get_or_insert_with(|| crate::computers_view::this_mac_beside(true, crate::core::data_dir().as_deref())).clone()
        };
        let presented = self.sidebar.computers.clone();
        let computer_filter = presented.filter_with(&paired);
        let group = group_labels().into_iter().map(|(g, label)| {
            Item::new(label)
                .checked(super::later::grouping_shown(&view, g))
                .on(move |shell, _, cx| {
                    let Some(model) = shell.model.as_ref() else { return };
                    if let Some(op) = shell.sidebar.switch_view(model, g) {
                        shell.sidebar_event(Event::Arrange(op), cx);
                    }
                })
                .entry()
        });
        // «Per computer» is a view over whichever grouping is shown, offered while a pairing exists.
        let per_computer = (!paired.is_empty())
            .then(|| [Entry::Separator, Item::new(cadrega_i18n::t("shell.sidebar.byComputer")).checked(view.by_computer).says(set(ViewPatch { by_computer: Some(!view.by_computer), ..Default::default() })).entry()])
            .into_iter()
            .flatten();
        let sort = sort_labels().into_iter().map(|(s, label)| Item::new(label).checked(view.sort_by == s).says(set(ViewPatch { sort_by: Some(s), ..Default::default() })).entry());
        let direction = direction_labels().into_iter().map(|(d, label)| Item::new(label).checked(view.direction == d).says(set(ViewPatch { direction: Some(d), ..Default::default() })).entry());
        let filter = filter_labels().into_iter().map(|(f, label)| Item::new(label).checked(view.filter == f).says(set(ViewPatch { filter: Some(f), ..Default::default() })).entry());
        let computers = (!paired.is_empty())
            .then(|| {
                let choices = super::merged::filters(&this_mac, &entries).into_iter().map(|(label, f)| Item::new(label).checked(computer_filter == f).says(Event::Present(Present::Filter(f))).entry());
                std::iter::once(Entry::Separator).chain(choices).collect::<Vec<_>>()
            })
            .into_iter()
            .flatten();
        // Each paired Computer listed or hidden: this window's own choice, never «Dimentica».
        let shown = (!paired.is_empty())
            .then(|| {
                let each = entries.iter().map(|e| {
                    let hidden = presented.is_hidden(&e.pin);
                    Item::new(e.name.clone()).checked(!hidden).says(Event::Present(if hidden { Present::Show(e.pin.clone()) } else { Present::Hide(e.pin.clone()) })).entry()
                });
                std::iter::once(Entry::Separator).chain(each).collect::<Vec<_>>()
            })
            .into_iter()
            .flatten();
        let filtered = match (&view.filter, &computer_filter) {
            (f, _) if *f != SidebarFilter::All => Some(SharedString::from(filter_label(*f))),
            (_, Filter::Here) => Some(this_mac.clone().into()),
            (_, Filter::Only(pin)) => entries.iter().find(|e| e.pin == *pin).map(|e| e.name.clone().into()),
            _ => None,
        };
        let group_by = view.group_by;
        let entries = vec![
            Item { shortcut: group_labels().into_iter().find(|(g, _)| super::later::grouping_shown(&view, *g)).map(|_| group_label(view.group_by).into()), ..Item::new(cadrega_i18n::t("shell.sidebar.groupBy")).submenu(group.chain(per_computer).collect()) }.entry(),
            Item::new(cadrega_i18n::t("shell.sidebar.sortBy")).shortcut(sort_label(view.sort_by)).submenu(sort.chain([Entry::Separator]).chain(direction).collect()).entry(),
            Item { shortcut: filtered, ..Item::new(cadrega_i18n::t("shell.sidebar.filter")).submenu(filter.chain(computers).collect()) }.entry(),
            Item::new(cadrega_i18n::t("shell.sidebar.show"))
                .submenu(
                    [
                        Item::new(cadrega_i18n::t("shell.sidebar.metadata")).checked(view.metadata).says(set(ViewPatch { metadata: Some(!view.metadata), ..Default::default() })).entry(),
                        Item::new(cadrega_i18n::t("shell.sidebar.emptyGroups")).checked(view.empty_groups).says(set(ViewPatch { empty_groups: Some(!view.empty_groups), ..Default::default() })).entry(),
                    ]
                    .into_iter()
                    .chain(shown)
                    .collect(),
                )
                .entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.sidebar.restoreDefaults"))
                .on(|shell, _, cx| {
                    shell.sidebar_event(Event::Arrange(SidebarOp::ResetView), cx);
                    shell.sidebar_event(Event::Present(Present::Filter(Filter::All)), cx);
                })
                .entry(),
            Item::new(cadrega_i18n::t("shell.sidebar.showAll"))
                .on(move |shell, _, cx| {
                    shell.sidebar.show_all((group_by, SidebarFilter::All));
                    shell.sidebar_event(Event::Arrange(SidebarOp::ExpandGroups), cx);
                    shell.sidebar_event(Event::Present(Present::ShowAll), cx);
                })
                .entry(),
        ];
        self.open_menu("sb-view-menu", entries, Side::Right, window, cx);
    }

    /// A paired Computer's group's «⋯», in «Per computer»: hiding it from the sidebar (this
    /// window's presentation; shown again from «Mostra», or from Settings › Computer).
    pub(crate) fn open_computer_menu(&mut self, key: &str, on: &crate::front::Computer, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pin) = on.pin() else {
            let launch=|intent| Event::Launch {computer:on.clone(),incarnation:None,intent};
            let mut entries=vec![Item::new(cadrega_i18n::t("shell.sidebar.newChat")).says(launch(crate::launcher::Intent::ComputerHeading)).entry()];
            if self.launch_entry(on).is_some_and(|e|e.open) { entries.push(Item::new(cadrega_i18n::t("shell.sidebar.resumeDraft")).says(launch(crate::launcher::Intent::Resume)).entry()); }
            self.open_menu(key,entries,Side::Right,window,cx);
            return;
        };
        let hide = crate::computers_view::Present::Hide(pin.clone());
        let mut entries = Vec::new();
        if let Some(entry) = self.paired_entry(pin) {
            let on=crate::front::Computer::Paired(pin.clone());
            let launch=|intent|Event::Launch {computer:on.clone(),incarnation:Some(entry.incarnation.clone()),intent};
            if self.launch_selectable(pin) {
                entries.push(Item::new(cadrega_i18n::t("shell.sidebar.newChat")).glyph("sidebar/newThread").says(launch(crate::launcher::Intent::ComputerHeading)).entry());
                if self.launch_entry(&on).is_some_and(|e|e.open) {
                    entries.push(Item::new(cadrega_i18n::t("shell.sidebar.resumeDraft")).says(launch(crate::launcher::Intent::Resume)).entry());
                }
            }
            if crate::paired::readable(entry).is_none() {
                if entry.generation.is_some() {
                    let show = !self.sidebar.computers.saved.contains(pin);
                    entries.push(Item::new(if show { cadrega_i18n::t("shell.sidebar.showLastList") } else { cadrega_i18n::t("shell.sidebar.closeLastList") }).says(Event::Present(crate::computers_view::Present::Saved(pin.clone(), show))).entry());
                }
                entries.push(Item::new(cadrega_i18n::t("common.retry")).says(Event::Try(pin.clone())).entry());
            }
            let restore = entry.rows.iter().filter(|c| entry.archived.contains(&c.id)).filter_map(|chat| {
                let row = OwnerRow::from(entry, chat)?;
                Some(row.action(&chat.title, crate::broker::protocol::Operation::Flag(crate::broker::protocol::Flag::Archive, false)))
            }).collect::<Vec<_>>();
            if !restore.is_empty() { entries.push(Item::new(cadrega_i18n::t("shell.sidebar.restoreChat")).submenu(restore).entry()); }
        }
        entries.push(Item::new(cadrega_i18n::t("shell.sidebar.hideFromSidebar")).glyph("eyeOff").says(Event::Present(hide)).entry());
        self.open_menu(key, entries, Side::Right, window, cx);
    }

    /// A chat's menu, from its row's «⋯» (`key`, where it is anchored) or a right click on the row
    /// (`row`, its place when the «⋯» is not drawn): for this Mac's chat Apri in › (the
    /// applications for its folder) | Fissa, Segna come da leggere / letta, Rinomina, Crea fork ›
    /// | Archivia (a folded family: Archivia la famiglia); a paired Computer's row what its owner
    /// can be asked (`OwnerRow::entries`).
    pub(crate) fn open_row_menu(&mut self, key: &str, row: &str, menu: &super::rows::RowMenu, window: &mut Window, cx: &mut Context<Self>) {
        let entries = match &menu.owner {
            Some(owner) => owner.entries(),
            None => match self.row_menu_entries(menu, cx) {
                Some(entries) => super::later::after_pin(entries, self.later_entries(menu.key.here_id())),
                None => return,
            },
        };
        {
            let mut placed = self.sidebar.placed.borrow_mut();
            if !placed.contains_key(key)
                && let Some(at) = placed.get(row).copied()
            {
                placed.insert(key.to_string(), at);
            }
        }
        self.open_menu(key, entries, Side::Right, window, cx);
    }

    /// «Per dopo»'s entries for this Mac's chat `id` (later.rs `entries`), as the menu opens.
    pub(crate) fn later_entries(&self, id: Option<&str>) -> Vec<Entry> {
        let Some(model) = self.model.as_ref() else { return Vec::new() };
        let (Some(c), Some(state)) = (id.and_then(|id| model.state.conversation(id)), model.sidebar.as_ref()) else { return Vec::new() };
        super::later::entries(c, state, self.now(), !super::later::offered())
    }

    /// This Mac's chat's menu (`open_row_menu`); none for a chat its core does not list.
    pub(crate) fn row_menu_entries(&mut self, menu: &super::rows::RowMenu, cx: &mut Context<Self>) -> Option<Vec<Entry>> {
        let id = menu.key.here_id()?;
        let c = self.model.as_ref().and_then(|m| m.state.conversation(id)).cloned()?;
        let pinned = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned.contains(&c.id));
        let (apps, forks) = (self.open_with_entries(&c.cwd), self.fork_entries(&c, cx));
        let retitling = self.sidebar.retitling.contains(&c.id);
        Some(local_row_entries(&c, &menu.key, pinned, apps, forks, menu.archive.clone(), menu.leaves_front, retitling))
    }

    /// «Rigenera titolo»: this Mac's core writes the chat's title again (`conversation.retitle`);
    /// the new title arrives with the chat's push. While it runs the item says so; a refusal is said
    /// quietly in the sidebar's notice, where the other menu actions say theirs.
    pub(crate) fn retitle(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(model) = self.core.as_ref().and(self.model.as_ref()) else { return };
        if !self.sidebar.retitling.insert(id.to_string()) { return }
        let (call, id) = (model.client.conversation_retitle(id), id.to_string());
        cx.notify();
        cx.spawn(async move |this, cx| {
            let answer = call.await;
            let _ = this.update(cx, |shell, cx| {
                shell.sidebar.retitling.remove(&id);
                if let Err(error) = answer {
                    eprintln!("core: conversation.retitle: {error}");
                    shell.sidebar.notice = Some(retitle_notice(error));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// A paired Computer's project's «⋯»: what can be done there from here: Nuova chat in it on
    /// that Computer (as its icon), Riprendi bozza when a draft for that Computer waits; and
    /// Comprimi / Espandi (this window's memory). Its Computer's projects have no pin nor hide
    /// that this Mac can ask, and no Finder here.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open_remote_project_menu(&mut self, key: &str, pin: &crate::front::Pin, new_chat: Option<Event>, fold: Event, expanded: bool, window: &mut Window, cx: &mut Context<Self>) {
        let entries = remote_project_entries(new_chat, fold, expanded, self.paired_entry(pin).map(|e| e.incarnation.clone()).filter(|_| self.launch_entry(&crate::front::Computer::Paired(pin.clone())).is_some_and(|e| e.open)), pin);
        self.open_menu(key, entries, Side::Right, window, cx);
    }

    /// A project's "⋯": Nuova chat, Fissa, Modifica (not in Cadrega yet, dimmed as Codex dims
    /// what it cannot do), Mostra nel Finder; Rimuovi.
    pub(crate) fn project_counterparts(&mut self,key:&str,source:&crate::launcher::MatchFrom,window:&mut Window,cx:&mut Context<Self>) {
        self.sync_project_links();
        let mut rows=Vec::new();
        for (on,complete,items) in self.sidebar.relations.others(source) {
            for item in items {
                let Some(target)=self.sidebar.relations.source(on,&item.cwd) else {continue};
                let event=Event::RevealProject {source:source.clone(),target};
                let branch=item.branch.as_deref().map_or(String::new(),|b|format!(" · {b}"));
                rows.push((format!("{} · {}{}",self.sidebar.relations.name(on),item.cwd,branch),event,complete));
            }
        }
        if rows.len()==1 && rows[0].2 { self.sidebar_event(rows.remove(0).1,cx); return; }
        let entries=rows.into_iter().map(|(name,event,_)|Item::new(name).says(event).entry()).collect();
        self.open_menu(key,entries,Side::Right,window,cx);
    }

    pub(crate) fn open_project_menu(&mut self, key: &str, cwd: &str, window: &mut Window, cx: &mut Context<Self>) {
        let pinned = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned_projects.iter().any(|p| p == cwd));
        let here = self.model.as_ref().and_then(|m| m.state.conversation(self.current.here_chat()?)).is_some_and(|c| c.cwd == cwd);
        let (folder, hide) = (cwd.to_string(), cwd.to_string());
        let entries = vec![
            Item::new(cadrega_i18n::t("shell.sidebar.newChat")).glyph("sidebar/newThread").says(Event::NewChat(Some(cwd.to_string()))).entry(),
            Item::new(if pinned { cadrega_i18n::t("shell.sidebar.unpin") } else { cadrega_i18n::t("shell.sidebar.pinProject") })
                .glyph(if pinned { "sidebar/pinFilled" } else { "sidebar/pin" })
                .says(Event::Arrange(SidebarOp::PinProject { cwd: cwd.to_string(), pinned: !pinned }))
                .entry(),
            Item::new(cadrega_i18n::t("shell.sidebar.editProject")).glyph("sidebar/settings").disabled().entry(),
            // A project of another Computer is not in this Mac's Finder (docs/connect.md).
            if crate::core::window().is_some() {
                Item::new(cadrega_i18n::t("shell.sidebar.showInFinder")).glyph("sidebar/folderOpen").disabled().entry()
            } else {
                Item::new(cadrega_i18n::t("shell.sidebar.showInFinder")).glyph("sidebar/folderOpen").on(move |_, _, cx| cx.reveal_path(std::path::Path::new(&folder))).entry()
            },
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.sidebar.removeProject"))
                .on(move |shell, _, cx| {
                    shell.sidebar_event(Event::Arrange(SidebarOp::HideProject { cwd: hide.clone(), hidden: true }), cx);
                    if here {
                        shell.sidebar_event(Event::NewChat(None), cx);
                    }
                })
                .entry(),
        ];
        self.open_menu(key, entries, Side::Right, window, cx);
    }
}

/// This Mac's chat's menu, in the reference's order with what Cadrega can do: Apri in › (`apps`,
/// absent when there are none) | Fissa / Rimuovi dai fissati, Segna come da leggere / letta,
/// Rinomina, Crea fork › (`forks`, the header's own) | Archivia, or Archivia la famiglia when the
/// row stands for more chats (`archive`); no shortcuts written beside them.
#[allow(clippy::too_many_arguments)]
pub(crate) fn local_row_entries(c: &cadrega_core_client::Conversation, key: &crate::front::ChatKey, pinned: bool, apps: Vec<Entry>, forks: Vec<Entry>, archive: Vec<SidebarOp>, leaves_front: bool, retitling: bool) -> Vec<Entry> {
    let mut entries = Vec::new();
    if !apps.is_empty() {
        entries.push(Item::new(cadrega_i18n::t("shell.sidebar.openIn")).glyph("cxArrowUpRight").submenu(apps).entry());
        entries.push(Entry::Separator);
    }
    entries.push(Item::new(if pinned { cadrega_i18n::t("shell.sidebar.unpin") } else { cadrega_i18n::t("shell.sidebar.pin") }).glyph("cxPin").says(Event::Arrange(SidebarOp::PinChat { id: c.id.clone(), pinned: !pinned })).entry());
    entries.extend(super::orchestra::sidebar_entry(c));
    // Read or to read, by the core's «letta» (`conversation.read`), the way the chat in front is
    // read (`Shell::read_front`): marked to read in front, it is not read again at once;
    // elsewhere, opened, it is read.
    // Only a chat with an outcome (one that ended) can be read or marked to read.
    let (unread, through, key) = (c.unseen(), c.outcome, key.clone());
    if through > 0 { entries.push(
        Item::new(if unread { cadrega_i18n::t("shell.sidebar.readChat") } else { cadrega_i18n::t("shell.sidebar.unreadChat") })
            .glyph(if unread { "check" } else { "bell" })
            .on(move |shell, _, cx| {
                if !shell.mark_read(&key, unread.then_some(through), cx) {
                    return;
                }
                if unread || shell.current.chat() == Some(&key) {
                    shell.reads.remember(key.clone(), through);
                } else {
                    shell.reads.pressed(&crate::front::Front::Chat(key.clone()));
                }
            })
            .entry(),
    ); }
    entries.push(Item::new(cadrega_i18n::t("shell.sidebar.rename")).glyph("cxPencil").says(Event::Overlay(serde_json::json!({ "kind": "rename", "args": { "conversationId": c.id } }))).entry());
    entries.push(retitle_entry(&c.id, retitling));
    entries.push(Item::new(cadrega_i18n::t("shell.sidebar.forkChat")).glyph("cxBranch").submenu(forks).entry());
    entries.push(Entry::Separator);
    let family = archive.len() > 1;
    entries.push(
        Item::new(if family { cadrega_i18n::t("shell.sidebar.archiveFamily") } else { cadrega_i18n::t("shell.sidebar.archive") })
            .glyph("cxArchive")
            .on(move |shell, _, cx| {
                shell.sidebar.cards.remove(cx);
                for op in &archive {
                    shell.sidebar_event(Event::Arrange(op.clone()), cx);
                }
                // Codex leaves an archived chat for a new one.
                if leaves_front && shell.current.here_chat().is_some_and(|id| shell.sidebar.replica.doc.archived.iter().any(|chat| chat == id)) {
                    shell.sidebar_event(Event::NewChat(None), cx);
                }
            })
            .entry(),
    );
    entries
}

/// What a refused «Rigenera titolo» says, and where: the window's own notice (no chat key), drawn
/// in the sidebar when it is open and over the window when it is closed, so the reason is seen
/// wherever the person asked from (the row's menu, or the header's with the sidebar closed).
pub(crate) fn retitle_notice(error: cadrega_core_client::Error) -> (Option<crate::front::ChatKey>, String) {
    let words = match error {
        cadrega_core_client::Error::Rejected(reason) => reason,
        _ => cadrega_i18n::t("shell.sidebar.couldntSaveTheTitleTry").to_string(),
    };
    (None, words)
}

/// «Rigenera titolo», right after «Rinomina» in a chat's menus (the row's and the header's): dimmed
/// and saying so while this chat's title is being written (`Shell::retitle`). Only for this Mac's
/// chats: a paired Computer's row has no Rinomina nor this (the helper's table has no row for them).
pub(crate) fn retitle_entry(id: &str, retitling: bool) -> Entry {
    if retitling {
        return Item::new(cadrega_i18n::t("shell.sidebar.regeneratingTitle")).glyph("refresh").disabled().entry();
    }
    let id = id.to_string();
    Item::new(cadrega_i18n::t("shell.sidebar.regenerateTitle")).glyph("refresh").on(move |shell, _, cx| shell.retitle(&id, cx)).entry()
}

/// A paired Computer's project's menu (`open_remote_project_menu`): `draft`, the incarnation of a
/// Computer whose draft waits.
pub(crate) fn remote_project_entries(new_chat: Option<Event>, fold: Event, expanded: bool, draft: Option<String>, pin: &crate::front::Pin) -> Vec<Entry> {
    let mut entries = Vec::new();
    if let Some(new) = new_chat {
        entries.push(Item::new(cadrega_i18n::t("shell.sidebar.newChat")).glyph("sidebar/newThread").says(new).entry());
    }
    if let Some(incarnation) = draft {
        entries.push(Item::new(cadrega_i18n::t("shell.sidebar.resumeDraft")).says(Event::Launch { computer: crate::front::Computer::Paired(pin.clone()), incarnation: Some(incarnation), intent: crate::launcher::Intent::Resume }).entry());
    }
    if !entries.is_empty() {
        entries.push(Entry::Separator);
    }
    entries.push(Item::new(if expanded { cadrega_i18n::t("shell.sidebar.collapseProject") } else { cadrega_i18n::t("shell.sidebar.expandProject") }).says(fold).entry());
    entries
}

/// Where a sheet `size` big goes beside `anchor`, kept in the window.
fn beside(anchor: Bounds<Pixels>, side: Side, (w, h): (f32, f32), window: &Window) -> (f32, f32) {
    let (x, y, aw, ah) = popover::edges(anchor);
    let (left, top) = match side {
        Side::Right => (x + aw + 5., y),
        Side::Below => (x, y + ah + 2.5),
        Side::Above => (x, y - h - 2.5),
        Side::At => (x, y),
        Side::AboveEnd => (x + aw - w, y - h - 4.),
    };
    let viewport = window.viewport_size();
    let left = left.min(f32::from(viewport.width) - w - MARGIN).max(MARGIN).round();
    let top = top.min(f32::from(viewport.height) - h - MARGIN).max(MARGIN).round();
    (left, top)
}

/// `index` checked, and the other checked choices of its run (the entries between two
/// separators) not.
fn check_in_run(entries: &mut [Entry], index: usize) {
    let start = entries[..index].iter().rposition(|e| matches!(e, Entry::Separator)).map_or(0, |at| at + 1);
    let end = entries[index..].iter().position(|e| matches!(e, Entry::Separator)).map_or(entries.len(), |at| index + at);
    for (i, entry) in entries.iter_mut().enumerate().take(end).skip(start) {
        if let Entry::Item(item) = entry
            && item.checked.is_some()
        {
            item.checked = Some(i == index);
        }
    }
}

/// One sheet: the menu, or its submenu.
struct MenuView {
    entries: Vec<Entry>,
    theme: Theme,
    marks: Marks,
    shell: WeakEntity<Shell>,
    /// The window the menu belongs to: choices act there.
    main: AnyWindowHandle,
    level: u8,
    /// The row whose submenu is open, lit.
    open: Option<usize>,
    board: bool,
    scroll: bool,
    script_bounds: super::Placed,
}

impl MenuView {
    fn rows(&self, range: std::ops::Range<usize>, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let (t, mk) = (self.theme.clone(), self.marks);
        let icons = self.entries.iter().any(|e| matches!(e, Entry::Item(i) if i.glyph.is_some() || i.image.is_some()));
        let mut top = PAD + range.start as f32 * ROW;
        let mut rows = Vec::new();
        for index in range {
            let entry = &self.entries[index];
            let Entry::Item(item) = entry else {
                let (y, x) = separator_room(self.board);
                rows.push(separator(&t).mx(px(x)).my(px(y)).into_any_element());
                top += 1. + 2. * y;
                continue;
            };
            let row_top = top;
            top += ROW;
            let (shell, main, level, submenu, action, stays) = (self.shell.clone(), self.main, self.level, item.submenu.clone(), item.action.clone(), item.stays);
            let hover_shell = self.shell.clone();
            let has_sub = !item.submenu.is_empty();
            let lit = self.open == Some(index);
            let hover = t.menu.hover;
            rows.push(
                div()
                    .id(index)
                    .when(crate::shield::enabled(), |d| d.relative().child(super::placed(&self.script_bounds, &index.to_string())))
                    .flex()
                    .items_center()
                    .gap(px(8.5))
                    .w_full()
                    .h(px(ROW))
                    .pl(px(9.))
                    .pr(px(10.))
                    .rounded(px(8.))
                    // A row Cadrega cannot do yet: `.cx-item:disabled`'s colour, and as every disabled button
                    // runtime.css's 0.4 opacity over it.
                    .when(item.disabled, |d| d.text_color(t.menu.disabled).opacity(0.4))
                    .when(!item.disabled, |d| d.hover(move |s| s.bg(hover)))
                    .when(lit, |d| d.bg(hover))
                    .when(icons, |d| d.child(div().flex_none().size(px(20.)).flex().items_center().justify_center().when_some(item.glyph.clone(), |d, g| d.child(icon(g).size(px(20.)).strokes(1.75))).when_some(item.image.clone(), |d, image| d.child(gpui::img(image).size(px(18.)).rounded(px(4.))))))
                    .child(div().flex_1().min_w_0().truncate().child(item.label.clone()))
                    .when_some(item.checked, |d, on| d.child(div().flex_none().size(px(16.)).when(on, |d| d.child(icon("check").size(px(16.)).color(mk.menu_check)))))
                    .when_some(item.shortcut.clone(), |d, s| d.child(div().flex_none().ml(px(9.5)).text_color(if item.disabled { mk.menu_shortcut.opacity(0.5) } else { mk.menu_shortcut }).child(s)))
                    .when(has_sub, |d| d.child(div().flex_none().ml(px(8.)).child(icon("chevronRight").size(px(16.)).color(mk.menu_chevron))))
                    .on_hover(cx.listener(move |this: &mut MenuView, on: &bool, _, cx| {
                        if !*on {
                            return;
                        }
                        // The pointer in the submenu: a row of the menu crossed on the way here
                        // (going to a lower row of the submenu passes over the rows under its own)
                        // asked for this submenu to close in 90 ms; it stays, as CxMenu's does.
                        if level > 0 {
                            let shell = hover_shell.clone();
                            let _ = main.update(cx, |_, _, cx| shell.update(cx, |shell, _| shell.menu_sub_entered()));
                            return;
                        }
                        this.open = has_sub.then_some(index);
                        cx.notify();
                        let (entries, shell) = (submenu.clone(), hover_shell.clone());
                        let _ = main.update(cx, |_, window, cx| shell.update(cx, |shell, cx| shell.menu_row(index, row_top, entries, window, cx)));
                    }))
                    .when(!item.disabled && !has_sub, |d| {
                        d.on_click(cx.listener(move |this: &mut MenuView, _: &ClickEvent, _, cx| {
                            let (action, shell) = (action.clone(), shell.clone());
                            if stays {
                                check_in_run(&mut this.entries, index);
                                cx.notify();
                                let _ = main.update(cx, |_, window, cx| shell.update(cx, |shell, cx| shell.menu_kept(index, action, window, cx)));
                            } else {
                                let _ = main.update(cx, |_, window, cx| shell.update(cx, |shell, cx| shell.menu_chosen(index, action, window, cx)));
                            }
                        }))
                    })
                    .into_any_element(),
            );
        }
        rows
    }
}

impl Render for MenuView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = &self.theme;
        let sheet = surface(&t.menu_sheet, t.corners).size_full().p(px(PAD + t.menu_sheet.inset())).text_color(t.menu.text).typeset(kind(15., 20., 400., Tracking::Body), t.font);
        let count = self.entries.len();
        if self.scroll && self.entries.iter().any(|e| matches!(e, Entry::Separator)) {
            // Rows of two heights: one column that scrolls.
            sheet.child(div().id("menu-rows").size_full().overflow_y_scroll().children(self.rows(0..count, cx)))
        } else if self.scroll {
            sheet.child(gpui::uniform_list("archive-choices", count, cx.processor(|view, range, _, cx| view.rows(range, cx))).size_full())
        } else {
            sheet.children(self.rows(0..count, cx))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sheet_taller_than_the_window_fits_it_and_scrolls_to_its_last_row() {
        // The Bots' «+» with this Mac and 64 paired Computers, in a window 600 tall: within the
        // window but its margins, its rows scrolling to the last; a short one as tall as it is.
        let full = 65. * ROW + 2. * PAD;
        assert_eq!(fitted(full, 600.), (600. - 2. * MARGIN, true));
        assert_eq!(fitted(3. * ROW + 2. * PAD, 600.), (3. * ROW + 2. * PAD, false));
        // A window shorter than one row still shows one.
        assert_eq!(fitted(full, 20.), (ROW, true));
    }

    #[test]
    fn the_named_bot_profile_follows_its_action_and_refuses_missing_ambiguous_or_disabled_rows() {
        let mut profile = Item::new("Profilo rinominato").on(|_,_,_| {});
        profile.action_id = Some(BOT_PROFILE_ACTION);
        let same_words = Item::new("Profilo rinominato").on(|_,_,_| {}).entry();
        let mut entries = vec![same_words, Entry::Separator, profile.clone().entry()];
        assert_eq!(scripted_index(&entries, BOT_PROFILE_ACTION), Some(2));
        entries.swap(0,2);
        assert_eq!(scripted_index(&entries, BOT_PROFILE_ACTION), Some(0));
        entries.push(profile.clone().entry());
        assert_eq!(scripted_index(&entries, BOT_PROFILE_ACTION), None);
        assert_eq!(scripted_index(&[profile.disabled().entry()], BOT_PROFILE_ACTION), None);
        assert_eq!(scripted_index(&entries[1..3], BOT_PROFILE_ACTION), None);
        assert_eq!(scripted_index(&entries, "2"), Some(2));
        assert_eq!(scripted_index(&entries, "other-action"), None);
    }

    /// A menu's words, its separators as «—», its submenus' after «›».
    fn words(entries: &[Entry]) -> Vec<String> {
        entries
            .iter()
            .map(|e| match e {
                Entry::Separator => "—".to_string(),
                Entry::Item(i) if !i.submenu.is_empty() => format!("{} ›", i.label),
                Entry::Item(i) => i.label.to_string(),
            })
            .collect()
    }

    /// A menu's glyphs, «—» for a separator, «» for none.
    fn glyphs(entries: &[Entry]) -> Vec<String> {
        entries.iter().map(|e| match e { Entry::Separator => "—".into(), Entry::Item(i) => i.glyph.as_ref().map_or(String::new(), |g| g.to_string()) }).collect()
    }

    fn chat(outcome: u64, seen: u64) -> cadrega_core_client::Conversation {
        serde_json::from_value(serde_json::json!({ "id": "c", "title": "c", "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1, "outcome": outcome, "seen": seen })).unwrap()
    }

    /// The chat's menu (rule C): this Mac's chat read, alone, no application to open it in; then
    /// unread, pinned, an original whose folded family it stands for, with Cursor to open it in.
    #[test]
    fn a_chats_menu_says_what_cadrega_can_do_in_the_references_order() {
        let key = crate::front::ChatKey::here("c").unwrap();
        let fork = || vec![Item::new("In locale").entry(), Item::new("In un nuovo worktree").entry()];
        let one = vec![SidebarOp::ArchiveChat { id: "c".into(), archived: true }];
        let plain = local_row_entries(&chat(1, 1), &key, false, Vec::new(), fork(), one.clone(), false, false);
        assert_eq!(words(&plain), ["Fissa", "Segna come da leggere", "Rinomina", "Rigenera titolo", "Crea fork ›", "—", "Archivia"]);
        let mut child = chat(1, 1);
        child.orchestra = Some(serde_json::from_value(serde_json::json!({"parent":"mother","shown":true})).unwrap());
        let child_menu = |c: &cadrega_core_client::Conversation| words(&local_row_entries(c, &key, false, Vec::new(), fork(), one.clone(), false, false));
        assert!(child_menu(&child).iter().any(|label| label == "Riporta in Orchestra"));
        child.orchestra.as_mut().unwrap().shown = false;
        assert!(child_menu(&child).iter().any(|label| label == "Mostra nella sidebar"));
        // A chat that never ended has nothing to read nor to mark to read.
        let never = local_row_entries(&chat(0, 0), &key, false, Vec::new(), fork(), one.clone(), false, false);
        assert_eq!(words(&never), ["Fissa", "Rinomina", "Rigenera titolo", "Crea fork ›", "—", "Archivia"]);
        let family = vec![one[0].clone(), SidebarOp::ArchiveChat { id: "c-1".into(), archived: true }];
        let apps = vec![Item::new("Cursor").entry()];
        let rich = local_row_entries(&chat(2, 1), &key, true, apps, fork(), family, true, false);
        assert_eq!(words(&rich), ["Apri in ›", "—", "Rimuovi dai fissati", "Segna come letta", "Rinomina", "Rigenera titolo", "Crea fork ›", "—", "Archivia la famiglia"]);
        // The glyphs of the menus the app has (the header's, a Bot's for read / to read).
        assert_eq!(glyphs(&rich), ["cxArrowUpRight", "—", "cxPin", "check", "cxPencil", "refresh", "cxBranch", "—", "cxArchive"]);
        // While its title is being written the item says so and cannot be pressed again.
        let busy = local_row_entries(&chat(1, 1), &key, false, Vec::new(), fork(), one.clone(), false, true);
        assert_eq!(words(&busy)[3], "Rigenerazione del titolo…");
        assert!(matches!(&busy[3], Entry::Item(i) if i.disabled && i.action.is_none()));
        assert!(matches!(&plain[3], Entry::Item(i) if !i.disabled && i.action.is_some()));
        assert_eq!(glyphs(&plain)[1], "bell");
        // No shortcut written beside any.
        assert!(rich.iter().all(|e| !matches!(e, Entry::Item(i) if i.shortcut.is_some())));
    }

    /// A refused «Rigenera titolo» is the window's notice (no chat key), which the closed sidebar
    /// draws over the window too (shell.rs), in the core's own words.
    #[test]
    fn a_refused_retitle_is_said_wherever_it_was_asked() {
        let (key, words) = retitle_notice(cadrega_core_client::Error::Rejected("Nessun modello disponibile per scrivere il titolo.".into()));
        assert!(key.is_none());
        assert_eq!(words, "Nessun modello disponibile per scrivere il titolo.");
        let (key, words) = retitle_notice(cadrega_core_client::Error::Closed);
        assert!(key.is_none());
        assert_eq!(words, "Il titolo non è stato scritto: riprova più tardi.");
    }

    /// A paired Computer's row: its owner's entries, in the same order and words.
    #[test]
    fn a_paired_computers_row_says_its_owners_entries_in_the_same_words() {
        let owner = crate::broker::Identity { computer: crate::front::Pin::new(&"A".repeat(43)).unwrap(), incarnation: "1:2:3".into(), generation: crate::broker::protocol::Generation { start: "00112233aabbccdd".into(), n: 1 } };
        let row = |through, unread, pinned, archived| OwnerRow { attachment: 1, owner: owner.clone(), chat: "k1".into(), through, unread, pinned, archived };
        assert_eq!(words(&row(1, false, false, false).entries()), ["Fissa", "Segna come da leggere", "—", "Archivia"]);
        assert_eq!(glyphs(&row(1, false, false, false).entries()), ["cxPin", "bell", "—", "cxArchive"]);
        assert_eq!(words(&row(1, true, true, true).entries()), ["Rimuovi dai fissati", "Segna come letta", "—", "Ripristina"]);
        assert_eq!(glyphs(&row(1, true, true, true).entries())[1], "check");
        // Never ended: nothing to read.
        assert_eq!(words(&row(0, false, false, false).entries()), ["Fissa", "—", "Archivia"]);
    }

    /// «Per dopo» is this Mac's (decision 3): a paired Computer's row's menu has none of it.
    #[test]
    fn a_paired_computers_row_offers_nothing_of_per_dopo() {
        let owner = crate::broker::Identity { computer: crate::front::Pin::new(&"A".repeat(43)).unwrap(), incarnation: "1:2:3".into(), generation: crate::broker::protocol::Generation { start: "00112233aabbccdd".into(), n: 1 } };
        let row = OwnerRow { attachment: 1, owner, chat: "k1".into(), through: 1, unread: false, pinned: false, archived: false };
        assert!(words(&row.entries()).iter().all(|w| !w.contains("Per dopo") && !w.contains("Ricordamelo") && !w.contains("Nota")));
    }

    /// A paired Computer's project's «⋯» (rule D).
    #[test]
    fn a_paired_computers_project_menu_says_what_can_be_done_there() {
        let pin = crate::front::Pin::new(&"A".repeat(43)).unwrap();
        let new = Event::Launch { computer: crate::front::Computer::Paired(pin.clone()), incarnation: None, intent: crate::launcher::Intent::Project("/w".into()) };
        let fold = Event::Present(crate::computers_view::Present::Folder { pin: pin.clone(), cwd: "/w".into(), collapsed: true });
        assert_eq!(words(&remote_project_entries(Some(new.clone()), fold.clone(), true, None, &pin)), ["Nuova chat", "—", "Comprimi progetto"]);
        assert_eq!(words(&remote_project_entries(Some(new), fold.clone(), false, Some("1:2:3".into()), &pin)), ["Nuova chat", "Riprendi bozza", "—", "Espandi progetto"]);
        assert_eq!(words(&remote_project_entries(None, fold, true, None, &pin)), ["Comprimi progetto"]);
    }

    #[test]
    fn a_choice_that_stays_is_checked_in_place_of_the_others_of_its_run() {
        let mut entries = vec![
            Item::new("Con le chat avviate").checked(true).stays().entry(),
            Item::new("Senza le chat avviate").checked(false).stays().entry(),
            Entry::Separator,
            Item::new("In locale").entry(),
            Item::new("Altro").checked(true).entry(),
        ];
        check_in_run(&mut entries, 1);
        let checked: Vec<Option<bool>> = entries.iter().map(|e| if let Entry::Item(i) = e { i.checked } else { None }).collect();
        // The run before the separator changes; what comes after it does not.
        assert_eq!(checked, [Some(false), Some(true), None, None, Some(true)]);
    }
}
