//! The timeline's text as the web build's stylesheets resolve it, read in the page
//! (scripts/shell/timeline-proto/web.mjs prints every computed value) and written down
//! here with where each comes from. Sizes are the chat column's at its widest three
//! widths (520, 760, 1100: none of the 500 and 720 px container rules applies); colours
//! follow the theme and the style in use (`--s-*`, kit/style.rs).
use crate::kit::Mode;
use crate::kit::css::{self, ChromeTheme, Mapping};
use crate::kit::style::{StyleDoc, sheet_vars};
use crate::kit::style::Corners;
use crate::kit::theme::{Appearance, Surface, Theme};
use gpui::{Hsla, rgb};
use std::collections::BTreeMap;

/// `.work-turn .work-prose`: 18px on a 30px line (work-log.css), and every text's tracking:
/// the body's -0.011em, computed at the body's 16px and inherited as a length.
pub const PROSE_SIZE: f32 = 18.;
pub const PROSE_LINE: f32 = 30.;
pub const TRACKING: f32 = -0.176;

/// `.markdown h1`–`h6`: (size, line-height, weight, margin top, margin bottom). h2 and h3
/// are design.css's; h1, h4, h5, h6 keep the browser's own (2em, 1em, .83em, .67em; bold;
/// margins .67em, 1.33em, 1.67em, 2.33em of their own size) on the prose's 30px line.
pub const HEADINGS: [(f32, f32, u16, f32, f32); 6] = [
    (36., 30., 700, 24.12, 24.12),
    (23., 32., 600, 24., 14.),
    (19., 30., 600, 18., 12.),
    (18., 30., 700, 23.94, 23.94),
    (14.94, 30., 700, 24.9498, 24.9498),
    (12.06, 30., 700, 28.0998, 28.0998),
];

/// `.markdown p { margin: 0 0 20px }`, none for the last child.
pub const P_MARGIN: f32 = 20.;
/// `.markdown ul, ol { padding-left: 28px; margin: 8px 0 20px }`.
pub const LIST_PAD: f32 = 28.;
pub const LIST_MARGIN_TOP: f32 = 8.;
pub const LIST_MARGIN_BOTTOM: f32 = 20.;
/// `.markdown li { padding-left: 2px; margin: 5px 0 }`.
pub const ITEM_PAD: f32 = 2.;
pub const ITEM_MARGIN: f32 = 5.;
/// `.markdown blockquote { border-left: 2px; margin: 14px 0; padding: 2px 16px }`.
pub const QUOTE_RULE: f32 = 2.;
pub const QUOTE_MARGIN: f32 = 14.;
pub const QUOTE_PAD_Y: f32 = 2.;
pub const QUOTE_PAD_X: f32 = 16.;
/// `.markdown pre { margin: 12px 0 20px; padding: 15px 17px; border: 1px; max-height: 480px }`,
/// its strut `monospace` (Menlo) at 18px on 30px, `pre code` 14px on 24px.
pub const PRE_MARGIN_TOP: f32 = 12.;
pub const PRE_MARGIN_BOTTOM: f32 = 20.;
pub const PRE_PAD_Y: f32 = 15.;
pub const PRE_PAD_X: f32 = 17.;
pub const PRE_BORDER: f32 = 1.;
pub const PRE_MAX_HEIGHT: f32 = 480.;
pub const PRE_CODE_SIZE: f32 = 14.;
pub const PRE_CODE_LINE: f32 = 24.;
/// `.markdown code { font: 16px/1.4 … }`.
pub const CODE_SIZE: f32 = 16.;
pub const CODE_LINE: f32 = 22.4;
pub const CODE_RADIUS: f32 = 4.;
/// `hr`: the browser's, 1px inset on each side, `margin: .5em auto`.
pub const RULE_MARGIN: f32 = 9.;
/// `.markdown td, th { padding: 7px 12px; border-right, border-bottom: 1px }`,
/// `th:first-child { width: 26% }`.
pub const CELL_PAD_Y: f32 = 7.;
pub const CELL_PAD_X: f32 = 12.;
pub const FIRST_COLUMN: f32 = 0.26;
/// The Markdown's lengths: the prose's (the constants above), or a card's own between chats
/// (worklog/cards.rs: the prototype's `.md`, a glimpse at 12.5 on 18, extended at 14.5 on 22).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Metrics {
    pub headings: [(f32, f32, u16, f32, f32); 6],
    pub p_margin: f32,
    pub list_pad: f32,
    pub list_margin_top: f32,
    pub list_margin_bottom: f32,
    pub item_pad: f32,
    pub item_margin: f32,
    /// A code block: its code's size and line, its padding (y, x), its margins (top, bottom).
    pub pre_code: (f32, f32),
    pub pre_pad: (f32, f32),
    pub pre_margin: (f32, f32),
    /// Inline code's size and line.
    pub code: (f32, f32),
    pub quote_margin: f32,
    pub quote_pad_x: f32,
    pub rule_margin: f32,
    /// A table cell's padding (y, x), and the cells' size and line when not the text's.
    pub cell_pad: (f32, f32),
    pub cell_text: Option<(f32, f32)>,
}

