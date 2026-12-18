//! The island as it is drawn: «Segno» (island/segno/*.tsx, segno.css), one capsule in the material
//! of the app's menus in the style and mode in use (island.css `look="theme"`). The mark of who
//! speaks at its left edge, the words that open out of it, what can be done as coloured text; the
//! card under the line, with full buttons. Nothing is tinted but text, ticks and the badge.
//!
//! It draws what the engine says (`Shown`) and reports presses to the shell; it holds no time and
//! no queue. Its own window is the capsule's outline (window.rs): what is drawn here is laid out
//! at its natural size, measured as it is laid out, and the outline is moved towards it.
use super::engine::{Button, Card, Line, Mark, Segment, Shown, Slot, UseRow};
use super::model::{Action, Mode, Sender, DISMISS};
use super::words::{Badge, Ink, Level, Tick};
use crate::kit::css::{Mode as Scheme, Paint};
use crate::kit::elements::surface;
use crate::kit::fonts::{Tracking, UiFont};
use crate::kit::icon;
use crate::kit::style::Corners;
use crate::kit::text::{Type, Typeset};
use crate::kit::theme::{Surface, Theme};
use crate::shell::Shell;
use gpui::{
    canvas, div, point, prelude::*, px, rgb, App, Context, Div, FontWeight, HighlightStyle, Hsla, IntoElement, MouseButton, PathBuilder, Render, SharedString, Stateful, StyledText, WeakEntity, Window,
};
use std::cell::Cell;
use std::rc::Rc;

/// «Segno»'s measures (segno.css, Island.tsx `ISLAND_SIZES`), in the pages' pixels.
pub const MARK: f32 = 28.;
/// The capsule's corners, closed and with its card open.
pub const RADIUS: f32 = 18.;
/// Round the line, inside the capsule's own hairline.
pub const PAD: f32 = 3.;
/// The least a card is wide, so its buttons and its request read (never past the column).
pub const CARD_LEAST: f32 = 300.;
/// The most a card is wide (anchor.ts `columnAnchor`).
pub const CARD_MOST: f32 = 340.;
/// Between the capsule and the edges of the column it sits on.
pub const MARGIN: f32 = 12.;

/// The words (`.sg`: 400 12.5px/18px), the card's small ones, and the request's own (`--mono` 12px).
const WORDS: Type = Type { size: 12.5, line: 18., weight: FontWeight(400.), tracking: Tracking::Body };
const SMALL: f32 = 12.;
const COUNT: f32 = 11.5;
const MONO: &str = "Menlo";

/// The island's colours in a theme (island.css `.isl[data-look="theme"]`, segno.css `--sg-*`): the
/// menus' material for its ground, rim and shade, the theme's text colours, the style's field and
/// its primary button; and the states' inks, which the theme has none of: each reaches 4.5:1 on
/// the ground in Flat and Fumé, light and dark (tests.rs).
#[derive(Clone, Debug, PartialEq)]
pub struct Inks {
    pub sheet: Surface,
    pub corners: Corners,
    pub font: UiFont,
    pub text: Hsla,
    pub sub: Hsla,
    pub faint: Hsla,
    /// One colour of the ground, for what is cut out of it (the badge's ring and glyph).
    pub ground: Hsla,
    pub edge: Hsla,
    pub well: Hsla,
    pub warn: Hsla,
    pub danger: Hsla,
    pub info: Hsla,
    pub on: Paint,
    pub on_hover: Paint,
    pub on_ink: Hsla,
}

