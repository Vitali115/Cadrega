//! The browser's menu, as `CxMenu` draws it (cx.css, BrowserMenu.tsx): the style's menu
//! sheet, rows of 33 (words alone, or with the icon's column), rules between groups, and the
//! zoom row, whose buttons leave the menu open. The sidebar's menus (sidebar/menu.rs) have no
//! such row, hence this one. It opens in a popover over the pages (popover.rs), under the
//! button that opened it, kept inside the window; the shell's window keeps
//! the keyboard and hands it the arrows, Enter and Escape.
use crate::popover::{self, Place};
use crate::kit::assets::icon;
use crate::kit::elements::{separator, surface};
use crate::kit::text::{Type, Typeset};
use crate::kit::Theme;
use gpui::{AnyWindowHandle, App, AppContext, Context, IntoElement, MouseButton, ParentElement, Render, SharedString, Styled, Window, div, prelude::*, px};
use std::rc::Rc;

/// What a row does when chosen.
pub type Action = Rc<dyn Fn(&mut App)>;

pub enum Row {
    /// A command: its label, its icon (none in a menu of words), whether it can be chosen,
    /// whether it leads to a submenu (its chevron).
    Item { label: SharedString, icon: Option<&'static str>, disabled: bool, chevron: bool, action: Action },
    Separator,
    /// The browser's zoom: − 100 % + and the reset, which leave the menu open.
    Zoom { value: f32, enabled: bool, set: Rc<dyn Fn(f32, &mut App)> },
}

impl Row {
    pub fn item(label: impl Into<SharedString>, icon: Option<&'static str>, disabled: bool, action: impl Fn(&mut App) + 'static) -> Row {
        Row::Item { label: label.into(), icon, disabled, chevron: false, action: Rc::new(action) }
    }

    /// A row that leads to a submenu, shown with its chevron.
    pub fn leading(self) -> Row {
        match self {
            Row::Item { label, icon, disabled, action, .. } => Row::Item { label, icon, disabled, chevron: true, action },
            row => row,
        }
    }

    fn height(&self) -> f32 {
        match self {
            Row::Item { .. } => ROW,
            Row::Separator => 1. + 2. * 4.5,
            Row::Zoom { .. } => 35.,
        }
    }

    fn enabled(&self) -> bool {
        matches!(self, Row::Item { disabled: false, .. })
    }
}

/// `.cx-item`'s height and the sheet's padding.
const ROW: f32 = 33.;
const PAD: f32 = 4.5;
/// How far a menu stays from the window's edges (`CxMenu`'s margin).
const MARGIN: f32 = 6.;

/// The browser's zoom steps (BrowserMenu.tsx `ZOOM_LEVELS`).
pub const ZOOM_LEVELS: [f32; 17] = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1., 1.1, 1.25, 1.5, 1.75, 2., 2.5, 3., 4., 5.];

pub fn zoom_step(current: f32, up: bool) -> f32 {
    if up {
        ZOOM_LEVELS.iter().copied().find(|z| *z > current + 0.001).unwrap_or(5.)
    } else {
        ZOOM_LEVELS.iter().rev().copied().find(|z| *z < current - 0.001).unwrap_or(0.25)
    }
}

/// Where a menu opens: under a button, its right edge on the button's (`align="end"`), 2.5
/// below it.
#[derive(Clone, Copy)]
pub enum Anchor {
    Below { x: f32, y: f32, w: f32, h: f32 },
}

pub struct Menu {
    rows: Vec<Row>,
    width: f32,
    /// A menu of words (`.is-plain`): the labels start where the icons would.
    words: bool,
    theme: Theme,
    highlight: Option<usize>,
    /// Told when the menu has gone, by a choice or by itself.
    gone: Rc<dyn Fn(&mut App)>,
}

