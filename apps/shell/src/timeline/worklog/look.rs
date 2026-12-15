//! The work log's colours and surfaces, as its stylesheets resolve them (work-log.css,
//! transcript-view.css, runtime.css, questions.css, workspace-diff.css, design.css, in the
//! order the page loads them), for one theme, style and colour theme. Each colour is written
//! as the dark stylesheet writes it and as the generated light theme writes it
//! (theme-light.generated.css: the dark literal mirrored, or a light rule of its own), then
//! moved by the colour theme of Settings › Appearance as chromeTheme.ts moves it. Surfaces
//! read the style's properties first (`--s-events-*`, `--s-card-*`, `--s-code-*`…), as the
//! cascade does. docs/timeline-style.md lists what the page resolves them to.
use crate::kit::Mode;
use crate::kit::css::{self, ChromeTheme, Mapping};
use crate::kit::style::{Corners, StyleDoc, sheet_vars};
use crate::kit::theme::{Appearance, Surface, Theme};
use crate::timeline::style::{Look, surface};
use gpui::Hsla;
use std::collections::BTreeMap;

/// One colour of the stylesheets: the dark literal and the light one.
#[derive(Clone, Copy)]
pub struct Pair<'a>(pub &'a str, pub &'a str);

#[derive(Clone, Debug)]
pub struct WorkLook {
    /// Which look this is, of all those made: another for every `new` (what was laid out for
    /// one and kept is not for another: `markdown_streaming`).
    pub stamp: u64,
    pub mode: Mode,
    /// The answer's Markdown, the prototype's look.
    pub md: Look,
    pub corners: Corners,
    /// Settings › Appearance › timeline icons: the rows' leading glyphs.
    pub icons: bool,
    // design.css tokens through the colour theme.
    pub text: Hsla,
    /// What the timeline's elements inherit: `--text` in the dark, #333 in the light (read
    /// from the page's rows: the column's own colour).
    pub ink: Hsla,
    pub muted: Hsla,
    pub faint: Hsla,
    pub border: Hsla,
    pub ground: Hsla,
    // work-log.css.
    pub verb: Hsla,
    pub detail: Hsla,
    pub failed: Hsla,
    /// A started chat that asks the person, and one that failed, as the sidebar's dots say them
    /// (`tone-amber`, `tone-red`): the wait line's dots and words (design D).
    pub attention: Hsla,
    pub danger: Hsla,
    /// `--cadrega-text-secondary`: the verb's grey in the dark, its own in the light.
    pub secondary: Hsla,
    /// `--cadrega-text-muted`: the detail's grey in the dark, its own in the light.
    pub muted_work: Hsla,
    /// `color-mix(in srgb, var(--cadrega-border-subtle) 72%, transparent)`.
    pub ring: Hsla,
    pub rule_shine: Hsla,
    pub shimmer_base: Hsla,
    pub shimmer_shine: Hsla,
    /// The timeline's own ground behind a group's fades (`--cadrega-surface-timeline`).
    pub fade_surface: Hsla,
    pub thumb: Hsla,
    // transcript-view.css.
    pub thought: Hsla,
    pub glyph: Hsla,
    pub card_label: Hsla,
    pub command: Hsla,
    pub prompt: Hsla,
    pub path: Hsla,
    pub output: Hsla,
    pub error: Hsla,
    pub note: Hsla,
    pub foot: Hsla,
    pub diff_row: Hsla,
    pub diff_n: Hsla,
    pub diff_add_bg: Hsla,
    pub diff_add: Hsla,
    pub diff_add_n: Hsla,
    pub diff_del_bg: Hsla,
    pub diff_del: Hsla,
    pub diff_del_n: Hsla,
    pub steps: Hsla,
    pub step_mark: Hsla,
    pub step_ink: Hsla,
    pub step_idle: Hsla,
    pub step_running: Hsla,
    pub step_running_top: Hsla,
    pub step_failed: Hsla,
    /// workspace-diff.css `--diff-additions`, `--diff-deletions`.
    pub additions: Hsla,
    pub deletions: Hsla,
    // The plan card.
    pub plan_md: Hsla,
    pub plan_fade: (Hsla, Hsla),
    pub plan_hover: Hsla,
    // runtime.css.
    pub notice: Hsla,
    pub notice_rule: Hsla,
    pub notice_failed: Hsla,
    pub notice_failed_rule: Hsla,
    pub details_output: Hsla,
    pub action_hover: Hsla,
    // `:focus-visible`.
    /// `.work-item-toggle`: 2px.
    pub focus_toggle: Hsla,
    /// A group's title: the accent at 25 % in the dark; the light theme's button rule.
    pub focus_group: (f32, Hsla),
    /// `button:focus-visible`: 1px.
    pub focus_button: Hsla,
    /// `outline: auto`: Chromium's default ring (#E59700, #99C8FF in a dark scheme) as the
    /// page's pictures show it, through its colour management: #DA9B35, #A3C7FA.
    pub focus_auto: Hsla,
    // questions.css.
    pub question: Hsla,
    pub question_header: Hsla,
    pub question_rule: Hsla,
    pub question_dt: Hsla,
    pub question_em: Hsla,
    // Surfaces.
    pub card: Surface,
    /// The plan above the live row (`.flow-checklist.plan-veil`, plan-marks.css): the events'
    /// frame with its ground at 60 % and its border or rim quieter, no shadows (`veiled`).
    pub checklist: Surface,
    /// That card's steps (`.flow-checklist.plan-veil .plan-steps`): at work a little crisper
    /// than the text, to do and done a little quieter than the verb and the detail (`plan_inks`).
    pub checklist_inks: PlanInks,
    pub field: Surface,
    pub plan: Surface,
    pub summary: Surface,
    pub details: Surface,
    pub notice_ground: Surface,
    // The diff card after a turn (workspace-diff.css).
    pub diff_card: Surface,
    pub diff_band: Hsla,
    pub diff_rule: Hsla,
    pub diff_button: Surface,
    pub document_fill: Hsla,
    pub border_strong: Hsla,
    /// Under the pointer: a file's row, «Controllo» (its ground and rule), the band of the rest.
    pub diff_row_hover: Hsla,
    pub diff_button_hover: (Hsla, Hsla),
    pub diff_more_hover: Hsla,
    // The wait box (agents-panel.css): a chip of the style; the rings of its buttons
    // (`--cadrega-accent-primary`).
    pub chip: Surface,
    pub accent: Hsla,
    /// A picture's frame (`.attachment-preview`: its ground, rule, 8px corners, the card's
    /// shadow).
    pub preview: Surface,
    /// `.activity-page`'s size, and `.activity-read-error`'s ink.
    pub page_size: f32,
    pub read_error: Hsla,
    /// A message between chats as a card (cards.rs).
    pub cards: CardLook,
    /// The page's colours, for what is resolved where it is drawn.
    pub css: Css,
}

