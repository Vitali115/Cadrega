//! The confirmation sheet, one grammar for every confirmation the shell draws itself: the
//! composer's «Abilitare Accesso completo?» (composer/picker.rs) and the window's dialogs
//! (overlay/view.rs). A sheet of radius 16, 440 wide at most; a tile of 28 in the margin with
//! one coloured glyph (amber for caution, red for what does not come back, neutral for a
//! choice); the title on the tile's row, the text in the column beside it; two capsules of 36
//! at the foot, «Annulla» raised and one pearl that confirms (red only where it destroys).
//!
//! The sheet is as tall as its words: `lay` counts them as they are drawn, so nothing is left
//! under the capsules but the sheet's own margin.
use super::css::Paint;
use super::elements::{paint_surface, surface};
use super::fonts::{Tracking, UiFont};
use super::overlay_ink::ConfirmInk;
use super::style::Corners;
use super::text::{Type, Typeset};
use super::theme::Surface;
use gpui::{Div, ElementId, FontWeight, Hsla, InteractiveElement, ParentElement, SharedString, Stateful, StatefulInteractiveElement, Styled, TextRun, Window, canvas, div, prelude::FluentBuilder, px};

/// The sheet: its corners, its widest, and its margin from its outer edge (its rim included).
pub const RADIUS: f32 = 16.;
pub const WIDTH: f32 = 440.;
pub const PAD: f32 = 20.;
/// The signal: a tile of 28 with corners of 8 (the sheet's inner tile), a glyph of 16, and
/// the gap before the column of words.
pub const SIGNAL: f32 = 28.;
pub const SIGNAL_RADIUS: f32 = 8.;
pub const SIGNAL_GLYPH: f32 = 16.;
pub const SIGNAL_GAP: f32 = 12.;
/// Above the text, above the note (its glyph of 14 in the margin), above the capsules.
pub const BODY_GAP: f32 = 6.;
pub const NOTE_GAP: f32 = 10.;
pub const NOTE_GLYPH: f32 = 14.;
pub const ACTIONS_GAP: f32 = 20.;
/// A capsule: 36 high, so its corners are 18; 16 of padding; 8 between two.
pub const ACTION: f32 = 36.;
pub const ACTION_PAD: f32 = 16.;
pub const ACTION_GAP: f32 = 8.;
/// The keyboard's ring round a capsule: 2 wide, 2 away.
pub const RING: f32 = 2.;

const fn kind(size: f32, line: f32, weight: f32) -> Type {
    Type { size, line, weight: FontWeight(weight), tracking: Tracking::Body }
}

/// The title, the text, the note, a capsule's words.
pub const TITLE: Type = kind(16., 22., 600.);
pub const BODY: Type = kind(13.5, 20., 400.);
pub const NOTE: Type = kind(12.5, 18., 400.);
pub const LABEL: Type = kind(14., 20., 500.);

/// What the signal says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Caution,
    Danger,
    Neutral,
}

/// A capsule of the foot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Capsule {
    /// «Annulla»: raised, neutral.
    Cancel,
    /// The one that confirms: pearl.
    Confirm,
    /// The one that destroys: red.
    Destroy,
}

/// A confirmation's words.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Words<'a> {
    pub title: &'a str,
    pub body: Option<&'a str>,
    /// What holds only now (a turn under way): smaller, its glyph in the margin.
    pub note: Option<&'a str>,
    pub cancel: Option<&'a str>,
    pub action: &'a str,
}

/// What measures a confirmation's words.
pub trait Measure {
    /// How many lines `text` takes set as `kind`, wrapped at `column`.
    fn lines(&self, text: &str, kind: Type, column: f32) -> usize;
    /// How wide `text` is on one line.
    fn width(&self, text: &str, kind: Type) -> f32;
}

/// By Inter's average advance (half its size, a twentieth more from medium up), where no
/// window is there to shape the words.
pub struct Estimated;

impl Estimated {
    fn advance(kind: Type) -> f32 {
        kind.size * if kind.weight.0 >= 500. { 0.525 } else { 0.5 }
    }
}

impl Measure for Estimated {
    fn lines(&self, text: &str, kind: Type, column: f32) -> usize {
        let advance = Self::advance(kind);
        let (mut lines, mut used) = (1, 0f32);
        for word in text.split_whitespace() {
            let w = word.chars().count() as f32 * advance;
            if used > 0. && used + advance + w > column {
                lines += 1;
                used = w;
            } else {
                used += if used > 0. { advance } else { 0. } + w;
            }
        }
        lines
    }
    fn width(&self, text: &str, kind: Type) -> f32 {
        text.chars().count() as f32 * Self::advance(kind)
    }
}

