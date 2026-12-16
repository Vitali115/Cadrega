//! The panel's colours and surfaces: its strip, the divider, the browser's row
//! (design.css, workspace-panel.css, browser.css) and the Panoramica's bar (moveset.css).
//! Each is a declaration as its stylesheet writes it, evaluated by the theme's cascade
//! (theme.rs): the style's custom properties first, then the literal, mirrored in the light
//! theme where the generator mirrors that sheet, then the colour theme.
use super::css::{self, Paint, Shadow};
use super::theme::{Cascade, Light::*, Surface, SurfaceDecl, decl};
use gpui::{Hsla, Rgba};

/// The strip, the divider and the browser's row.
#[derive(Clone, Debug, PartialEq)]
pub struct PanelInk {
    /// The hairlines between tabs and before the view's controls (`.tool-tab + .tool-tab::before`, `.tools-sep`).
    pub tab_rule: Hsla,
    /// A tab's "×" at rest and under the pointer, and its ground then (`.tab-close`).
    pub close: Hsla,
    pub close_hover: Hsla,
    pub close_ground: Hsla,
    /// A pinned tab's pin, at rest and with its tab in front or under the pointer (`.tab-pin`).
    pub pin: Hsla,
    pub pin_lit: Hsla,
    /// The strip's buttons ("+", the view's controls: `.tools-header .icon-button`): glyph at
    /// rest and under the pointer, the ground under the pointer, and the one that is on.
    pub button: Hsla,
    pub button_hover: Hsla,
    pub button_ground: Hsla,
    pub button_on: Surface,
    /// The chat tab's "⋯" (`.tool-tab .tab-more`): glyph, and its ground under the pointer.
    pub more: Hsla,
    pub more_ground: Hsla,
    /// The page under the strip, which "+" stands on while the tabs scroll under it (`--main`).
    pub page: Hsla,
    /// A tab being dragged, lifted over the others (`.tool-tab.is-dragging`).
    pub dragging: Surface,
    /// The divider (`.workspace-resizer`): at rest, under the pointer or dragged, and the
    /// panel's own edge beside it (`.workspace-panel` border).
    pub resizer: Hsla,
    pub resizer_hot: Hsla,
    pub edge: Hsla,
    /// The button on the divider that swaps the two sides (`.swap-panes`).
    pub swap: Surface,
    pub swap_ink: Hsla,
    pub swap_hover: Hsla,
    pub swap_ink_hover: Hsla,
    /// The browser's row (`.browser-navigation`): its pills and the round "⋯", their glyphs,
    /// a button under the pointer, the pill's hairline, and "⋯" under the pointer. A control of
    /// the row is 36 high: its corners are 18 (browser.rs).
    pub pill: Surface,
    pub pill_ink: Hsla,
    pub pill_hover: Hsla,
    pub pill_rule: Hsla,
    pub round_hover: Hsla,
    /// The address (`.browser-address`): at rest, under the pointer or written in, its ring
    /// then, the host and the placeholder, the selection, and the go button under the pointer.
    pub address: Surface,
    pub address_hover: Hsla,
    pub address_ring_focused: Vec<Shadow>,
    pub address_text: Hsla,
    pub address_placeholder: Hsla,
    pub address_selection: Hsla,
    pub go_hover: Hsla,
    /// A browser tab's ground (`.browser-view`: `--tool-surface`).
    pub page_ground: Hsla,
    /// The zoom row of the browser's menu (cx.css `.cx-zoom`): the box of − 100 % +, its
    /// glyphs (under the pointer, with nothing to do), their ground under the pointer, the
    /// value and its rules, and the reset's glyph.
    pub zoom_box: Surface,
    pub zoom_ink: Hsla,
    pub zoom_ink_hover: Hsla,
    pub zoom_disabled: Hsla,
    pub zoom_ground: Hsla,
    pub zoom_value: Hsla,
    pub zoom_rule: Hsla,
    pub reset: Hsla,
    pub reset_hover: Hsla,
    pub reset_disabled: Hsla,
    /// The card under a hovered tab (`.tab-preview`, panel/preview.rs): its ground, ring and
    /// corner, and what is written and drawn on it.
    pub preview: PreviewInk,
    /// Our Riepilogo's card (activity-panel.css `.activity-card`, panel/activity.rs).
    pub summary: SummaryInk,
    /// What an agent's mark on a page's tab is cut out of (`.tab-agent > svg`'s stroke).
    pub tool_fill: Hsla,
}