/// A card between chats, as the prototype draws it (`fume/index5.html`, «Fumé · in rilievo»):
/// its frame the events' sheet (a sent one a step higher), the message on the `raised`
/// material; in Flat the prototype's Flat values. Text inks are the stylesheets' (moved by the
/// colour theme, mirrored in the light theme); v7's lights are the title's ink, faint.
#[derive(Clone, Debug)]
pub struct CardLook {
    pub frame_in: Surface,
    pub frame_out: Surface,
    pub sheet_in: Surface,
    pub sheet_out: Surface,
    /// The head's light under the pointer (orchestra-cards-v7, «Luce + scritte»): the title's
    /// ink at 7 %; the sheet's, at 4 % over it.
    pub light: Hsla,
    pub sheet_light: Hsla,
    /// A chat's name on a head (v7 `--mc-name`): the part before « · », and the badge's arrow.
    pub name: Hsla,
    /// The head: its words, the kind and time, the arrow of a received card (the link blue).
    pub head: Hsla,
    pub kind: Hsla,
    pub arrow_in: Hsla,
    pub count: Hsla,
    pub count_ground: Hsla,
    pub title: Hsla,
    pub glimpse: Hsla,
    pub open_text: Hsla,
    pub strong: Hsla,
    pub focus: Hsla,
}


/// Resolves the stylesheets' values in a mode, a style and a colour theme.
#[derive(Clone, Debug)]
pub struct Css {
    pub mode: Mode,
    map: Option<Mapping>,
    vars: BTreeMap<String, String>,
}

impl Css {
    pub fn new(mode: Mode, style: &StyleDoc, appearance: Option<&Appearance>) -> Css {
        let theme: Option<&ChromeTheme> = appearance.map(|a| if mode == Mode::Dark { &a.themes.dark } else { &a.themes.light });
        Css { mode, map: theme.and_then(|t| Mapping::new(mode, t)), vars: sheet_vars(style, mode) }
    }

