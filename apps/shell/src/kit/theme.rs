//! The chrome's colours and shapes, from data: Settings › Appearance (light or dark, the
//! font, the colour theme of each mode) and the style in use (docs/stili.md).
//!
//! The web build gets them from a cascade: each rule reads the style's custom property
//! and falls back on the stylesheet's own value (`var(--s-menu-bg, var(--s-panel-bg,
//! #1d1d1d))`), the light theme mirrors every dark literal (generate-light-theme.mjs) unless
//! a rule says otherwise, and the colour theme then repaints every literal of every sheet
//! (chromeTheme.ts). Here each value the chrome needs is one such declaration, written
//! below as it is in the stylesheet it comes from, and evaluated the same way; what comes
//! out is GPUI's types. With Flat and Cadrega's own colours nothing is set and nothing is
//! repainted: the stylesheets' values, as the web build draws them.
use super::css::{self, ChromeTheme, Mapping, Mode, Paint, Shadow, mirror_sheet, theme_value};
use super::fonts::UiFont;
pub use super::composer_ink::ComposerInk;
pub use super::panel_theme::{BarInk, PanelInk};
pub use super::overlay_ink::OverlayInk;
use super::style::{Corners, Selection, Shapes, StyleDoc, Views, sheet_vars};
use gpui::Hsla;
use serde::Deserialize;
use std::collections::BTreeMap;

/// Settings › Appearance as the core keeps it (contracts `appearanceSchema`), the parts the
/// chrome draws with. Missing fields take the schema's defaults.
#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct Appearance {
    pub language: Option<String>,
    /// "dark", "light" or "system".
    pub theme: String,
    pub font: UiFont,
    pub themes: Themes,
    pub sidebar: Glass,
    pub center: Glass,
    pub panels: Glass,
    pub menus: Glass,
}
#[derive(Clone, Debug, Deserialize)]
pub struct Themes {
    pub dark: ChromeTheme,
    pub light: ChromeTheme,
}
/// A glass surface: whether the window's blur shows through, and how much (0 to 100).
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Glass {
    pub enabled: bool,
    pub intensity: f32,
}
#[cfg(test)]
impl Appearance {
    /// Original palette for assertions against the unmodified stylesheets.
    pub(crate) fn cadrega() -> Self {
        let mut appearance = Self::default();
        appearance.themes.dark = ChromeTheme::cadrega(Mode::Dark);
        appearance
    }
}
impl Default for Appearance {
    fn default() -> Self {
        let glass = |enabled, intensity| Glass { enabled, intensity };
        Self {
            language: None,
            theme: "dark".into(),
            font: UiFont::Inter,
            themes: Themes {
                dark: ChromeTheme { preset: "cadrega-dark-pro".into(), surface: "#0a0a0a".into(), ..ChromeTheme::cadrega(Mode::Dark) },
                light: ChromeTheme::cadrega(Mode::Light),
            },
            sidebar: glass(false, 40.),
            center: glass(false, 40.),
            panels: glass(false, 40.),
            menus: glass(true, 50.),
        }
    }
}

impl Appearance {
    /// The mode on screen: "system" follows the window's appearance.
    pub fn mode(&self, system_dark: bool) -> Mode {
        match self.theme.as_str() {
            "light" => Mode::Light,
            "system" if !system_dark => Mode::Light,
            _ => Mode::Dark,
        }
    }
}

// ── Declarations ────────────────────────────────────────────────────────────────