impl Menu {
    /// Opens a menu over the shell's window (`window`, `size` its size in points).
    pub fn open(
        window: &Window,
        cx: &mut App,
        anchor: Anchor,
        width: f32,
        words: bool,
        rows: Vec<Row>,
        theme: &Theme,
        gone: impl Fn(&mut App) + 'static,
    ) -> Option<AnyWindowHandle> {
        let viewport = window.viewport_size();
        let (vw, vh) = (f32::from(viewport.width), f32::from(viewport.height));
        let height = rows.iter().map(Row::height).sum::<f32>() + 2. * (PAD + theme.menu_sheet.inset());
        let (left, top) = match anchor {
            Anchor::Below { x, y, w, h } => {
                let below = y + h + 2.5;
                // Above the button when there is no room under it and there is above.
                let top = if below + height > vh - MARGIN && y - 2.5 - height >= MARGIN { y - 2.5 - height } else { below };
                (x + w - width, top)
            }
        };
        let left = left.min(vw - width - MARGIN).max(MARGIN).round();
        let top = top.min(vh - height - MARGIN).max(MARGIN).round();
        let place = Place { at: (left, top), size: (width, height), interactive: true, glass: theme.glass.menus.map(|g| g.blur) };
        let radius = theme.menu_sheet.radius;
        let squircle = theme.corners == crate::kit::style::Corners::Squircle;
        let theme = theme.clone();
        popover::open_card(window, place, popover::CARD_PAD, radius, squircle, cx, move |_, cx| cx.new(|_| Menu { rows, width, words, theme, highlight: None, gone: Rc::new(gone) }))
    }

    /// A key the shell's window had while the menu was open: true if the menu took it.
    pub fn key(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let enabled: Vec<usize> = (0..self.rows.len()).filter(|i| self.rows[*i].enabled()).collect();
        let at = self.highlight.and_then(|h| enabled.iter().position(|i| *i == h));
        match key {
            "down" | "up" if !enabled.is_empty() => {
                let n = enabled.len();
                let next = match (at, key) {
                    (None, "down") => 0,
                    (None, _) => n - 1,
                    (Some(i), "down") => (i + 1) % n,
                    (Some(i), _) => (i + n - 1) % n,
                };
                self.highlight = Some(enabled[next]);
                cx.notify();
            }
            "home" | "end" if !enabled.is_empty() => {
                self.highlight = Some(if key == "home" { enabled[0] } else { enabled[enabled.len() - 1] });
                cx.notify();
            }
            "enter" | "space" => {
                if let Some(i) = self.highlight {
                    self.choose(i, window, cx);
                }
            }
            "escape" => self.dismiss(window, cx),
            _ => return false,
        }
        true
    }

    fn choose(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Row::Item { action, disabled: false, .. }) = self.rows.get(i) else { return };
        let action = action.clone();
        self.dismiss(window, cx);
        action(cx);
    }

    /// Closes it from inside, where its own window is in hand.
    pub fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        popover::forget(window.window_handle(), cx);
        window.remove_window();
        (self.gone)(cx);
    }

    fn zoom_row(&self, value: f32, enabled: bool, set: Rc<dyn Fn(f32, &mut App)>, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = &self.theme;
        let ink = &theme.panel;
        let step = |glyph: &'static str, to: f32, can: bool, id: &'static str| {
            let set = set.clone();
            div()
                .id(id)
                .flex()
                .items_center()
                .justify_center()
                .w(px(27.))
                .h_full()
                .text_color(if can { ink.zoom_ink } else { ink.zoom_disabled })
                .when(can, |d| d.hover(|s| s.bg(ink.zoom_ground).text_color(ink.zoom_ink_hover)))
                .child(icon(glyph).size(px(13.)))
                .when(can, |d| {
                    d.on_click(cx.listener(move |menu, _, _, cx| {
                        set(to, cx);
                        menu.set_zoom(to, cx);
                    }))
                })
        };
        let can_out = enabled && value > ZOOM_LEVELS[0] + 0.001;
        let can_in = enabled && value < ZOOM_LEVELS[ZOOM_LEVELS.len() - 1] - 0.001;
        let can_reset = enabled && (value - 1.).abs() >= 0.001;
        let reset = set.clone();
        div()
            .flex()
            .items_center()
            .h(px(35.))
            .pl(px(11.5))
            .pr(px(8.))
            .child(div().flex_1().child(cadrega_i18n::t("shell.menu.zoom")))
            .child(
                surface(&ink.zoom_box, theme.corners)
                    .flex()
                    .items_center()
                    .h(px(29.5))
                    .overflow_hidden()
                    .child(step("minus", zoom_step(value, false), can_out, "zoom-out"))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_center()
                            .w(px(48.5))
                            .h_full()
                            .border_l_1()
                            .border_r_1()
                            .border_color(ink.zoom_rule)
                            .text_color(ink.zoom_value)
                            .child(format!("{}%", (value * 100.).round())),
                    )
                    .child(step("plus", zoom_step(value, true), can_in, "zoom-in")),
            )
            .child(
                div()
                    .id("zoom-reset")
                    .flex()
                    .items_center()
                    .justify_center()
                    .size(px(29.))
                    .ml(px(4.5))
                    .rounded(px(8.))
                    .text_color(if can_reset { ink.reset } else { ink.reset_disabled })
                    .when(can_reset, |d| {
                        d.hover(|s| s.bg(ink.zoom_ground).text_color(ink.reset_hover)).on_click(cx.listener(move |menu, _, _, cx| {
                            reset(1., cx);
                            menu.set_zoom(1., cx);
                        }))
                    })
                    .child(icon("refresh").size(px(16.))),
            )
    }

    fn set_zoom(&mut self, to: f32, cx: &mut Context<Self>) {
        for row in &mut self.rows {
            if let Row::Zoom { value, .. } = row {
                *value = to;
            }
        }
        cx.notify();
    }
}

