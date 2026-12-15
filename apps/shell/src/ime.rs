//! macOS's text input for the surface that has the keyboard (docs/shell.md, "Text input").
//!
//! AppKit asks the window's text input client (GPUI's view, which asks the shell) for the
//! text around the caret, the selection and the composition, and asks synchronously, while
//! the field is in a page in another process. So the shell keeps the field as the page last
//! said it (`surface.field`), lays its own edits on it at once, as Chromium's browser
//! process keeps the renderer's text selection, and takes the page's word again once the
//! page has had those edits: each edit is numbered (`seq`), and a page's report counts the
//! last it had.
//!
//! Every range is in UTF-16 code units from the field's start, as AppKit counts. The page
//! sends the text only around the selection; ranges outside it have no text here.
use crate::protocol::Field as Said;
use std::ops::Range;

/// What the page is told to do with the field.
#[derive(Clone, Debug, PartialEq)]
pub enum Edit {
    /// The composition is `text`, with its own selection [start, end); it replaces
    /// `replace` when one is given, else the composition there is, else the selection.
    Compose { text: String, start: usize, end: usize, replace: Option<Range<usize>>, of: Option<Of>, seq: u64 },
    /// `text` is committed in place of `replace`, or the composition, or the selection.
    Commit { text: String, replace: Option<Range<usize>>, of: Option<Of>, seq: u64 },
}

/// What a range to replace belongs to, as the shell knew it when it asked: the field (the
/// page's name for it, 0 for none said yet) and the range's text when all of it was known. The
/// page replaces the range only if both still hold (shell-input.ts `field.replace`).
#[derive(Clone, Debug, PartialEq)]
pub struct Of {
    pub field: i64,
    pub was: Option<String>,
}

/// What the mini must still find in its focused field before replacing an explicit range.
#[derive(Debug, PartialEq)]
pub(crate) struct ConfirmedRange {
    range: Range<usize>,
    of: Of,
}

impl Edit {
    pub(crate) fn with_confirmation(mut self, confirmed: Option<ConfirmedRange>) -> Self {
        if let Some(confirmed) = confirmed {
            match &mut self {
                Self::Compose { replace, of, .. } | Self::Commit { replace, of, .. } => {
                    *replace = Some(confirmed.range);
                    *of = Some(confirmed.of);
                }
            }
        }
        self
    }
}

/// What a page's report did to the composition.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Heard {
    /// It came before the page had the shell's last edit: it is not taken.
    Stale,
    Kept,
    /// The field the composition was in is gone (the page moved the focus): the input
    /// method must let go of its marked text too.
    Lost,
}

#[derive(Clone, Debug, PartialEq)]
struct Field {
    /// The page's name for the field; 0 for one the shell laid down before any was said.
    element: i64,
    /// The field's text from `offset`, as far as the page sent it.
    text: Vec<u16>,
    offset: usize,
    selection: Range<usize>,
    backward: bool,
    secret: bool,
}

impl From<Said> for Field {
    fn from(said: Said) -> Self {
        let start = said.start.min(said.end);
        Self { element: said.element, text: said.text.encode_utf16().collect(), offset: said.offset,
            selection: start..said.end.max(start), backward: said.backward, secret: said.secret }
    }
}

#[derive(Debug, Default)]
pub struct Text {
    field: Option<Field>,
    /// The composition, where it is in the field, and its text.
    marked: Option<(Range<usize>, String)>,
    /// The shell's last edit. It only grows, across surfaces too, so a report of another
    /// page's or of an earlier focus is never taken for one that had it.
    seq: u64,
    seq_at_focus: u64,
    /// Only a report from the page can confirm the text over which AppKit asks to write.
    confirmed: bool,
    /// AppKit may send more marked text and a final insertion after a refused replacement.
    declined_mark: bool,
    /// Where each code unit of the composition is drawn, in the surface's units.
    chars: Vec<[f32; 4]>,
}

impl Text {
    /// The surface lost the keyboard: what it said goes; the count of edits does not.
    pub fn reset(&mut self) {
        *self = Self { seq: self.seq, seq_at_focus: self.seq, ..Self::default() };
    }