impl Metrics {
    pub const PROSE: Metrics = Metrics {
        headings: HEADINGS,
        p_margin: P_MARGIN,
        list_pad: LIST_PAD,
        list_margin_top: LIST_MARGIN_TOP,
        list_margin_bottom: LIST_MARGIN_BOTTOM,
        item_pad: ITEM_PAD,
        item_margin: ITEM_MARGIN,
        pre_code: (PRE_CODE_SIZE, PRE_CODE_LINE),
        pre_pad: (PRE_PAD_Y, PRE_PAD_X),
        pre_margin: (PRE_MARGIN_TOP, PRE_MARGIN_BOTTOM),
        code: (CODE_SIZE, CODE_LINE),
        quote_margin: QUOTE_MARGIN,
        quote_pad_x: QUOTE_PAD_X,
        rule_margin: RULE_MARGIN,
        cell_pad: (CELL_PAD_Y, CELL_PAD_X),
        cell_text: None,
    };
}

/// A person's message (runtime.css, design.css): 18px on 26px, `padding: 9px 16px`, a 1px
/// border, at most `min(85%, 720px)` of the row, four lines before it is clamped.
pub const USER_LINE: f32 = 26.;
pub const USER_PAD_Y: f32 = 9.;
pub const USER_PAD_X: f32 = 16.;
pub const USER_BORDER: f32 = 1.;
pub const USER_MAX_LINES: usize = 4;
/// `.user-turn .user-text.is-clamped { max-height: 99px }`, its bubble's bottom padding 0.
pub const USER_CLAMPED: f32 = 99.;

/// The chat column's rows: `.message-list { width: calc(100% - 2 * var(--timeline-gutter)); max-width: var(--timeline-width) }`,
/// `calc(100% - 24px)` in a narrow column (`narrow`); a work row's prose is 16px in from each
/// side.
pub fn row_width(column: f32) -> f32 {
    if narrow(column) { column - 24. } else { (column - 2. * GUTTER).min(TIMELINE_WIDTH) }
}
/// Horizontal centre shared by the timeline and composer, before any
/// Riepilogo offset. A wide column leans up to 24 pt to the left.
pub fn row_center(column: f32) -> f32 {
    column / 2. - ((column - TIMELINE_WIDTH) / 2. - GUTTER).clamp(0., 24.)
}

