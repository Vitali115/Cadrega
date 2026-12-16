//! «Per dopo»'s two forms, natively (LaterDialog.tsx): «Ricordamelo › Scegli…» (`later.when`: a
//! day «gg/mm», a time «hh:mm» and the note) and «Nota…» (`later.note`: the note alone). The
//! logic is the sidebar's (`cadrega_sidebar`: `later_custom`, `later_presets`, `later_note`,
//! `op_refusal`), shared with the native menu (sidebar/later.rs); this module holds the form's
//! data, where its parts lie in the window, and what its sheet draws (`.cx-dialog` with
//! `.cx-later-chat`, `.cx-later-when`, `label.cx-field` and `.cx-field-error`, cx.css).
//!
//! Each field is a real `TextField` in the shell's window, laid where `Form::field_boxes` puts
//! it and mirrored in the sheet (mod.rs `Layer::sink`), so an input method's candidates open at
//! the caret of the field that has the keys; ⇥ and ⇧⇥ walk the form's fields, never out of it.
use super::Layer;
use super::dialog;
use crate::kit::elements::surface;
use crate::kit::text::{Type, Typeset};
use crate::kit::theme::Surface;
use crate::textfield::{self, FieldStyle};
use cadrega_core_client::{Conversation, SidebarState};
use cadrega_sidebar::{CustomField, LATER_NOTE, LaterCustom, SidebarOp, later_custom, later_note, later_of, later_presets};
use gpui::{AnyElement, Context, Div, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, ParentElement, Styled, div, px};
use serde_json::Value;
use std::mem::MaybeUninit;

/// The preset «Scegli…» starts from when the chat has no reminder to come: the menu's «Domani».
pub(crate) const START_PRESET: &str = "at:tomorrow:09:00";
/// The note's placeholder, in both forms.
#[cfg(test)]
pub(crate) const NOTE_PLACEHOLDER: &str = "Perché la riprendi";
pub(crate) fn note_placeholder() -> &'static str { cadrega_i18n::t("shell.dialog.whyYoureComingBack") }

/// «Scegli…»'s fields, in the order ⇥ walks them.
pub(crate) const DAY: usize = 0;
pub(crate) const TIME: usize = 1;
pub(crate) const NOTE: usize = 2;

/// cx.css: the title and the chat's line (15px/20px, 14 under each), a field's name over it
/// (13px/18px, 6 above the field), the two columns' gap, the note's gap after the row or after
/// what is wrong, what is wrong (8 above, 13px/18px), the actions' gap.
const LINE: f32 = 20.;
const HEAD_GAP: f32 = 14.;
const LABEL: f32 = 18.;
const LABEL_GAP: f32 = 6.;
const COLUMN_GAP: f32 = 10.;
const NOTE_GAP: f32 = 12.;
const ERROR_GAP: f32 = 8.;
const ERROR_LINE: f32 = 18.;
const ACTIONS_GAP: f32 = 18.;
/// A field's text inside its box: its 1px border and `padding: 0 11px`.
const FIELD_INSET: f32 = 12.;

/// Which form it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Act {
    /// «Ricordamelo › Scegli…»: the reminder and the note.
    When,
    /// «Nota…»: the note alone.
    Note,
}

/// One line the person edits.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FormField {
    /// Its name over it («Giorno», «Ora», «Nota»); none over «Nota…»'s one line.
    pub label: Option<&'static str>,
    /// What a screen reader calls it.
    pub said: &'static str,
    pub placeholder: &'static str,
    /// What it starts with.
    pub value: String,
    /// `maxLength`, in UTF-16 units, as the page counts it; None: no cut.
    pub max: Option<usize>,
    /// What is pasted with breaks goes in as one line (`pasteOneLine`).
    pub one_line: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Form {
    pub act: Act,
    /// «Ricordamelo», «Nota».
    pub title: String,
    /// The chat's title, on one line under it (`.cx-later-chat`).
    pub chat_title: String,
    pub conversation: String,
    pub fields: Vec<FormField>,
    /// What is wrong: with a field (its index), or with the save itself, refused (none).
    pub problem: Option<(Option<usize>, String)>,
    /// The window's clock less the wall clock as the form opened: a fixture's time runs on.
    pub skew: f64,
}

