//! The tabs box's menu (WorkspacePanel's TabsBox): resting on the box at the end of the
//! chat's header while the tabs are hidden, after 117 ms (100 on a "+"), a menu under it, its
//! right edge on the box's. With a count it lists "Schede aperte": each tab's glyph and title,
//! its pin, and under the pointer a button that opens it over the whole window; a row opens
//! it beside the chat. On the new chat's "+" it offers the two ways to open a tab. The menu
//! stays while the pointer is on the box or on it, and goes 300 ms after it left both.
use super::browser::PageInfo;
use super::{tab_icon, tab_title};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::surface;
use crate::kit::text::{Type, Typeset};
use crate::popover::{self, Place};
use crate::shell::{Shell, browser_page, tab_surface};
use cadrega_core_client::WorkspaceTab;
use gpui::{
    AnyWindowHandle, AppContext, Context, ImageSource, InteractiveElement, IntoElement, ParentElement, Render, SharedString, StatefulInteractiveElement,
    Styled, Task, WeakEntity, Window, div, prelude::FluentBuilder, px,
};
use std::time::Duration;

/// `.cx-menu.is-tabs` and `.is-compact`: their widths, the sheet's padding, a row's height.
const TABS_WIDTH: f32 = 297.;
const COMPACT_WIDTH: f32 = 274.;
const TABS_PAD: f32 = 5.;
const PAD: f32 = 4.5;
const HEADING: f32 = 34.;
const TAB_ROW: f32 = 36.7;
const ROW: f32 = 33.;

#[derive(Default)]
pub struct TabsMenu {
    open: Option<AnyWindowHandle>,
    timer: Option<Task<()>>,
    on_box: bool,
    on_menu: bool,
    /// Where the box was when it opened: it goes with the box (chrome.rs, `popovers_follow`).
    anchor: Option<gpui::Bounds<gpui::Pixels>>,
}

impl TabsMenu {
    pub fn is_open(&self) -> bool {
        self.open.is_some()
    }
    /// The box the menu hangs from, and where it was when it opened.
    pub fn anchor(&self) -> Option<(String, gpui::Bounds<gpui::Pixels>)> {
        self.open.and(self.anchor).map(|a| ("hd-tabs".to_string(), a))
    }
}

/// A row of "Schede aperte": the tab, its glyph (a page's favicon), its title.
#[derive(Clone)]
struct TabRow {
    id: String,
    title: SharedString,
    glyph: &'static str,
    favicon: Option<ImageSource>,
    pinned: bool,
}

enum Content {
    /// The new chat's "+": the two ways to open a tab.
    New,
    Tabs(Vec<TabRow>),
}

impl Shell {
    /// The pointer onto the tabs box, or off it. `hovers`: whether the box has a menu (a count,
    /// or the new chat's "+").
    pub(crate) fn tabs_box_hover(&mut self, hovered: bool, hovers: bool, count: bool, window: &mut Window, cx: &mut Context<Self>) {
        let menu = &mut self.panel.tabs_menu;
        menu.on_box = hovered;
        if hovered {
            if !hovers || menu.open.is_some() {
                menu.timer = None;
                return;
            }
            let wait = if count { 117 } else { 100 };
            menu.timer = Some(cx.spawn_in(window, async move |this, cx| {
                cx.background_executor().timer(Duration::from_millis(wait)).await;
                let _ = this.update_in(cx, |shell, window, cx| shell.open_tabs_menu(window, cx));
            }));
        } else {
            self.tabs_menu_leave(window, cx);
        }
    }