/// design.css `--timeline-width`: the rows at their widest (948 until 2026-11-06, when the
/// person found the chat's margins too wide in every arrangement; 1100, then 1040 to leave the
/// ruler of chapters its room).
pub const TIMELINE_WIDTH: f32 = 1040.;
/// design.css `--timeline-gutter`: the room the column keeps each side, the ruler of chapters
/// in the left one (chapters.rs).
pub const GUTTER: f32 = 44.;
/// design.css `@container (max-width: 500px)`, on the chat's `.leaf` (the column less the
/// shell's slack): its own rules, whatever the window (media queries ask the window).
pub const NARROW_COLUMN: f32 = 500.;
pub fn narrow(column: f32) -> bool {
    column <= NARROW_COLUMN
}
/// A person's message in a narrow column (`.user-message { font-size: 16px }`).
pub const USER_NARROW_SIZE: f32 = 16.;
/// A table in a narrow column: `.markdown table { font-size: 15px; line-height: 24px }`,
/// `.markdown td, .markdown th { padding: 6px 9px }`.
pub const TABLE_NARROW_SIZE: f32 = 15.;
pub const TABLE_NARROW_LINE: f32 = 24.;
pub const CELL_NARROW_PAD_Y: f32 = 6.;
pub const CELL_NARROW_PAD_X: f32 = 9.;
pub fn prose_width(column: f32) -> f32 {
    row_width(column) - 32.
}

/// The colours of the timeline's text in one theme and style.
#[derive(Clone, Debug)]
pub struct Look {
    pub mode: Mode,
    /// The Markdown's lengths: the prose's, unless a card lays its own out (`Metrics`).
    pub metrics: Metrics,
    pub text: Hsla,
    pub strong: Hsla,
    pub quote: Hsla,
    pub quote_rule: Hsla,
    pub code_fill: Hsla,
    pub pre_fill: Hsla,
    pub pre_edge: Hsla,
    pub pre_radius: f32,
    pub cell_rule: Hsla,
    /// `hr`'s inset border: its top and its bottom.
    pub rule_dark: Hsla,
    pub rule_light: Hsla,
    pub bubble_fill: Hsla,
    pub bubble_edge: Hsla,
    pub bubble_radius: f32,
    pub user_text: Hsla,
    pub background: Hsla,
    /// Whether every table cell keeps its right and bottom rule (the light theme).
    pub cell_rules_all: bool,
    /// The bubble and the code block as the style paints them (gradients, rims, shadows),
    /// for the kit's painter; and their corners.
    pub bubble: Surface,
    pub pre: Surface,
    pub corners: Corners,
    /// Whether code in a code block keeps inline code's ground: the light theme's
    /// `.markdown code` outranks `.markdown pre code { background: transparent }`.
    pub pre_code_fill: bool,
    /// `--muted` (a turn's time and actions, a message's receipt), and the work log's
    /// `--work-verb` and `--work-detail` (the live row's numbers and its separators).
    pub muted: Hsla,
    pub verb: Hsla,
    pub detail: Hsla,
    /// The page's own ink (`--text`), what boxes that paint no text inherit.
    pub ink: Hsla,
    /// An attached chat's mark and title (`.chat-mention`), a file card's icon and its kind
    /// and size (`.attachment-file`).
    pub mention: Hsla,
    pub file_icon: Hsla,
    pub file_meta: Hsla,
    /// The native list's (marked): the column's narrow rules, design.css `@container
    /// (max-width: 500px)` (`narrow`): a person's message at 16 px, a table at 15/24 with its
    /// cells 6 × 9 in. The answer's own text keeps 18/30 (a later `.markdown` rule wins).
    pub narrow: bool,
}

/// A value as the cascade gives it: the first of the style's properties that is set, else
/// the stylesheet's literal; its colours moved by the colour theme either way.
fn cascade(vars: &BTreeMap<String, String>, mapping: Option<&Mapping>, chain: &[&str], literal: &str, property: &str) -> String {
    let value = var(vars, chain, literal);
    match mapping {
        Some(m) => css::theme_value(&value, property, m),
        None => value,
    }
}

/// Shared with the work log (marked: was private).
pub(crate) fn surface(vars: &BTreeMap<String, String>, mapping: Option<&Mapping>, bg: (&[&str], &str), border: (&[&str], &str), shadow: Option<&[&str]>, radius: (&[&str], &str)) -> Surface {
    let fill = cascade(vars, mapping, bg.0, bg.1, "background");
    Surface {
        fill: css::paint(&fill).unwrap_or(css::Paint::Solid(gpui::transparent_black())),
        rim: css::rim(&fill),
        border: css::border(&cascade(vars, mapping, border.0, border.1, "border")),
        edge: None,
        shadows: shadow.map(|chain| css::shadows(&cascade(vars, mapping, chain, "0 0 transparent", "box-shadow"))).unwrap_or_default(),
        radius: css::px(&cascade(vars, mapping, radius.0, radius.1, "border-radius")).unwrap_or(0.),
    }
}