/// What «Salva» comes to.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Decision {
    /// A field is wrong: these words under it, the keys back in it; nothing is sent.
    Wrong { field: usize, error: &'static str },
    /// The sidebar's operations, in order: the form closes once they are taken.
    Arrange(Vec<SidebarOp>),
}

/// The local day and time of a moment (ms), as `Date`'s getters read it: (day, month, hours,
/// minutes).
fn local(at: f64) -> (u32, u32, u32, u32) {
    let seconds = (at / 1000.).floor() as libc::time_t;
    // SAFETY: `localtime_r` writes the whole `tm` it is given, or returns null.
    unsafe {
        let mut tm = MaybeUninit::<libc::tm>::zeroed();
        if libc::localtime_r(&seconds, tm.as_mut_ptr()).is_null() {
            return (1, 1, 0, 0);
        }
        let tm = tm.assume_init();
        (tm.tm_mday as u32, (tm.tm_mon + 1) as u32, tm.tm_hour as u32, tm.tm_min as u32)
    }
}

/// «Scegli…»'s day as the field shows it, «gg/mm», and its time, «9:00» or «18:30».
pub(crate) fn day_words(at: f64) -> String {
    let (d, m, ..) = local(at);
    format!("{d:02}/{m:02}")
}

pub(crate) fn time_words(at: f64) -> String {
    let (.., h, min) = local(at);
    format!("{h}:{min:02}")
}

/// What «Scegli…» starts from (`remindStart`): the reminder still to come, or the menu's
/// «Domani» (the first preset, should it not be offered).
pub(crate) fn remind_start(until: Option<f64>, now: f64) -> (String, String) {
    let presets = later_presets(now);
    let at = until.filter(|&until| until > now).or_else(|| presets.iter().find(|p| p.id == START_PRESET).or(presets.first()).map(|p| p.until)).unwrap_or(now);
    (day_words(at), time_words(at))
}

/// Lines pasted into a note as one line (`oneLine`): each run of breaks, and the white space
/// round it, one space.
pub(crate) fn one_line(text: &str) -> String {
    let breaks = |c: char| matches!(c, '\r' | '\n' | '\u{2028}' | '\u{2029}');
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if !c.is_whitespace() {
            out.push(c);
            continue;
        }
        // A run of white space: one space if a break is in it, else as it is.
        let mut run = String::from(c);
        while let Some(&next) = chars.peek().filter(|n| n.is_whitespace()) {
            run.push(next);
            chars.next();
        }
        if run.chars().any(breaks) {
            out.push(' ');
        } else {
            out.push_str(&run);
        }
    }
    out
}

/// `text` cut to `max` UTF-16 units, between characters; None when it fits.
pub(crate) fn cut_utf16(text: &str, max: usize) -> Option<String> {
    if text.encode_utf16().count() <= max {
        return None;
    }
    let mut units = 0;
    Some(
        text.chars()
            .take_while(|c| {
                units += c.len_utf16();
                units <= max
            })
            .collect(),
    )
}

fn note_field(label: Option<&'static str>, value: String) -> FormField {
    FormField { label, said: cadrega_i18n::t("shell.dialog.chatNote"), placeholder: note_placeholder(), value, max: Some(LATER_NOTE), one_line: true }
}

/// The form a layer of this kind opens, from the chats this Mac's core tells and the
/// arrangement as the window shows it: none for a chat it does not have (the page's form lets
/// go of a chat it cannot find), nor in a window on another Computer (`offered`), whose core
/// takes only pins and archives from afar (laterMenu.ts `laterItems` offers neither form there).
pub(crate) fn of(kind: &str, args: &Value, chats: &[Conversation], state: &SidebarState, now: f64, offered: bool) -> Option<Form> {
    if !offered {
        return None;
    }
    let id = args["conversationId"].as_str()?;
    let chat = chats.iter().find(|c| c.id == id)?;
    let saved = later_of(state, id);
    let note = saved.and_then(|l| l.note.clone()).unwrap_or_default();
    let (act, title, fields) = match kind {
        "later.when" => {
            let (day, time) = remind_start(saved.and_then(|l| l.until), now);
            let fields = vec![
                FormField { label: Some(cadrega_i18n::t("shell.dialog.day")), said: cadrega_i18n::t("shell.dialog.day"), placeholder: cadrega_i18n::t("shell.dialog.dayFormat"), value: day, max: None, one_line: false },
                FormField { label: Some(cadrega_i18n::t("shell.sidebar.now")), said: cadrega_i18n::t("shell.sidebar.now"), placeholder: "hh:mm", value: time, max: None, one_line: false },
                note_field(Some(cadrega_i18n::t("shell.dialog.note")), note),
            ];
            (Act::When, cadrega_i18n::t("shell.sidebar.remindMe"), fields)
        }
        "later.note" => (Act::Note, cadrega_i18n::t("shell.dialog.note"), vec![note_field(None, note)]),
        _ => return None,
    };
    let skew = now - wall_ms();
    Some(Form { act, title: title.into(), chat_title: chat.title.clone(), conversation: id.to_string(), fields, problem: None, skew })
}