    fn tabs_menu_leave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let menu = &mut self.panel.tabs_menu;
        if menu.open.is_none() {
            menu.timer = None;
            return;
        }
        menu.timer = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(300)).await;
            let _ = this.update(cx, |shell, cx| {
                let menu = &shell.panel.tabs_menu;
                if !menu.on_box && !menu.on_menu {
                    shell.close_tabs_menu(cx);
                }
            });
        }));
    }

    pub(crate) fn close_tabs_menu(&mut self, cx: &mut Context<Self>) {
        let menu = &mut self.panel.tabs_menu;
        menu.timer = None;
        menu.on_menu = false;
        menu.anchor = None;
        if let Some(handle) = menu.open.take() {
            popover::close(handle, cx);
        }
        cx.notify();
    }

    fn open_tabs_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.panel.tabs_menu.timer = None;
        // A menu the person opened keeps the window's one place for a menu.
        if self.panel.tabs_menu.open.is_some() || self.sidebar.menu.open_key().is_some() || self.panel.menu.is_some() {
            return;
        }
        let Some(anchor) = self.sidebar.placed.borrow().get("hd-tabs").copied() else { return };
        let panel = self.panel_of(&self.current);
        let content = if crate::header::tab_count(&panel).is_none() {
            Content::New
        } else {
            Content::Tabs(panel.tabs.iter().map(|tab| self.tab_row(tab)).collect())
        };
        let (width, height) = match &content {
            Content::New => (COMPACT_WIDTH, 2. * (PAD + self.theme.menu_sheet.inset()) + 2. * ROW),
            Content::Tabs(rows) => (TABS_WIDTH, 2. * (TABS_PAD + self.theme.menu_sheet.inset()) + HEADING + rows.len() as f32 * TAB_ROW),
        };
        let (x, y, w, h) = popover::edges(anchor);
        let viewport = window.viewport_size();
        let left = (x + w - width).max(6.).round();
        // Never above the window, however many tabs it lists (CxMenu's own clamp).
        let top = (y + h + 2.5).min(f32::from(viewport.height) - height - 6.).max(6.).round();
        let Some(owner) = self.current.local().map(str::to_string) else { return };
        let view = TabsMenuView { content, theme: self.theme.clone(), shell: cx.entity().downgrade(), owner, hovered: None };
        // `.is-tabs` draws no backdrop: its sheet is the menu's ground, solid.
        let place = Place { at: (left, top), size: (width, height), interactive: true, glass: None };
        let radius = self.theme.menu_sheet.radius;
        let squircle = self.theme.corners == crate::kit::style::Corners::Squircle;
        self.panel.tabs_menu.open = popover::open_card(window, place, popover::CARD_PAD, radius, squircle, cx, |_, cx| cx.new(|_| view));
        self.panel.tabs_menu.anchor = Some(anchor);
        cx.notify();
    }

    fn tab_row(&self, tab: &WorkspaceTab) -> TabRow {
        let page: Option<&PageInfo> = browser_page(tab).and_then(|_| self.pages.get(&tab_surface(&tab.id)));
        let title = page.map(|p| p.title.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| tab_title(tab));
        let favicon = page.filter(|p| p.url != "about:blank").and_then(|p| p.favicon.as_ref().map(|f| f.source.clone()));
        TabRow { id: tab.id.clone(), title: title.into(), glyph: tab_icon(tab), favicon, pinned: tab.pinned.unwrap_or(false) }
    }

    /// A choice of the menu: the tab in front in that view, or a new tab.
    fn tabs_menu_chose(&mut self, mut op: serde_json::Value, cx: &mut Context<Self>) {
        self.close_tabs_menu(cx);
        if op["type"] == "tab.new" && let Some(owner) = op["owner"].as_str() {
            op["id"] = self.next_tab_id(owner).into();
        }
        self.apply(vec![op], cx);
    }
}

struct TabsMenuView {
    content: Content,
    theme: Theme,
    shell: WeakEntity<Shell>,
    owner: String,
    hovered: Option<usize>,
}