    /// A declaration's value in this mode, through the colour theme.
    pub fn value(&self, pair: Pair<'_>, property: &str) -> String {
        let v = if self.mode == Mode::Dark { pair.0 } else { pair.1 };
        match &self.map {
            Some(m) => css::theme_value(v, property, m),
            None => v.to_string(),
        }
    }

    /// `var(--a, var(--b, literal))`: the style's first property set, else the literal.
    pub fn var_color(&self, chain: &[&str], pair: Pair<'_>) -> Hsla {
        let value = chain.iter().find_map(|n| self.vars.get(*n).cloned()).unwrap_or_else(|| (if self.mode == Mode::Dark { pair.0 } else { pair.1 }).to_string());
        let value = match &self.map {
            Some(m) => css::theme_value(&value, "background", m),
            None => value,
        };
        css::color(&value).or_else(|| css::paint(&value).map(|p| p.solid())).unwrap_or(gpui::transparent_black())
    }

    pub fn color(&self, pair: Pair<'_>) -> Hsla {
        let v = self.value(pair, "color");
        css::color(&v).or_else(|| css::paint(&v).map(|p| p.solid())).unwrap_or(gpui::transparent_black())
    }

    /// A surface: the style's chain of properties first, then the literal.
    pub fn surface(&self, bg: (&[&str], Pair<'_>), border: (&[&str], Pair<'_>), shadow: Option<(&[&str], Pair<'_>)>, radius: (&[&str], &str)) -> Surface {
        fn pick<'p>(mode: Mode, p: Pair<'p>) -> &'p str {
            if mode == Mode::Dark { p.0 } else { p.1 }
        }
        let lit = |p| pick(self.mode, p);
        let mut s = surface(&self.vars, self.map.as_ref(), (bg.0, lit(bg.1)), (border.0, lit(border.1)), None, radius);
        if let Some((chain, literal)) = shadow {
            let value = chain.iter().find_map(|n| self.vars.get(*n).cloned()).unwrap_or_else(|| lit(literal).to_string());
            let value = match &self.map {
                Some(m) => css::theme_value(&value, "box-shadow", m),
                None => value,
            };
            s.shadows = css::shadows(&value);
        }
        s
    }
}

fn mix(c: Hsla, alpha: f32) -> Hsla {
    Hsla { a: c.a * alpha, ..c }
}

/// `color-mix(in srgb, a p%, b)`, both opaque.
fn mix2(a: Hsla, b: Hsla, p: f32) -> Hsla {
    let (a, b) = (gpui::Rgba::from(a), gpui::Rgba::from(b));
    gpui::Rgba { r: a.r * p + b.r * (1. - p), g: a.g * p + b.g * (1. - p), b: a.b * p + b.b * (1. - p), a: 1. }.into()
}

/// How much of the events' ground a plan's card keeps (plan-marks.css `.plan-veil::before`).
pub const PLAN_VEIL: f32 = 0.6;
/// How much of the events' border or rim it keeps (plan-marks.css `.plan-veil::after`): Fumé's
/// #383838→#242424 over its #141414 page reads #303030→#222, a quieter edge in every style.
pub const PLAN_RIM: f32 = 0.78;

/// A plan card's three inks: the step at work, those to do, those done.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlanInks {
    pub running: Hsla,
    pub pending: Hsla,
    pub done: Hsla,
}

/// The step at work lifted 18 % towards the far end of the scheme (white in the dark, black in
/// the light), those to do at 94 % of the verb's grey, those done at 89 % of the detail's, over the
/// card (plan-marks.css): in dark Fumé #e4e4e4, #9a9a9a, #636363.
pub fn plan_inks(text: Hsla, verb: Hsla, detail: Hsla, dark: bool) -> PlanInks {
    let far: Hsla = if dark { gpui::white() } else { gpui::black() };
    PlanInks { running: mix2(text, far, 0.82), pending: mix(verb, 0.94), done: mix(detail, 0.89) }
}

/// A surface with its ground at `ground` of its opacity (each stop of a gradient), its border
/// and rim at `edge` of theirs, its radius kept, and no shadows: the plan's veiled card over the chat.
pub fn veiled(s: &Surface, ground: f32, edge: f32) -> Surface {
    use crate::kit::css::Paint;
    let fade = |p: &Paint, k: f32| match p {
        Paint::Solid(c) => Paint::Solid(mix(*c, k)),
        Paint::Vertical(stops) => Paint::Vertical(stops.iter().map(|(c, at)| (mix(*c, k), *at)).collect()),
    };
    Surface {
        fill: fade(&s.fill, ground),
        rim: s.rim.as_ref().map(|r| fade(r, edge)),
        border: s.border.map(|(w, c)| (w, mix(c, edge))),
        edge: s.edge.map(|c| mix(c, edge)),
        shadows: Vec::new(),
        radius: s.radius,
    }
}