/// The wall clock, in ms.
pub(crate) fn wall_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.)
}

impl Form {
    /// The window's clock now.
    pub(crate) fn now(&self) -> f64 {
        wall_ms() + self.skew
    }

    /// What the field `at` holds once `text` was typed or pasted in it, when that is not `text`:
    /// pasted lines as one, and no more than its `maxLength`.
    pub(crate) fn fixed(&self, at: usize, text: &str) -> Option<String> {
        let field = self.fields.get(at)?;
        let lined = (field.one_line && text.contains(['\r', '\n', '\u{2028}', '\u{2029}'])).then(|| one_line(text));
        let line = lined.as_deref().unwrap_or(text);
        let cut = field.max.and_then(|max| cut_utf16(line, max));
        cut.or(lined)
    }

    /// The field `at` was changed: what was wrong with it is no longer said.
    pub(crate) fn edited(&mut self, at: usize) -> bool {
        if self.problem.as_ref().is_some_and(|(field, _)| *field == Some(at)) {
            self.problem = None;
            return true;
        }
        false
    }

    /// The save was refused: the core's words, the form as it was written.
    pub(crate) fn refused(&mut self, words: &str) {
        self.problem = Some((None, words.to_string()));
    }

    /// What is wrong with the field `at`, if that is what is said.
    pub(crate) fn wrong(&self, at: usize) -> bool {
        self.problem.as_ref().is_some_and(|(field, _)| *field == Some(at))
    }

    /// «Salva» with the fields as they are (`save`), at `now`.
    pub(crate) fn decide(&self, texts: &[String], now: f64) -> Decision {
        let text = |at: usize| texts.get(at).map_or("", String::as_str);
        let id = self.conversation.clone();
        match self.act {
            Act::Note => Decision::Arrange(vec![SidebarOp::NoteLater { id, note: later_note(text(0)) }]),
            Act::When => match later_custom(text(DAY), text(TIME), now) {
                LaterCustom::Wrong { field, error } => Decision::Wrong { field: if field == CustomField::Day { DAY } else { TIME }, error },
                // Saved with its reminder, then its note as written (unchanged, it changes nothing).
                LaterCustom::Until(until) => {
                    Decision::Arrange(vec![SidebarOp::RemindChat { id: id.clone(), until: Some(until), at: now }, SidebarOp::NoteLater { id, note: later_note(text(NOTE)) }])
                }
            },
        }
    }

    /// How many lines what is wrong takes: one under a field, two for a refusal.
    fn error_height(&self) -> f32 {
        match &self.problem {
            None => 0.,
            Some((Some(_), _)) => ERROR_GAP + ERROR_LINE,
            Some((None, _)) => ERROR_GAP + 2. * ERROR_LINE,
        }
    }

    /// The sheet's box in a window of this size: its height is what its parts come to.
    pub(crate) fn sheet_rect(&self, window: (f32, f32)) -> [f32; 4] {
        let w = dialog::WIDTH.min(window.0 - 32.).max(0.);
        let body = match self.act {
            Act::When => 2. * (LABEL + LABEL_GAP + dialog::FIELD) + self.error_height() + NOTE_GAP,
            Act::Note => dialog::FIELD + self.error_height(),
        };
        let h = 2. * dialog::PADDING + 2. * (LINE + HEAD_GAP) + body + ACTIONS_GAP + dialog::BUTTON;
        [((window.0 - w) / 2.).round(), ((window.1 - h) / 2.).round(), w, h]
    }

