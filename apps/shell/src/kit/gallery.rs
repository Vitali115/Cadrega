//! The kit on one window, to look at and to compare with the web build:
//!
//!   cargo run --release -- --kit [text|primitives|theme|icons] [--shot out.png] [--measure]
//!
//! Four pages: the text at every size and weight the chrome uses; the primitives put
//! together as the sidebar, titlebar, menus and tabs put them, in Flat and in Fumé; the
//! theme's colours and surfaces for both styles in both modes; every icon with its name.
//! `--shot` saves the window's picture once it has drawn, and quits. `--measure` prints, as
//! JSON, how wide GPUI sets a list of samples, for scripts/shell/capture-web.mjs to set the
//! same in Chromium and compare.
use super::assets::{icon, icon_names};
use super::css::Mode;
use super::elements::{ButtonKind, IconButton, paint_surface, row, separator, surface};
use super::fonts::{INTER, INTER_DISPLAY, INTER_TRACKED, SYSTEM, Tracking, UiFont};
use super::style::{Corners, StyleDoc};
use super::text::{Type, Typeset};
use super::theme::{Appearance, Surface, Theme};
use gpui::{
    AnyElement, App, Bounds, Context, Div, FontWeight, Hsla, IntoElement, Render, SharedString, TitlebarOptions, Window, WindowBounds,
    WindowOptions, canvas, div, point, prelude::*, px, rgb, size,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Page {
    Text,
    Primitives,
    Theme,
    Icons,
}
const PAGES: [(Page, &str, &str); 4] =
    [(Page::Text, "text", "Text"), (Page::Primitives, "primitives", "Primitives"), (Page::Theme, "theme", "Theme"), (Page::Icons, "icons", "Icons")];

pub struct Gallery {
    page: Page,
    flat: Theme,
    fume: Theme,
    flat_light: Theme,
    fume_light: Theme,
}

/// Opens the gallery at a page (by its name); with a path, saves its picture there and quits.
pub fn open(cx: &mut App, page: Option<&str>, shot: Option<String>, measure: bool) {
    let page = PAGES.iter().find(|p| Some(p.1) == page).map_or(Page::Text, |p| p.0);
    let bounds = Bounds::centered(None, size(px(1640.), px(1000.)), cx);
    cx.open_window(
        WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            titlebar: Some(TitlebarOptions { title: Some("Cadrega · kit".into()), appears_transparent: true, traffic_light_position: Some(point(px(18.), px(18.))) }),
            ..Default::default()
        },
        |window, cx| {
            let appearance = Appearance::default();
            let fume = StyleDoc::certified_one("fume").expect("Fumé is certified");
            let view = cx.new(|_| Gallery {
                page,
                flat: Theme::new(&appearance, StyleDoc::flat(), Mode::Dark),
                fume: Theme::new(&appearance, &fume, Mode::Dark),
                flat_light: Theme::new(&appearance, StyleDoc::flat(), Mode::Light),
                fume_light: Theme::new(&appearance, &fume, Mode::Light),
            });
            if measure {
                println!("{}", measurements(window));
                cx.quit();
            }
            if let Some(path) = shot {
                window
                    .spawn(cx, async move |cx| {
                        // Glyphs and icons are rasterised the first time they are drawn: give them a few frames.
                        cx.background_executor().timer(Duration::from_millis(1500)).await;
                        let _ = cx.update(|window, cx| {
                            if let Ok(RawWindowHandle::AppKit(h)) = window.window_handle().map(|h| h.as_raw()) {
                                eprintln!("shot {path}: {}", crate::shot::window(h.ns_view.as_ptr() as cocoa::base::id, &path));
                            }
                            cx.quit();
                        });
                    })
                    .detach();
            }
            view
        },
    )
    .expect("the gallery's window");
    cx.activate(true);
}

// ── Measuring ───────────────────────────────────────────────────────────────────