impl PanelInk {
    pub(super) fn new(c: &Cascade) -> Self {
        let rule = c.color(decl("background", &["--s-divider-color"], "#323232", Mirror));
        Self {
            tab_rule: rule,
            close: c.color(decl("color", &[], "#a1a1a1", Mirror)),
            close_hover: c.color(decl("color", &[], "#fafbfa", Mirror)),
            close_ground: c.color(decl("background", &[], "#ffffff14", Mirror)),
            pin: c.color(decl("color", &[], "#969796", Mirror)),
            pin_lit: c.color(decl("color", &[], "#d9d9d9", Mirror)),
            button: c.color(decl("color", &[], "#989898", Mirror)),
            button_hover: c.color(decl("color", &[], "#fafbfa", Mirror)),
            button_ground: c.color(decl("background", &[], "#2f302f", Mirror)),
            button_on: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "#262626", Mirror),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-field-shadow"], "none", Same)),
                radius: decl("", &[], "8px", Same),
            }),
            more: c.color(decl("color", &[], "#a1a1a1", Mirror)),
            more_ground: c.var("--tool-fill-hover"),
            page: c.var("--main"),
            dragging: c.surface(SurfaceDecl {
                bg: decl("background", &["--tool-fill"], "#1d1d1d", Chain("#f0f0f0")),
                border: None,
                edge: None,
                shadow: Some(decl(
                    "box-shadow",
                    &[],
                    "0 0 0 1px var(--tool-edge, #303030), 0 8px 20px rgba(0, 0, 0, 0.3)",
                    Is("0 0 0 1px #dddddd, 0 8px 20px rgba(0, 0, 0, 0.12)"),
                )),
                radius: decl("", &[], "6px", Same),
            }),
            resizer: c.var("--border"),
            resizer_hot: c.color(decl("background", &[], "#6a6a6a", Mirror)),
            edge: c.color(decl("border-left", &["--s-divider-color"], "#202020", Mirror)),
            tool_fill: c.var("--tool-fill"),
            preview: PreviewInk::new(c),
            summary: SummaryInk::new(c),
            swap: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#242424", Mirror),
                border: Some(decl("border", &["--s-button-border"], "1px solid #2c2c2c", Mirror)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-button-radius"], "9px", Same),
            }),
            swap_ink: c.color(decl("color", &[], "#9a9a9a", Mirror)),
            swap_hover: c.color(decl("background", &[], "#2f302f", Mirror)),
            swap_ink_hover: c.color(decl("color", &[], "#fafbfa", Mirror)),
            pill: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-toolbar-bg", "--s-button-bg", "--tool-fill"], "", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-toolbar-ringed", "--s-button-ringed"], "inset 0 0 0 1px var(--tool-edge)", Same)),
                radius: decl("", &[], "18px", Same),
            }),
            pill_ink: c.color(decl("color", &[], "#fafbfa", Mirror)),
            pill_hover: c.var("--tool-hover"),
            pill_rule: c.color(decl("background", &["--s-divider-color"], "#333333", Mirror)),
            round_hover: c.var("--tool-fill-hover"),
            address: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-address-bg", "--s-field-bg", "--tool-fill"], "", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-address-ringed", "--s-field-ringed"], "inset 0 0 0 1px var(--tool-edge)", Same)),
                radius: decl("", &[], "18px", Same),
            }),
            address_hover: c.color(decl("background", &["--s-address-bg-hover", "--s-field-bg-hover", "--tool-fill-hover"], "", Same)),
            address_ring_focused: css::shadows(&c.text(decl("box-shadow", &["--s-address-ringed", "--s-field-ringed"], "inset 0 0 0 1px #363636", Mirror))),
            address_text: c.color(decl("color", &[], "#fafbfa", Mirror)),
            address_placeholder: c.color(decl("color", &[], "#9d9e9d", Mirror)),
            address_selection: c.color(decl("background", &[], "#3d5e8c", Mirror)),
            go_hover: c.color(decl("background", &[], "#555655", Mirror)),
            page_ground: c.var("--bg"),
            zoom_box: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "#1d1d1d", Mirror),
                border: Some(decl("border", &["--s-button-border"], "1px solid #303030", Mirror)),
                edge: None,
                shadow: None,
                radius: decl("", &["--s-button-radius"], "8px", Same),
            }),
            zoom_ink: c.color(decl("color", &[], "#d8d8d8", Mirror)),
            zoom_ink_hover: c.color(decl("color", &[], "#fafbfa", Mirror)),
            zoom_disabled: c.color(decl("color", &[], "#6c6c6c", Mirror)),
            zoom_ground: c.color(decl("background", &[], "#292929", Mirror)),
            zoom_value: c.color(decl("color", &[], "#e8e8e8", Mirror)),
            zoom_rule: c.color(decl("border-color", &[], "#303030", Mirror)),
            reset: c.color(decl("color", &[], "#7c7c7c", Mirror)),
            reset_hover: c.color(decl("color", &[], "#d8d8d8", Mirror)),
            reset_disabled: c.color(decl("color", &[], "#555", Mirror)),
        }
    }
}