    /// Where the fields' boxes are in the window (their border included), in ⇥'s order.
    pub(crate) fn field_boxes(&self, window: (f32, f32)) -> Vec<[f32; 4]> {
        let [x, y, w, _] = self.sheet_rect(window);
        let (left, width) = (x + dialog::PADDING, (w - 2. * dialog::PADDING).max(0.));
        let top = y + dialog::PADDING + 2. * (LINE + HEAD_GAP);
        match self.act {
            Act::Note => vec![[left, top, width, dialog::FIELD]],
            Act::When => {
                let column = ((width - COLUMN_GAP) / 2.).max(0.);
                let row = top + LABEL + LABEL_GAP;
                let note = row + dialog::FIELD + self.error_height() + NOTE_GAP + LABEL + LABEL_GAP;
                vec![[left, row, column, dialog::FIELD], [left + column + COLUMN_GAP, row, column, dialog::FIELD], [left, note, width, dialog::FIELD]]
            }
        }
    }

    /// Where what is wrong is said, in the window: under the day and the time, or under the note.
    fn error_top(&self, window: (f32, f32)) -> f32 {
        let boxes = self.field_boxes(window);
        boxes[if self.act == Act::When { DAY } else { 0 }][1] + dialog::FIELD + ERROR_GAP
    }
}

/// Where a field's text lies inside its box (`padding: 0 11px` inside a 1px border).
pub(crate) fn text_rect([x, y, w, h]: [f32; 4]) -> [f32; 4] {
    [x + FIELD_INSET, y, (w - 2. * FIELD_INSET).max(0.), h]
}

/// The fields' texts, as the shell's window lays them.
pub(crate) fn text_rects(form: &Form, window: (f32, f32)) -> Vec<[f32; 4]> {
    form.field_boxes(window).into_iter().map(text_rect).collect()
}

// ── The sheet ───────────────────────────────────────────────────────────────────

/// A field's name over it (`label.cx-field`: 13px/18px, the body's grey).
const FIELD_LABEL: Type = Type { size: 13., line: 18., weight: gpui::FontWeight(400.), tracking: crate::kit::fonts::Tracking::Body };