const CARD_BG: &[&str] = &["--s-events-bg", "--s-card-bg"];
const CARD_BORDER: &[&str] = &["--s-events-border", "--s-card-border"];
const CARD_SHADOW: &[&str] = &["--s-events-shadow", "--s-card-shadow"];
const CARD_RADIUS: &[&str] = &["--s-events-radius", "--s-card-radius"];
const CODE_BG: &[&str] = &["--s-code-bg", "--s-field-bg"];
const CODE_BORDER: &[&str] = &["--s-code-border", "--s-field-border"];
const CODE_SHADOW: &[&str] = &["--s-code-shadow", "--s-field-shadow"];
const CODE_RADIUS: &[&str] = &["--s-code-radius", "--s-field-radius"];

impl WorkLook {
    pub fn new(mode: Mode, style: &StyleDoc, appearance: Option<&Appearance>, icons: bool) -> WorkLook {
        let css = Css::new(mode, style, appearance);
        let c = |dark: &'static str, light: &'static str| css.color(Pair(dark, light));
        let theme = Theme::new(appearance.unwrap_or(&Appearance::default()), style, mode);
        let border = theme.border;
        let ring = mix(border, 0.72);
        // The ring as the stylesheet writes it, before the colour theme: the surfaces' cascade
        // moves their literals itself.
        let plain_border = Theme::new(&Appearance::default(), style, mode).border;
        let ring_hex = |c: Hsla| -> String {
            let r = gpui::Rgba::from(c);
            let v = |f: f32| (f * 255.).round() as u8;
            format!("1px solid rgb({} {} {} / {})", v(r.r), v(r.g), v(r.b), r.a)
        };
        let ring_owned = ring_hex(mix(plain_border, 0.72));
        let ring_text = ring_owned.as_str();
        let dark = mode == Mode::Dark;
        // The flow card's surface and inset (`.work-turn.work-flow`), and the field's.
        let card = css.surface(
            (CARD_BG, Pair("#181818", "#f5f5f5")),
            (CARD_BORDER, Pair(ring_text, ring_text)),
            Some((CARD_SHADOW, Pair("inset 0 1px 0 #ffffff08, inset 0 -1px 0 #00000030", "inset 0 1px 0 #00000008, inset 0 -1px 0 #00000030"))),
            (CARD_RADIUS, "10px"),
        );
        let checklist = veiled(&card, PLAN_VEIL, PLAN_RIM);
        let field = css.surface((CODE_BG, Pair("#131313", "#fafafa")), (CODE_BORDER, Pair(ring_text, ring_text)), None, (CODE_RADIUS, "7px"));
        let plan = css.surface(
            (&["--s-turn-bg", "--s-card-bg"], Pair("#1a1a1a", "#f3f3f3")),
            (&["--s-turn-border", "--s-card-border"], Pair("1px solid #2a2a2a", "1px solid #e3e3e3")),
            Some((&["--s-turn-shadow", "--s-card-shadow"], Pair("none", "none"))),
            (&["--s-turn-radius", "--s-card-radius"], "12px"),
        );
        let summary = css.surface((&["--s-card-bg"], Pair("#191919", "#f4f4f4")), (&["--s-card-border"], Pair("1px solid #343434", "1px solid #d9d9d9")), None, (&["--s-card-radius"], "14px"));
        let details = css.surface(
            (CODE_BG, Pair("#181818", "#f5f5f5")),
            (CODE_BORDER, Pair(ring_text, ring_text)),
            Some((CODE_SHADOW, Pair("inset 0 1px 0 #ffffff08, inset 0 -1px 0 #00000030", "inset 0 1px 0 #00000008, inset 0 -1px 0 #00000030"))),
            (CODE_RADIUS, "8px"),
        );
        let notice_ground = css.surface((CODE_BG, Pair("#1b1b1b", "#f2f2f2")), (&[], Pair("none", "none")), None, (&[], "5px"));
        let text = theme.text;
        let verb = c("#a2a2a2", "#5d5d5d");
        let detail = c("#6d6d6d", "#929292");
        let diff_card = css.surface(
            (&["--s-turn-bg", "--s-card-bg"], Pair("#161616", "#f7f7f7")),
            (&["--s-turn-border", "--s-card-border"], Pair("1px solid #2a2a2a", "1px solid #e3e3e3")),
            Some((&["--s-turn-shadow", "--s-card-shadow"], Pair("none", "none"))),
            (&["--s-turn-radius", "--s-card-radius"], "12px"),
        );
        let diff_button = css.surface((&["--s-button-bg"], Pair("#222222", "#ebebeb")), (&["--s-button-border"], Pair("1px solid #303030", "1px solid #dddddd")), None, (&["--s-button-radius"], "9px"));
        // `var(--s-chip-bg, var(--raised))`, `1px solid var(--border-strong)`: the tokens as written.
        let plain = Theme::new(&Appearance::default(), style, mode);
        let hexed = |c: Hsla| {
            let r = gpui::Rgba::from(c);
            css::to_hex([r.r, r.g, r.b].map(|v| (v * 255.).round() as u8))
        };
        let raised = hexed(plain.raised);
        let strong = format!("1px solid {}", hexed(plain.border_strong));
        let chip = css.surface(
            (&["--s-chip-bg"], Pair(&raised, &raised)),
            (&["--s-chip-border"], Pair(&strong, &strong)),
            Some((&["--s-chip-shadow"], Pair("inset 0 1px 0 rgba(255, 255, 255, 0.06)", "inset 0 1px 0 rgba(255, 255, 255, 0.06)"))),
            (&["--s-chip-radius"], "8px"),
        );
        let plan_fill = plan.fill.solid();
        let _ = dark;
        let cards = card_look(&css, style, mode, &c, theme.accent);
        static MADE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        WorkLook {
            stamp: MADE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            mode,
            md: Look::new(mode, style, appearance),
            corners: style.shapes.corners,
            icons,
            text,
            ink: c("#dedede", "#333333"),
            muted: theme.muted,
            faint: theme.faint,
            border,
            ground: theme.bg,
            verb,
            detail,
            attention: theme.marks.amber,
            danger: theme.marks.red,
            failed: c("#d7998c", "#733528"),
            secondary: c("#a2a2a2", "#464646"),
            muted_work: c("#6d6d6d", "#7a7a7a"),
            ring,
            rule_shine: mix2(text, border, 0.72),
            shimmer_base: c("#858585", "#7a7a7a"),
            shimmer_shine: c("#dddddd", "#222222"),
            fade_surface: c("#141414", "#f9f9f9"),
            thumb: mix2(c("#a9a9a9", "#565656"), border, 0.46),
            thought: c("#8c8c8c", "#737373"),
            glyph: c("#d0d0d0", "#2f2f2f"),
            card_label: c("#8a8a8a", "#757575"),
            command: c("#d6d6d6", "#292929"),
            prompt: c("#707070", "#8f8f8f"),
            path: c("#8a8a8a", "#757575"),
            output: c("#bdbdbd", "#424242"),
            error: c("#d7998c", "#733528"),
            note: c("#707070", "#8f8f8f"),
            foot: c("#8a8a8a", "#757575"),
            diff_row: c("#c9c9c9", "#363636"),
            diff_n: c("#6d6d6d", "#929292"),
            diff_add_bg: c("#2ea04324", "#3fc85824"),
            diff_add: c("#d3ecd7", "#132c17"),
            diff_add_n: c("#6fbf7d", "#40904e"),
            diff_del_bg: c("#f8514924", "#b60f0724"),
            diff_del: c("#f2cfcc", "#33100d"),
            diff_del_n: c("#e0857d", "#82271f"),
            steps: c("#c8c8c8", "#373737"),
            step_mark: c("#8a8a8ac2", "#757575c2"),
            step_ink: c("#1a1a1a", "#f3f3f3"),
            step_idle: c("#8a8a8a94", "#75757594"),
            step_running: c("#8a8a8a4d", "#7575754d"),
            step_running_top: c("#c8c8c8", "#373737"),
            step_failed: c("#c58576", "#89493a"),
            additions: c("#48a04d", "#4aa44f"),
            deletions: c("#ce4035", "#a93229"),
            plan_md: c("#dedede", "#373737"),
            plan_fade: (mix(plan_fill, 0x75 as f32 / 255.), mix(plan_fill, 0xf0 as f32 / 255.)),
            plan_hover: c("#242424", "#e9e9e9"),
            notice: c("#aaaaaa", "#555555"),
            notice_rule: c("#575757", "#aeaeae"),
            notice_failed: c("#d4a896", "#693d2b"),
            notice_failed_rule: c("#c78b76", "#894d38"),
            details_output: c("#c9c9c9", "#363636"),
            action_hover: c("rgb(255 255 255 / 6%)", "rgb(0 0 0 / 6%)"),
            focus_toggle: c("#666666", "#999999"),
            focus_group: if mode == Mode::Dark { (2., mix(c("#a9a9a9", "#565656"), 0.25)) } else { (1., c("#777777", "#888888")) },
            focus_button: c("#777777", "#888888"),
            focus_auto: gpui::rgb(if mode == Mode::Dark { 0xa3c7fa } else { 0xda9b35 }).into(),
            question: c("#dedede", "#212121"),
            question_header: c("#939393", "#6c6c6c"),
            question_rule: c("#333333", "#dadada"),
            question_dt: c("#727272", "#8d8d8d"),
            question_em: c("#747474", "#8b8b8b"),
            card,
            field,
            plan,
            checklist,
            checklist_inks: plan_inks(text, verb, detail, dark),
            summary,
            details,
            notice_ground,
            diff_card,
            diff_band: css.var_color(&["--s-turn-solid", "--s-card-solid"], Pair("#1a1a1a", "#f3f3f3")),
            diff_rule: c("#262626", "#e7e7e7"),
            diff_button,
            document_fill: c("#121212", "#fbfbfb"),
            border_strong: theme.border_strong,
            diff_row_hover: c("rgb(255 255 255 / 3%)", "rgb(0 0 0 / 3%)"),
            diff_button_hover: (c("#292929", "#e4e4e4"), c("#3a3a3a", "#d3d3d3")),
            diff_more_hover: c("#1f1f1f", "#eeeeee"),
            chip,
            accent: c("#a9a9a9", "#565656"),
            page_size: 10.,
            read_error: c("#e7a092", "#6d2618"),
            preview: css.surface((&[], Pair("#191919", "#f4f4f4")), (&[], Pair("1px solid #292929", "1px solid #e4e4e4")), Some((&["--s-card-shadow"], Pair("none", "none"))), (&[], "8px")),
            cards,
            css: Css::new(mode, style, appearance),
        }
    }