impl Inks {
    pub fn of(theme: &Theme) -> Inks {
        let light = theme.mode == Scheme::Light;
        let hex = |dark: u32, lit: u32| -> Hsla { rgb(if light { lit } else { dark }).into() };
        let mut sheet = theme.menu_sheet.clone();
        sheet.radius = RADIUS;
        // A hairline the style draws as a ring round its box (Flat's `0 0 0 1px`) would fall
        // outside the capsule's own window: it is drawn inside instead, as the page's island has
        // it (`.isl-body`: a border in the menus' edge), so the capsule always has its hairline.
        if sheet.border.is_none() && sheet.rim.is_none() && let Some(ring) = sheet.shadows.iter().find(|s| !s.inset && s.blur == 0. && s.x == 0. && s.y == 0. && s.spread > 0.) {
            sheet.border = Some((ring.spread, ring.color));
        }
        // The capsule's shade is its window's (the system's, which follows what is drawn and
        // takes no pointer): only the light inside stays the style's.
        sheet.shadows.retain(|s| s.inset);
        let ground = theme.menu_sheet.fill.solid();
        let edge = sheet.border.map(|(_, c)| c).or(theme.menu_sheet.edge).filter(|c| c.a > 0.).unwrap_or(theme.border);
        Inks {
            sheet,
            corners: theme.corners,
            font: theme.font,
            text: theme.text,
            sub: theme.muted,
            faint: if light { rgb(0xa3a3a3).into() } else { theme.faint },
            ground: Hsla { a: 1., ..ground },
            edge,
            well: theme.composer.queue_row,
            warn: hex(0xf0b96f, 0x854f00),
            danger: hex(0xff7569, 0xa62e26),
            info: hex(0x66a3f6, 0x2758b1),
            on: theme.composer.primary.fill.clone(),
            on_hover: theme.composer.primary_hover.clone(),
            on_ink: theme.composer.primary_ink,
        }
    }

    fn ink(&self, ink: Ink) -> Hsla {
        match ink {
            Ink::Danger => self.danger,
            Ink::Warn => self.warn,
        }
    }
}

/// The glyph of who speaks (segno/marks.tsx `glyph`), as a file drawn in the current colour.
pub fn sender_glyph(sender: &Sender) -> &'static str {
    match sender {
        Sender::Provider { provider, .. } => match provider.as_str() {
            "claude" | "anthropic" => "inline/notch/claude",
            "codex" | "openai" | "chatgpt" => "inline/notch/codex",
            "grok" | "xai" => "inline/notch/grok",
            "antigravity" | "gemini" | "google" => "inline/notch/antigravity",
            "cursor" => "inline/notch/cursor",
            "meta" | "muse" => "inline/notch/meta",
            // Its two tones survive the mask: GPUI keeps each pixel's alpha, so the block draws at .38.
            "opencode" => "inline/notch/opencode",
            "mistral" | "vibe" => "inline/notch/mistral",
            // A provider with no logo here speaks as Cadrega.
            _ => "inline/notch/cadrega",
        },
        Sender::Orchestra { .. } => "inline/notch/orchestra",
        Sender::Usage => "inline/notch/usage",
        Sender::Connect { .. } => "inline/notch/connect",
        Sender::Reminder => "inline/notch/reminder",
        Sender::Cadrega => "inline/notch/cadrega",
    }
}

/// What the island's window shows: the capsule at the size its outline has now, and in it what
/// the engine says, laid out at its natural size.
pub struct NotchView {
    pub shown: Option<Shown>,
    pub inks: Inks,
    shell: WeakEntity<Shell>,
    /// The outline now (its window's own size once it rests). How much of it shows is its
    /// window's own opacity (window.rs): the capsule, its glass and its shade come and go as one.
    pub size: (f32, f32),
    /// How wide the line may be: the column it sits on, less its margins.
    pub room: f32,
    /// The least the open card is wide.
    pub card: f32,
    /// The capsule's content as laid out last: what the outline moves towards.
    measured: Rc<Cell<(f32, f32)>>,
    hovered: bool,
}

impl NotchView {
    pub fn new(shell: WeakEntity<Shell>, inks: Inks) -> NotchView {
        NotchView { shown: None, inks, shell, size: (MARK + 2., MARK + 2.), room: CARD_MOST, card: CARD_LEAST, measured: Rc::new(Cell::new((0., 0.))), hovered: false }
    }

    /// For the checks: the content's natural size as it was laid out last.
    #[cfg(test)]
    pub fn natural(&self) -> (f32, f32) {
        self.measured.get()
    }