/// The card under a hovered tab (workspace-panel.css `.tab-preview` and what it holds).
#[derive(Clone, Debug, PartialEq)]
pub struct PreviewInk {
    /// The card: `--s-panel-bg` over the glass, its hairline and shadow, its corner.
    pub card: Surface,
    /// The title, and the line under it (the host, the folder, the counts' words).
    pub title: Hsla,
    pub meta: Hsla,
    /// The thumbnail's box (`.tab-preview-thumb`), and what stands in it without a still.
    pub thumb: Hsla,
    pub placeholder: Hsla,
    /// What is being typed in the chat (`.tab-preview-bubble`): its ground and its text.
    pub bubble: Hsla,
    pub bubble_text: Hsla,
    /// A file's first lines (`.tab-preview-code`).
    pub code: Hsla,
    /// A summary's rows (`.tab-preview-row`): the row, a name in it, what is said beside it.
    pub row: Hsla,
    pub name: Hsla,
    pub dim: Hsla,
    /// A changed file's letter (`.tab-preview-status`), added and deleted lines.
    pub modified: Hsla,
    pub added: Hsla,
    pub deleted: Hsla,
}

impl PreviewInk {
    fn new(c: &Cascade) -> Self {
        let ink = |dark: &'static str| c.color(decl("color", &[], dark, Mirror));
        Self {
            card: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-panel-bg"], "rgba(40, 41, 40, 0.88)", Mirror),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-panel-shadow"], "0 0 0 0.5px rgba(255, 255, 255, 0.16), 0 10px 30px rgba(0, 0, 0, 0.35)", Mirror)),
                radius: decl("", &["--s-panel-radius"], "14px", Same),
            }),
            title: ink("#fafbfa"),
            meta: ink("#9d9e9d"),
            thumb: c.color(decl("background", &["--s-page-solid"], "#141414", Mirror)),
            placeholder: ink("#9d9e9d"),
            bubble: c.color(decl("background", &[], "#2f302f", Mirror)),
            bubble_text: ink("#fafbfa"),
            code: ink("#c9cac9"),
            row: ink("#d6d7d6"),
            name: ink("#fafbfa"),
            dim: ink("#8b8c8b"),
            modified: ink("#fc7941"),
            // workspace-diff.css `--diff-additions`, `--diff-deletions`.
            added: ink("#48a04d"),
            deleted: ink("#ce4035"),
        }
    }
}

/// Our Riepilogo's card (activity-panel.css): `.activity-card`'s own custom properties, each
/// with the light rule `body.synara-light .activity-card` gives it.
#[derive(Clone, Debug, PartialEq)]
pub struct SummaryInk {
    /// The card (`.activity-card`): the style's environment (else panel) ground, border, shadow
    /// and corner; where the style sets none, Flat's ground with the card's own soft ring.
    pub card: Surface,
    /// What stands in it in the style's materials, for parts that are surfaces of their own: a box
    /// pressed in (the field family: Fumé's well, shaded at its top and lit at its bottom), and one
    /// standing on it (the button family: Fumé's raised, lit along its top), with its ground under
    /// the pointer. Flat's are the card's own badge box and chip.
    pub well: Surface,
    pub raised: Surface,
    pub raised_hover: Paint,
    /// `--act-ink`, `--act-head`, `--act-dots`, `--act-chev`, `--act-quiet`, `--act-stop`.
    pub ink: Hsla,
    pub head: Hsla,
    pub dots: Hsla,
    pub chevron: Hsla,
    pub quiet: Hsla,
    pub stop: Hsla,
    /// A row under the pointer (`--act-hover`), the rule between groups and its light.
    pub hover: Hsla,
    pub rule: Hsla,
    pub rule_light: Option<Hsla>,
    /// What a process costs (`.activity-usage`), and past its bounds (`.is-heavy`).
    pub usage: Hsla,
    pub heavy: Hsla,
    /// What a row was told (`.activity-server-said`), a failure (`[data-delegation-tone="failed"]`).
    pub said: Hsla,
    pub failed: Hsla,
    /// A small button on a row (`.activity-server-port`, `.activity-delegation-btn`), and
    /// under the pointer.
    pub chip: Hsla,
    pub chip_hover: Hsla,
    /// A milestone badge's background, border and running colour.
    pub badge: Hsla,
    pub badge_edge: Hsla,
    pub badge_running: Hsla,
    /// A picture's place in a strip (`.activity-strip button`), and its hairline.
    pub tile: Hsla,
    pub tile_edge: Hsla,
    /// Added and deleted lines (`.diff-numbers`).
    pub added: Hsla,
    pub deleted: Hsla,
}