/// As the window that draws them shapes them.
pub struct Shaped<'a> {
    pub window: &'a Window,
    pub font: UiFont,
}

impl Shaped<'_> {
    fn run(&self, text: &str, kind: Type) -> TextRun {
        let mut font = gpui::font(self.font.family(kind.tracking));
        font.weight = kind.weight;
        font.fallbacks = self.font.fallbacks();
        TextRun { len: text.len(), font, color: Hsla::default(), background_color: None, underline: None, strikethrough: None }
    }
}

impl Measure for Shaped<'_> {
    fn lines(&self, text: &str, kind: Type, column: f32) -> usize {
        if text.is_empty() {
            return 1;
        }
        self.window
            .text_system()
            .shape_text(SharedString::from(text.to_string()), px(kind.size), &[self.run(text, kind)], Some(px(column.max(1.))), None)
            .map_or(1, |lines| lines.iter().map(|line| line.wrap_boundaries.len() + 1).sum::<usize>().max(1))
    }
    fn width(&self, text: &str, kind: Type) -> f32 {
        if text.is_empty() {
            return 0.;
        }
        f32::from(self.window.text_system().shape_line(SharedString::from(text.to_string()), px(kind.size), &[self.run(text, kind)], None).width)
    }
}

/// A sheet laid out: its width, the column its words have, and the height each part comes to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Laid {
    pub width: f32,
    /// The words' column: the sheet less its margins, and less the signal and its gap.
    pub column: f32,
    /// The title's row: its lines, never less than the signal beside it.
    pub title: f32,
    /// The text and the note, each with the gap above it; 0 without one.
    pub body: f32,
    pub note: f32,
    /// The capsules do not fit side by side: one over the other.
    pub stacked: bool,
    pub actions: f32,
    pub height: f32,
}

/// The sheet's own width in `room` (a column, a window less its margins): 440, or the room.
pub fn width_in(room: f32) -> f32 {
    WIDTH.min(room).max(0.)
}

/// A capsule's width for its words.
pub fn capsule_width(label: &str, m: &dyn Measure) -> f32 {
    m.width(label, LABEL).ceil() + 2. * ACTION_PAD
}

/// Lays a confirmation out in a sheet `width` wide, with or without its signal: the height is
/// what its words come to, measured by `m`, and nothing else.
pub fn lay(words: &Words, width: f32, signal: bool, m: &dyn Measure) -> Laid {
    let inner = (width - 2. * PAD).max(1.);
    let column = if signal { (inner - SIGNAL - SIGNAL_GAP).max(1.) } else { inner };
    // A point kept from the column: a line that just fits where it is drawn (on whole pixels) is
    // never counted a line short, and the capsules never pushed out of the sheet.
    let wraps = (column - 1.).max(1.);
    let block = |text: Option<&str>, kind: Type, gap: f32| text.filter(|t| !t.is_empty()).map_or(0., |t| gap + m.lines(t, kind, wraps) as f32 * kind.line);
    let title = (m.lines(words.title, TITLE, wraps) as f32 * TITLE.line).max(if signal { SIGNAL } else { 0. });
    let body = block(words.body, BODY, BODY_GAP);
    let note = block(words.note, NOTE, NOTE_GAP);
    let capsules = words.cancel.map_or(0., |c| capsule_width(c, m) + ACTION_GAP) + capsule_width(words.action, m);
    // The capsules are drawn at these very widths in a row that wraps: the same test, the same answer.
    let stacked = words.cancel.is_some() && capsules > inner;
    let actions = if stacked { 2. * ACTION + ACTION_GAP } else { ACTION };
    Laid { width, column, title, body, note, stacked, actions, height: PAD + title + body + note + ACTIONS_GAP + actions + PAD }
}

fn words(kind: Type, font: UiFont, color: Hsla) -> Div {
    div().typeset(kind, font).text_color(color)
}

/// The signal: the tile in the sheet's well, its one glyph in the tone's colour.
pub fn signal(ink: &ConfirmInk, tone: Tone, glyph: &str, corners: Corners) -> Div {
    let color = match tone {
        Tone::Caution => ink.caution,
        Tone::Danger => ink.danger,
        Tone::Neutral => ink.neutral,
    };
    surface(&ink.tile, corners)
        .debug_selector(|| "confirm-signal".into())
        .flex_none()
        .size(px(SIGNAL))
        .flex()
        .items_center()
        .justify_center()
        .child(div().relative().child(super::assets::icon(glyph).size(px(SIGNAL_GLYPH)).color(color)))
}