/// What a declaration is in the light theme.
#[derive(Clone, Copy)]
pub(super) enum Light {
    /// The generated light theme's: the same declaration, its literal mirrored.
    Mirror,
    /// A light rule of its own, with the same custom properties before this literal.
    Chain(&'static str),
    /// A light rule that replaces the declaration, custom properties and all.
    Is(&'static str),
    /// No light rule: the dark one stands (chrome.css is not mirrored).
    Same,
}

/// One declaration of the stylesheets: its property, the custom properties it reads in
/// order, and the literal it falls back on.
#[derive(Clone, Copy)]
pub(super) struct Decl {
    property: &'static str,
    vars: &'static [&'static str],
    dark: &'static str,
    light: Light,
}
pub(super) const fn decl(property: &'static str, vars: &'static [&'static str], dark: &'static str, light: Light) -> Decl {
    Decl { property, vars, dark, light }
}

/// The stylesheets' own custom properties that the chrome's declarations read through.
fn token(name: &str) -> Option<Decl> {
    use Light::*;
    let d = |dark, light| Some(decl("", &[], dark, light));
    match name {
        // design.css :root, mirrored; the tools' boxes as theme.css gives them in the light.
        "--bg" => d("#141414", Mirror),
        "--sidebar" => d("#161616", Mirror),
        "--raised" => d("#1d1d1d", Mirror),
        "--hover" => d("#222", Mirror),
        "--border" => d("#242424", Mirror),
        "--border-strong" => d("#303030", Mirror),
        "--text" => d("#dedede", Mirror),
        "--muted" => d("#969696", Mirror),
        "--faint" => d("#656565", Mirror),
        "--tool-fill" => d("#1d1d1d", Is("#f0f0f0")),
        "--tool-fill-hover" => d("#292929", Is("#e4e4e4")),
        "--tool-edge" => d("#303030", Is("#dddddd")),
        "--tool-hover" => d("rgba(255, 255, 255, 0.07)", Is("rgba(0, 0, 0, 0.05)")),
        "--tool-rule" => d("#303030", Is("#dddddd")),
        // sidebar.css #sidebar, mirrored.
        "--sb-fg" => d("#fcfcfc", Mirror),
        "--sb-fg-label" => d("rgba(252, 252, 252, 0.95)", Mirror),
        "--sb-fg-idle" => d("rgba(252, 252, 252, 0.89)", Mirror),
        "--sb-muted" => d("rgba(252, 252, 252, 0.58)", Mirror),
        "--sb-section" => d("rgba(252, 252, 252, 0.336)", Mirror),
        "--sb-hover" => d("rgba(252, 252, 252, 0.039)", Mirror),
        "--sb-selected" => d("rgba(252, 252, 252, 0.026)", Mirror),
        "--sb-border" => d("rgba(252, 252, 252, 0.072)", Mirror),
        "--sb-ring" => d("rgba(51, 134, 214, 0.63)", Mirror),
        // chrome.css #shell, with its own light rule.
        "--rail" | "--main" => Some(decl("", &["--s-page-solid"], "#141414", Chain("#f9f9f9"))),
        "--card" => Some(decl("", &["--s-sidebar-solid", "--s-frame-solid"], "#161616", Chain("#f7f7f7"))),
        "--edge" => Some(decl("", &["--s-frame-edge"], "#303030", Chain("#dddddd"))),
        "--sq" => Some(decl("", &["--s-tab-solid"], "#1d1d1d", Chain("#f0f0f0"))),
        "--sq-edge" => d("#303030", Is("#dddddd")),
        "--ink" => d("#a2a3a3", Is("#5f5f5f")),
        "--ink-strong" => d("#fcfcfc", Is("#1f1f1f")),
        _ => None,
    }
}

/// The values of one window: the style's custom properties in a mode, and the colour theme.
pub(super) struct Cascade {
    mode: Mode,
    vars: BTreeMap<String, String>,
    mapping: Option<Mapping>,
}

impl Cascade {
    /// A declaration's value as CSS text: the first custom property that has one, else the
    /// literal of the rule that applies in this mode; its colours in the colour theme.
    pub(super) fn text(&self, d: Decl) -> String {
        let (vars, literal) = match (self.mode, d.light) {
            (Mode::Dark, _) | (Mode::Light, Light::Same) => (d.vars, d.dark.to_string()),
            (Mode::Light, Light::Mirror) => (d.vars, mirror_sheet(d.dark, d.property)),
            (Mode::Light, Light::Chain(l)) => (d.vars, l.to_string()),
            (Mode::Light, Light::Is(l)) => (&[][..], l.to_string()),
        };
        self.lookup(vars).unwrap_or_else(|| self.expand(&self.paint(&literal, if d.property.is_empty() { "color" } else { d.property })))
    }
    /// A literal with the stylesheets' own custom properties in it (`inset 0 0 0 1px
    /// var(--tool-edge)`), each read as `var()` reads it: its value, else its fallback.
    fn expand(&self, text: &str) -> String {
        let Some(at) = text.find("var(") else { return text.to_string() };
        let inner = &text[at + 4..];
        let mut depth = 1;
        let Some(end) = inner.char_indices().find_map(|(i, c)| {
            depth += match c {
                '(' => 1,
                ')' => -1,
                _ => 0,
            };
            (depth == 0).then_some(i)
        }) else {
            return text.to_string();
        };
        let (name, fallback) = inner[..end].split_once(',').map_or((inner[..end].trim(), None), |(n, f)| (n.trim(), Some(f.trim())));
        let value = self.lookup(&[name]).or_else(|| fallback.map(|f| self.expand(f))).unwrap_or_default();
        format!("{}{}{}", &text[..at], value, self.expand(&inner[end + 1..]))
    }
    /// The first of these custom properties that has a value: the style's, or the stylesheet's own.
    fn lookup(&self, names: &[&str]) -> Option<String> {
        names.iter().find_map(|name| match self.vars.get(*name) {
            // The style's sheet is repainted like the others, property by property.
            Some(value) => Some(self.paint(value, name)),
            None => token(name).map(|own| self.text(own)),
        })
    }
    fn paint(&self, value: &str, property: &str) -> String {
        match &self.mapping {
            Some(m) => theme_value(value, property, m),
            None => value.to_string(),
        }
    }
    pub(super) fn color(&self, d: Decl) -> Hsla {
        let text = self.text(d);
        css::color(&text).or_else(|| css::paint(&text).map(|p| p.solid())).unwrap_or_else(|| unread(&text))
    }
    /// A custom property by name, as `var(--name)` reads it.
    pub(super) fn var(&self, name: &str) -> Hsla {
        let Some(text) = self.lookup(&[name]) else { return unread(&format!("{name} has no value")) };
        css::color(&text).or_else(|| css::paint(&text).map(|p| p.solid())).unwrap_or_else(|| unread(&text))
    }
    pub(super) fn surface(&self, s: SurfaceDecl) -> Surface {
        let bg = self.text(s.bg);
        Surface {
            fill: css::paint(&bg).unwrap_or(Paint::Solid(Hsla::transparent_black())),
            rim: css::rim(&bg),
            border: s.border.and_then(|b| css::border(&self.text(b))),
            edge: s.edge.and_then(|e| css::color(&self.text(e))).filter(|c| c.a > 0.),
            shadows: s.shadow.map(|d| css::shadows(&self.text(d))).unwrap_or_default(),
            radius: css::px(&self.text(s.radius)).unwrap_or(0.),
        }
    }
}

/// A member of a style family as its rule paints it.
#[derive(Clone, Copy)]
pub(super) struct SurfaceDecl {
    pub bg: Decl,
    pub border: Option<Decl>,
    /// A rim drawn as a `border-color` on a transparent border the member always has.
    pub edge: Option<Decl>,
    pub shadow: Option<Decl>,
    pub radius: Decl,
}

// ── The theme ───────────────────────────────────────────────────────────────────

/// A surface: what fills it, its rim, its shadows and its corners.
#[derive(Clone, Debug, PartialEq)]
pub struct Surface {
    pub fill: Paint,
    /// A rim that catches the light: a gradient drawn one pixel round the fill.
    pub rim: Option<Paint>,
    /// A plain border, its width and colour.
    pub border: Option<(f32, Hsla)>,
    /// A rim given as the colour of a border that is always there (tabs).
    pub edge: Option<Hsla>,
    /// Outer shadows and inner ones (`inset`), in the order CSS lists them.
    pub shadows: Vec<Shadow>,
    pub radius: f32,
}

impl Surface {
    /// How far its border, or the rim drawn in a border's place, sets what is inside it in.
    pub fn inset(&self) -> f32 {
        match (self.border, &self.rim) {
            (Some((w, _)), _) => w,
            (None, Some(_)) => 1.,
            (None, None) => 0.,
        }
    }
}

/// What is written on the sidebar (sidebar.css `#sidebar`).
#[derive(Clone, Debug, PartialEq)]
pub struct SidebarInk {
    /// A row under the pointer, the chosen row, labels.
    pub fg: Hsla,
    pub label: Hsla,
    /// Rows at rest.
    pub idle: Hsla,
    pub muted: Hsla,
    /// Section labels ("Projects").
    pub section: Hsla,
    /// A row's ground under the pointer.
    pub hover: Hsla,
    pub border: Hsla,
    /// The focus ring.
    pub ring: Hsla,
    /// An icon button at rest and under the pointer (`.sb-icon-button`).
    pub icon: Hsla,
    pub icon_hover: Hsla,
}

/// The titlebar and the frame round the sidebar (chrome.css `#shell`).
#[derive(Clone, Debug, PartialEq)]
pub struct ChromeInk {
    /// Behind the sidebar's card and under the titlebar.
    pub rail: Hsla,
    /// The rounded surface's edge and the rule between sidebar and chat.
    pub edge: Hsla,
    /// The titlebar's icons at rest, and under the pointer.
    pub ink: Hsla,
    pub ink_strong: Hsla,
    /// A titlebar button's ground under the pointer (`.cc-tbtn:hover`).
    pub button_hover: Hsla,
    /// The rail's squares: under the pointer and chosen, and the chosen one's ring.
    pub square: Hsla,
    pub square_edge: Hsla,
}

/// What is written in menus and tips (cx.css).
#[derive(Clone, Debug, PartialEq)]
pub struct MenuInk {
    pub text: Hsla,
    /// An item under the pointer or open.
    pub hover: Hsla,
    pub disabled: Hsla,
    /// A shortcut's key in a tip.
    pub key: Hsla,
}

/// The tab strip (design.css `.tools-header`, `.tool-tab`).
#[derive(Clone, Debug, PartialEq)]
pub struct TabInk {
    /// A tab at rest, and the one in front or under the pointer.
    pub idle: Hsla,
    pub active: Hsla,
    /// A tab's icon at rest.
    pub icon: Hsla,
    /// The strip's lower rule.
    pub rule: Hsla,
}

/// A rule between things: its colour and the light under it (`--s-divider-*`).
#[derive(Clone, Debug, PartialEq)]
pub struct Divider {
    pub color: Hsla,
    /// A one-pixel highlight below the rule, when the line material has light.
    pub light: Option<Hsla>,
}

/// The chat's header (design.css `.pane-header`, runtime.css `.pane-title-*`,
/// workspace-panel.css `.chat-actions`).
#[derive(Clone, Debug, PartialEq)]
pub struct HeaderInk {
    /// The title, and the project's folder before it.
    pub title: Hsla,
    pub project: Hsla,
    /// The chat's controls at rest, under the pointer or open, and their ground then.
    pub button: Hsla,
    pub button_hover: Hsla,
    pub button_ground: Hsla,
    /// The hairline before the tabs' box.
    pub sep: Hsla,
}

/// The sidebar's footer (sidebar.css `.sb-footer`, chrome.css `.cc-card .sb-footer`) and
/// what is in it: Immagini (`.sb-images`) and Connect (`.sb-connect`, of the button family).
#[derive(Clone, Debug, PartialEq)]
pub struct FooterInk {
    /// Its own ground, over what scrolls under it, and the rule over it with the line's light.
    pub ground: Hsla,
    pub rule: Hsla,
    pub light: Option<Hsla>,
    pub connect: Surface,
    /// Connect under the pointer: the family's lifted fill, or a veil of its ink.
    pub connect_hover: Paint,
}

/// Settings › Appearance's glass (appearance.ts, theme.css, chrome.css). A region with glass
/// keeps its own colour at a part of its opacity over the window's material, the desktop
/// blurred behind the window; menus, cards and tips keep their tint over the app beneath
/// them, blurred. Intensity 0 is nearly solid, 100 mostly what is behind.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GlassInk {
    /// Some region shows the desktop: the window is translucent, backed by the system's
    /// material, and every region paints its own ground (`body.is-translucent`).
    pub translucent: bool,
    /// The part of its colour each region keeps (`--glass-*-fill`), where it has glass.
    pub sidebar: Option<f32>,
    pub center: Option<f32>,
    pub panels: Option<f32>,
    /// Menus, cards and tips: their tint, the part of it they keep, and how far what is
    /// beneath them is blurred, in CSS pixels (`--glass-menus-fill`, `--glass-menus-blur`).
    pub menus: Option<MenuGlass>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MenuGlass {
    pub tint: Hsla,
    pub fill: f32,
    pub blur: f32,
}

impl GlassInk {
    /// As `applyAppearance` writes it, on a window that can show glass (macOS).
    fn new(appearance: &Appearance, tint: Hsla) -> Self {
        let region = |g: &Glass| g.enabled.then(|| (95. - 60. * g.intensity / 100.).round() / 100.);
        let (sidebar, center, panels) = (region(&appearance.sidebar), region(&appearance.center), region(&appearance.panels));
        let t = appearance.menus.intensity / 100.;
        let menus = appearance.menus.enabled.then(|| MenuGlass { tint, fill: (96. - 24. * t).round() / 100., blur: (8. + 32. * t).round() });
        Self { translucent: sidebar.is_some() || center.is_some() || panels.is_some(), sidebar, center, panels, menus }
    }
}

/// Colours of marks, and inks the theme leaves to their stylesheets (sidebar.css, chrome.css,
/// cx.css, bots.css, pull-requests.css), through the same cascade: the light theme mirrors
/// them as its generator does, or a light rule of their own, and a colour theme repaints
/// them as it repaints every literal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MarkInk {
    /// A state's dot and Pending (`tone-amber`), a failure's (`tone-red`), a plain dot.
    pub amber: Hsla,
    pub red: Hsla,
    pub dot: Hsla,
    /// The run indicator's dots, and a still square's.
    pub run: Hsla,
    pub still: Hsla,
    pub still_red: Hsla,
    pub still_stopped: Hsla,
    /// Pull requests: the glyph's grey, merged, closed, and the checks' dot.
    pub pr_grey: Hsla,
    pub pr_purple: Hsla,
    pub pr_red: Hsla,
    pub pr_green: Hsla,
    pub pr_yellow: Hsla,
    /// A Bot at work, a Bot that said something unread.
    pub live: Hsla,
    pub unread: Hsla,
    /// A pinned row's project (`.sb-project-suffix`), Show more (`.sb-more-button`), a key's ground.
    pub suffix: Hsla,
    pub more: Hsla,
    pub key: Hsla,
    /// A hover card's icons, its dim text (`.cc-hc-env`, `.cc-hc-time`), a row
    /// under the pointer (`.cc-hc-act:hover`).
    pub card_icon: Hsla,
    pub card_dim: Hsla,
    pub card_hover: Hsla,
    /// A menu's check, its shortcut and its submenu's chevron (cx.css).
    pub menu_check: Hsla,
    pub menu_shortcut: Hsla,
    pub menu_chevron: Hsla,
}

impl MarkInk {
    fn new(c: &Cascade) -> Self {
        use Light::*;
        let m = |dark: &'static str| c.color(decl("color", &[], dark, Mirror));
        Self {
            amber: m("rgba(252, 211, 77, 0.9)"),
            red: m("rgba(248, 113, 113, 0.9)"),
            dot: m("rgba(252, 252, 252, 0.3)"),
            run: m("#dddddd"),
            still: m("rgba(252, 252, 252, 0.42)"),
            still_red: m("rgba(248, 113, 113, 0.95)"),
            still_stopped: m("rgba(252, 252, 252, 0.26)"),
            pr_grey: m("rgba(252, 252, 252, 0.58)"),
            pr_purple: m("#ad7bf9"),
            pr_red: m("#ff6764"),
            pr_green: m("#40c977"),
            pr_yellow: m("#ffd240"),
            live: m("#05c166"),
            unread: m("#3c94fc"),
            suffix: m("rgba(252, 252, 252, 0.22)"),
            more: m("rgba(252, 252, 252, 0.458)"),
            key: c.color(decl("background", &[], "rgba(252, 252, 252, 0.04)", Mirror)),
            card_icon: c.color(decl("color", &[], "rgba(250, 250, 250, 0.86)", Is("rgba(31, 31, 31, 0.8)"))),
            card_dim: c.color(decl("color", &[], "rgba(250, 250, 250, 0.55)", Is("rgba(31, 31, 31, 0.5)"))),
            card_hover: c.color(decl("background", &[], "rgba(255, 255, 255, 0.07)", Is("rgba(0, 0, 0, 0.05)"))),
            menu_check: m("#459cff"),
            menu_shortcut: m("#9b9b9b"),
            menu_chevron: m("#7c7c7c"),
        }
    }
}

/// The deck's tones (Projects' «Il mazzo», r9-sidebar/toni.css; the rule in
/// toni-contratto.md): each is the sidebar's ink mixed into the
/// ground that is really under its rows (the sidebar's card: `sidebar_card`) by a fixed share, so
/// the hierarchy holds on any ground: the original the farthest from the ground, the fork a step
/// under, a selected fork never past the original, the seam the ground itself. In the light the
/// same shares go down from a light ground. Over glass there is no one ground: each tone is a veil
/// of the ink at its share, the same step over whatever shows through.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct DeckInk {
    /// The original, the top of the deck: at rest, under the pointer, in front; its 1 px light on
    /// the top edge, and under the pointer.
    pub top: Hsla,
    pub top_hover: Hsla,
    pub top_sel: Hsla,
    pub top_light: Hsla,
    pub top_light_hover: Hsla,
    /// A fork, a card lower in the deck.
    pub fork: Hsla,
    pub fork_hover: Hsla,
    pub fork_sel: Hsla,
    /// Where a card comes out from under the one above it.
    pub seam: Hsla,
    /// A closed deck's edges, from the nearest, and the light lip under each one's seam (brighter
    /// under the pointer).
    pub edge: [Hsla; 3],
    pub lip: [Hsla; 3],
    pub lip_hover: [Hsla; 3],
    /// Inks: the original's title; a fork's title at rest, under the pointer, in front; a fork's
    /// end (numbers, grey glyphs) and its age; an original's «+N» at rest.
    pub ink_top: Hsla,
    pub ink_fork: Hsla,
    pub ink_fork_hover: Hsla,
    pub ink_fork_sel: Hsla,
    pub ink_fork_end: Hsla,
    pub ink_fork_age: Hsla,
    pub ink_count: Hsla,
    /// Activity's second line: the project's name, and the time (not in Richiede input, amber).
    pub ink_project: Hsla,
    pub ink_time: Hsla,
    /// The tones are veils (over glass), not opaque colours: a card tucked under another must not
    /// be painted where it is covered, or the two would add up.
    pub veils: bool,
}