/// `var(--a, var(--b, literal))` against the style's properties.
fn var(vars: &BTreeMap<String, String>, chain: &[&str], literal: &str) -> String {
    chain.iter().find_map(|name| vars.get(*name).cloned()).unwrap_or_else(|| literal.to_string())
}

fn paint(value: &str) -> Hsla {
    css::paint(value).map(|p| p.solid()).or_else(|| css::color(value)).unwrap_or(gpui::transparent_black())
}

/// A `border` value's colour.
fn edge(value: &str) -> Hsla {
    css::border(value).map(|(_, c)| c).unwrap_or(gpui::transparent_black())
}

fn hex(v: u32) -> Hsla {
    rgb(v).into()
}

fn rgb_of(c: Hsla) -> [u8; 3] {
    let c = gpui::Rgba::from(c);
    [c.r, c.g, c.b].map(|v| (v * 255.).round() as u8)
}

impl Look {
    /// The look of Settings › Appearance: the style's properties, the stylesheets' literals
    /// moved by the colour theme as chromeTheme.ts moves them, the page's ground the kit's.
    pub fn new(mode: Mode, style: &StyleDoc, appearance: Option<&Appearance>) -> Look {
        let mut look = Look::literal(mode, style);
        let theme: Option<&ChromeTheme> = appearance.map(|a| if mode == Mode::Dark { &a.themes.dark } else { &a.themes.light });
        let mapping = theme.and_then(|t| Mapping::new(mode, t));
        let vars = sheet_vars(style, mode);
        let dark = mode == Mode::Dark;
        // `.user-message` and `.markdown pre`, as design.css and the style's sheet paint them.
        look.bubble = surface(
            &vars,
            mapping.as_ref(),
            (&["--s-message-bg", "--s-card-bg"], if dark { "#1d1d1d" } else { "#f1f1f1" }),
            (&["--s-message-border", "--s-card-border"], if dark { "1px solid #292929" } else { "1px solid #d9d9d9" }),
            Some(&["--s-message-shadow", "--s-card-shadow"]),
            (&["--s-message-radius", "--s-card-radius"], "18px"),
        );
        look.pre = surface(
            &vars,
            mapping.as_ref(),
            (&["--s-code-bg", "--s-field-bg"], if dark { "#1b1b1b" } else { "#f2f2f2" }),
            (&["--s-code-border", "--s-field-border"], if dark { "1px solid #2d2d2d" } else { "1px solid #e0e0e0" }),
            None,
            (&["--s-code-radius", "--s-field-radius"], "10px"),
        );
        look.corners = style.shapes.corners;
        look.bubble_fill = look.bubble.fill.solid();
        look.bubble_edge = look.bubble.border.map_or(gpui::transparent_black(), |(_, c)| c);
        look.bubble_radius = look.bubble.radius;
        look.pre_fill = look.pre.fill.solid();
        look.pre_edge = look.pre.border.map_or(gpui::transparent_black(), |(_, c)| c);
        look.pre_radius = look.pre.radius;
        let Some(appearance) = appearance else { return look };
        let Some(mapping) = mapping else { return look };
        let moved = |c: Hsla, property: &str| paint(&css::theme_value(&css::to_hex(rgb_of(c)), property, &mapping));
        look.text = moved(look.text, "color");
        look.strong = moved(look.strong, "color");
        look.quote = moved(look.quote, "color");
        look.quote_rule = moved(look.quote_rule, "border-left");
        look.code_fill = moved(look.code_fill, "background");
        look.cell_rule = moved(look.cell_rule, "border-right");
        look.user_text = moved(look.user_text, "color");
        look.muted = moved(look.muted, "color");
        look.verb = moved(look.verb, "color");
        look.detail = moved(look.detail, "color");
        look.ink = moved(look.ink, "color");
        look.mention = moved(look.mention, "color");
        look.file_icon = moved(look.file_icon, "color");
        look.file_meta = moved(look.file_meta, "color");
        look.background = Theme::new(appearance, style, mode).bg;
        look
    }