    fn press(&self, shown: &Shown, action: &Action, slot: Slot) -> impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static {
        let (shell, id, seq, action) = (self.shell.clone(), shown.id.clone(), shown.seq, action.clone());
        move |_, _, cx| {
            cx.stop_propagation();
            let _ = shell.update(cx, |shell, cx| shell.notch_press(&id, seq, &action, slot, cx));
        }
    }

    fn mark(&self, mark: &Mark, minimal: bool) -> Div {
        let inks = &self.inks;
        // At rest the mark is a little smaller, whole: its glyph and its badge (`scale(0.86)`).
        let k = if minimal { 0.86 } else { 1. };
        let glyph = icon(sender_glyph(&mark.sender)).size(px(15. * k)).color(inks.text);
        let ring = mark.ring.clone().map(|ring| {
            let color = Hsla { a: (if self.hovered { inks.text } else { inks.faint }).a * 0.75, ..if self.hovered { inks.text } else { inks.faint } };
            canvas(
                |_, _, _| (),
                move |bounds, _, window, _| {
                    // From whole to empty over the time it is given, from the top, clockwise.
                    let (cx, cy) = (f32::from(bounds.origin.x) + MARK / 2., f32::from(bounds.origin.y) + MARK / 2.);
                    let steps = (48. * ring.left).ceil().max(1.) as usize;
                    let sweep = std::f32::consts::TAU * ring.left;
                    if sweep <= 0.01 {
                        return;
                    }
                    let at = |i: usize| {
                        let a = -std::f32::consts::FRAC_PI_2 + (std::f32::consts::TAU - sweep) + sweep * i as f32 / steps as f32;
                        point(px(cx + 12.75 * a.cos()), px(cy + 12.75 * a.sin()))
                    };
                    let mut path = PathBuilder::stroke(px(1.5));
                    path.move_to(at(0));
                    for i in 1..=steps {
                        path.line_to(at(i));
                    }
                    if let Ok(path) = path.build() {
                        window.paint_path(path, color);
                    }
                },
            )
            .absolute()
            .inset_0()
        });
        let badge = mark.badge.map(|badge| {
            let (ground, file) = match badge {
                Badge::Error => (inks.danger, "inline/notch/badge-error"),
                Badge::Ask => (inks.warn, "inline/notch/badge-ask"),
            };
            // In the mark's corner, two pixels out, a ring of the ground round it (`box-shadow: 0 0
            // 0 1.5px var(--sg-ground)`): its centre 9.5 from the mark's, scaled with it.
            let at = MARK / 2. - 9.5 * k - 8. * k;
            div().absolute().right(px(at)).bottom(px(at)).size(px(16. * k)).rounded_full().bg(inks.ground).flex().items_center().justify_center().child(
                div().size(px(13. * k)).rounded_full().bg(ground).flex().items_center().justify_center().child(icon(file).size(px(11. * k)).color(inks.ground)),
            )
        });
        div().relative().flex_none().size(px(MARK)).flex().items_center().justify_center().text_color(inks.text).children(ring).child(glyph).children(badge)
    }

    fn ticks(&self, ticks: &[Tick; 5]) -> Div {
        let inks = &self.inks;
        div().flex().flex_none().gap(px(2.)).children(ticks.iter().map(|tick| {
            div().w(px(3.)).h(px(10.)).rounded(px(1.)).bg(match tick {
                Tick::Off => inks.edge,
                Tick::On => inks.sub,
                Tick::Warn => inks.warn,
                Tick::Danger => inks.danger,
            })
        }))
    }

    fn level(&self, level: Level) -> Hsla {
        match level {
            Level::Under => self.inks.sub,
            Level::Near => self.inks.warn,
            Level::Reached => self.inks.danger,
        }
    }