/// Text the chrome sets, by kind, and the weights and sizes around them.
fn samples() -> Vec<(&'static str, Type, &'static str)> {
    let mut out = vec![
        ("ROW", Type::ROW, cadrega_i18n::t("shell.sidebar.newChatTitle")),
        ("ROW", Type::ROW, "Kit per la shell nativa"),
        ("ROW", Type::ROW, cadrega_i18n::t("shell.sidebar.noChats")),
        ("SECTION", Type::SECTION, cadrega_i18n::t("shell.sidebar.projects")),
        ("META", Type::META, "cadrega-3 · 12 min fa"),
        ("KEY", Type::KEY, "⌘ N"),
        ("FOOTER", Type::FOOTER, "Connect"),
        ("MENU", Type::MENU, "Nascondi la barra laterale"),
        ("TAB", Type::TAB, "Canvas — Untitled"),
        ("CARD_TITLE", Type::CARD_TITLE, "Kit per la shell nativa"),
        ("BODY", Type::BODY, cadrega_i18n::t("shell.composer.planBuildForSkillsFor")),
        ("BRAND", Type::BRAND, "Cadrega"),
    ];
    for (name, weight) in [("w500", 500.), ("w600", 600.)] {
        out.push((name, Type { weight: FontWeight(weight), ..Type::ROW }, "Hamburgefonstiv AVATAR Wave"));
    }
    for (name, size) in [("s12.5", 12.5), ("s15", 15.), ("s18", 18.), ("s24", 24.), ("s32", 32.)] {
        out.push((name, Type { size, ..Type::ROW }, "Hamburgefonstiv AVATAR Wave"));
    }
    out
}

/// Each sample's width as GPUI sets it: [{ kind, size, weight, tracking, text, width }].
fn measurements(window: &mut Window) -> String {
    let rows: Vec<serde_json::Value> = samples()
        .into_iter()
        .map(|(kind, t, text)| {
            let font = gpui::Font { family: UiFont::Inter.family(t.tracking), weight: t.weight, ..gpui::font(INTER) };
            let run = gpui::TextRun { len: text.len(), font, color: gpui::black(), background_color: None, underline: None, strikethrough: None };
            let line = window.text_system().shape_line(text.into(), px(t.size), &[run], None);
            let tracking = match t.tracking {
                Tracking::Normal => "normal",
                Tracking::Body => "body",
                Tracking::Display => "display",
            };
            serde_json::json!({ "kind": kind, "size": t.size, "weight": t.weight.0, "tracking": tracking, "text": text, "width": f32::from(line.width) })
        })
        .collect();
    serde_json::to_string_pretty(&rows).unwrap()
}

// ── Pages ───────────────────────────────────────────────────────────────────────

const INK: u32 = 0xdedede;
const QUIET: u32 = 0x8a8a8a;

fn label(text: impl Into<SharedString>) -> Div {
    div().font_family(INTER_TRACKED).text_size(px(12.)).line_height(px(16.)).text_color(rgb(QUIET)).child(text.into())
}
fn heading(text: &'static str) -> Div {
    div().font_family(INTER_TRACKED).text_size(px(13.)).font_weight(FontWeight(600.)).text_color(rgb(INK)).mt(px(14.)).mb(px(8.)).child(text)
}