    pub fn composing(&self) -> bool {
        self.marked.is_some() || self.declined_mark
    }

    /// A report bound to the current target can start at that document's own sequence. After
    /// the first edit at this focus it must acknowledge the shell's last edit here.
    pub(crate) fn focused_report_seq(&self, seq: u64) -> Option<u64> {
        if self.seq == self.seq_at_focus { Some(self.seq.max(seq)) }
        else { (seq >= self.seq).then_some(seq) }
    }

    pub(crate) fn browser_replacement(
        &mut self, requested: Option<&Range<usize>>, continuing_mark: bool,
    ) -> Result<Option<ConfirmedRange>, ()> {
        if !self.declined_mark {
            match requested {
                None => return Ok(None),
                Some(range) if self.marked.as_ref().is_some_and(|(marked, _)| marked == range) => return Ok(None),
                Some(range) => {
                    if let Some(confirmed) = self.confirmed_range(range) { return Ok(Some(confirmed)); }
                }
            }
        }
        self.declined_mark = continuing_mark;
        Err(())
    }

    pub(crate) fn browser_field_ready(&self) -> bool {
        self.confirmed && self.field.as_ref().is_some_and(|f| !f.secret && f.element > 0)
    }

    fn confirmed_range(&self, range: &Range<usize>) -> Option<ConfirmedRange> {
        if !self.browser_field_ready() { return None; }
        let field = self.field.as_ref()?;
        let from = range.start.checked_sub(field.offset)?;
        let to = range.end.checked_sub(field.offset)?;
        let units = field.text.get(from..to)?;
        if units.is_empty() && field.text.get(from).is_some_and(|unit| (0xdc00..=0xdfff).contains(unit)) {
            return None;
        }
        let was = String::from_utf16(units).ok()?;
        Some(ConfirmedRange { range: range.clone(), of: Of { field: field.element, was: Some(was) } })
    }

    pub fn marked_range(&self) -> Option<Range<usize>> {
        self.marked.as_ref().map(|(range, _)| range.clone())
    }

    /// The selection, and whether it runs backwards. During a composition it is inside
    /// it; with no field said yet, at the composition's end.
    pub fn selection(&self) -> Option<(Range<usize>, bool)> {
        match (&self.field, &self.marked) {
            (Some(field), _) => Some((field.selection.clone(), field.backward)),
            (None, Some((range, _))) => Some((range.end..range.end, false)),
            (None, None) => None,
        }
    }

    /// The text of a range, as far as it is known, and the range it really is.
    pub fn text_for(&self, range: Range<usize>) -> Option<(String, Range<usize>)> {
        let field = self.field.as_ref()?;
        if field.secret { return None; }
        // A field said past the end of the address space has nothing that can be asked of it.
        let end = field.offset.checked_add(field.text.len())?;
        let (from, to) = (range.start.max(field.offset), range.end.min(end));
        if from >= to {
            return None;
        }
        let text = String::from_utf16_lossy(&field.text[from - field.offset..to - field.offset]);
        Some((text, from..to))
    }

    /// An input method composes `text`, with `selected` its own selection, over
    /// `replacement` or what it composed before.
    pub fn compose(&mut self, replacement: Option<Range<usize>>, text: &str, selected: Option<Range<usize>>) -> Edit {
        let units: Vec<u16> = text.encode_utf16().collect();
        let length = units.len();
        let selected = selected.map_or(length..length, |s| s.start.min(length)..s.end.min(length).max(s.start.min(length)));
        let (target, replace) = self.target(replacement);
        let of = replace.clone().map(|r| self.of(r));
        self.splice(target.clone(), &units);
        // Positions the page said may be anything: an edit that would run past the address space
        // stops at its end rather than wrapping around (or panicking) there.
        let at = target.start;
        if let Some(field) = self.field.as_mut() {
            field.selection = at.saturating_add(selected.start)..at.saturating_add(selected.end);
            field.backward = false;
        }
        self.marked = (!text.is_empty()).then(|| (at..at.saturating_add(length), text.to_string()));
        self.chars.clear();
        self.seq += 1;
        Edit::Compose { text: text.to_string(), start: selected.start, end: selected.end, replace, of, seq: self.seq }
    }