/// The renderer's sidebar stylesheet, whose one block of `--sb-deck-*` declarations is the deck's
/// table of shares (toni-contratto.md): each `color-mix(in srgb, var(--sb-fg) p, …)`. Read here,
/// so the shell and the pages mix by the same numbers and nothing is written twice.
const SIDEBAR_SHEET: &str = include_str!("../../../renderer/src/sidebar.css");

/// The share of the sidebar's ink in a `--sb-deck-*` declaration of the stylesheet: its
/// percentage, 0 for one that is the ground itself, none for a name the sheet does not declare.
pub fn deck_share(name: &str) -> Option<f32> {
    let at = SIDEBAR_SHEET.find(&format!("{name}:"))?;
    let value = SIDEBAR_SHEET[at + name.len() + 1..].split(';').next()?.trim();
    let Some(mix) = value.strip_prefix("color-mix(in srgb, var(--sb-fg) ") else { return value.starts_with("var(").then_some(0.) };
    mix.split('%').next()?.trim().parse::<f32>().ok().map(|p| p / 100.)
}

impl DeckInk {
    pub fn new(ground: Hsla, ink: Hsla, veils: bool) -> Self {
        let share = |name: &str| deck_share(name).unwrap_or_else(|| panic!("sidebar.css declares no {name}"));
        let tone = |name: &str| mix(ground, ink, share(name), veils);
        let alpha = |name: &str| ink.opacity(ink.a * share(name));
        Self {
            top: tone("--sb-deck-top"),
            top_hover: tone("--sb-deck-top-hover"),
            top_sel: tone("--sb-deck-top-sel"),
            top_light: tone("--sb-deck-top-light"),
            top_light_hover: tone("--sb-deck-top-light-hover"),
            fork: tone("--sb-deck-fork"),
            fork_hover: tone("--sb-deck-fork-hover"),
            fork_sel: tone("--sb-deck-fork-sel"),
            seam: tone("--sb-deck-seam"),
            edge: [tone("--sb-deck-edge-1"), tone("--sb-deck-edge-2"), tone("--sb-deck-edge-3")],
            lip: [tone("--sb-deck-lip-1"), tone("--sb-deck-lip-2"), tone("--sb-deck-lip-3")],
            lip_hover: [tone("--sb-deck-lip-1-hover"), tone("--sb-deck-lip-2-hover"), tone("--sb-deck-lip-3-hover")],
            ink_top: alpha("--sb-deck-ink-top"),
            ink_fork: alpha("--sb-deck-ink-fork"),
            ink_fork_hover: alpha("--sb-deck-ink-fork-hover"),
            ink_fork_sel: alpha("--sb-deck-ink-fork-sel"),
            ink_fork_end: alpha("--sb-deck-ink-fork-end"),
            ink_fork_age: alpha("--sb-deck-ink-fork-age"),
            ink_count: alpha("--sb-deck-ink-count"),
            ink_project: alpha("--sb-act-ink-project"),
            ink_time: alpha("--sb-act-ink-time"),
            veils,
        }
    }
}