    fn literal(mode: Mode, style: &StyleDoc) -> Look {
        let vars = sheet_vars(style, mode);
        let dark = mode == Mode::Dark;
        let radius = |v: String| css::px(&v).unwrap_or(10.);
        Look {
            mode,
            metrics: Metrics::PROSE,
            // design.css `.markdown { color: #dedede }`; light: #212121.
            text: hex(if dark { 0xdedede } else { 0x212121 }),
            strong: hex(if dark { 0xe5e5e5 } else { 0x1a1a1a }),
            quote: hex(if dark { 0xaaaaaa } else { 0x555555 }),
            quote_rule: hex(if dark { 0x444444 } else { 0xc7c7c7 }),
            code_fill: hex(if dark { 0x232323 } else { 0xeaeaea }),
            pre_fill: paint(&var(&vars, &["--s-code-bg", "--s-field-bg"], if dark { "#1b1b1b" } else { "#f2f2f2" })),
            pre_edge: edge(&var(&vars, &["--s-code-border", "--s-field-border"], if dark { "1px solid #2d2d2d" } else { "1px solid #e0e0e0" })),
            pre_radius: radius(var(&vars, &["--s-code-radius", "--s-field-radius"], "10px")),
            cell_rule: hex(if dark { 0x292929 } else { 0xe4e4e4 }),
            // `border: 1px inset gray`: Chromium darkens the top and left of an inset border.
            // The native list's (marked): as the corpus's pictures paint `1px inset gray` in
            // both themes, the top 154 and the bottom 238 (the computed colour stays gray).
            rule_dark: hex(0x9a9a9a),
            rule_light: hex(0xeeeeee),
            // `.user-message`: the message's style material, else the card's; light has its own rule.
            bubble_fill: if dark { paint(&var(&vars, &["--s-message-bg", "--s-card-bg"], "#1d1d1d")) } else { hex(0xf1f1f1) },
            bubble_edge: if dark { edge(&var(&vars, &["--s-message-border", "--s-card-border"], "1px solid #292929")) } else { hex(0xd9d9d9) },
            bubble_radius: radius(var(&vars, &["--s-message-radius", "--s-card-radius"], "18px")),
            user_text: hex(if dark { 0xdedede } else { 0x333333 }),
            background: hex(if dark { 0x141414 } else { 0xffffff }),
            cell_rules_all: !dark,
            bubble: Surface { fill: css::Paint::Solid(gpui::transparent_black()), rim: None, border: None, edge: None, shadows: Vec::new(), radius: 18. },
            pre: Surface { fill: css::Paint::Solid(gpui::transparent_black()), rim: None, border: None, edge: None, shadows: Vec::new(), radius: 10. },
            corners: Corners::Round,
            pre_code_fill: !dark,
            // design.css `--muted: #969696` (light `#777`); work-log.css `--work-verb: #a2a2a2`,
            // `--work-detail: #6d6d6d` (light as the reference resolves them).
            muted: hex(if dark { 0x969696 } else { 0x696969 }),
            verb: hex(if dark { 0xa2a2a2 } else { 0x5b5b5b }),
            detail: hex(if dark { 0x6d6d6d } else { 0x989898 }),
            ink: hex(if dark { 0xdedede } else { 0x333333 }),
            mention: hex(if dark { 0x8fb1dd } else { 0x2c66b8 }),
            file_icon: hex(if dark { 0x929292 } else { 0x7a7a7a }),
            file_meta: hex(if dark { 0x868686 } else { 0x7a7a7a }),
            narrow: false,
        }
    }
}