    /// The words: the subject in bold, then the state's word tinted and what happened; or the
    /// limits' segments. `wraps`: in the open card the words take the lines they need.
    fn words(&self, line: &Line, wraps: bool) -> Div {
        let inks = &self.inks;
        match line {
            Line::Text { subject, word, text } => {
                let mut all = subject.clone();
                let strong = HighlightStyle { font_weight: Some(FontWeight(600.)), ..Default::default() };
                let mut marks = vec![(0..all.len(), strong)];
                if word.is_some() || text.is_some() {
                    all.push(' ');
                }
                if let Some((word, tone)) = word {
                    let from = all.len();
                    all.push_str(word);
                    marks.push((from..all.len(), HighlightStyle { color: Some(tone.map_or(inks.sub, |t| inks.ink(t))), font_weight: Some(FontWeight(600.)), ..Default::default() }));
                    if text.is_some() {
                        let from = all.len();
                        all.push_str(" · ");
                        marks.push((from..all.len(), HighlightStyle { color: Some(inks.sub), ..Default::default() }));
                    }
                }
                if let Some((text, tone)) = text {
                    let from = all.len();
                    all.push_str(text);
                    marks.push((from..all.len(), HighlightStyle { color: Some(tone.map_or(inks.sub, |t| inks.ink(t))), ..Default::default() }));
                }
                let words = div().min_w_0().overflow_hidden().text_color(inks.text).child(StyledText::new(SharedString::from(all)).with_highlights(marks));
                if wraps { words.flex_1() } else { words.flex_shrink().whitespace_nowrap().text_ellipsis() }
            }
            Line::Usage(segments) => {
                let alone = segments.len() == 1;
                let row = div().flex().items_center().gap(px(12.)).min_w_0().overflow_hidden().whitespace_nowrap().children(segments.iter().map(|s: &Segment| {
                    let mut said = div().flex().flex_none().text_color(inks.sub);
                    if let Some((pct, level)) = &s.pct {
                        said = said.child(div().text_color(self.level(*level)).when(*level != Level::Under, |d| d.font_weight(FontWeight(500.))).child(SharedString::from(pct.clone())));
                        if !s.rest.is_empty() {
                            said = said.child(" · ");
                        }
                    }
                    said = said.child(SharedString::from(s.rest.clone()));
                    div()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(px(6.))
                        .when(!alone, |d| d.child(icon(sender_glyph(&Sender::provider(s.provider.clone()))).size(px(13.)).color(inks.sub)))
                        .child(div().flex_none().font_weight(FontWeight(600.)).text_color(inks.text).child(SharedString::from(s.label.clone())))
                        .child(self.ticks(&s.ticks))
                        .child(said)
                }));
                if wraps { row.flex_1() } else { row.flex_shrink() }
            }
        }
    }

    /// The one thing to do, on the line: coloured text, never a pill.
    fn text_action(&self, shown: &Shown, button: &Button) -> Stateful<Div> {
        let inks = &self.inks;
        div()
            .id(SharedString::from(format!("notch-act-{}", button.action.id)))
            .flex_none()
            .px(px(3.))
            .py(px(4.))
            .font_weight(FontWeight(600.))
            .text_color(inks.info)
            .whitespace_nowrap()
            .when(button.guarded && !button.armed, |d| d.opacity(0.55))
            .hover(|s| s.underline())
            .cursor_pointer()
            .on_click(self.press(shown, &button.action, button.slot))
            .child(SharedString::from(button.action.label.clone()))
    }