/// A capsule: its material, the veil under the pointer and under a press, its words, and the
/// keyboard's ring when it has the focus. As wide as its words measured by `m` and its padding,
/// the width `lay` counted. The caller gives it what a press does.
#[allow(clippy::too_many_arguments)]
pub fn capsule(id: impl Into<ElementId>, label: impl Into<SharedString>, which: Capsule, focused: bool, enabled: bool, ink: &ConfirmInk, font: UiFont, corners: Corners, m: &dyn Measure) -> Stateful<Div> {
    let (ground, text, veil): (&Surface, Hsla, Hsla) = match which {
        Capsule::Cancel => (&ink.cancel, ink.cancel_ink, ink.cancel_veil),
        Capsule::Confirm => (&ink.confirm, ink.confirm_ink, ink.confirm_veil),
        Capsule::Destroy => (&ink.destroy, ink.destroy_ink, ink.destroy_veil),
    };
    let ground = Surface { radius: ACTION / 2., ..ground.clone() };
    let id: ElementId = id.into();
    let group = SharedString::from(format!("capsule-{id}"));
    let label: SharedString = label.into();
    let ring = ink.focus;
    div()
        .id(id)
        .group(group.clone())
        .relative()
        .flex_none()
        .h(px(ACTION))
        .w(px(capsule_width(&label, m)))
        .max_w_full()
        .flex()
        .items_center()
        .justify_center()
        .when(!enabled, |d| d.opacity(0.45))
        // Under a press it gives a little, whatever its material.
        .when(enabled, |d| d.cursor_pointer().active(|s| s.opacity(0.88)))
        .child(canvas(|_, _, _| (), move |bounds, _, window, _| paint_surface(bounds, &ground, corners, window)).absolute().inset_0())
        .when(enabled, |d| d.child(div().absolute().inset_0().rounded(px(ACTION / 2.)).group_hover(group, move |s| s.bg(veil))))
        .when(focused, |d| {
            let out = -2. * RING;
            d.child(div().debug_selector(|| "confirm-focus".into()).absolute().top(px(out)).left(px(out)).right(px(out)).bottom(px(out)).rounded(px(ACTION / 2. + 2. * RING)).border_2().border_color(ring))
        })
        .child(words(LABEL, font, text).relative().whitespace_nowrap().child(label))
}

/// The sheet's content inside its margin: the signal in the margin (if it has one), the title on
/// its row, the text and the note in the column, then `actions` at the foot, side by side or,
/// where the sheet is too narrow for both, one over the other. Every height here is one `lay`
/// counted: what is drawn and what was measured are the same numbers.
pub fn content(texts: &Words, sign: Option<(Tone, &str)>, ink: &ConfirmInk, font: UiFont, corners: Corners, actions: Vec<Stateful<Div>>) -> Div {
    let margin = |child: Option<Div>| div().flex_none().w(px(SIGNAL)).mr(px(SIGNAL_GAP)).flex().justify_center().children(child);
    let signed = sign.is_some();
    let row = |lead: Option<Div>, text: Div| div().flex().items_start().when(signed, |d| d.child(margin(lead))).child(text.flex_1().min_w_0());
    let title = div().min_h(px(if signed { SIGNAL } else { 0. })).flex().items_center().child(words(TITLE, font, ink.title).debug_selector(|| "confirm-title".into()).flex_1().min_w_0().child(SharedString::from(texts.title.to_string())));
    let mut sheet = div().flex().flex_col().p(px(PAD)).child(row(sign.map(|(tone, glyph)| signal(ink, tone, glyph, corners)), title));
    if let Some(body) = texts.body.filter(|t| !t.is_empty()) {
        sheet = sheet.child(row(None, words(BODY, font, ink.body).debug_selector(|| "confirm-body".into()).child(SharedString::from(body.to_string()))).mt(px(BODY_GAP)));
    }
    if let Some(note) = texts.note.filter(|t| !t.is_empty()) {
        // The glyph on the note's first line: 14 in a line of 18.
        let glyph = div().mt(px((NOTE.line - NOTE_GLYPH) / 2.)).child(super::assets::icon("clock").size(px(NOTE_GLYPH)).color(ink.note));
        sheet = sheet.child(row(Some(glyph), words(NOTE, font, ink.note).debug_selector(|| "confirm-note".into()).child(SharedString::from(note.to_string()))).mt(px(NOTE_GAP)));
    }
    // Capsules of the width `lay` counted, wrapping where it counted them stacked.
    sheet.child(div().debug_selector(|| "confirm-actions".into()).mt(px(ACTIONS_GAP)).flex().flex_wrap().justify_end().gap(px(ACTION_GAP)).children(actions))
}