impl SummaryInk {
    fn new(c: &Cascade) -> Self {
        let own = |dark: &'static str, light: &'static str| c.color(decl("color", &[], dark, Is(light)));
        let line = decl("box-shadow", &["--s-divider-light"], "none", Same);
        Self {
            card: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-environment-bg", "--s-panel-bg", "--act-bg-base"], "#1d1d1d", Chain("#f0f0f0")),
                border: Some(decl("border", &["--s-environment-border", "--s-panel-border"], "0", Same)),
                edge: None,
                // The style's own shadow first (activity-panel.css `.activity-card`, as the
                // composer reads `--s-composer-shadow`): Fumé's sheet lit from above, its 1 px of
                // light along the top inside its rim and no ring across the rim's gradient, light
                // and dark. Where the style sets none (Flat): a rim as faint as the composer's,
                // never a drawn line, a low alpha ring the window takes as its edge and a breath
                // of light inside it.
                shadow: Some(decl(
                    "box-shadow",
                    &["--s-environment-shadow", "--s-panel-shadow"],
                    "0 0 0 1px var(--act-edge-base, rgba(255, 255, 255, 0.06)), 0 0 0 1px rgba(255, 255, 255, 0.025) inset, 0 10px 28px rgba(0, 0, 0, 0.34)",
                    Chain("0 0 0 1px rgba(0, 0, 0, 0.08), 0 10px 28px rgba(0, 0, 0, 0.08)"),
                )),
                // activity-panel.css and `.menu.activity-popover`: 12, the corner the web drew.
                radius: decl("", &["--s-environment-radius", "--s-panel-radius"], "12px", Same),
            }),
            // The field family (`--s-field-*`): a box pressed into the card, as a search field or a
            // track. Flat's is what the card draws such a box with now (a badge's ground and hairline).
            well: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-field-bg"], "rgba(255, 255, 255, 0.05)", Chain("rgba(0, 0, 0, 0.04)")),
                border: Some(decl("border", &["--s-field-border"], "1px solid rgba(255, 255, 255, 0.12)", Chain("1px solid rgba(0, 0, 0, 0.12)"))),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-field-shadow"], "none", Same)),
                radius: decl("", &["--s-field-radius"], "10px", Same),
            }),
            // The button family (`--s-button-*`): a chip, a badge, a tile standing on the card, and
            // its ground under the pointer. Flat's is the card's chip (`.activity-server-port`).
            raised: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg"], "rgba(255, 255, 255, 0.07)", Chain("rgba(0, 0, 0, 0.05)")),
                border: Some(decl("border", &["--s-button-border"], "0", Same)),
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "none", Same)),
                radius: decl("", &["--s-button-radius"], "6px", Same),
            }),
            raised_hover: {
                let text = c.text(decl("background", &["--s-button-bg-hover"], "rgba(255, 255, 255, 0.12)", Chain("rgba(0, 0, 0, 0.09)")));
                css::paint(&text).unwrap_or(Paint::Solid(Hsla::transparent_black()))
            },
            ink: own("#fcfcfc", "#262626"),
            head: own("rgba(255, 255, 255, 0.64)", "rgba(0, 0, 0, 0.55)"),
            dots: own("rgba(255, 255, 255, 0.58)", "rgba(0, 0, 0, 0.5)"),
            chevron: own("rgba(255, 255, 255, 0.81)", "rgba(0, 0, 0, 0.55)"),
            quiet: own("rgba(255, 255, 255, 0.57)", "rgba(0, 0, 0, 0.45)"),
            stop: own("rgba(255, 255, 255, 0.58)", "rgba(0, 0, 0, 0.5)"),
            hover: c.color(decl("background", &[], "rgba(255, 255, 255, 0.07)", Is("rgba(0, 0, 0, 0.05)"))),
            // Dividers a shade under the rim: groups read apart without lines across the card.
            rule: c.color(decl("border-top", &["--s-divider-color", "--act-rule-base"], "rgba(255, 255, 255, 0.06)", Chain("rgba(0, 0, 0, 0.07)"))),
            rule_light: css::shadows(&c.text(line)).first().map(|s| s.color),
            usage: c.var("--muted"),
            heavy: own("#d9a441", "#a8721a"),
            said: c.color(decl("color", &[], "#c9a25f", Mirror)),
            failed: c.color(decl("color", &[], "#e06c75", Mirror)),
            chip: c.color(decl("background", &[], "rgba(255, 255, 255, 0.07)", Is("rgba(0, 0, 0, 0.05)"))),
            chip_hover: c.color(decl("background", &[], "rgba(255, 255, 255, 0.12)", Is("rgba(0, 0, 0, 0.09)"))),
            badge: c.color(decl("background", &[], "rgba(255, 255, 255, 0.05)", Is("rgba(0, 0, 0, 0.04)"))),
            badge_edge: c.color(decl("border-color", &[], "rgba(255, 255, 255, 0.12)", Is("rgba(0, 0, 0, 0.12)"))),
            badge_running: c.color(decl("color", &["--accent"], "#7ab0ff", Same)),
            tile: c.color(decl("background", &[], "#2a2a2a", Is("#dcdcdc"))),
            tile_edge: c.color(decl("box-shadow", &[], "rgba(255, 255, 255, 0.06)", Is("rgba(0, 0, 0, 0.07)"))),
            added: c.color(decl("color", &[], "#48a04d", Mirror)),
            deleted: c.color(decl("color", &[], "#ce4035", Mirror)),
        }
    }
}