fn text_page() -> impl IntoElement {
    let kinds = [
        ("ROW", Type::ROW, "Nuova chat · Progetti e Activity"),
        ("SECTION", Type::SECTION, cadrega_i18n::t("shell.sidebar.projects")),
        ("META", Type::META, "cadrega-3 · 12 min fa"),
        ("KEY", Type::KEY, "⌘ N"),
        ("FOOTER", Type::FOOTER, "Connect"),
        ("MENU", Type::MENU, "Rinomina, Fissa, Archivia"),
        ("TAB", Type::TAB, "Canvas — Untitled"),
        ("CARD_TITLE", Type::CARD_TITLE, "Kit per la shell nativa"),
        ("BODY", Type::BODY, "The chrome must look exactly like the web build."),
        ("BRAND", Type::BRAND, "Cadrega"),
    ];
    let mut list = div().flex().flex_col().gap(px(8.));
    for (name, kind, sample) in kinds {
        list = list.child(
            div()
                .flex()
                .items_baseline()
                .gap(px(12.))
                .child(label(format!("Type::{name}  {} {}/{} {}", UiFont::Inter.family(kind.tracking), kind.size, kind.line, kind.weight.0)).w(px(330.)))
                .child(div().typeset(kind, UiFont::Inter).text_color(rgb(0xfcfcfc)).child(sample))
                .child(div().typeset(kind, UiFont::System).text_color(rgb(0x9a9a9a)).child(sample)),
        );
    }
    let mut weights = div().flex().flex_col().gap(px(6.));
    for family in [INTER, INTER_TRACKED, SYSTEM] {
        let mut line = div().flex().items_baseline().gap(px(18.)).child(label(family).w(px(130.)));
        for w in [400., 500., 600.] {
            line = line.child(div().font_family(family).text_size(px(16.)).font_weight(FontWeight(w)).text_color(rgb(0xfcfcfc)).child(format!("Hamburgefonstiv {w}")));
        }
        weights = weights.child(line);
    }
    weights = weights.child(
        div()
            .flex()
            .items_baseline()
            .gap(px(18.))
            .child(label(INTER_DISPLAY).w(px(130.)))
            .child(div().font_family(INTER_DISPLAY).text_size(px(18.)).font_weight(FontWeight(600.)).text_color(rgb(0xfcfcfc)).child("Cadrega 600 · opsz 32 · -0.02em")),
    );
    let mut optical = div().flex().items_baseline().gap(px(16.)).child(label("Inter by size").w(px(130.)));
    for s in [12.5, 13., 15., 16., 18., 24., 32., 48.] {
        optical = optical.child(div().font_family(INTER).text_size(px(s)).text_color(rgb(0xfcfcfc)).child(format!("Ag {s}")));
    }
    div()
        .child(heading("Kinds of text: Inter, and the system font after it (Settings › Appearance)"))
        .child(list)
        .child(heading("Weights and families"))
        .child(weights)
        .child(heading("Optical size, set by CoreText from the size as Chromium's font-optical-sizing: auto"))
        .child(optical)
}