/// `color-mix(in srgb, ink p, ground)`, opaque; over glass the ink at that share as a veil.
fn mix(ground: Hsla, ink: Hsla, p: f32, veil: bool) -> Hsla {
    if veil {
        return ink.opacity(p);
    }
    let (g, i) = (gpui::Rgba::from(ground), gpui::Rgba::from(ink));
    // In 8-bit channels, as a browser's color-mix serialises: the sheet's hex and these agree.
    let channel = |g: f32, i: f32| ((g + (i - g) * p) * 255.).round() / 255.;
    gpui::Rgba { r: channel(g.r, i.r), g: channel(g.g, i.g), b: channel(g.b, i.b), a: 1. }.into()
}

/// Everything the chrome is painted with, for one mode.
#[derive(Clone, Debug, PartialEq)]
pub struct Theme {
    pub mode: Mode,
    pub font: UiFont,
    /// The style's choices that are not colours.
    pub corners: Corners,
    pub selection: Selection,
    pub views: Views,
    /// The colour theme's accent.
    pub accent: Hsla,
    // design.css :root.
    pub bg: Hsla,
    pub sidebar: Hsla,
    pub raised: Hsla,
    pub hover: Hsla,
    pub border: Hsla,
    pub border_strong: Hsla,
    pub text: Hsla,
    pub muted: Hsla,
    pub faint: Hsla,
    /// An icon button's ground under the pointer and pressed, and its glyph (design.css `.icon-button`).
    pub button_hover: Hsla,
    pub button_active: Hsla,
    pub button_icon: Hsla,
    pub button_icon_hover: Hsla,
    pub side: SidebarInk,
    pub chrome: ChromeInk,
    pub menu: MenuInk,
    pub tabs: TabInk,
    pub divider: Divider,
    pub header: HeaderInk,
    pub footer: FooterInk,
    /// The sidebar's Projects/Activity switch (`.sb-view-switch`, a field) and the pill under
    /// the view in front (`.sb-view-pill`, a button).
    pub switch: Surface,
    pub pill: Surface,
    /// The pill over a Bot's chat (panel.css `.bp-pill`): the style's button (Fumé's rim and
    /// all), else `--bp-elev` ringed with `--bp-ring`; and the tint that fades in under the
    /// pointer (`--bp-hover`).
    pub bot_pill: Surface,
    pub bot_pill_hover: Hsla,
    pub glass: GlassInk,
    pub marks: MarkInk,
    /// The window's grounds where glass makes each region paint its own (chrome.css
    /// `#shell`): the frame round the sidebar and under the titlebar (`--rail`), the main
    /// column (`--main`), and the panel's body when it is solid in the rail layout.
    pub main: Hsla,
    pub panel_ground: Hsla,
    /// The sidebar's ground: its card (chrome.css `.cc-card`), or in the light theme the sidebar's own.
    pub sidebar_card: Surface,
    /// The chosen row in the sidebar (`.sb-row.is-active`).
    pub selected_row: Surface,
    /// Menus (`.cx-menu`), tips (`.tip`) and the sidebar's hover cards (`.cc-hc`).
    pub menu_sheet: Surface,
    pub tip: Surface,
    pub hover_card: Surface,
    /// The floating chat's card (floating-chat.css `.fc-card`), and its ground under the
    /// pointer once reduced to its round button.
    pub floating: Surface,
    pub floating_hover: Surface,
    /// The strip's ground, and the tab in front (`.tool-tab.active`).
    pub tab_bar: Paint,
    pub tab: Surface,
    /// The panel's strip, divider and browser row, and the Panoramica's bar (panel_theme.rs).
    pub panel: PanelInk,
    pub bar: BarInk,
    /// Projects' deck: its cards, seams, edges and inks.
    pub deck: DeckInk,
    /// The chat's composer and its popovers (composer_ink.rs).
    pub composer: ComposerInk,
    /// The window-wide layers drawn natively: ⌘K, the dialogs, the image viewer (overlay_ink.rs).
    pub overlay: OverlayInk,
}