    /// An input method commits `text` over `replacement`, or the composition, or the selection.
    pub fn commit(&mut self, replacement: Option<Range<usize>>, text: &str) -> Edit {
        let units: Vec<u16> = text.encode_utf16().collect();
        let (target, replace) = self.target(replacement);
        let of = replace.clone().map(|r| self.of(r));
        self.splice(target.clone(), &units);
        let caret = target.start.saturating_add(units.len());
        if let Some(field) = self.field.as_mut() {
            field.selection = caret..caret;
            field.backward = false;
        }
        self.marked = None;
        self.chars.clear();
        self.seq += 1;
        Edit::Commit { text: text.to_string(), replace, of, seq: self.seq }
    }

    /// The composition, committed as it is: the person clicked elsewhere, or the input
    /// method let go of it.
    pub fn unmark(&mut self) -> Option<Edit> {
        self.declined_mark = false;
        let text = self.marked.as_ref()?.1.clone();
        Some(self.commit(None, &text))
    }

    /// The page said its field: taken unless it had not had the shell's last edit yet.
    pub fn heard(&mut self, seq: u64, said: Option<Said>) -> Heard {
        if seq < self.seq {
            return Heard::Stale;
        }
        let before = self.field.as_ref().map(|f| f.element).filter(|e| *e != 0);
        self.field = said.map(Field::from);
        self.confirmed = self.field.is_some();
        let now = self.field.as_ref().map(|f| f.element);
        if self.marked.is_some() && before.is_some() && before != now {
            self.marked = None;
            self.chars.clear();
            return Heard::Lost;
        }
        Heard::Kept
    }

    /// Where the composition's code units are drawn, as the page measured them.
    pub fn set_chars(&mut self, chars: Vec<[f32; 4]>) {
        if self.marked.is_some() {
            self.chars = chars;
        }
    }

    /// Where a range of the composition is drawn, in the surface's units: its first line,
    /// from its first code unit, as AppKit's `firstRectForCharacterRange:` wants. None
    /// outside the composition, where the caret stands for it.
    pub fn rect_for(&self, range: Range<usize>) -> Option<[f32; 4]> {
        let (marked, _) = self.marked.as_ref()?;
        if self.chars.is_empty() || range.end < range.start || range.start < marked.start || range.start > marked.end {
            return None;
        }
        let first = range.start - marked.start;
        let Some(&[x, y, mut w, h]) = self.chars.get(first) else {
            // The composition's end: the caret after its last code unit.
            let [x, y, w, h] = *self.chars.last()?;
            return Some([x + w, y, 0., h]);
        };
        let last = (range.end.min(marked.end) - marked.start).max(first + 1).min(self.chars.len());
        for r in &self.chars[first + 1..last] {
            if (r[1] - y).abs() > 0.5 {
                break;
            }
            w = r[0] + r[2] - x;
        }
        Some([x, y, w, h])
    }

    /// What an edit takes: the range asked for when it is neither the composition nor the
    /// selection (which the page replaces by itself, so its offsets never matter), else
    /// the composition, else the selection. The range sent to the page, if any, second.
    fn target(&self, replacement: Option<Range<usize>>) -> (Range<usize>, Option<Range<usize>>) {
        let marked = self.marked_range();
        let selection = self.field.as_ref().map(|f| f.selection.clone());
        match replacement {
            Some(r) if Some(&r) != marked.as_ref() && Some(&r) != selection.as_ref() => (r.clone(), Some(r)),
            Some(r) => (r, None),
            None => (marked.or(selection).unwrap_or(0..0), None),
        }
    }

    /// What a range to replace belongs to, before the edit is laid on the text: the field, and the
    /// range's text when all of it is known.
    fn of(&self, range: Range<usize>) -> Of {
        let field = self.field.as_ref().map_or(0, |f| f.element);
        let was = self.text_for(range.clone()).filter(|(_, known)| *known == range).map(|(text, _)| text);
        let was = if range.is_empty() { Some(String::new()) } else { was };
        Of { field, was }
    }