/// The sidebar, titlebar, a menu, a tip and tabs, made of the primitives in one theme. The
/// sidebar holds what the web build shows on a new data folder, to compare the two.
fn primitives(theme: &Theme, name: &'static str) -> impl IntoElement {
    let id = |s: &str| SharedString::from(format!("{name}-{s}"));
    let views = div()
        .flex()
        .items_center()
        .justify_between()
        .h(px(42.))
        .pl(px(4.))
        .pr(px(2.))
        .child(
            div()
                .flex()
                .gap(px(2.))
                .typeset(Type::ROW, theme.font)
                .child(div().px(px(4.)).py(px(1.)).rounded(px(6.)).bg(theme.side.hover).text_color(theme.side.label).child(cadrega_i18n::t("shell.sidebar.projects")))
                .child(div().px(px(4.)).py(px(1.)).text_color(theme.side.muted).child(cadrega_i18n::t("shell.sidebar.activity"))),
        )
        .child(IconButton::new(id("search"), "sidebar/search", ButtonKind::Sidebar, theme).glyph(18.).tooltip(cadrega_i18n::t("common.search"), theme));
    let side = surface(&theme.sidebar_card, theme.corners)
        .w(px(346.))
        .h(px(330.))
        .p(px(10.))
        .flex()
        .flex_col()
        .gap(px(1.))
        .child(
            row(id("new"), theme, true)
                .child(icon("sidebar/newThread").size(px(18.)))
                .child(div().flex_1().child(cadrega_i18n::t("shell.sidebar.newChatTitle")))
                .child(icon("sidebar/imagine").size(px(18.)).color(theme.side.muted)),
        )
        .child(div().h(px(14.)))
        .child(views)
        .child(
            row(id("project"), theme, false)
                .child(icon("sidebar/folderOpen").size(px(18.)))
                .child(div().flex_1().child("ccui-kit"))
                .child(div().typeset(Type::META, theme.font).text_color(theme.side.muted).child("0")),
        )
        .child(div().h(px(37.)).flex().items_center().pl(px(34.)).typeset(Type::ROW, theme.font).text_color(theme.side.section).child(cadrega_i18n::t("shell.sidebar.noChats")))
        .child(row(id("chat"), theme, false).child(div().w(px(18.))).child("Kit per la shell nativa"));
    let titlebar = div()
        .flex()
        .items_center()
        .gap(px(4.))
        .child(div().flex().items_center().gap(px(8.)).w(px(170.)).justify_center().child(div().typeset(Type::BRAND, theme.font).text_color(theme.chrome.ink_strong).child("Cadrega")))
        .child(IconButton::new(id("usage"), "gauge", ButtonKind::Titlebar, theme).tooltip(cadrega_i18n::t("shell.menu.usage"), theme))
        .child(IconButton::new(id("toggle"), "sidebar", ButtonKind::Titlebar, theme).tooltip("Nascondi la barra laterale", theme))
        .child(div().w(px(1.)).h(px(22.)).bg(theme.chrome.edge).mx(px(8.)))
        .child(div().typeset(Type::TAB, theme.font).text_color(theme.tabs.active).child(cadrega_i18n::t("shell.sidebar.newChatTitle")))
        .child(div().typeset(Type::TAB, theme.font).text_color(theme.tabs.idle).ml(px(12.)).child(cadrega_i18n::t("shell.menu.images")))
        .child(div().flex_1())
        .child(IconButton::new(id("panel"), "panelSplit", ButtonKind::Panel, theme))
        .child(IconButton::new(id("tabs"), "tabsBox", ButtonKind::Panel, theme).on(true));
    let menu = surface(&theme.menu_sheet, theme.corners)
        .w(px(250.))
        .p(px(4.5))
        .typeset(Type::MENU, theme.font)
        .text_color(theme.menu.text)
        .child(menu_item("cxPencil", cadrega_i18n::t("shell.sidebar.rename"), Some(theme.menu.hover)))
        .child(menu_item("cxPin", cadrega_i18n::t("shell.sidebar.pin"), None))
        .child(div().px(px(9.)).py(px(4.5)).child(separator(theme)))
        .child(menu_item("cxArchive", cadrega_i18n::t("shell.sidebar.archive"), None));
    let tip = surface(&theme.tip, theme.corners)
        .flex()
        .items_center()
        .min_h(px(34.))
        .px(px(14.))
        .py(px(6.))
        .typeset(Type::MENU, theme.font)
        .text_color(theme.menu.text)
        .child("Nascondi la barra laterale");
    let card = surface(&theme.hover_card, theme.corners)
        .w(px(250.))
        .py(px(5.))
        .typeset(Type::MENU, theme.font)
        .text_color(theme.menu.text)
        .child(div().flex().items_center().min_h(px(36.)).px(px(15.5)).child(div().typeset(Type::CARD_TITLE, theme.font).child("Kit per la shell nativa")))
        .child(div().flex().items_center().gap(px(10.5)).min_h(px(31.)).px(px(15.5)).child(icon("sidebar/folderOpen").size(px(16.))).child("ccui-kit"));
    let tabs = div()
        .flex()
        .items_center()
        .gap(px(4.))
        .h(px(50.))
        .px(px(9.))
        .border_b_1()
        .border_color(theme.tabs.rule)
        .child(tab(theme, "codexCanvas", "Canvas", true))
        .child(tab(theme, "codexFiles", cadrega_i18n::t("shell.palette.files"), false))
        .child(tab(theme, "codexGlobeTab", "github.com", false));
    div()
        .flex()
        .flex_col()
        .gap(px(14.))
        .p(px(14.))
        .bg(theme.chrome.rail)
        .rounded(px(10.))
        .w(px(790.))
        .child(label(name))
        .child(titlebar)
        .child(div().flex().gap(px(14.)).child(side).child(div().flex().flex_col().gap(px(14.)).child(menu).child(tip).child(card)))
        .child(div().bg(theme.bg).child(tabs))
}