impl Theme {
    /// The window's theme for this appearance and style, in this mode.
    pub fn new(appearance: &Appearance, style: &StyleDoc, mode: Mode) -> Self {
        let chrome_theme = match mode {
            Mode::Dark => &appearance.themes.dark,
            Mode::Light => &appearance.themes.light,
        };
        let c = Cascade { mode, vars: sheet_vars(style, mode), mapping: Mapping::new(mode, chrome_theme) };
        let shapes: &Shapes = &style.shapes;
        use Light::*;
        let panel_shadow = "0 0 0 1px #303030, 0 0 0 1px rgba(255, 255, 255, 0.008) inset, 0 10px 28px rgba(0, 0, 0, 0.34)";
        let theme = Self {
            mode,
            font: appearance.font,
            corners: shapes.corners,
            selection: shapes.selection,
            views: shapes.views,
            accent: css::color(&chrome_theme.accent).unwrap_or(Hsla::transparent_black()),
            bg: c.var("--bg"),
            sidebar: c.var("--sidebar"),
            raised: c.var("--raised"),
            hover: c.var("--hover"),
            border: c.var("--border"),
            border_strong: c.var("--border-strong"),
            text: c.var("--text"),
            muted: c.var("--muted"),
            faint: c.var("--faint"),
            button_hover: c.var("--hover"),
            button_active: c.color(decl("background", &[], "#282828", Mirror)),
            button_icon: c.var("--muted"),
            button_icon_hover: c.color(decl("color", &[], "#ddd", Mirror)),
            side: SidebarInk {
                fg: c.var("--sb-fg"),
                label: c.var("--sb-fg-label"),
                idle: c.var("--sb-fg-idle"),
                muted: c.var("--sb-muted"),
                section: c.var("--sb-section"),
                hover: c.var("--sb-hover"),
                border: c.var("--sb-border"),
                ring: c.var("--sb-ring"),
                icon: c.color(decl("color", &[], "rgba(252, 252, 252, 0.348)", Mirror)),
                icon_hover: c.color(decl("color", &[], "rgba(252, 252, 252, 0.82)", Mirror)),
            },
            chrome: ChromeInk {
                rail: c.var("--rail"),
                edge: c.var("--edge"),
                ink: c.var("--ink"),
                ink_strong: c.var("--ink-strong"),
                button_hover: c.color(decl("background", &[], "rgba(255, 255, 255, 0.06)", Is("rgba(0, 0, 0, 0.05)"))),
                square: c.var("--sq"),
                square_edge: c.var("--sq-edge"),
            },
            menu: MenuInk {
                text: c.color(decl("color", &[], "#fafbfa", Mirror)),
                hover: c.color(decl("background", &[], "#292929", Mirror)),
                disabled: c.color(decl("color", &[], "rgba(250, 251, 250, 0.4)", Mirror)),
                key: c.color(decl("background", &[], "#575757", Mirror)),
            },
            tabs: TabInk {
                idle: c.color(decl("color", &[], "#989898", Mirror)),
                active: c.color(decl("color", &[], "#fafbfa", Mirror)),
                icon: c.color(decl("color", &[], "#969796", Mirror)),
                rule: c.color(decl("border-bottom", &["--s-divider-color"], "#282928", Mirror)),
            },
            header: HeaderInk {
                title: c.color(decl("color", &[], "#959595", Is("#6a6a6a"))),
                project: c.color(decl("color", &["--ink-muted"], "#9b9b9b", Is("#707070"))),
                button: c.color(decl("color", &[], "#989898", Is("#676767"))),
                button_hover: c.color(decl("color", &[], "#a8a8a8", Is("#575757"))),
                button_ground: c.color(decl("background", &[], "#303130", Is("#dcdddc"))),
                sep: c.color(decl("background", &[], "#333333", Is("#dadada"))),
            },
            footer: FooterInk {
                ground: c.var("--card"),
                rule: c.color(decl("border-top", &["--s-divider-color", "--sb-border"], "transparent", Same)),
                light: css::shadows(&c.text(decl("box-shadow", &["--s-divider-inset"], "none", Same))).first().map(|s| s.color),
                connect: c.surface(SurfaceDecl {
                    bg: decl("background", &["--s-button-bg"], "transparent", Same),
                    border: Some(decl("border", &["--s-button-border"], "1px solid var(--sb-border, rgba(255, 255, 255, 0.12))", Same)),
                    edge: None,
                    shadow: Some(decl("box-shadow", &["--s-button-shadow"], "none", Same)),
                    radius: decl("", &[], "999px", Same),
                }),
                connect_hover: {
                    let text = c.text(decl("background", &["--s-button-bg-hover"], "transparent", Same));
                    css::paint(&text).filter(|_| text != "transparent").unwrap_or(Paint::Solid(c.var("--sb-fg").opacity(0.09)))
                },
            },
            marks: MarkInk::new(&c),
            glass: GlassInk::new(appearance, c.color(decl("background", &["--glass-menu-tint"], "#1d1d1d", Chain("#f0f0f0")))),
            main: c.var("--main"),
            // chrome.css writes the dark one as a literal, the light one as `--main`.
            panel_ground: if mode == Mode::Light { c.var("--main") } else { c.color(decl("background", &[], "#141414", Same)) },
            switch: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "transparent", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-field-shadow"], "none", Same)),
                radius: decl("", &["--s-field-radius"], "0", Same),
            }),
            pill: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg", "--sb-hover"], "transparent", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "none", Same)),
                radius: decl("", &[], "6px", Same),
            }),
            bot_pill: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#1d1d1d", Is("#ffffff")),
                border: Some(decl("border", &["--s-button-border"], "0", Same)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "0 0 0 1px #303030", Is("0 0 0 1px #dddddd"))),
                radius: decl("", &["--s-button-radius"], "9999px", Same),
            }),
            bot_pill_hover: c.color(decl("background", &[], "rgba(245, 245, 245, 0.06)", Is("rgba(28, 28, 28, 0.06)"))),
            divider: Divider {
                color: c.color(decl("background", &["--s-divider-color"], "#303030", Mirror)),
                light: css::shadows(&c.text(decl("box-shadow", &["--s-divider-light"], "none", Same))).first().map(|s| s.color),
            },
            // In the light theme `body.synara-light #sidebar` paints over the card whatever the style.
            sidebar_card: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-sidebar-bg", "--card"], "#161616", Is("#f5f5f5")),
                border: None,
                edge: None,
                shadow: None,
                radius: decl("", &[], "0", Same),
            }),
            selected_row: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-selected-bg", "--sb-selected"], "transparent", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-selected-shadow"], "none", Same)),
                radius: decl("", &[], "8px", Same),
            }),
            menu_sheet: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-menu-bg", "--s-panel-bg"], "#1d1d1d", Mirror),
                border: Some(decl("border", &["--s-menu-border", "--s-panel-border"], "0", Same)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-menu-shadow", "--s-panel-shadow"], panel_shadow, Mirror)),
                radius: decl("", &["--s-menu-radius", "--s-panel-radius"], "12px", Same),
            }),
            tip: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-panel-bg"], "#282928", Mirror),
                border: Some(decl("border", &["--s-panel-border"], "1px solid #323232", Mirror)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-panel-shadow"], "0 4px 14px rgba(0, 0, 0, 0.22)", Mirror)),
                radius: decl("", &["--s-panel-radius"], "9px", Same),
            }),
            hover_card: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-panel-bg"], "#1d1d1d", Is("#f0f0f0")),
                border: Some(decl("border", &["--s-panel-border"], "0", Same)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-panel-shadow"], panel_shadow, Is("0 0 0 1px #dddddd, 0 10px 28px rgba(0, 0, 0, 0.08)"))),
                radius: decl("", &["--s-panel-radius"], "12px", Same),
            }),
            floating: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-floating-bg", "--s-panel-bg"], "#1d1d1d", Chain("#f0f0f0")),
                border: Some(decl("border", &["--s-floating-border", "--s-panel-border"], "0", Same)),
                edge: None,
                shadow: Some(decl(
                    "box-shadow",
                    &["--s-floating-shadow", "--s-panel-shadow"],
                    "0 0 0 1px #303030, inset 0 0 0 1px rgba(255, 255, 255, 0.008), 0 3px 10px rgba(0, 0, 0, 0.22)",
                    Chain("0 0 0 1px #dddddd, inset 0 0 0 1px rgb(0 0 0 / 0.008), 0 3px 10px rgba(0, 0, 0, 0.22)"),
                )),
                radius: decl("", &["--s-floating-radius", "--s-panel-radius"], "25px", Same),
            }),
            floating_hover: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-floating-bg-hover", "--s-panel-bg-hover"], "#292929", Chain("#e4e4e4")),
                border: Some(decl("border", &["--s-floating-border", "--s-panel-border"], "0", Same)),
                edge: None,
                shadow: Some(decl(
                    "box-shadow",
                    &["--s-floating-shadow", "--s-panel-shadow"],
                    "0 0 0 1px #303030, inset 0 0 0 1px rgba(255, 255, 255, 0.008), 0 3px 10px rgba(0, 0, 0, 0.22)",
                    Chain("0 0 0 1px #dddddd, inset 0 0 0 1px rgb(0 0 0 / 0.008), 0 3px 10px rgba(0, 0, 0, 0.22)"),
                )),
                radius: decl("", &["--s-floating-radius", "--s-panel-radius"], "25px", Same),
            }),
            tab_bar:css::paint(&c.text(decl("background", &["--s-tabbar-bg"], "transparent", Same))).unwrap_or(Paint::Solid(Hsla::transparent_black())),
            tab: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-tab-bg", "--tool-fill"], "#1d1d1d", Same),
                border: None,
                edge: Some(decl("border-color", &["--s-tab-edge", "--tool-edge"], "#303030", Same)),
                shadow: Some(decl("box-shadow", &["--s-tab-shadow"], "none", Same)),
                radius: decl("", &[], "6px", Same),
            }),
            panel: PanelInk::new(&c),
            bar: BarInk::new(&c),
            deck: DeckInk::default(),
            composer: ComposerInk::new(&c, mode == Mode::Light),
            overlay: OverlayInk::new(&c, GlassInk::new(appearance, c.color(decl("background", &["--glass-menu-tint"], "#1d1d1d", Chain("#f0f0f0")))).menus.map(|g| (g.tint.opacity(g.fill), g.blur))),
        };
        let mut theme = theme.glassed(&c);
        theme.deck = DeckInk::new(theme.sidebar_card.fill.solid(), theme.side.fg, theme.glass.sidebar.is_some());
        theme
    }

    /// Menus, cards and tips with the menus' glass (theme.css `body.glass-menus`): the tint at
    /// its part of opacity in place of the fill, which every one of their rules sets
    /// `!important`; a rim drawn as a second background has nowhere to go, so a style's rim
    /// becomes a plain edge in `--tool-edge` (styles/shapes.css). Shadows and corners stay.
    fn glassed(mut self, c: &Cascade) -> Self {
        let Some(glass) = self.glass.menus else { return self };
        let edge = c.var("--tool-edge");
        for s in [&mut self.menu_sheet, &mut self.tip, &mut self.hover_card] {
            if s.rim.take().is_some() {
                s.border = Some((1., edge));
            }
            s.fill = Paint::Solid(glass.tint.opacity(glass.fill));
        }
        self
    }

    /// Flat in the dark with Cadrega's colours: the stylesheets as written.
    pub fn flat_dark() -> Self {
        let mut appearance = Appearance::default();
        appearance.themes.dark = ChromeTheme::cadrega(Mode::Dark);
        Self::new(&appearance, StyleDoc::flat(), Mode::Dark)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::style::resolve_style;
    use serde_json::Value;

    const FIXTURES: &str = include_str!("data/theme-fixtures.json");

    #[test]
    fn the_deck_on_the_guidelines_ground_is_toni_css_and_holds_its_hierarchy_in_every_mode() {
        let hex = |s: &str| css::color(s).unwrap();
        // On the guideline's #111111 under #fcfcfc the shares give toni.css exactly.
        let d = DeckInk::new(hex("#111111"), hex("#fcfcfc"), false);
        let want = [
            (d.top, "#222222"), (d.top_hover, "#272727"), (d.top_sel, "#2b2b2b"), (d.top_light, "#2e2e2e"), (d.top_light_hover, "#333333"),
            (d.fork, "#1a1a1a"), (d.fork_hover, "#1e1e1e"), (d.fork_sel, "#212121"), (d.seam, "#111111"),
            (d.edge[0], "#191919"), (d.edge[1], "#161616"), (d.edge[2], "#141414"),
            (d.lip[0], "#2a2a2a"), (d.lip[1], "#232323"), (d.lip[2], "#1d1d1d"),
            (d.lip_hover[0], "#343434"), (d.lip_hover[1], "#2c2c2c"), (d.lip_hover[2], "#252525"),
        ];
        for (got, hexed) in want {
            assert_eq!(gpui::Rgba::from(got), gpui::Rgba::from(hex(hexed)), "{hexed}");
        }
        // On Flat's dark, from the ground truly under the rows (the sidebar's card, #161616): the
        // values the pages' stylesheet gives (sidebar.css `--sb-ground`).
        let flat = Appearance::cadrega();
        let d = Theme::new(&flat, StyleDoc::flat(), Mode::Dark).deck;
        for (got, hexed) in [(d.top, "#272727"), (d.top_hover, "#2c2c2c"), (d.top_sel, "#2f2f2f"), (d.top_light, "#323232"), (d.fork, "#1f1f1f"), (d.fork_sel, "#262626"), (d.seam, "#161616"), (d.edge[0], "#1e1e1e"), (d.lip[0], "#2e2e2e"), (d.lip_hover[2], "#2a2a2a")] {
            assert_eq!(gpui::Rgba::from(got), gpui::Rgba::from(hex(hexed)), "{hexed} on #161616");
        }
        // On every certified style, dark and light: the original farthest from the ground, the
        // fork a step under, a selected fork never past the original, the seam the ground.
        let styles: Vec<StyleDoc> = serde_json::from_str(include_str!("data/certified-styles.json")).unwrap();
        for style in &styles {
            for mode in [Mode::Dark, Mode::Light] {
                let t = Theme::new(&flat, style, mode);
                let ground = t.sidebar_card.fill.solid();
                let far = |c: Hsla| (c.l - ground.l).abs();
                let d = t.deck;
                assert!(far(d.top) > far(d.fork) && far(d.fork) > 0., "{} {mode:?}", style.id);
                assert!(far(d.fork_sel) <= far(d.top) && far(d.top_sel) > far(d.top_hover) && far(d.top_hover) > far(d.top), "{} {mode:?}", style.id);
                assert_eq!(gpui::Rgba::from(d.seam), gpui::Rgba::from(ground), "{} {mode:?}", style.id);
                assert!(!d.veils);
            }
        }
        // Over glass the tones are veils of the ink.
        let glass = Theme::new(&Appearance { sidebar: Glass { enabled: true, intensity: 40. }, ..flat }, StyleDoc::flat(), Mode::Dark);
        assert!(glass.deck.veils && glass.deck.top.a < 0.1);
    }

    #[test]
    fn the_panoramicas_ground_is_the_windows_own_light_in_light_dark_in_dark() {
        let styles: Vec<StyleDoc> = serde_json::from_str(include_str!("data/certified-styles.json")).unwrap();
        let black = gpui::Rgba::from(css::color("#0f0f0f").unwrap());
        for appearance in [Appearance::default(), Appearance { sidebar: Glass { enabled: true, intensity: 40. }, ..Appearance::default() }] {
            for style in &styles {
                let (dark, light) = (Theme::new(&appearance, style, Mode::Dark), Theme::new(&appearance, style, Mode::Light));
                let (d, l) = (dark.bar.ground, light.bar.ground);
                assert_ne!(gpui::Rgba::from(d), gpui::Rgba::from(l), "{}", style.id);
                assert!(l.l > 0.85 && l.a == 1., "{}: light ground {l:?}", style.id);
                assert_ne!(gpui::Rgba::from(l), black, "{}: never the near-black in the light theme", style.id);
                assert!(d.l < 0.2 && d.a == 1., "{}: dark ground {d:?}", style.id);
                // The frame's own ground, what the titlebar's row over it is.
                assert_eq!(gpui::Rgba::from(l), gpui::Rgba::from(light.chrome.rail), "{}", style.id);
                // The windows stand on it: their ground (`--bg`) is near it, their hairline apart.
                assert!((light.bar.window.l - l.l).abs() < 0.12, "{}", style.id);
                assert!((light.bar.window_edge.l - l.l).abs() > 0.03, "{}: the hairline shows", style.id);
            }
        }
    }

    fn fixtures() -> Value {
        serde_json::from_str(FIXTURES).unwrap()
    }
    fn map(v: &Value) -> BTreeMap<String, String> {
        v.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()
    }
    fn mode(m: &str) -> Mode {
        if m == "light" { Mode::Light } else { Mode::Dark }
    }

    #[test]
    fn styles_resolve_as_the_typescript_does() {
        for case in fixtures()["styles"].as_array().unwrap() {
            let doc: StyleDoc = serde_json::from_value(case["doc"].clone()).unwrap();
            for m in ["dark", "light"] {
                let name = case["name"].as_str().unwrap();
                assert_eq!(resolve_style(&doc, mode(m)), map(&case["resolved"][m]), "resolveStyle({name}, {m})");
                assert_eq!(sheet_vars(&doc, mode(m)), map(&case["sheet"][m]), "styleSheet({name}) {m}");
            }
        }
    }

    #[test]
    fn colour_themes_repaint_as_the_typescript_does() {
        for theme in fixtures()["themes"].as_array().unwrap() {
            let t: ChromeTheme = serde_json::from_value(theme["theme"].clone()).unwrap();
            let m = Mapping::new(mode(theme["mode"].as_str().unwrap()), &t);
            for case in theme["cases"].as_array().unwrap() {
                let (value, property) = (case["value"].as_str().unwrap(), case["property"].as_str().unwrap());
                let out = m.as_ref().map_or(value.to_string(), |m| theme_value(value, property, m));
                assert_eq!(out, case["out"].as_str().unwrap(), "{} {value} ({property})", t.preset);
            }
        }
    }

    #[test]
    fn the_light_theme_mirrors_as_the_generator_does() {
        for case in fixtures()["mirror"].as_array().unwrap() {
            let (value, property) = (case["value"].as_str().unwrap(), case["property"].as_str().unwrap());
            assert_eq!(mirror_sheet(value, property), case["out"].as_str().unwrap(), "{value} ({property})");
        }
    }

    #[test]
    fn flat_draws_the_stylesheets() {
        let t = Theme::flat_dark();
        assert_eq!(t.bg, css::color("#141414").unwrap());
        assert_eq!(t.sidebar_card.fill, Paint::Solid(css::color("#161616").unwrap()));
        assert_eq!(t.menu_sheet.radius, 12.);
        assert_eq!(t.menu_sheet.shadows.len(), 3);
        assert_eq!(t.tip.border, Some((1., css::color("#323232").unwrap())));
        assert_eq!(t.side.idle, css::color("rgba(252, 252, 252, 0.89)").unwrap());
    }

    #[test]
    fn fume_lights_its_menus_and_keeps_its_sidebar_calm() {
        let fume = StyleDoc::certified_one("fume").unwrap();
        let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
        let t = Theme::new(&solid, &fume, Mode::Dark);
        assert!(matches!(&t.menu_sheet.fill, Paint::Vertical(stops) if stops.len() == 3));
        assert!(t.menu_sheet.rim.is_some());
        assert!(t.menu_sheet.shadows.iter().any(|s| s.inset) && t.menu_sheet.shadows.iter().any(|s| !s.inset));
        assert_eq!(t.sidebar_card.fill, Paint::Solid(css::color("#161616").unwrap()));
        assert_eq!(t.selection, Selection::Veil);
        let light = Theme::new(&Appearance::default(), &fume, Mode::Light);
        assert_eq!(light.sidebar_card.fill, Paint::Solid(css::color("#f5f5f5").unwrap()));
    }

    #[test]
    fn glass_is_each_regions_colour_at_its_part_and_menus_their_tint() {
        let fume = StyleDoc::certified_one("fume").unwrap();
        let glass = |enabled, intensity| Glass { enabled, intensity };
        let appearance = Appearance { sidebar: glass(true, 40.), center: glass(false, 40.), panels: glass(true, 100.), menus: glass(true, 50.), ..Appearance::default() };
        let t = Theme::new(&appearance, &fume, Mode::Dark);
        // appearance.ts: regions 95 − 60 t %, menus 96 − 24 t % and 8 + 32 t px.
        assert_eq!((t.glass.translucent, t.glass.sidebar, t.glass.center, t.glass.panels), (true, Some(0.71), None, Some(0.35)));
        let menus = t.glass.menus.unwrap();
        assert_eq!((menus.fill, menus.blur), (0.84, 24.));
        // The tint in place of the fill, Fumé's rim a plain edge, its shadows kept.
        assert_eq!(t.menu_sheet.fill, Paint::Solid(menus.tint.opacity(0.84)));
        assert!(t.menu_sheet.rim.is_none() && t.menu_sheet.border.is_some_and(|(w, _)| w == 1.));
        assert!(t.menu_sheet.shadows.iter().any(|s| !s.inset));
        let none = Appearance { sidebar: glass(false, 40.), menus: glass(false, 50.), panels: glass(false, 1.), ..appearance };
        assert!(!Theme::new(&none, &fume, Mode::Dark).glass.translucent);
    }

    #[test]
    fn a_colour_theme_repaints_the_greys() {
        let mut appearance = Appearance::default();
        appearance.themes.dark = ChromeTheme { preset: "nord".into(), accent: "#88c0d0".into(), surface: "#2e3440".into(), ink: "#eceff4".into(), contrast: 45. };
        let t = Theme::new(&appearance, StyleDoc::flat(), Mode::Dark);
        assert_eq!(t.bg, css::color("#2e3440").unwrap());
        assert_eq!(t.accent, css::color("#88c0d0").unwrap());
    }
}

/// A value the chrome cannot read as a colour. The stylesheet's own are checked by the tests,
/// where this still panics; a style is the person's, kept by the core, and its values reach
/// here in the frame: a panic then took the window down at every launch (a field's material
/// set to a pearl with a gradient was enough). Said once, and drawn as nothing.
fn unread(text: &str) -> Hsla {
    if cfg!(test) {
        panic!("not a colour: {text}");
    }
    static SAID: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    if let Ok(mut said) = SAID.lock()
        && said.len() < 64
        && !said.iter().any(|s| s == text)
    {
        eprintln!("Shell: a style's value is not a colour the chrome reads, drawn as nothing: {text}");
        said.push(text.to_string());
    }
    Hsla::transparent_black()
}