    fn card(&self, shown: &Shown, card: &Card) -> Div {
        let inks = &self.inks;
        let well = |d: Div| d.rounded(px(8.)).border_1().border_color(inks.edge).bg(inks.well);
        let code = |text: &str, clamp: bool| {
            let block = well(div()).px(px(9.)).py(px(7.)).font_family(MONO).text_size(px(SMALL)).line_height(px(SMALL * 1.4)).text_color(inks.text).whitespace_normal().overflow_hidden();
            if clamp { block.line_clamp(3) } else { block }.child(SharedString::from(text.to_string()))
        };
        // As wide as the capsule: the line above, or its own full buttons when they need more
        // (the page's card never widens its line; here the buttons stay on one row instead).
        let mut body = div().flex().flex_col().gap(px(9.)).px(px(8.)).pt(px(8.)).pb(px(6.)).w_full().min_w_0();
        if let Some(detail) = &card.detail {
            body = body.child(div().text_color(inks.sub).whitespace_normal().child(SharedString::from(detail.clone())));
        }
        if let Some(text) = &card.code {
            body = body.child(code(text, false));
        }
        if !card.usage.is_empty() {
            body = body.child(well(div()).flex().flex_col().gap(px(7.)).px(px(9.)).py(px(8.)).text_size(px(SMALL)).children(card.usage.iter().map(|u: &UseRow| {
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().flex().flex_none().items_center().gap(px(6.)).font_weight(FontWeight(500.)).text_color(inks.text).child(icon(sender_glyph(&Sender::provider(u.provider.clone()))).size(px(14.)).color(inks.sub)).child(SharedString::from(u.label.clone())))
                    .child(div().flex_1().min_w(px(28.)).h(px(2.)).rounded(px(2.)).bg(inks.edge).overflow_hidden().child(div().h_full().w(gpui::relative((u.pct.clamp(0., 100.) / 100.) as f32)).bg(self.level(u.level))))
                    .child(div().flex_shrink().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().text_color(inks.sub).child(SharedString::from(u.said.clone())))
            })));
        }
        if !card.request.is_empty() {
            body = body.child(div().flex().flex_col().gap(px(6.)).children(card.request.iter().map(|(text, is_code)| {
                if *is_code { code(text, card.request_cut) } else { div().text_color(inks.sub).whitespace_normal().child(SharedString::from(text.clone())) }
            })));
        }
        if let Some(note) = &card.note {
            body = body.child(div().text_size(px(SMALL)).text_color(inks.sub).child(SharedString::from(note.clone())));
        }
        if !card.buttons.is_empty() {
            // Full buttons, here only: the first one filled, the others with a hairline.
            body = body.child(div().flex().flex_wrap().gap(px(7.)).children(card.buttons.iter().enumerate().map(|(i, b)| {
                let base = div()
                    .id(SharedString::from(format!("notch-button-{i}")))
                    .flex_1()
                    .h(px(29.))
                    .px(px(12.))
                    .rounded(px(8.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .whitespace_nowrap()
                    .when(b.action.disabled || (b.guarded && !b.armed), |d| d.opacity(if b.action.disabled { 0.4 } else { 0.6 }))
                    .when(!b.action.disabled, |d| d.cursor_pointer().on_click(self.press(shown, &b.action, b.slot)))
                    .child(SharedString::from(b.action.label.clone()));
                if b.primary {
                    let (on, hover) = (inks.on.solid(), inks.on_hover.solid());
                    base.bg(on).text_color(inks.on_ink).font_weight(FontWeight(600.)).when(!b.action.disabled, |d| d.hover(move |s| s.bg(hover).opacity(0.9)))
                } else {
                    let well = inks.well;
                    base.border_1().border_color(inks.edge).text_color(inks.text).font_weight(FontWeight(500.)).when(!b.action.disabled, |d| d.hover(move |s| s.bg(well)))
                }
            })));
        }
        body
    }
}

impl Render for NotchView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(shown) = self.shown.clone() else { return div().size_full() };
        let inks = self.inks.clone();
        let inset = inks.sheet.inset();
        let (minimal, expanded) = (shown.mode == Mode::Minimal, shown.mode == Mode::Expanded);
        let shell = self.shell.clone();