// The style's two corners on Fumé's sheet: the arc, and CSS's `corner-shape: squircle`.
fn corners(theme: &Theme) -> impl IntoElement {
    let mut strip = div().flex().items_end().gap(px(24.)).p(px(14.)).rounded(px(10.)).bg(theme.chrome.rail);
    for radius in [12., 24.] {
        for corners in [Corners::Round, Corners::Squircle] {
            let sheet = Surface { radius, ..theme.menu_sheet.clone() };
            strip = strip.child(
                div()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(div().w(px(180.)).h(px(110.)).child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &sheet, corners, w)).size_full()))
                    .child(label(format!("{corners:?} {radius}"))),
            );
        }
    }
    strip
}

fn menu_item(glyph: &'static str, text: &'static str, hover: Option<Hsla>) -> impl IntoElement {
    // `.cx-item .cx-item-icon *` sets every stroke of a menu's icons to 1.75.
    div()
        .flex()
        .items_center()
        .gap(px(8.5))
        .h(px(33.))
        .pl(px(9.))
        .pr(px(10.))
        .rounded(px(8.))
        .when_some(hover, |d, c| d.bg(c))
        .child(icon(glyph).size(px(20.)).strokes(1.75))
        .child(text)
}

fn tab(theme: &Theme, glyph: &'static str, text: &'static str, active: bool) -> AnyElement {
    let body = div()
        .flex()
        .items_center()
        .gap(px(8.))
        .w(px(170.))
        .h(px(37.))
        .pl(px(13.))
        .pr(px(8.))
        .typeset(Type::TAB, theme.font)
        .text_color(if active { theme.tabs.active } else { theme.tabs.idle })
        .child(icon(glyph).size(px(16.)).color(if active { theme.tabs.active } else { theme.tabs.icon }))
        .child(text);
    if active { surface(&theme.tab, theme.corners).child(body).into_any_element() } else { body.into_any_element() }
}

fn swatches(theme: &Theme, name: &'static str) -> impl IntoElement {
    let colours: Vec<(&str, Hsla)> = vec![
        ("bg", theme.bg),
        ("sidebar", theme.sidebar),
        ("raised", theme.raised),
        ("hover", theme.hover),
        ("border", theme.border),
        ("border_strong", theme.border_strong),
        ("text", theme.text),
        ("muted", theme.muted),
        ("faint", theme.faint),
        ("accent", theme.accent),
        ("side.fg", theme.side.fg),
        ("side.idle", theme.side.idle),
        ("side.muted", theme.side.muted),
        ("side.section", theme.side.section),
        ("side.hover", theme.side.hover),
        ("side.icon", theme.side.icon),
        ("side.ring", theme.side.ring),
        ("chrome.rail", theme.chrome.rail),
        ("chrome.edge", theme.chrome.edge),
        ("chrome.ink", theme.chrome.ink),
        ("chrome.ink_strong", theme.chrome.ink_strong),
        ("chrome.button_hover", theme.chrome.button_hover),
        ("menu.text", theme.menu.text),
        ("menu.hover", theme.menu.hover),
        ("tabs.idle", theme.tabs.idle),
        ("tabs.rule", theme.tabs.rule),
        ("divider", theme.divider.color),
    ];
    let surfaces: Vec<(&str, &Surface)> = vec![
        ("sidebar_card", &theme.sidebar_card),
        ("selected_row", &theme.selected_row),
        ("menu_sheet", &theme.menu_sheet),
        ("tip", &theme.tip),
        ("hover_card", &theme.hover_card),
        ("tab", &theme.tab),
    ];
    let mut grid = div().flex().flex_wrap().gap(px(4.));
    for (n, c) in colours {
        grid = grid.child(
            div()
                .w(px(84.))
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(div().h(px(20.)).rounded(px(4.)).border_1().border_color(rgb(0x3a3a3a)).bg(c))
                .child(label(n).text_size(px(10.)).line_height(px(12.)).text_color(theme.muted))
                .child(label(hex(c)).text_size(px(10.)).line_height(px(12.)).text_color(theme.muted)),
        );
    }
    let mut row_of_surfaces = div().flex().gap(px(12.)).mt(px(10.));
    for (n, s) in surfaces {
        let s = Surface { radius: s.radius.min(14.), ..s.clone() };
        let corners = theme.corners;
        row_of_surfaces = row_of_surfaces.child(
            div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(div().w(px(100.)).h(px(50.)).child(canvas(|_, _, _| (), move |b, _, w, _| paint_surface(b, &s, corners, w)).size_full()))
                .child(label(n).text_size(px(10.)).line_height(px(12.)).text_color(theme.muted)),
        );
    }
    div().flex().flex_col().w(px(790.)).p(px(12.)).rounded(px(10.)).bg(theme.bg).child(label(name).text_color(theme.text).mb(px(6.))).child(grid).child(row_of_surfaces)
}