/// What the form draws, in its window over the shell's.
pub(super) fn render(layer: &Layer, form: &Form, strip: Option<[f32; 4]>, shown: &gpui::Window, cx: &mut Context<Layer>) -> AnyElement {
    let ink = layer.theme.overlay.dialog.clone();
    let font = layer.theme.font;
    let window = layer.size;
    let [x, y, w, h] = form.sheet_rect(window);
    let at = |[bx, by, bw, bh]: [f32; 4]| div().absolute().left(px(bx - x)).top(px(by - y)).w(px(bw)).h(px(bh));
    let boxes = form.field_boxes(window);
    let mut parts: Vec<AnyElement> = Vec::new();
    // The title and the chat's line, one line each.
    let inner = (w - 2. * dialog::PADDING).max(0.);
    parts.push(at([x + dialog::PADDING, y + dialog::PADDING, inner, LINE]).truncate().typeset(super::view::DIALOG_TITLE, font).text_color(ink.title).child(form.title.clone()).into_any_element());
    parts.push(
        at([x + dialog::PADDING, y + dialog::PADDING + LINE + HEAD_GAP, inner, LINE]).truncate().typeset(super::view::DIALOG, font).text_color(ink.body).child(form.chat_title.clone()).into_any_element(),
    );
    for (index, (field, rect)) in form.fields.iter().zip(&boxes).enumerate() {
        if let Some(label) = field.label {
            parts.push(at([rect[0], rect[1] - LABEL_GAP - LABEL, rect[2], LABEL]).truncate().typeset(FIELD_LABEL, font).text_color(ink.body).child(label).into_any_element());
        }
        let Some(input) = layer.fields.get(index) else { continue };
        // The field with the keys has its border as `:focus`; a wrong one, `aria-invalid`'s.
        let border = if form.wrong(index) {
            Some(ink.error)
        } else if index == layer.focused {
            Some(ink.field_focus)
        } else {
            None
        };
        let around = match border {
            Some(color) => Surface { border: ink.field.border.map(|(width, _)| (width, color)), ..ink.field.clone() },
            None => ink.field.clone(),
        };
        let style = FieldStyle { text: ink.title, placeholder: ink.body, caret: ink.title, selection: ink.field_selection, size: super::view::DIALOG_TEXT };
        let boxed: Div = surface(&around, layer.theme.corners);
        parts.push(
            boxed
                .id(("later-field", index))
                .absolute()
                .left(px(rect[0] - x))
                .top(px(rect[1] - y))
                .w(px(rect[2]))
                .h(px(rect[3]))
                .typeset(super::view::DIALOG, font)
                // A press in a field gives it the keys (the mirror places the caret).
                .on_mouse_down(MouseButton::Left, cx.listener(move |layer, _: &MouseDownEvent, _, cx| layer.focus_field(index, false, cx)))
                .child(div().absolute().left(px(FIELD_INSET)).right(px(FIELD_INSET)).top_0().bottom_0().flex().items_center().overflow_hidden().child(textfield::mirror(input, style)))
                .into_any_element(),
        );
    }
    if let Some((field, words)) = &form.problem {
        let lines = if field.is_some() { 1 } else { 2 };
        parts.push(
            at([x + dialog::PADDING, form.error_top(window), inner, ERROR_LINE * lines as f32])
                .overflow_hidden()
                .line_clamp(lines)
                .typeset(super::view::DIALOG_ERROR, font)
                .text_color(ink.error)
                .child(words.clone())
                .into_any_element(),
        );
    }
    let actions = at([x + dialog::PADDING, y + h - dialog::PADDING - dialog::BUTTON, inner, dialog::BUTTON])
        .flex()
        .justify_end()
        .gap(px(8.))
        .typeset(super::view::DIALOG, font)
        .child(layer.dialog_button("later-cancel", cadrega_i18n::t("common.cancel").into(), None, true, shown, cx, |layer, cx| layer.cancel(cx)))
        .child(layer.dialog_button("later-save", cadrega_i18n::t("common.save").into(), Some(dialog::Tone::Primary), true, shown, cx, |layer, cx| layer.confirm(cx)));
    parts.push(actions.into_any_element());
    let sheet = layer
        .sheet(&ink.sheet, ink.blur.map(|blur| (blur, 1.3)))
        .absolute()
        .left(px(x))
        .top(px(y))
        .w(px(w))
        .h(px(h))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .children(parts);
    div()
        .id("overlay-later")
        .size_full()
        .relative()
        .child(super::view::scrim(ink.scrim, strip))
        // A press on the backdrop lets the form go (`onPointerDown` on `.cx-backdrop`).
        .on_mouse_down(MouseButton::Left, cx.listener(|layer, _: &MouseDownEvent, _, cx| layer.cancel(cx)))
        .child(sheet)
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(id: &str, title: &str) -> Conversation {
        serde_json::from_value(json!({ "id": id, "title": title, "provider": "demo", "cwd": "/work", "state": "completed", "updatedAt": 1 })).unwrap()
    }

    fn saved(id: &str, until: Option<f64>, note: Option<&str>) -> SidebarState {
        let mut state = SidebarState::default();
        state.later.push(cadrega_core_client::Later { id: id.into(), at: 1., until, note: note.map(str::to_string) });
        state
    }

    fn now() -> f64 {
        wall_ms()
    }

    fn when(state: &SidebarState) -> Form {
        of("later.when", &json!({ "conversationId": "alpha" }), &[chat("alpha", "Alpha plan")], state, now(), true).unwrap()
    }

    /// `n` days from today, as the field writes it, with its year (`gg/mm/aaaa`).
    fn day_in(days: i32) -> String {
        let at = cadrega_sidebar::local_midnight(now(), -days) + 12. * 3_600_000.;
        let (d, m, ..) = local(at);
        // The year by the calendar: midday of that day, read back.
        let seconds = (at / 1000.) as libc::time_t;
        let year = unsafe {
            let mut tm = MaybeUninit::<libc::tm>::zeroed();
            libc::localtime_r(&seconds, tm.as_mut_ptr());
            tm.assume_init().tm_year + 1900
        };
        format!("{d:02}/{m:02}/{year}")
    }

    #[test]
    fn later_when_starts_from_the_reminder_to_come_or_from_tomorrow_at_nine() {
        let form = when(&SidebarState::default());
        let (day, time) = remind_start(None, form.now());
        assert_eq!((form.fields[DAY].value.as_str(), form.fields[TIME].value.as_str(), form.fields[NOTE].value.as_str()), (day.as_str(), time.as_str(), ""));
        assert_eq!(time, "9:00", "the menu's «Domani»");
        assert_eq!((form.title.as_str(), form.chat_title.as_str(), form.act), ("Ricordamelo", "Alpha plan", Act::When));
        // A reminder still to come, and the note saved: the form starts from them.
        let until = cadrega_sidebar::local_midnight(now(), -3) + (18. * 60. + 30.) * 60_000.;
        let form = when(&saved("alpha", Some(until), Some("Riprendere il piano")));
        assert_eq!((form.fields[DAY].value.clone(), form.fields[TIME].value.as_str(), form.fields[NOTE].value.as_str()), (day_words(until), "18:30", "Riprendere il piano"));
        // One already past: «Domani» again.
        let form = when(&saved("alpha", Some(now() - 60_000.), None));
        assert_eq!(form.fields[TIME].value, "9:00");
        // The labels and placeholders as the page's.
        let labels: Vec<_> = form.fields.iter().map(|f| (f.label, f.placeholder)).collect();
        assert_eq!(labels, [(Some("Giorno"), "gg/mm"), (Some("Ora"), "hh:mm"), (Some("Nota"), NOTE_PLACEHOLDER)]);
    }

    #[test]
    fn later_forms_open_only_for_a_chat_listed_and_never_on_another_computer() {
        let chats = [chat("alpha", "Alpha plan")];
        let state = SidebarState::default();
        for kind in ["later.when", "later.note"] {
            assert!(of(kind, &json!({ "conversationId": "alpha" }), &chats, &state, now(), true).is_some(), "{kind}");
            assert!(of(kind, &json!({ "conversationId": "gone" }), &chats, &state, now(), true).is_none(), "{kind}: a chat not listed");
            assert!(of(kind, &json!({}), &chats, &state, now(), true).is_none(), "{kind}: no chat");
            // A window on another Computer: the form does not open (its menu offers neither).
            assert!(of(kind, &json!({ "conversationId": "alpha" }), &chats, &state, now(), false).is_none(), "{kind}: paired");
        }
        assert!(of("fork", &json!({ "conversationId": "alpha" }), &chats, &state, now(), true).is_none());
        let note = of("later.note", &json!({ "conversationId": "alpha" }), &chats, &saved("alpha", None, Some("perché")), now(), true).unwrap();
        assert_eq!((note.title.as_str(), note.fields.len(), note.fields[0].value.as_str(), note.fields[0].label), ("Nota", 1, "perché", None));
    }

    #[test]
    fn later_custom_errors_go_under_the_right_field() {
        let form = when(&SidebarState::default());
        let texts = |day: &str, time: &str| vec![day.to_string(), time.to_string(), String::new()];
        // A day that does not exist, one not written as a day: the day's.
        let year = &day_in(0)[6..];
        assert_eq!(form.decide(&texts(&format!("31/02/{}", year.parse::<i32>().unwrap() + 1), "9:00"), now()), Decision::Wrong { field: DAY, error: "Questo giorno non esiste" });
        assert_eq!(form.decide(&texts("domani", "9:00"), now()), Decision::Wrong { field: DAY, error: "Scrivi il giorno come gg/mm" });
        // A time already past today, one not written as a time: the time's.
        assert_eq!(form.decide(&texts(&day_in(0), "0:00"), now()), Decision::Wrong { field: TIME, error: "Quest'ora è già passata" });
        assert_eq!(form.decide(&texts(&day_in(1), "25:00"), now()), Decision::Wrong { field: TIME, error: "Scrivi l'ora come hh:mm" });
        // An hour the clock skips (summer time): the time's, wherever this zone has one.
        let skipped = (1..=400).map(day_in).find_map(|day| {
            ["2:30", "1:30", "0:30", "3:30"].into_iter().find_map(|time| match form.decide(&texts(&day, time), now()) {
                Decision::Wrong { field, error } if error.contains("ora legale") => Some(field),
                _ => None,
            })
        });
        match skipped {
            Some(field) => assert_eq!(field, TIME),
            None => eprintln!("this zone skips no hour in the next 400 days: the summer-time case is not run"),
        }
        // Right: the reminder, then the note, cut to one line as the arrangement keeps it.
        let Decision::Arrange(ops) = form.decide(&[day_in(1), "9:00".into(), "  riga  uno  ".into()], 5.) else { panic!("saved") };
        assert!(matches!(&ops[..], [SidebarOp::RemindChat { id, until: Some(_), at }, SidebarOp::NoteLater { id: noted, note }] if id == "alpha" && *at == 5. && noted == "alpha" && note == "riga uno"), "{ops:?}");
    }

    #[test]
    fn an_empty_note_takes_the_note_away() {
        let form = of("later.note", &json!({ "conversationId": "alpha" }), &[chat("alpha", "A")], &saved("alpha", None, Some("vecchia")), now(), true).unwrap();
        assert_eq!(form.decide(&[String::new()], now()), Decision::Arrange(vec![SidebarOp::NoteLater { id: "alpha".into(), note: String::new() }]));
        assert_eq!(form.decide(&["  \u{2028} ".into()], now()), Decision::Arrange(vec![SidebarOp::NoteLater { id: "alpha".into(), note: String::new() }]));
    }

    #[test]
    fn a_note_is_one_line_and_no_longer_than_its_maximum() {
        let form = when(&SidebarState::default());
        // Pasted lines go in as one line, the spaces round each break one space.
        assert_eq!(one_line("riga uno \r\n\n  riga due\u{2028}tre"), "riga uno riga due tre");
        assert_eq!(one_line("già  una riga"), "già  una riga", "spaces typed stay");
        assert_eq!(form.fixed(NOTE, "riga uno\nriga due"), Some("riga uno riga due".into()));
        assert_eq!(form.fixed(NOTE, "una riga"), None, "nothing to change");
        // Past the maximum: cut there, in UTF-16 units and between characters.
        let long = "a".repeat(LATER_NOTE + 30);
        assert_eq!(form.fixed(NOTE, &long).unwrap().len(), LATER_NOTE);
        let emoji = format!("{}😀", "a".repeat(LATER_NOTE - 1));
        assert_eq!(form.fixed(NOTE, &emoji), Some("a".repeat(LATER_NOTE - 1)), "a pair never split");
        // The day and the time are not cut nor joined.
        assert_eq!(form.fixed(DAY, &long), None);
    }

    #[test]
    fn a_refusal_keeps_the_words_and_an_edit_clears_only_its_fields_error() {
        let mut form = when(&SidebarState::default());
        form.problem = Some((Some(DAY), "Questo giorno non esiste".into()));
        assert!(!form.edited(TIME), "the time's edit leaves the day's error");
        assert!(form.edited(DAY) && form.problem.is_none());
        form.refused(crate::sidebar::refusal_word("later_full"));
        assert_eq!(form.problem, Some((None, crate::sidebar::refusal_word("later_full").to_string())));
        assert!(!form.edited(NOTE), "a refusal stays until the next «Salva»");
    }

    #[test]
    fn the_fields_lie_inside_the_sheet_in_tab_order_and_move_with_what_is_wrong() {
        let mut form = when(&SidebarState::default());
        let window = (1200., 800.);
        let [x, y, w, h] = form.sheet_rect(window);
        // The confirmation sheet's width (kit/confirm.rs): 440, centred.
        assert_eq!((w, x), (440., 380.));
        let boxes = form.field_boxes(window);
        assert_eq!(boxes.len(), 3);
        // The day and the time side by side, the note under them, all inside the sheet.
        assert_eq!(boxes[DAY][1], boxes[TIME][1]);
        assert!(boxes[DAY][0] + boxes[DAY][2] < boxes[TIME][0]);
        assert!(boxes[NOTE][1] > boxes[DAY][1] + dialog::FIELD);
        for b in &boxes {
            assert!(b[0] >= x && b[1] >= y && b[0] + b[2] <= x + w && b[1] + b[3] <= y + h, "{b:?} in {:?}", [x, y, w, h]);
        }
        // An error under the row pushes the note down by its line.
        let note = boxes[NOTE][1] - y;
        form.problem = Some((Some(DAY), "x".into()));
        let [_, y2, _, h2] = form.sheet_rect(window);
        assert_eq!((form.field_boxes(window)[NOTE][1] - y2, h2), (note + ERROR_GAP + ERROR_LINE, h + ERROR_GAP + ERROR_LINE));
        // The text inside its box, past the border and the padding.
        assert_eq!(text_rect([10., 20., 100., 36.]), [22., 20., 76., 36.]);
        // A narrow window: the sheet gives way, never wider than it.
        assert_eq!(form.sheet_rect((300., 600.))[2], 268.);
    }
}