        // The line: the mark, then (past the mark alone) the words and what can be done. A press on
        // it, and only on it, opens the card or closes it (Segno.tsx `.sg-row`): the card's words,
        // its request, a disabled button or the gap between two buttons leave it as it is.
        let toggle = shell.clone();
        let mut row = div()
            .id("notch-row")
            .flex()
            .items_center()
            .min_w_0()
            .cursor_pointer()
            .on_click(move |_, _, cx| {
                let _ = toggle.update(cx, |shell, cx| shell.notch_toggle(cx));
            })
            .child(self.mark(&shown.mark, minimal));
        if minimal {
            if shown.resting > 1 {
                row = row.child(div().flex_none().pl(px(4.)).pr(px(9.)).text_size(px(COUNT)).font_weight(FontWeight(600.)).text_color(inks.sub).child(SharedString::from(shown.resting.to_string())));
            }
        } else {
            let mut fold = div().flex().items_center().gap(px(8.)).min_w_0().pl(px(8.)).pr(px(5.)).when(expanded, |d| d.flex_1());
            fold = fold.child(self.words(&shown.line, expanded));
            if let Some(text) = shown.inline.as_ref().filter(|_| !expanded) {
                // A request short enough to be read whole on the line: as it is, never cut.
                fold = fold.child(div().flex_none().font_family(MONO).text_size(px(SMALL)).line_height(px(18.)).text_color(inks.text).whitespace_nowrap().child(SharedString::from(text.clone())));
            }
            if let Some(button) = shown.action.as_ref().filter(|_| !expanded) {
                fold = fold.child(self.text_action(&shown, button));
            }
            if shown.waiting > 0 {
                let next = shell.clone();
                fold = fold.child(
                    div()
                        .id("notch-next")
                        .flex_none()
                        .px(px(2.))
                        .text_size(px(COUNT))
                        .line_height(px(17.))
                        .text_color(inks.sub)
                        .hover(|s| s.text_color(inks.text))
                        .cursor_pointer()
                        .on_click(move |_, _, cx| {
                            cx.stop_propagation();
                            let _ = next.update(cx, |shell, cx| shell.notch_next(cx));
                        })
                        .child(SharedString::from(format!("+{}", shown.waiting))),
                );
            }
            if shown.close {
                let dismiss = Action::new(DISMISS, cadrega_i18n::t("common.close"), super::model::Act::None);
                let well = inks.well;
                fold = fold.child(
                    div()
                        .id("notch-close")
                        .flex_none()
                        .size(px(22.))
                        .rounded_full()
                        .flex()
                        .items_center()
                        .justify_center()
                        .text_color(inks.sub)
                        .opacity(if self.hovered { 1. } else { 0.55 })
                        .hover(move |s| s.bg(well).text_color(inks.text))
                        .cursor_pointer()
                        .on_click(self.press(&shown, &dismiss, Slot::Line))
                        .child(icon("inline/notch/close").size(px(11.))),
                );
            }
            row = row.child(fold);
        }

        // Its natural size, as laid out: what the outline moves towards.
        let (measured, tell) = (self.measured.clone(), shell.clone());
        let measure = canvas(
            move |bounds, _, cx| {
                let size = (f32::from(bounds.size.width), f32::from(bounds.size.height));
                if measured.get() != size {
                    measured.set(size);
                    cx.defer(move |cx| {
                        let _ = tell.update(cx, |shell, cx| shell.notch_measured(size, cx));
                    });
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();

        let pad = if minimal { (1. + inset, inset) } else { (PAD + inset, PAD + inset) };
        let mut content = div().relative().flex().flex_col().flex_none().max_w(px(self.room)).px(px(pad.0)).py(px(pad.1)).when(expanded, |d| d.min_w(px(self.card.min(self.room)))).child(row);
        if let Some(card) = shown.card.as_ref().filter(|_| expanded) {
            content = content.child(self.card(&shown, card));
        }
        content = content.child(measure);

        // The outline: the menus' material at the size its window has, the content centred on it.
        let (w, h) = self.size;
        let mut sheet = inks.sheet.clone();
        sheet.radius = RADIUS.min(h / 2.);
        let hover = cx.entity().downgrade();
        let pointer = shell.clone();
        let capsule = surface(&sheet, inks.corners)
            .id("notch")
            .flex_none()
            .w(px(w))
            .h(px(h))
            .overflow_hidden()
            .typeset(WORDS, inks.font)
            .text_color(inks.text)
            .on_hover(move |hovered, _, cx| {
                let hovered = *hovered;
                let _ = hover.update(cx, |view, cx| {
                    view.hovered = hovered;
                    cx.notify();
                });
                let _ = pointer.update(cx, |shell, cx| shell.notch_pointer(hovered, cx));
            })
            // A press on the island never takes the keyboard: the window it is over keeps typing.
            .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
            .child(div().absolute().top_0().left(px((w - self.room) / 2.)).w(px(self.room)).flex().justify_center().items_start().child(content));
        div().size_full().flex().justify_center().items_start().overflow_hidden().child(capsule)
    }
}