    /// The shell's edit laid on the text it knows, until the page says it again.
    fn splice(&mut self, range: Range<usize>, units: &[u16]) {
        self.confirmed = false;
        let field = self.field.get_or_insert_with(|| Field { element: 0, text: Vec::new(), offset: range.start,
            selection: range.clone(), backward: false, secret: false });
        // Only a range in order and wholly inside what is known is laid on it; anything else,
        // a range backwards or a field said past the address space, is outside it.
        let end = field.offset.checked_add(field.text.len());
        if range.start <= range.end && range.start >= field.offset && end.is_some_and(|end| range.end <= end) {
            field.text.splice(range.start - field.offset..range.end - field.offset, units.iter().copied());
        } else {
            // Outside what the page sent: what is known starts again at the edit.
            field.text = units.to_vec();
            field.offset = range.start;
        }
    }
}

/// Tells the input method to drop its marked text: the page's composition ended without it.
/// Deferred by the caller: AppKit may answer with `unmarkText`, which reaches the shell.
pub fn discard_marked_text() {
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let context: cocoa::base::id = msg_send![class!(NSTextInputContext), currentInputContext];
        if !context.is_null() {
            let _: () = msg_send![context, discardMarkedText];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(text: &str, offset: usize, start: usize, end: usize) -> Said {
        Said { element: 1, text: text.into(), offset, start, end, backward: false, secret: false, caret: None }
    }

    #[test]
    fn answers_from_what_the_page_said() {
        let mut t = Text::default();
        assert_eq!(t.heard(0, Some(said("hello 日本 world", 10, 16, 18))), Heard::Kept);
        assert_eq!(t.selection(), Some((16..18, false)));
        assert_eq!(t.text_for(16..18), Some(("日本".into(), 16..18)));
        // Clamped to what is known.
        assert_eq!(t.text_for(0..15), Some(("hello".into(), 10..15)));
        assert_eq!(t.text_for(0..5), None);
        // A character outside the basic plane is two code units.
        t.heard(0, Some(said("a😀b", 0, 3, 3)));
        assert_eq!(t.text_for(1..3), Some(("😀".into(), 1..3)));
    }

    #[test]
    fn browser_replacements_name_the_confirmed_field_and_complete_utf16_range() {
        for marking in [false, true] {
            let mut text = Text::default();
            text.commit(None, "altro campo");
            text.reset();
            assert_eq!(text.heard(0, None), Heard::Stale); // The ordinary page still needs its last edit.
            let first = text.focused_report_seq(0).unwrap();
            text.heard(first, Some(said("a😀z", 10, 11, 13)));
            for outside in [9..11, 12..13, 12..12, 14..15, 15..15] {
                assert!(text.browser_replacement(Some(&outside), false).is_err());
            }
            let end = text.browser_replacement(Some(&(14..14)), false).unwrap().unwrap();
            assert_eq!(end.of.was.as_deref(), Some(""));
            let range = 11..13; // This is the selection too: require the mini to check it.
            let confirmed = text.browser_replacement(Some(&range), marking).unwrap();
            let edit = if marking { text.compose(Some(range.clone()), "nuovo", None) }
                else { text.commit(Some(range.clone()), "nuovo") };
            let (replace, of, seq) = match edit.with_confirmation(confirmed) {
                Edit::Commit { replace, of, seq, .. } | Edit::Compose { replace, of, seq, .. } => (replace, of, seq),
            };
            assert_eq!(replace, Some(range));
            assert_eq!(of, Some(Of { field: 1, was: Some("😀".into()) }));
            assert_eq!(text.focused_report_seq(0), None);
            assert!(text.browser_replacement(Some(&(10..11)), false).is_err());
            let processed = text.focused_report_seq(seq).unwrap();
            text.heard(processed, Some(said("anuovoz", 10, 16, 16)));
            let next = text.browser_replacement(Some(&(10..11)), false).unwrap().unwrap();
            assert_eq!(next.of.was.as_deref(), Some("a"));
        }
    }

    #[test]
    fn a_browser_mark_declined_for_a_protected_or_unknown_field_cannot_turn_into_an_insertion() {
        let mut text = Text::default();
        text.heard(0, Some(Said { secret: true, ..said("", 0, 0, 0) }));
        assert!(text.browser_replacement(Some(&(0..0)), true).is_err());
        assert!(text.browser_replacement(None, true).is_err());
        assert!(text.browser_replacement(None, false).is_err());
        assert!(!text.composing());
        assert_eq!(text.browser_replacement(None, true), Ok(None)); // A new, ordinary composition.
        text.compose(None, "え", None);
        assert_eq!(text.browser_replacement(Some(&(0..1)), false), Ok(None));
        text.commit(None, "絵");
        assert!(text.text_for(0..1).is_none());

        text.reset();
        assert!(text.browser_replacement(Some(&(0..0)), true).is_err());
        assert!(text.composing());
        assert!(text.unmark().is_none()); // AppKit cancelled the declined composition.
        assert_eq!(text.browser_replacement(None, false), Ok(None));
    }

    #[test]
    fn compositions_lay_on_the_field_until_the_page_has_them() {
        let mut t = Text::default();
        t.heard(0, Some(said("ab", 0, 2, 2)));
        let edit = t.compose(None, "に", None);
        assert_eq!(edit, Edit::Compose { text: "に".into(), start: 1, end: 1, replace: None, of: None, seq: 1 });
        assert_eq!(t.marked_range(), Some(2..3));
        assert_eq!(t.selection(), Some((3..3, false)));
        t.compose(None, "にほ", Some(2..2));
        assert_eq!(t.marked_range(), Some(2..4));
        assert_eq!(t.text_for(0..4).unwrap().0, "abにほ");
        // A report from before the page had the edit is not taken.
        assert_eq!(t.heard(1, Some(said("abに", 0, 3, 3))), Heard::Stale);
        assert_eq!(t.text_for(0..4).unwrap().0, "abにほ");
        assert_eq!(t.heard(2, Some(said("abにほ", 0, 4, 4))), Heard::Kept);
        let commit = t.commit(None, "日本");
        assert_eq!(commit, Edit::Commit { text: "日本".into(), replace: None, of: None, seq: 3 });
        assert_eq!(t.marked_range(), None);
        assert_eq!(t.selection(), Some((4..4, false)));
        assert_eq!(t.text_for(0..4).unwrap().0, "ab日本");
    }

    #[test]
    fn replacements_go_to_the_page_only_when_the_page_cannot_know_them() {
        let mut t = Text::default();
        t.heard(0, Some(said("日本語", 0, 0, 2)));
        // Reconversion: the selection is what is replaced, which the page does by itself.
        let edit = t.compose(Some(0..2), "にほん", None);
        assert!(matches!(edit, Edit::Compose { replace: None, .. }));
        assert_eq!(t.marked_range(), Some(0..3));
        t.commit(None, "二本");
        assert_eq!(t.text_for(0..3).unwrap().0, "二本語");
        // Dictation correcting words before the caret: the range goes along, with its field and
        // the text it held, for the page to replace it only if they still hold.
        let edit = t.commit(Some(0..2), "日本");
        assert_eq!(edit, Edit::Commit { text: "日本".into(), replace: Some(0..2), of: Some(Of { field: 1, was: Some("二本".into()) }), seq: 3 });
        assert_eq!(t.selection(), Some((2..2, false)));
    }

    #[test]
    fn an_empty_composition_cancels_it() {
        let mut t = Text::default();
        t.heard(0, Some(said("x", 0, 1, 1)));
        t.compose(None, "´", None);
        assert!(t.composing());
        let edit = t.compose(None, "", None);
        assert!(matches!(edit, Edit::Compose { ref text, .. } if text.is_empty()));
        assert!(!t.composing());
        assert_eq!(t.text_for(0..2).unwrap().0, "x");
        assert_eq!(t.unmark(), None);
    }

    #[test]
    fn a_composition_without_a_field_said_yet() {
        let mut t = Text::default();
        t.compose(None, "にほ", None);
        assert_eq!(t.marked_range(), Some(0..2));
        assert_eq!(t.selection(), Some((2..2, false)));
        // The page's first report places it; it is no loss.
        assert_eq!(t.heard(1, Some(said("abにほ", 0, 4, 4))), Heard::Kept);
        assert!(t.composing());
        assert_eq!(t.unmark(), Some(Edit::Commit { text: "にほ".into(), replace: None, of: None, seq: 2 }));
    }

    #[test]
    fn the_field_going_takes_the_composition_with_it() {
        let mut t = Text::default();
        t.heard(0, Some(said("", 0, 0, 0)));
        t.compose(None, "か", None);
        assert_eq!(t.heard(1, Some(Said { element: 2, ..said("", 0, 0, 0) })), Heard::Lost);
        assert!(!t.composing());
        t.compose(None, "か", None);
        assert_eq!(t.heard(2, None), Heard::Lost);
        // The count of edits outlives a change of surface.
        t.reset();
        assert!(matches!(t.commit(None, "x"), Edit::Commit { seq: 3, .. }));
    }

    #[test]
    fn ranges_past_the_address_space_or_backwards_never_panic() {
        // A field said at the very end of the address space: nothing can be asked of it, and an
        // edit there starts what is known again instead of overflowing.
        let mut t = Text::default();
        t.heard(0, Some(said("abc", usize::MAX - 1, usize::MAX, usize::MAX)));
        assert_eq!(t.text_for(0..usize::MAX), None);
        assert_eq!(t.text_for(usize::MAX - 1..usize::MAX), None);
        t.compose(None, "にほ", Some(1..2));
        assert_eq!(t.marked_range(), Some(usize::MAX..usize::MAX));
        assert_eq!(t.selection(), Some((usize::MAX..usize::MAX, false)));
        t.commit(None, "x");
        assert_eq!(t.selection(), Some((usize::MAX..usize::MAX, false)));
        assert!(!t.composing());

        // A replacement asked backwards: not spliced into the known text, which starts again.
        let mut t = Text::default();
        t.heard(0, Some(said("hello", 0, 5, 5)));
        let backwards = std::ops::Range { start: 4, end: 1 };
        t.commit(Some(backwards), "Z");
        assert_eq!(t.text_for(4..5), Some(("Z".into(), 4..5)));
        assert_eq!(t.text_for(0..4), None);

        // A replacement wholly outside the fragment the page sent: the same.
        let mut t = Text::default();
        t.heard(0, Some(said("hello", 10, 15, 15)));
        t.commit(Some(100..usize::MAX), "Q");
        assert_eq!(t.text_for(100..101), Some(("Q".into(), 100..101)));
        assert_eq!(t.text_for(10..15), None);
        // And one ending at the address space's end leaves the caret there, not wrapped to zero.
        t.commit(Some(usize::MAX..usize::MAX), "Q");
        assert_eq!(t.selection(), Some((usize::MAX..usize::MAX, false)));

        // A composition's rect for a range backwards, or reaching past it, is none / its line.
        let mut t = Text::default();
        t.heard(0, Some(said("ab", 0, 2, 2)));
        t.compose(None, "にほ", None);
        t.set_chars(vec![[10., 0., 16., 20.], [26., 0., 16., 20.]]);
        assert_eq!(t.rect_for(std::ops::Range { start: 3, end: 0 }), None);
        assert_eq!(t.rect_for(2..usize::MAX), Some([10., 0., 32., 20.]));
    }

    #[test]
    fn the_compositions_rects() {
        let mut t = Text::default();
        t.heard(0, Some(said("ab", 0, 2, 2)));
        t.compose(None, "にほん", None);
        t.set_chars(vec![[10., 0., 16., 20.], [26., 0., 16., 20.], [0., 20., 16., 20.]]);
        // A clause: the first line of it.
        assert_eq!(t.rect_for(2..5), Some([10., 0., 32., 20.]));
        assert_eq!(t.rect_for(3..4), Some([26., 0., 16., 20.]));
        assert_eq!(t.rect_for(4..5), Some([0., 20., 16., 20.]));
        // Its end, and outside it.
        assert_eq!(t.rect_for(5..5), Some([16., 20., 0., 20.]));
        assert_eq!(t.rect_for(0..1), None);
    }
}