fn icons_page(theme: &Theme) -> impl IntoElement {
    let mut page = div().flex().flex_col();
    for (folder, title) in [("", "icon(name): Icon (icons.ts, codexIcons.ts)"), ("sidebar", "icon(\"sidebar/…\"): SideIcon"), ("spazio", "icon(\"spazio/…\"): SpIcon")] {
        let mut grid = div().flex().flex_wrap().gap_x(px(2.)).gap_y(px(5.));
        for name in icon_names(folder) {
            let path = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
            grid = grid.child(
                div()
                    .w(px(84.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(2.))
                    .child(icon(&path).size(px(18.)).color(theme.text))
                    .child(div().w_full().text_center().overflow_hidden().whitespace_nowrap().text_ellipsis().font_family(INTER_TRACKED).text_size(px(9.)).line_height(px(11.)).text_color(rgb(QUIET)).child(name)),
            );
        }
        page = page.child(heading(title)).child(grid);
    }
    page
}

fn hex(c: Hsla) -> String {
    let rgba = gpui::Rgba::from(c);
    let byte = |v: f32| (v * 255.).round() as u8;
    let mut out = format!("#{:02x}{:02x}{:02x}", byte(rgba.r), byte(rgba.g), byte(rgba.b));
    if rgba.a < 0.999 {
        out.push_str(&format!(" {:.0}%", rgba.a * 100.));
    }
    out
}

impl Render for Gallery {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut tabs = div().flex().gap(px(4.));
        for (page, id, title) in PAGES {
            let on = self.page == page;
            tabs = tabs.child(
                div()
                    .id(id)
                    .px(px(12.))
                    .h(px(28.))
                    .flex()
                    .items_center()
                    .rounded(px(7.))
                    .typeset(Type::MENU, UiFont::Inter)
                    .text_color(if on { rgb(0xfafbfa) } else { rgb(0x989898) })
                    .when(on, |d| d.bg(rgb(0x262626)))
                    .hover(|s| s.text_color(rgb(0xfafbfa)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.page = page;
                        cx.notify();
                    }))
                    .child(title),
            );
        }
        let body = match self.page {
            Page::Text => text_page().into_any_element(),
            Page::Primitives => div()
                .flex()
                .flex_col()
                .gap(px(14.))
                .child(div().flex().gap(px(14.)).child(primitives(&self.flat, "Flat · dark")).child(primitives(&self.fume, "Fumé · dark")))
                .child(corners(&self.fume))
                .into_any_element(),
            Page::Theme => div()
                .flex()
                .flex_col()
                .gap(px(12.))
                .child(div().flex().gap(px(12.)).child(swatches(&self.flat, "Flat · dark")).child(swatches(&self.fume, "Fumé · dark")))
                .child(div().flex().gap(px(12.)).child(swatches(&self.flat_light, "Flat · light")).child(swatches(&self.fume_light, "Fumé · light")))
                .into_any_element(),
            Page::Icons => icons_page(&self.flat).into_any_element(),
        };
        div()
            .id("gallery")
            .size_full()
            .overflow_y_scroll()
            .bg(rgb(0x0e0e0e))
            .text_color(rgb(INK))
            .px(px(20.))
            .pt(px(12.))
            .pb(px(20.))
            .child(div().flex().justify_center().mb(px(8.)).child(tabs))
            .child(body)
    }
}