impl Render for TabsMenuView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme.clone();
        let inset = t.menu_sheet.inset();
        let shell = self.shell.clone();
        let on_menu = move |hovered: &bool, window: &mut Window, cx: &mut gpui::App| {
            let hovered = *hovered;
            let _ = shell.update(cx, |shell, cx| {
                shell.panel.tabs_menu.on_menu = hovered;
                if !hovered {
                    // The menu's window: its hover ends where the shell's begins.
                    let _ = window;
                    shell.panel.tabs_menu.timer = None;
                    let leave = cx.spawn(async move |this, cx| {
                        cx.background_executor().timer(Duration::from_millis(300)).await;
                        let _ = this.update(cx, |shell, cx| {
                            let menu = &shell.panel.tabs_menu;
                            if !menu.on_box && !menu.on_menu {
                                shell.close_tabs_menu(cx);
                            }
                        });
                    });
                    shell.panel.tabs_menu.timer = Some(leave);
                }
            });
        };
        let choose = |op: serde_json::Value, shell: WeakEntity<Shell>| {
            move |_: &gpui::ClickEvent, _: &mut Window, cx: &mut gpui::App| {
                let _ = shell.update(cx, |shell, cx| shell.tabs_menu_chose(op.clone(), cx));
            }
        };
        let owner = self.owner.clone();
        let sheet = surface(&t.menu_sheet, t.corners).id("tabs-menu").size_full().typeset(Type::MENU, t.font).text_color(t.menu.text).on_hover(on_menu);
        match &self.content {
            Content::New => {
                let item = |id: &'static str, label: &'static str, glyph: &'static str, keys: &'static str, view: &'static str| {
                    let op = serde_json::json!({ "type": "tab.new", "owner": owner, "id": crate::header::new_id(), "view": view });
                    div()
                        .id(id)
                        .h(px(ROW))
                        .flex()
                        .items_center()
                        .gap(px(8.8))
                        .pl(px(10.5))
                        .pr(px(10.))
                        .rounded(px(8.))
                        .hover(|s| s.bg(t.menu.hover))
                        .child(icon(glyph).size(px(16.)).strokes(1.8))
                        .child(div().flex_1().truncate().child(label))
                        .child(div().text_color(t.menu.text.opacity(0.42)).child(keys))
                        .on_click(choose(op, self.shell.clone()))
                };
                sheet
                    .p(px(PAD + inset))
                    .child(item("new-side", cadrega_i18n::t("shell.panel.newTab"), "cxPlus", "⇧⌘B", "side"))
                    .child(item("new-full", cadrega_i18n::t("shell.panel.newFullViewTab"), "cxExpand", "⇧⌘F", "full"))
                    .into_any_element()
            }
            Content::Tabs(rows) => {
                let entity = cx.entity().downgrade();
                let lines = rows.iter().enumerate().map(|(i, row)| {
                    let lit = self.hovered == Some(i);
                    let side = serde_json::json!({ "type": "tab.show", "owner": owner, "tabId": row.id, "view": "side" });
                    let full = serde_json::json!({ "type": "tab.show", "owner": owner, "tabId": row.id, "view": "full" });
                    let hover = entity.clone();
                    let glyph = match row.favicon.clone() {
                        Some(image) => gpui::img(image).size(px(18.)).rounded(px(4.)).into_any_element(),
                        None => icon(row.glyph).size(px(15.)).color(gpui::rgb(0xd0d0d0).into()).into_any_element(),
                    };
                    div()
                        .id(i)
                        .h(px(TAB_ROW))
                        .flex()
                        .items_center()
                        .gap(px(7.5))
                        .pl(px(9.5))
                        .pr(px(4.))
                        .rounded(px(10.))
                        .when(lit, |d| d.bg(gpui::rgb(0x292929)))
                        .on_hover(move |on, _, cx| {
                            let on = *on;
                            let _ = hover.update(cx, |view: &mut TabsMenuView, cx| {
                                view.hovered = if on { Some(i) } else { view.hovered.filter(|h| *h != i) };
                                cx.notify();
                            });
                        })
                        .child(div().flex_none().size(px(18.)).flex().items_center().justify_center().child(glyph))
                        .child(div().flex_1().min_w_0().truncate().child(row.title.clone()))
                        // The pin stays where the tab has it; under the pointer the full view's button.
                        .when(row.pinned && !lit, |d| d.child(div().mr(px(7.5)).child(icon("cxPinFilled").size(px(16.)).color(gpui::rgb(0x7c7c7c).into()))))
                        .when(lit, |d| {
                            d.child(
                                div()
                                    .id(SharedString::from(format!("full-{i}")))
                                    .flex_none()
                                    .size(px(28.))
                                    .rounded(px(7.))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .hover(|s| s.bg(gpui::rgb(0x474847)).text_color(gpui::rgb(0xfafbfa)))
                                    .child(icon("expandCorners").size(px(16.)).strokes(1.45))
                                    // Its click is its own: the row's, which it lies on, would
                                    // show the tab beside the chat right after (the web stops it).
                                    .on_click({
                                        let full = choose(full, self.shell.clone());
                                        move |e: &gpui::ClickEvent, window: &mut Window, cx: &mut gpui::App| {
                                            cx.stop_propagation();
                                            full(e, window, cx);
                                        }
                                    }),
                            )
                        })
                        .on_click(choose(side, self.shell.clone()))
                });
                sheet
                    .p(px(TABS_PAD + inset))
                    .child(div().h(px(HEADING)).px(px(9.5)).flex().items_center().text_color(gpui::rgb(0x9b9b9b)).child(cadrega_i18n::t("shell.panel.openTabs")))
                    .children(lines)
                    .into_any_element()
            }
        }
    }
}