impl Render for Menu {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = self.theme.clone();
        let words = self.words;
        let mut sheet = surface(&theme.menu_sheet, theme.corners)
            .w(px(self.width))
            .p(px(PAD + theme.menu_sheet.inset()))
            .flex()
            .flex_col()
            .typeset(Type::MENU, theme.font)
            .text_color(theme.menu.text);
        for (i, row) in self.rows.iter().enumerate() {
            sheet = match row {
                Row::Separator => sheet.child(div().px(px(9.)).py(px(4.5)).child(separator(&theme))),
                Row::Zoom { value, enabled, set } => sheet.child(self.zoom_row(*value, *enabled, set.clone(), cx)),
                Row::Item { label, icon: glyph, disabled, chevron, .. } => {
                    let lit = self.highlight == Some(i) && !disabled;
                    // Cut as `.cx-item-label` cuts it, short of the icon and the chevron.
                    let room = self.width - 2. * PAD - if words { 11.5 } else { 9. } - 10. - if glyph.is_some() { 20. + 8.5 } else { 0. } - if *chevron { 8.5 + 8. + 16. } else { 0. };
                    let label = super::ellipsized(window, label, room, Type::MENU, theme.font);
                    sheet.child(
                        div()
                            .id(i)
                            .flex()
                            .flex_none()
                            .items_center()
                            .gap(px(8.5))
                            .h(px(ROW))
                            .pl(px(if words { 11.5 } else { 9. }))
                            .pr(px(10.))
                            .rounded(px(8.))
                            .when(lit, |d| d.bg(theme.menu.hover))
                            // In the browser's view a disabled button is also at 35 % (browser.css).
                            .when(*disabled, |d| d.text_color(theme.menu.disabled).opacity(0.35))
                            .when_some(*glyph, |d, glyph| d.child(icon(glyph).size(px(20.)).strokes(1.75)))
                            .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().child(label))
                            .when(*chevron, |d| d.child(div().ml(px(8.)).child(icon("chevronRight").size(px(16.)).color(theme.panel.reset))))
                            .when(!disabled, |d| {
                                d.on_hover(cx.listener(move |menu, hovered: &bool, _, cx| {
                                    if *hovered {
                                        menu.highlight = Some(i);
                                    } else if menu.highlight == Some(i) {
                                        menu.highlight = None;
                                    }
                                    cx.notify();
                                }))
                                .on_mouse_up(MouseButton::Left, cx.listener(move |menu, _, window, cx| menu.choose(i, window, cx)))
                            }),
                    )
                }
            };
        }
        sheet
    }
}