    pub fn dark(&self) -> bool {
        self.mode == Mode::Dark
    }
}

/// A surface of the style's own rule (a component or a material at a height), else the literal.
fn rule_surface(css: &Css, rule: Option<BTreeMap<String, String>>, bg: Pair<'_>, border: Pair<'_>, shadow: Pair<'_>, radius: &str) -> Surface {
    match rule {
        Some(rule) => {
            let own = Css { vars: rule.into_iter().map(|(k, v)| (format!("--r-{k}"), v)).collect(), ..css.clone() };
            own.surface((&["--r-bg"], bg), (&["--r-border"], border), Some((&["--r-shadow"], shadow)), (&[], radius))
        }
        None => css.surface((&[], bg), (&[], border), Some((&[], shadow)), (&[], radius)),
    }
}

fn card_look(css: &Css, style: &StyleDoc, mode: Mode, c: &dyn Fn(&'static str, &'static str) -> Hsla, accent: Hsla) -> CardLook {
    use crate::kit::style::{ComponentId, MaterialId, component_raised, material_at};
    // The light theme's own values: the dark literals mirrored as the generated sheet mirrors them.
    let m = |v: &str, property: &str| css::mirror_sheet(v, property);
    let (f_in, f_in_edge, f_out, f_out_edge) = ("#1a1a1a", "1px solid #262626", "#1f1f1f", "1px solid #333333");
    let (s_in, s_out) = ("#262626", "#2b2b2b");
    let pair = |d: &'static str, prop: &str| -> (&'static str, String) { (d, m(d, prop)) };
    let (fi, fil) = pair(f_in, "background");
    let (fe, fel) = pair(f_in_edge, "border");
    let (fo, fol) = pair(f_out, "background");
    let (foe, foel) = pair(f_out_edge, "border");
    let (si, sil) = pair(s_in, "background");
    let (so, sol) = pair(s_out, "background");
    // The frame: the events' rule as the style resolves it (`--s-events-*`, else the card
    // family's); a sent one a step higher. Flat has no rule: the prototype's Flat values.
    let events = ["--s-events-bg", "--s-events-border", "--s-events-shadow", "--s-card-bg", "--s-card-border", "--s-card-shadow"].iter().any(|k| css.vars.contains_key(*k));
    let frame_in = if events {
        css.surface((CARD_BG, Pair(fi, &fil)), (CARD_BORDER, Pair(fe, &fel)), Some((CARD_SHADOW, Pair("none", "none"))), (&[], "20px"))
    } else {
        css.surface((&[], Pair(fi, &fil)), (&[], Pair(fe, &fel)), None, (&[], "20px"))
    };
    let frame_out = rule_surface(css, component_raised(style, mode, ComponentId::Events, 1), Pair(fo, &fol), Pair(foe, &foel), Pair("none", "none"), "20px");
    let sheet = |up: usize, bg: &'static str, light: &str| rule_surface(css, material_at(style, mode, MaterialId::Raised, up), Pair(bg, light), Pair("none", "none"), Pair("none", "none"), "14px");
    let sheet_in = sheet(1, si, &sil);
    let sheet_out = sheet(1, so, &sol);
    let ink = |d: &str| css.color(Pair(d, &m(d, "color")));
    let _ = c;
    let title = ink("#e9e9e9");
    CardLook {
        frame_in,
        frame_out,
        sheet_in,
        sheet_out,
        light: mix(title, 0.07),
        sheet_light: mix(title, 0.04),
        name: ink("#c4c4c4"),
        head: ink("#969696"),
        kind: ink("#a2a2a2"),
        arrow_in: c("#8fb1dd", "#2c66b8"),
        count: ink("#bdbdbd"),
        count_ground: css.color(Pair("rgba(255, 255, 255, 0.07)", "rgba(0, 0, 0, 0.06)")),
        title,
        glimpse: ink("#a9a9a9"),
        open_text: ink("#d2d2d2"),
        strong: ink("#dcdcdc"),
        focus: mix(accent, 0.6),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rgb(c: Hsla) -> [u8; 3] {
        let c = gpui::Rgba::from(c);
        [c.r, c.g, c.b].map(|v| (v * 255.).round() as u8)
    }

    /// The corpus's look (scripts/shell/timeline-corpus/look): what docs/timeline-style.md
    /// read from the page for the work log's text.
    #[test]
    fn colours_are_the_pages() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../scripts/shell/timeline-corpus/look");
        let appearance: Appearance = serde_json::from_str(&std::fs::read_to_string(format!("{dir}/appearance.json")).unwrap()).unwrap();
        let style = StyleDoc::certified_one("fume").unwrap();
        let dark = WorkLook::new(Mode::Dark, &style, Some(&appearance), false);
        let light = WorkLook::new(Mode::Light, &style, Some(&appearance), false);
        assert_eq!(rgb(dark.verb), [159, 159, 159]);
        assert_eq!(rgb(light.verb), [91, 91, 91]);
        assert_eq!(rgb(dark.detail), [104, 104, 104]);
        assert_eq!(rgb(light.detail), [152, 152, 152]);
        assert_eq!(rgb(dark.failed), [215, 153, 140]);
        assert_eq!(rgb(light.failed), [115, 53, 40]);
        assert_eq!(rgb(light.secondary), [65, 65, 65]);
        assert_eq!(rgb(light.muted_work), [124, 124, 124]);
        assert_eq!(rgb(dark.thought), [136, 136, 136]);
        assert_eq!(rgb(light.thought), [116, 116, 116]);
        assert_eq!(rgb(dark.card_label), [134, 134, 134]);
        assert_eq!(rgb(dark.command), [214, 214, 214]);
        assert_eq!(rgb(dark.output), [188, 188, 188]);
        assert_eq!(rgb(light.output), [60, 60, 60]);
        assert_eq!(rgb(dark.border), [29, 29, 29]);
        assert_eq!(rgb(dark.glyph), [207, 207, 207]);
        assert_eq!(rgb(dark.question_dt), [109, 109, 109]);
    }

    /// Over a ground: what a translucent ink reads as.
    fn over(c: Hsla, ground: [u8; 3]) -> [u8; 3] {
        let c = gpui::Rgba::from(c);
        let at = |v: f32, g: u8| (v * c.a * 255. + g as f32 * (1. - c.a)).round() as u8;
        [at(c.r, ground[0]), at(c.g, ground[1]), at(c.b, ground[2])]
    }
    fn hex(v: u32) -> Hsla {
        gpui::rgb(v).into()
    }
    fn near(a: [u8; 3], b: [u8; 3]) -> bool {
        a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 2)
    }

    /// B1 (.test-data/piano-baseline/variants.mjs, «Velo al 60 %, bordo più quieto"): in dark
    /// Fumé the step at work #e4e4e4, to do #9a9a9a, done #636363 over the card (#191919);
    /// in the light the step at work darker than the text, the others quieter than theirs.
    #[test]
    fn the_plan_cards_inks_are_b1s() {
        let dark = plan_inks(hex(0xdedede), hex(0xa2a2a2), hex(0x6d6d6d), true);
        let card = [0x19; 3];
        assert!(near(over(dark.running, card), [0xe4; 3]), "{:?}", over(dark.running, card));
        assert!(near(over(dark.pending, card), [0x9a; 3]), "{:?}", over(dark.pending, card));
        assert!(near(over(dark.done, card), [0x63; 3]), "{:?}", over(dark.done, card));
        let light = plan_inks(hex(0x212121), hex(0x5d5d5d), hex(0x929292), false);
        assert!(rgb(light.running)[0] < 0x21);
        let page = [0xf6; 3];
        assert!(over(light.pending, page)[0] > 0x5d && over(light.done, page)[0] > 0x92);
    }

    /// v7's head and sheet under the pointer: the title's ink at 7 % and 4 %, whatever the style;
    /// the chat's name between the head's words and the title (`--mc-name`, #c4c4c4 on the dark
    /// ground, mirrored in the light), in Fumé and in Flat.
    #[test]
    fn the_cards_lights_and_name_are_v7_s() {
        for name in ["fume", "flat"] {
            for mode in [Mode::Dark, Mode::Light] {
                let cards = WorkLook::new(mode, &StyleDoc::certified_one(name).unwrap(), None, false).cards;
                assert!((cards.light.a - cards.title.a * 0.07).abs() < 1e-4, "{name} {mode:?}");
                assert!((cards.sheet_light.a - cards.title.a * 0.04).abs() < 1e-4, "{name} {mode:?}");
                assert_eq!(rgb(cards.light), rgb(cards.title), "{name} {mode:?}: the title's own ink");
                let (head, nm, title) = (rgb(cards.head)[0], rgb(cards.name)[0], rgb(cards.title)[0]);
                let between = (head.min(title)..=head.max(title)).contains(&nm);
                assert!(between, "{name} {mode:?}: the name {nm} between the head {head} and the title {title}");
            }
        }
        let dark = WorkLook::new(Mode::Dark, &StyleDoc::certified_one("fume").unwrap(), None, false).cards;
        assert_eq!(rgb(dark.name), [0xc4; 3]);
    }

    /// The card keeps 60 % of the events' ground and 78 % of their rim (Fumé) or border (Flat):
    /// dark Fumé's #383838→#242424 reads #303030→#222 over its #141414 page; no shadows.
    #[test]
    fn the_plan_card_is_veiled_at_60_with_a_quieter_edge() {
        use crate::kit::css::Paint;
        let alphas = |p: &Paint| match p {
            Paint::Solid(c) => vec![c.a],
            Paint::Vertical(stops) => stops.iter().map(|(c, _)| c.a).collect(),
        };
        for (name, mode) in [("fume", Mode::Dark), ("fume", Mode::Light), ("flat", Mode::Dark), ("flat", Mode::Light)] {
            let style = StyleDoc::certified_one(name).unwrap();
            let look = WorkLook::new(mode, &style, None, false);
            let (card, plan) = (&look.card, &look.checklist);
            assert!(plan.shadows.is_empty(), "{name} {mode:?}");
            for (a, b) in alphas(&card.fill).into_iter().zip(alphas(&plan.fill)) {
                assert!((b - a * PLAN_VEIL).abs() < 1e-4, "{name} {mode:?}: ground {a} -> {b}");
            }
            match (&card.rim, &plan.rim, card.border, plan.border) {
                (Some(r), Some(q), _, _) => {
                    for (a, b) in alphas(r).into_iter().zip(alphas(q)) {
                        assert!((b - a * PLAN_RIM).abs() < 1e-4, "{name} {mode:?}: rim {a} -> {b}");
                    }
                }
                (None, None, Some((w, c)), Some((v, d))) => assert!(w == v && (d.a - c.a * PLAN_RIM).abs() < 1e-4, "{name} {mode:?}: border"),
                other => panic!("{name} {mode:?}: neither a rim nor a border: {other:?}"),
            }
        }
        let style = StyleDoc::certified_one("fume").unwrap();
        let look = WorkLook::new(Mode::Dark, &style, None, false);
        let Some(Paint::Vertical(stops)) = &look.checklist.rim else { panic!("Fumé's rim is a gradient") };
        let page = [0x14; 3];
        assert!(near(over(stops[0].0, page), [0x30; 3]) && near(over(stops.last().unwrap().0, page), [0x22; 3]), "{:?}", stops.iter().map(|s| over(s.0, page)).collect::<Vec<_>>());
    }
}