/// A surface as a window of its own shows it (popover.rs): the window is the card, so nothing
/// is drawn past its edge. A ring drawn outside the box (`0 0 0 1px`) comes inside it as its
/// border, where the style gives it no border or rim of its own; a blurred shadow outside is
/// the window's (the system's, following what is drawn); what is inside stays.
pub fn windowed(s: &Surface) -> Surface {
    let ring = s.shadows.iter().filter(|sh| !sh.inset && sh.blur == 0. && sh.x == 0. && sh.y == 0. && sh.spread > 0.).max_by(|a, b| a.spread.total_cmp(&b.spread));
    let border = match (s.border, &s.rim) {
        (None, None) => ring.map(|r| (r.spread, r.color)),
        (own, _) => own,
    };
    Surface { border, shadows: s.shadows.iter().filter(|sh| sh.inset).cloned().collect(), ..s.clone() }
}

/// The Panoramica's bar of chats (moveset.css `.mv-bar .mv-chip`).
#[derive(Clone, Debug, PartialEq)]
pub struct BarInk {
    /// A chat's tab: its ground and hairline.
    pub chip: Surface,
    /// Its ring under the pointer: the hairline half way to the idle text.
    pub chip_hover_ring: Hsla,
    /// Its text at rest, under the pointer, and the one in front.
    pub idle: Hsla,
    pub hover: Hsla,
    pub current: Hsla,
    /// The state's glyph when there is none to show (a chat's bubble), and project | agent | age.
    pub lead: Hsla,
    pub meta: Hsla,
    /// Each window laid out in it: its ground, its hairline and its shadow
    /// (`.mv-expose .tool-tab-body`: `var(--bg)`, `0 0 0 1px var(--tool-edge)`, `0 18px 44px`).
    pub window: Hsla,
    pub window_edge: Hsla,
    pub window_shadow: Hsla,
    /// Its ground, under the windows and the bar, and a window's round «×» at rest: the frame's
    /// own (`--rail`, what is under the titlebar's row the bar sits in), so the Panoramica is the
    /// window's ground opened up, light in the light theme and dark in the dark one, the windows
    /// (`--bg`) standing on it by their hairline and shadow. A fixed near-black (`#0f0f0f`) was a
    /// black hole behind white windows in the light theme (the owner's run of df12cc0f).
    pub ground: Hsla,
}

impl BarInk {
    pub(super) fn new(c: &Cascade) -> Self {
        // moveset.css is not one the light theme is generated from: its light rules are its own.
        let idle = c.color(decl("color", &[], "#8a8a8a", Is("#777")));
        let edge = c.var("--tool-edge");
        Self {
            chip: c.surface(SurfaceDecl {
                bg: decl("background", &["--s-button-bg", "--tool-fill"], "", Same),
                border: None,
                edge: None,
                shadow: Some(decl("box-shadow", &["--s-button-shadow"], "inset 0 0 0 1px var(--tool-edge, #303030)", Same)),
                radius: decl("", &["--s-button-radius"], "6px", Same),
            }),
            chip_hover_ring: mix(edge, css::color("#8a8a8a").unwrap_or(idle), 0.5),
            idle,
            hover: c.color(decl("color", &[], "#c8c8c8", Is("#040504"))),
            current: c.color(decl("color", &[], "#fafbfa", Is("#040504"))),
            lead: c.color(decl("color", &[], "#6f6f6f", Is("#8a8a8a"))),
            meta: c.color(decl("color", &[], "#6f6f6f", Is("#8a8a8a"))),
            window: c.var("--bg"),
            window_edge: c.color(decl("color", &["--tool-edge"], "#303030", Is("#dddddd"))),
            window_shadow: c.color(decl("color", &[], "rgba(0, 0, 0, 0.32)", Is("rgba(0, 0, 0, 0.12)"))),
            ground: c.var("--rail"),
        }
    }
}