/// How far two colours are apart, as WCAG counts it (1 to 21): the checks' own measure.
pub fn contrast(a: Hsla, b: Hsla) -> f32 {
    fn luminance(c: Hsla) -> f32 {
        let c = c.to_rgb();
        let lin = |v: f32| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
        0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// A surface's fill as one colour, for the checks: the middle of a gradient.
pub fn ground(surface: &Surface) -> Hsla {
    match &surface.fill {
        Paint::Solid(c) => *c,
        fill => fill.at(0.5),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TITLE_IT: &str = "Abilitare Accesso completo?";
    const BODY_IT: &str = "Il provider potrà usare Internet e modificare file senza chiedere approvazione. Usa questa modalità solo in un ambiente fidato.";
    const NOTE_IT: &str = "Se il processo non può applicarla ora, sarà usata dal prossimo turno. Le richieste aperte non vengono approvate da questa scelta.";

    fn it(note: bool) -> Words<'static> {
        Words { title: TITLE_IT, body: Some(BODY_IT), note: note.then_some(NOTE_IT), cancel: Some("Annulla"), action: "Abilita accesso completo" }
    }

    #[test]
    fn the_sheet_is_as_tall_as_its_words_and_no_taller() {
        // 440 wide: a column of 440 − 2 · 20 − 28 − 12 = 360.
        let laid = lay(&it(false), WIDTH, true, &Estimated);
        assert_eq!(laid.column, 360.);
        let body_lines = Estimated.lines(BODY_IT, BODY, 360. - 1.);
        assert!(body_lines >= 2);
        assert_eq!(laid.title, SIGNAL, "one line of title stands on the signal's row");
        assert_eq!(laid.body, BODY_GAP + body_lines as f32 * BODY.line);
        assert_eq!((laid.note, laid.stacked, laid.actions), (0., false, ACTION));
        assert_eq!(laid.height, PAD + SIGNAL + laid.body + ACTIONS_GAP + ACTION + PAD);
        // Under the capsules: the sheet's margin, nothing else (it was 58 of nothing).
        assert_eq!(laid.height - (PAD + laid.title + laid.body + laid.note + ACTIONS_GAP + laid.actions), PAD);
        // A turn under way adds its note, by its own lines: not a fixed 60.
        let running = lay(&it(true), WIDTH, true, &Estimated);
        let note_lines = Estimated.lines(NOTE_IT, NOTE, 360. - 1.);
        assert_eq!(running.note, NOTE_GAP + note_lines as f32 * NOTE.line);
        assert_eq!(running.height, laid.height + running.note);
    }

    #[test]
    fn a_narrow_sheet_wraps_its_words_and_stacks_its_capsules() {
        let wide = lay(&it(true), WIDTH, true, &Estimated);
        let narrow = lay(&it(true), 300., true, &Estimated);
        assert_eq!(narrow.column, 300. - 2. * PAD - SIGNAL - SIGNAL_GAP);
        assert!(narrow.body > wide.body && narrow.note > wide.note, "narrower, more lines");
        assert!(narrow.title >= SIGNAL);
        assert!(narrow.stacked && narrow.actions == 2. * ACTION + ACTION_GAP, "two capsules that do not fit stand one over the other");
        assert_eq!(narrow.height, PAD + narrow.title + narrow.body + narrow.note + ACTIONS_GAP + narrow.actions + PAD);
        assert!(!wide.stacked);
        // One capsule alone never stacks; a sheet with no signal has its whole width for words.
        let alone = lay(&Words { cancel: None, ..it(false) }, 220., true, &Estimated);
        assert!(!alone.stacked && alone.actions == ACTION);
        assert_eq!(lay(&it(false), WIDTH, false, &Estimated).column, WIDTH - 2. * PAD);
    }

    #[test]
    fn the_sheet_is_440_or_the_room_it_has() {
        assert_eq!((width_in(1200.), width_in(440.), width_in(318.), width_in(-4.)), (440., 440., 318., 0.));
        // The capsules are concentric with nothing: their own half height. The signal's tile is
        // the sheet's inner tile (16 less its margin would be negative: it stands free, at 8).
        assert_eq!((ACTION / 2., SIGNAL_RADIUS, RADIUS), (18., 8., 16.));
    }

    #[test]
    fn contrast_is_wcag_s() {
        let (white, black) = (gpui::white(), gpui::black());
        assert!((contrast(white, black) - 21.).abs() < 0.01);
        assert!((contrast(white, white) - 1.).abs() < 0.001);
    }
}