/// `color-mix(in srgb, a, b)` with `t` of `b`.
fn mix(a: Hsla, b: Hsla, t: f32) -> Hsla {
    let (a, b) = (Rgba::from(a), Rgba::from(b));
    Rgba { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t }.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::css::{ChromeTheme, Mode};
    use crate::kit::style::{ComponentId, Exception, StyleDoc, sheet_vars};
    use crate::kit::theme::{Appearance, Glass, Theme, Themes};

    /// Settings › Appearance as the owner runs it (dark, menus' glass on at 50), with the dark
    /// mode's colours `surface` and `contrast` (Cadrega's own ink and accent); None keeps Cadrega's.
    fn appearance(dark: Option<(&str, f64)>) -> Appearance {
        let mut a = Appearance { menus: Glass { enabled: true, intensity: 50. }, ..Appearance::cadrega() };
        if let Some((surface, contrast)) = dark {
            a.themes = Themes {
                dark: ChromeTheme { preset: "custom".into(), accent: "#339cff".into(), surface: surface.into(), ink: "#dedede".into(), contrast },
                light: ChromeTheme::cadrega(Mode::Light),
            };
        }
        a
    }

    fn hex(c: Hsla) -> String {
        let c = Rgba::from(c);
        let b = |v: f32| (v * 255.).round().clamp(0., 255.) as u8;
        let rgb = format!("#{:02x}{:02x}{:02x}", b(c.r), b(c.g), b(c.b));
        if c.a < 0.999 { format!("{rgb}@{:.3}", c.a) } else { rgb }
    }
    fn paint(p: &Paint) -> String {
        match p {
            Paint::Solid(c) => hex(*c),
            Paint::Vertical(stops) => stops.iter().map(|(c, at)| format!("{} {}%", hex(*c), (at * 100.).round())).collect::<Vec<_>>().join(" → "),
        }
    }
    fn surface(s: &Surface) -> String {
        let shadows = s.shadows.iter().map(|sh| format!("{}{} {} {} {} {}", if sh.inset { "inset " } else { "" }, sh.x, sh.y, sh.blur, sh.spread, hex(sh.color))).collect::<Vec<_>>().join(", ");
        format!(
            "fill [{}] | rim [{}] | border {} | shadows [{}] | radius {}",
            paint(&s.fill),
            s.rim.as_ref().map_or("none".into(), paint),
            s.border.map_or("none".into(), |(w, c)| format!("{w}px {}", hex(c))),
            shadows,
            s.radius
        )
    }

    /// The resolved table of the Riepilogo's card beside the composer's, in each case the audit
    /// compares (`cargo test -p cadrega-shell summary_table -- --ignored --nocapture`).
    #[test]
    #[ignore = "prints the resolved colour table"]
    fn summary_table() {
        let fume = StyleDoc::certified_one("fume").unwrap();
        type Case<'a> = (&'a str, &'a StyleDoc, Option<(&'a str, f64)>, Mode);
        let cases: [Case; 6] = [
            ("fume OLED #050505 c49", &fume, Some(("#050505", 49.)), Mode::Dark),
            ("fume dark #141414", &fume, None, Mode::Dark),
            ("fume light #f9f9f9", &fume, None, Mode::Light),
            ("flat OLED #050505 c49", StyleDoc::flat(), Some(("#050505", 49.)), Mode::Dark),
            ("flat dark #141414", StyleDoc::flat(), None, Mode::Dark),
            ("flat light #f9f9f9", StyleDoc::flat(), None, Mode::Light),
        ];
        for (name, style, dark, mode) in cases {
            let t = Theme::new(&appearance(dark), style, mode);
            let k = &t.panel.summary;
            println!("== {name}");
            println!("  summary.card           {}", surface(&k.card));
            println!("  windowed(summary.card) {}", surface(&windowed(&k.card)));
            println!("  rule {} | rule_light {}", hex(k.rule), k.rule_light.map_or("none".into(), hex));
            println!("  well                   {}", surface(&k.well));
            println!("  raised                 {} | hover [{}]", surface(&k.raised), paint(&k.raised_hover));
            println!("  composer.card          {}", surface(&t.composer.card));
            println!("  composer divider {} | divider_light {}", hex(t.composer.divider), hex(t.composer.divider_light));
        }
    }

    fn css_color(s: &str) -> Hsla {
        css::color(s).unwrap()
    }
    /// What the eye reads of a colour over `ground`: its luminance once laid on it.
    fn over(c: Hsla, ground: Hsla) -> f32 {
        let (c, g) = (Rgba::from(c), Rgba::from(ground));
        let mix = |a: f32, b: f32| b + (a - b) * c.a;
        0.2126 * mix(c.r, g.r) + 0.7152 * mix(c.g, g.g) + 0.0722 * mix(c.b, g.b)
    }
    fn lum(c: Hsla) -> f32 {
        over(c, c)
    }
    fn fume() -> StyleDoc {
        StyleDoc::certified_one("fume").unwrap()
    }
    /// The owner's appearance in every dark case the audit names: Cadrega's own colours, and the
    /// custom OLED theme (#050505 at contrast 49).
    fn darks() -> [(&'static str, Appearance); 2] {
        [("cadrega", appearance(None)), ("oled", appearance(Some(("#050505", 49.))))]
    }

    #[test]
    fn the_card_reads_the_styles_environment_then_panel_shadow_as_activity_panel_css_and_the_composer() {
        let style = fume();
        for mode in [Mode::Dark, Mode::Light] {
            let t = Theme::new(&appearance(None), &style, mode);
            // `box-shadow: var(--s-environment-shadow, var(--s-panel-shadow, var(--act-ring)))`.
            let want = css::shadows(&sheet_vars(&style, mode)["--s-panel-shadow"]);
            assert_eq!(t.panel.summary.card.shadows, want, "{mode:?}");
            // The same sheet as the composer's (`--s-composer-shadow`): the same light along the top.
            let sheen = |s: &Surface| s.shadows.iter().filter(|sh| sh.inset).cloned().collect::<Vec<_>>();
            assert_eq!(sheen(&t.panel.summary.card), sheen(&t.composer.card), "{mode:?}");
            assert_eq!((&t.panel.summary.card.fill, &t.panel.summary.card.rim), (&t.composer.card.fill, &t.composer.card.rim), "{mode:?}");
            assert_eq!(t.panel.summary.card.radius, 12., "{mode:?}: the web's corner");
        }
        // A style whose environment leaves its family: its own shadow wins over the panel's.
        let mut own = fume();
        own.exceptions.insert(ComponentId::Environment, Exception { elevation: Some(2), ..Exception::default() });
        let vars = sheet_vars(&own, Mode::Dark);
        assert_ne!(vars["--s-environment-shadow"], vars["--s-panel-shadow"]);
        let t = Theme::new(&appearance(None), &own, Mode::Dark);
        assert_eq!(t.panel.summary.card.shadows, css::shadows(&vars["--s-environment-shadow"]));
    }

    #[test]
    fn in_fume_its_window_keeps_the_rim_lit_from_above_and_the_light_along_its_top_and_no_ring_across_it() {
        let style = fume();
        for (name, a) in darks() {
            let t = Theme::new(&a, &style, Mode::Dark);
            let own = windowed(&t.panel.summary.card);
            // The rim, top brighter than its middle, its middle than its bottom; brighter than the
            // fill beside it all the way down, the most at the top.
            let Some(rim @ Paint::Vertical(_)) = &own.rim else { panic!("{name}: a rim of the style's") };
            let (top, mid, bottom) = (lum(rim.at(0.)), lum(rim.at(0.4)), lum(rim.at(1.)));
            assert!(top > mid && mid > bottom, "{name}: {top} {mid} {bottom}");
            let (fill_top, fill_bottom) = (lum(own.fill.at(0.)), lum(own.fill.at(1.)));
            assert!(top - fill_top > bottom - fill_bottom && bottom > fill_bottom, "{name}: the rim reads, most at the top");
            assert_eq!(own.border, None, "{name}: the rim is the edge, no ring comes inside it");
            // Inside: only the sheet's 1 px of light along the top, the composer's; no uniform ring.
            assert_eq!(own.shadows.len(), 1, "{name}: {:?}", own.shadows);
            let sh = own.shadows[0];
            assert!(sh.inset && sh.x == 0. && sh.y == 1. && sh.blur == 0. && sh.spread == 0., "{name}: {sh:?}");
            assert!(sh.color.l > 0.99 && sh.color.a > 0. && sh.color.a <= 0.05, "{name}: {sh:?}");
            assert!(!own.shadows.iter().any(|s| s.inset && s.y == 0. && s.spread > 0.), "{name}: no box of light across the rim");
            assert_eq!(own.shadows, windowed(&t.composer.card).shadows.iter().filter(|s| s.inset).cloned().collect::<Vec<_>>(), "{name}");
            // The sheen lifts the top row of the fill, as the composer's does.
            assert!(over(sh.color, own.fill.at(0.)) > fill_top, "{name}");
        }
        // In the light the rim is darkest at the top, where it stands farthest from its fill.
        let t = Theme::new(&appearance(None), &style, Mode::Light);
        let own = windowed(&t.panel.summary.card);
        let rim = own.rim.clone().expect("a rim in the light");
        let apart = |at: f32| (lum(rim.at(at)) - lum(own.fill.at(at))).abs();
        assert!(apart(0.) > apart(0.4) && apart(0.4) > apart(1.), "light: the edge reads most at the top");
        assert!(own.border.is_none() && own.shadows.len() == 1 && own.shadows[0].inset && own.shadows[0].y == 1.);
    }

    #[test]
    fn flat_keeps_its_soft_ring_and_every_style_one_crisp_edge_in_its_window() {
        let hex = css_color;
        let flat = StyleDoc::flat();
        let d = Theme::new(&appearance(None), flat, Mode::Dark);
        let own = windowed(&d.panel.summary.card);
        assert_eq!((own.fill.clone(), own.border, own.radius), (Paint::Solid(hex("#1d1d1d")), Some((1., hex("rgba(255, 255, 255, 0.06)"))), 12.));
        assert_eq!(own.shadows.iter().map(|s| (s.inset, s.spread, s.color)).collect::<Vec<_>>(), [(true, 1., hex("rgba(255, 255, 255, 0.025)"))]);
        let l = windowed(&Theme::new(&appearance(None), flat, Mode::Light).panel.summary.card);
        assert_eq!((l.fill.clone(), l.border, l.shadows.len()), (Paint::Solid(hex("#f0f0f0")), Some((1., hex("rgba(0, 0, 0, 0.08)"))), 0));
        let oled = windowed(&Theme::new(&appearance(Some(("#050505", 49.))), flat, Mode::Dark).panel.summary.card);
        assert!(oled.border.is_some_and(|(w, c)| w == 1. && c.a < 0.1), "{:?}", oled.border);
        // Every certified style, light and dark, Cadrega's colours and the OLED theme, glass on or
        // off: one 1 px edge (the style's rim, else a border), nothing drawn outside the window.
        for style in StyleDoc::certified() {
            for mode in [Mode::Dark, Mode::Light] {
                for a in [appearance(None), appearance(Some(("#050505", 49.))), Appearance { menus: Glass { enabled: false, intensity: 50. }, ..appearance(None) }] {
                    let t = Theme::new(&a, &style, mode);
                    let own = windowed(&t.panel.summary.card);
                    let what = format!("{} {mode:?}", style.id);
                    assert!(own.rim.is_some() != own.border.is_some(), "{what}: one edge");
                    assert_eq!(own.inset(), 1., "{what}");
                    assert!(own.shadows.iter().all(|s| s.inset), "{what}: the shadow outside is the window's");
                    assert_eq!(own.radius, 12., "{what}");
                    // The menus' glass never reaches the card (`.menu:not(.activity-popover)`).
                    assert_eq!(t.panel.summary.card, Theme::new(&Appearance { menus: Glass { enabled: false, intensity: 50. }, ..a.clone() }, &style, mode).panel.summary.card, "{what}");
                }
            }
        }
    }

    #[test]
    fn its_well_and_raised_parts_are_the_styles_field_and_button_and_flats_the_cards_own() {
        let flat = Theme::new(&appearance(None), StyleDoc::flat(), Mode::Dark);
        let k = &flat.panel.summary;
        assert_eq!((k.well.fill.clone(), k.well.border, k.well.radius), (Paint::Solid(k.badge), Some((1., k.badge_edge)), 10.));
        assert_eq!((k.raised.fill.clone(), k.raised.border, k.raised_hover.clone()), (Paint::Solid(k.chip), None, Paint::Solid(k.chip_hover)));
        let light = Theme::new(&appearance(None), StyleDoc::flat(), Mode::Light);
        let l = &light.panel.summary;
        assert_eq!((l.well.fill.clone(), l.well.border, l.raised.fill.clone()), (Paint::Solid(l.badge), Some((1., l.badge_edge)), Paint::Solid(l.chip)));
        for (name, a) in darks() {
            let t = Theme::new(&a, &fume(), Mode::Dark);
            let k = &t.panel.summary;
            // Fumé's well: darker at its top, a plain hairline, its shade inside the top and its
            // light along the bottom; a little under the card's own ground.
            assert!(matches!(&k.well.fill, Paint::Vertical(s) if s.len() == 2) && lum(k.well.fill.at(0.)) < lum(k.well.fill.at(1.)), "{name}");
            assert!(k.well.border.is_some_and(|(w, c)| w == 1. && c.a == 1.) && k.well.rim.is_none(), "{name}");
            assert!(k.well.shadows.iter().any(|s| s.inset && s.y > 0. && s.blur > 0. && s.color.l < 0.01), "{name}: shaded at its top");
            assert!(k.well.shadows.iter().any(|s| s.inset && s.y < 0. && s.blur == 0. && s.color.l > 0.99), "{name}: lit at its bottom");
            assert!(lum(k.well.fill.solid()) < lum(k.card.fill.at(0.)), "{name}: pressed into the card");
            // Fumé's raised: lighter at its top, lit along it, a contact shadow under it, no edge.
            assert!(lum(k.raised.fill.at(0.)) > lum(k.raised.fill.at(1.)) && k.raised.border.is_none(), "{name}");
            assert!(k.raised.shadows.iter().any(|s| s.inset && s.y == 1. && s.blur == 0.), "{name}: lit along its top");
            assert!(k.raised.shadows.iter().any(|s| !s.inset && s.y > 0.), "{name}: standing on the card");
            assert!(lum(k.raised.fill.solid()) > lum(k.card.fill.solid()), "{name}: above the card");
            assert!(lum(k.raised_hover.at(0.)) > lum(k.raised.fill.at(0.)), "{name}: lifted under the pointer");
            // The rule between groups is the style's line, the composer's groove and its light.
            assert_eq!((k.rule, k.rule_light.is_some()), (t.composer.divider, true), "{name}");
        }
    }
}
