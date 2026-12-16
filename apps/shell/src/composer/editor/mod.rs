//! Multiline GPUI input for the composer. All stored offsets are UTF-8 bytes.
mod layout;
use crate::textfield::{
    bytes_from_utf16, next_grapheme, next_word, previous_grapheme, previous_word,
    selection_in_marked, within,
};
use gpui::{prelude::*, *};
use std::{ops::Range, path::PathBuf, sync::Arc};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, PartialEq)]
pub struct EditorStyle {
    pub font: Font,
    pub font_size: Pixels,
    pub line_height: Pixels,
    pub max_lines: usize,
    pub max_height: Pixels,
    pub padding: Pixels,
    pub text: Hsla,
    pub placeholder: Hsla,
    pub caret: Hsla,
    pub selection: Hsla,
    pub marked_underline: Hsla,
}
/// Outer viewport dimensions in window pixels. Style dimensions are scaled by zoom.
#[derive(Clone, Copy, PartialEq)]
pub struct EditorConstraints {
    pub width: Pixels,
    pub zoom: f32,
    pub max_height: Pixels,
}
#[derive(Clone, Debug, PartialEq)]
pub struct MentionSpan {
    pub range: Range<usize>,
    pub query: String,
}
#[derive(Clone, Debug, PartialEq)]
pub enum EditorPaste {
    Text(String),
    LongText(String),
    Image(Image),
    File(PathBuf),
    Mixed(Vec<EditorPaste>),
}
pub const PASTED_TEXT_FILE_CHARS: usize = 32_000;
#[derive(Clone, Debug, PartialEq)]
pub enum EditorEvent {
    NavigateInput(crate::front::Front, NavigationInput),
    Changed {
        text: String,
        revision: u64,
    },
    Submit,
    Newline,
    Cancel,
    StashShortcut,
    ModelPickerShortcut,
    /// Plain text has been inserted. The container consumes long text, attachments and mixed payloads.
    PastePayload(EditorPaste),
    MentionQuery(Option<MentionSpan>),
    SlashQuery(Option<String>),
    Undo,
    Redo,
}
#[derive(Clone, Default)]
struct Snapshot {
    text: SharedString,
    anchor: usize,
    caret: usize,
}
#[derive(Clone, Debug, PartialEq)]
pub struct NavigationInput {
    range: Option<Range<usize>>,
    text: String,
    marked: Option<Option<Range<usize>>>,
}
pub struct ComposerEditor {
    pub(crate) navigation: Option<crate::front::Front>,
    focus: FocusHandle,
    system: Arc<WindowTextSystem>,
    style: EditorStyle,
    constraints: EditorConstraints,
    placeholder: SharedString,
    placeholder_line: ShapedLine,
    state: Snapshot,
    marked: Option<Range<usize>>,
    revision: u64,
    read_only: bool,
    undo: Vec<Snapshot>,
    redo: Vec<Snapshot>,
    grouping: bool,
    rows: Vec<layout::Row>,
    /// Each paragraph's rows, kept between edits (`layout::shape_cached`).
    shapes: layout::Shapes,
    bounds: Bounds<Pixels>,
    scroll: Pixels,
    preferred_x: Option<Pixels>,
    affinity: Option<usize>,
    dragging: bool,
    /// The caret blinks from here: every edit or move shows it whole again.
    blink_epoch: std::time::Instant,
    /// Wakes the field to blink while it has the keyboard; dropped when it loses it.
    blink: Option<Task<()>>,
    /// The blink's clock stopped by itself: the field was not drawn since its last tick (out of
    /// sight, its window hidden) or its window went to the back. The next frame that draws it
    /// with the keyboard starts it again.
    blink_idle: bool,
    /// Drawn since the blink's last tick.
    painted: bool,
    /// An input method's composition is open (marked text): shared with the window's deferred
    /// save of this draft, which waits for it to close (host.rs `DeferredSave`).
    composing: Arc<std::sync::atomic::AtomicBool>,
}
/// The caret's half period (NSTextView's).
const BLINK: std::time::Duration = std::time::Duration::from_millis(530);
/// The caret is lit in the even halves of its period since its last move.
fn blink_on(elapsed: std::time::Duration) -> bool {
    (elapsed.as_millis() / BLINK.as_millis()) % 2 == 0
}
impl EventEmitter<EditorEvent> for ComposerEditor {}
impl Focusable for ComposerEditor {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl ComposerEditor {
    pub fn new(
        placeholder: SharedString,
        style: EditorStyle,
        constraints: EditorConstraints,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut editor = Self {
            navigation: None,
            focus: cx.focus_handle(),
            system: window.text_system().clone(),
            style,
            constraints,
            placeholder,
            placeholder_line: ShapedLine::default(),
            state: Snapshot::default(),
            marked: None,
            revision: 0,
            read_only: false,
            undo: Vec::new(),
            redo: Vec::new(),
            grouping: false,
            rows: Vec::new(),
            shapes: layout::Shapes::default(),
            bounds: Bounds::default(),
            scroll: px(0.),
            preferred_x: None,
            affinity: None,
            dragging: false,
            blink_epoch: std::time::Instant::now(),
            blink: None,
            blink_idle: false,
            painted: false,
            composing: Default::default(),
        };
        editor.shape_placeholder();
        editor.reflow();
        editor
    }
    pub(crate) fn apply_navigation(&mut self, input: NavigationInput, cx: &mut Context<Self>) {
        let typing = input.range.is_none() && input.marked.is_none();
        self.replace(input.range, &input.text, input.marked, typing, cx);
    }

    fn platform_input(&mut self, range: Option<Range<usize>>, text: &str, marked: Option<Option<Range<usize>>>, cx: &mut Context<Self>) {
        let input = NavigationInput { range, text: text.into(), marked };
        if let Some(front) = self.navigation.clone() {
            cx.emit(EditorEvent::NavigateInput(front, input));
        } else {
            self.apply_navigation(input, cx);
        }
    }

    pub fn text(&self) -> &str {
        &self.state.text
    }
    /// An input method's composition is open: the text shown holds marked text not yet chosen.
    pub fn composing(&self) -> bool {
        self.marked.is_some()
    }
    /// `composing`, readable off the UI thread (the deferred save's worker).
    pub(crate) fn composing_flag(&self) -> Arc<std::sync::atomic::AtomicBool> {
        self.composing.clone()
    }
    /// How many paragraphs were shaped since the field was made (not taken back from the cache).
    #[cfg(test)]
    pub(crate) fn paragraphs_shaped(&self) -> usize {
        self.shapes.shaped
    }
    pub fn sync_external(
        &mut self,
        text: &str,
        revision: u64,
        read_only: bool,
        cx: &mut Context<Self>,
    ) {
        let changed = self.read_only != read_only;
        self.read_only = read_only;
        self.revision = revision;
        if self.text() == text {
            if changed {
                cx.notify();
            }
            return;
        }
        self.state = Snapshot {
            text: text.to_owned().into(),
            anchor: text.len(),
            caret: text.len(),
        };
        self.marked = None;
        self.undo.clear();
        self.redo.clear();
        self.grouping = false;
        self.reset_position();
        self.reflow();
        self.selection_changed(cx);
    }
    pub fn set_placeholder(&mut self, placeholder: SharedString) {
        if self.placeholder != placeholder {
            self.placeholder = placeholder;
            self.shape_placeholder();
        }
    }
    pub fn set_style(&mut self, style: EditorStyle) {
        if self.style != style {
            self.style = style;
            self.shape_placeholder();
            self.reflow();
        }
    }
    pub fn set_constraints(&mut self, constraints: EditorConstraints) {
        if self.constraints != constraints {
            let zoom_changed = self.constraints.zoom != constraints.zoom;
            self.constraints = constraints;
            if zoom_changed {
                self.shape_placeholder();
            }
            self.reflow();
        }
    }
    fn zoom(&self) -> f32 {
        self.constraints.zoom.max(0.01)
    }
    fn height(&self) -> Pixels {
        (self.style.line_height * self.zoom()).max(px(1.))
    }
    fn pad(&self) -> Pixels {
        (self.style.padding * self.zoom()).max(px(0.))
    }
    /// The text's whole height, every row, however tall the box it is shown in: what the
    /// composer's layout reads to size the field (which then bounds the box).
    pub fn content_height(&self) -> Pixels {
        (self.pad() * 2. + self.height() * self.rows.len() as f32).max(px(1.))
    }
    /// The box shown: the text's height up to `max_lines`, the constraints' and the style's
    /// most. Taller text scrolls inside it.
    pub fn measured_height(&self) -> Pixels {
        (self.pad() * 2. + self.height() * self.rows.len().min(self.style.max_lines.max(1)) as f32)
            .min(self.constraints.max_height)
            .min(self.style.max_height * self.zoom())
            .max(px(1.))
    }
    /// How far the text is scrolled in its box.
    pub fn scroll_offset(&self) -> Pixels {
        self.scroll
    }
    pub fn is_multiline(&self) -> bool {
        self.rows.len() > 1
    }
    fn run(&self, color: Hsla) -> TextRun {
        TextRun {
            len: 0,
            font: self.style.font.clone(),
            color,
            underline: None,
            background_color: None,
            strikethrough: None,
        }
    }
    fn shape_placeholder(&mut self) {
        let s = self.placeholder.split('\n').next().unwrap_or("");
        let mut run = self.run(self.style.placeholder);
        run.len = s.len();
        self.placeholder_line = self.system.shape_line(
            s.to_owned().into(),
            self.style.font_size * self.zoom(),
            &[run],
            None,
        );
    }
    fn reflow(&mut self) {
        let width = (self.constraints.width - self.pad() * 2.).max(px(1.));
        let font_size = self.style.font_size * self.zoom();
        let run = self.run(self.style.text);
        let mut shapes = std::mem::take(&mut self.shapes);
        self.rows = layout::shape_cached(&mut shapes, self.text(), width, font_size, run, &self.system);
        self.shapes = shapes;
        self.affinity = None;
        self.scroll_to_caret();
    }
    fn row(&self, at: usize) -> usize {
        if at == self.state.caret
            && let Some(i) = self.affinity
            && let Some(r) = self.rows.get(i)
            && (r.start..=r.end()).contains(&at)
        {
            return i;
        }
        self.rows
            .partition_point(|r| r.start <= at)
            .saturating_sub(1)
    }
    fn selection(&self) -> Range<usize> {
        within(self.text(), &(self.state.anchor..self.state.caret))
    }
    fn bytes(&self, r: Range<usize>) -> Range<usize> {
        within(
            self.text(),
            &(bytes_from_utf16(self.text(), r.start)..bytes_from_utf16(self.text(), r.end)),
        )
    }
    fn units(&self, i: usize) -> usize {
        self.text()[within(self.text(), &(0..i))]
            .encode_utf16()
            .count()
    }
    fn utf16(&self, r: Range<usize>) -> Range<usize> {
        self.units(r.start)..self.units(r.end)
    }
    fn reset_position(&mut self) {
        self.affinity = None;
        self.preferred_x = None;
    }
    fn scroll_by(&mut self, delta: Pixels) {
        let max = (self.content_height() - self.measured_height()).max(px(0.));
        self.scroll = (self.scroll + delta).clamp(px(0.), max);
    }
    fn scroll_to_caret(&mut self) {
        let top = self.height() * self.row(self.state.caret) as f32;
        let bottom = top + self.height() + self.pad() * 2. - self.measured_height();
        self.scroll = self.scroll.min(top).max(bottom);
        self.scroll_by(px(0.));
    }
    /// Where a UTF-16 range's start is drawn, scrolled with the text and held inside the box
    /// shown (the input method's candidate window never points under the controls).
    pub(crate) fn range_bounds(&self, r: Range<usize>) -> Bounds<Pixels> {
        let r = self.bytes(r);
        let i = self.row(r.start);
        let row = &self.rows[i];
        let origin = self.origin(i);
        let h = self.height();
        let top = self.bounds.top();
        let bottom = (self.bounds.bottom() - h).max(top);
        let x = (origin.x + row.x(r.start)).min(self.bounds.right() - px(1.)).max(self.bounds.left());
        Bounds::new(point(x, origin.y.clamp(top, bottom)), size((row.x(r.end) - row.x(r.start)).max(px(1.)), h))
    }
    fn origin(&self, row: usize) -> Point<Pixels> {
        self.bounds.origin
            + point(
                self.pad(),
                self.pad() + self.height() * row as f32 - self.scroll,
            )
    }
    fn hit(&self, p: Point<Pixels>) -> (usize, usize) {
        let row =
            (((p.y - self.origin(0).y) / self.height()).floor() as usize).min(self.rows.len() - 1);
        (row, self.rows[row].index(p.x - self.origin(row).x))
    }
    fn selection_changed(&mut self, cx: &mut Context<Self>) {
        let before = &self.text()[..self.state.caret];
        let token = before.split_whitespace().next_back().unwrap_or("");
        let mention = token
            .strip_prefix('@')
            .filter(|_| {
                before.ends_with(token) && self.selection().is_empty() && self.marked.is_none()
            })
            .map(|s| MentionSpan {
                range: before.len() - token.len()..before.len(),
                query: s.to_owned(),
            });
        let slash = if self.selection().is_empty() && self.marked.is_none() {
            slash_query(self.text(), self.state.caret).map(str::to_owned)
        } else { None };
        cx.emit(EditorEvent::MentionQuery(mention));
        cx.emit(EditorEvent::SlashQuery(slash));
        self.composing.store(self.marked.is_some(), std::sync::atomic::Ordering::Release);
        // The caret shows whole after a move or an edit; the blink starts again from here.
        self.blink_epoch = std::time::Instant::now();
        self.blink = None;
        cx.notify();
    }
    fn edited(&mut self, cx: &mut Context<Self>) {
        self.revision = self.revision.saturating_add(1);
        self.reset_position();
        self.reflow();
        cx.emit(EditorEvent::Changed {
            text: self.text().to_owned(),
            revision: self.revision,
        });
        self.selection_changed(cx);
    }
    fn replace(
        &mut self,
        explicit: Option<Range<usize>>,
        text: &str,
        marked_selection: Option<Option<Range<usize>>>,
        typing: bool,
        cx: &mut Context<Self>,
    ) {
        if self.read_only {
            return;
        }
        let range = explicit
            .map(|r| self.bytes(r))
            .or(self.marked.clone())
            .unwrap_or_else(|| self.selection());
        let range = within(self.text(), &range);
        let insert = typing
            && explicit_is_typing(&range, text)
            && marked_selection.is_none()
            && self.marked.is_none();
        if self.marked.is_none() && !(insert && self.grouping) {
            push_history(&mut self.undo, self.state.clone());
        }
        self.redo.clear();
        self.grouping = insert;
        let mut value = self.text().to_owned();
        value.replace_range(range.clone(), text);
        self.state.text = value.into();
        let selection = selection_in_marked(
            range.start,
            text,
            marked_selection.as_ref().and_then(Option::as_ref),
        );
        let selection = within(self.text(), &selection);
        self.state.anchor = selection.start;
        self.state.caret = selection.end;
        self.marked = marked_selection
            .filter(|_| !text.is_empty())
            .map(|_| range.start..range.start + text.len());
        self.edited(cx);
    }
    fn history(&mut self, redo: bool, cx: &mut Context<Self>) {
        if self.read_only {
            return;
        }
        let (from, to) = if redo {
            (&mut self.redo, &mut self.undo)
        } else {
            (&mut self.undo, &mut self.redo)
        };
        if let Some(state) = from.pop() {
            push_history(to, std::mem::replace(&mut self.state, state));
            self.marked = None;
            self.grouping = false;
            self.edited(cx);
            cx.emit(if redo {
                EditorEvent::Redo
            } else {
                EditorEvent::Undo
            });
        }
    }
}
fn explicit_is_typing(range: &Range<usize>, text: &str) -> bool {
    range.is_empty() && !text.is_empty() && !text.contains('\n')
}
fn push_history(stack: &mut Vec<Snapshot>, state: Snapshot) {
    const LIMIT: usize = 8 * 1024 * 1024;
    if state.text.len() > LIMIT {
        stack.clear();
        return;
    }
    stack.push(state);
    let mut bytes = 0;
    let keep = stack
        .iter()
        .rev()
        .take(128)
        .take_while(|s| {
            bytes += s.text.len();
            bytes <= LIMIT
        })
        .count();
    stack.drain(..stack.len() - keep);
}
impl EntityInputHandler for ComposerEditor {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let r = self.bytes(r);
        *actual = Some(self.utf16(r.clone()));
        Some(self.text()[r].to_owned())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.utf16(self.selection()),
            reversed: self.state.caret < self.state.anchor,
        })
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.clone().map(|r| self.utf16(r))
    }
    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        self.selection_changed(cx);
    }
    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.platform_input(range, text, None, cx);
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.platform_input(range, text, Some(selected), cx);
    }
    fn bounds_for_range(
        &mut self,
        r: Range<usize>,
        bounds: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        self.bounds = bounds;
        Some(self.range_bounds(r))
    }
    fn character_index_for_point(
        &mut self,
        p: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        self.bounds.contains(&p).then(|| self.units(self.hit(p).1))
    }
}

#[derive(Clone, Copy)]
enum Motion {
    Left,
    Right,
    WordLeft,
    WordRight,
    Up,
    Down,
    Home,
    End,
    Start,
    Finish,
}
impl ComposerEditor {
    fn motion(&mut self, dir: Motion, extend: bool, cx: &mut Context<Self>) {
        use Motion::*;
        let at = self.state.caret;
        let mut row = self.row(at);
        let sel = self.selection();
        let pos = match dir {
            Left if !extend && !sel.is_empty() => sel.start,
            Right if !extend && !sel.is_empty() => sel.end,
            Left => previous_grapheme(self.text(), at),
            Right => next_grapheme(self.text(), at),
            WordLeft => previous_word(self.text(), at),
            WordRight => next_word(self.text(), at),
            Home => self.rows[row].start,
            End => self.rows[row].end(),
            Start => 0,
            Finish => self.text().len(),
            Up | Down => {
                let x = *self.preferred_x.get_or_insert_with(|| self.rows[row].x(at));
                row = if matches!(dir, Up) {
                    row.saturating_sub(1)
                } else {
                    (row + 1).min(self.rows.len() - 1)
                };
                self.rows[row].index(x)
            }
        };
        if !matches!(dir, Up | Down) {
            self.preferred_x = None;
        }
        self.affinity = matches!(dir, Up | Down | Home | End).then_some(row);
        self.position(pos, extend, cx);
    }
    fn position(&mut self, at: usize, extend: bool, cx: &mut Context<Self>) {
        self.state.caret = at;
        if !extend {
            self.state.anchor = at;
        }
        self.grouping = false;
        self.scroll_to_caret();
        self.selection_changed(cx);
    }
    fn mouse(&mut self, p: Point<Pixels>, count: usize, extend: bool, cx: &mut Context<Self>) {
        let (row, at) = self.hit(p);
        self.reset_position();
        self.affinity = Some(row);
        let range = match count {
            2 => self
                .text()
                .split_word_bound_indices()
                .find(|(i, w)| *i + w.len() > at || *i + w.len() == self.text().len())
                .map(|(i, w)| i..i + w.len()),
            3.. => {
                let start = self.text()[..at].rfind('\n').map_or(0, |i| i + 1);
                let end = self.text()[at..]
                    .find('\n')
                    .map_or(self.text().len(), |i| at + i);
                Some(start..end)
            }
            _ => None,
        };
        if let Some(r) = range {
            self.state.anchor = r.start;
            self.position(r.end, true, cx);
        } else {
            self.position(at, extend, cx);
        }
    }
    fn delete(&mut self, direction: Motion, cx: &mut Context<Self>) {
        if self.read_only {
            return;
        }
        let mut r = self.selection();
        if r.is_empty() {
            let at = r.start;
            r = match direction {
                Motion::Left => previous_grapheme(self.text(), at)..at,
                // ⌥⌫ and ⌥⌦: the word before, the word after.
                Motion::WordLeft => previous_word(self.text(), at)..at,
                Motion::WordRight => at..next_word(self.text(), at),
                // ⌘⌫: back to the row's start; at its start, the line break before it.
                Motion::Home => {
                    let start = self.rows[self.row(at)].start;
                    if start == at { previous_grapheme(self.text(), at)..at } else { start..at }
                }
                Motion::End => {
                    let end = self.rows[self.row(at)].end();
                    at..if end == at {
                        next_grapheme(self.text(), at)
                    } else {
                        end
                    }
                }
                _ => at..next_grapheme(self.text(), at),
            };
        }
        if !r.is_empty() {
            self.replace(Some(self.utf16(r)), "", None, false, cx);
        }
    }
    fn copy(&self, cx: &mut Context<Self>) {
        let r = self.selection();
        if !r.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(self.text()[r].to_owned()));
        }
    }
    pub fn insert_dictation(&mut self, text: &str, cx: &mut Context<Self>) -> Option<usize> {
        if self.read_only || text.is_empty() { return None; }
        let end = self.text().trim_end().len();
        let range = self.utf16(end..self.text().len());
        let prefix = if end == 0 { "" } else { "\n" };
        self.replace(Some(range), &format!("{prefix}{text}"), None, false, cx);
        Some(end + prefix.len())
    }
    pub fn restore_dictation(&mut self, review: &super::dictation::Review, cx: &mut Context<Self>) -> bool {
        let span = review.at..review.at.saturating_add(review.len);
        if self.read_only || self.text().get(span.clone()) != Some(review.text.as_str()) { return false; }
        self.replace(Some(self.utf16(span)), &review.raw, None, false, cx);
        true
    }

    pub(crate) fn append_folder(&mut self, path: &std::path::Path, cx: &mut Context<Self>) {
        let path = path.to_string_lossy();
        let mut suffix = String::new();
        if self.text().chars().last().is_some_and(|c| !c.is_whitespace()) { suffix.push(' '); }
        if path.contains(char::is_whitespace) { suffix.push('"'); suffix.push_str(&path); suffix.push('"'); }
        else { suffix.push_str(&path); }
        suffix.push(' ');
        let end = self.text().encode_utf16().count();
        self.replace(Some(end..end), &suffix, None, false, cx);
    }

    pub(crate) fn insert_paste_text(&mut self,text:&str,cx:&mut Context<Self>) {
        self.replace(None,&normalize_newlines(text),None,false,cx);
    }
    pub(crate) fn apply_command(&mut self, query: Option<&str>, command: Option<&str>, cx: &mut Context<Self>) -> bool {
        if self.read_only { return false; }
        let text = self.text();
        let token = text.split_whitespace().next().unwrap_or("");
        if let Some(q) = query {
            if slash_query(text, self.state.caret) != Some(q) { return false; }
        }
        let end = if text.starts_with('/') && !token[1..].contains('/') {
            text.len() - text[token.len()..].trim_start().len()
        } else { 0 };
        self.grouping = false;
        let r = self.utf16(0..end);
        self.replace(Some(r), &command.map(|s| format!("{s} ")).unwrap_or_default(), None, false, cx);
        true
    }

    /// «@query» chosen in the popup: taken out of the field as an edit of its own (the caret
    /// where it was, ⌘Z brings it back). False when the field no longer holds it there.
    pub(crate) fn take_mention(&mut self, span: &MentionSpan, cx: &mut Context<Self>) -> bool {
        if self.read_only || self.text().get(span.range.clone()) != Some(&format!("@{}", span.query)) {
            return false;
        }
        self.grouping = false;
        let r = self.utf16(span.range.clone());
        self.replace(Some(r), "", None, false, cx);
        true
    }
    /// A press beside the text (the field's padding): the keyboard comes here, the caret goes
    /// to the nearest place.
    pub(crate) fn press(&mut self, position: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        self.focus.focus(window);
        self.mouse(position, 1, false, cx);
    }
    fn paste(&mut self, cx: &mut Context<Self>) {
        if self.read_only {
            return;
        }
        if let Some(payload) =
            native_paste().or_else(|| cx.read_from_clipboard().and_then(paste_payload))
        {
            if let EditorPaste::Text(s) = &payload {
                self.replace(None, s, None, false, cx);
            }
            cx.emit(EditorEvent::PastePayload(payload));
        }
    }
}
/// `\r\n` and a lone `\r` read as one line break (Windows and classic Mac text).
pub(crate) fn normalize_newlines(s: &str) -> String {
    if s.contains('\r') { s.replace("\r\n", "\n").replace('\r', "\n") } else { s.to_owned() }
}
/// Text wins over a picture of itself (attach.ts `clipboardSources`): cells copied from a
/// spreadsheet or a page of Word arrive as text and an image of them; the text is what was meant.
fn text_first(parts: Vec<EditorPaste>) -> Vec<EditorPaste> {
    let text = parts.iter().any(|p| matches!(p, EditorPaste::Text(t) | EditorPaste::LongText(t) if !t.trim().is_empty()));
    if text { parts.into_iter().filter(|p| !matches!(p, EditorPaste::Image(_))).collect() } else { parts }
}
fn paste_payload(item: ClipboardItem) -> Option<EditorPaste> {
    combine(text_first(
        item.into_entries()
            .map(|entry| match entry {
                ClipboardEntry::Image(image) => EditorPaste::Image(image),
                ClipboardEntry::String(string) => classify_text(string.into_text()),
            })
            .collect(),
    ))
}
fn classify_text(s: String) -> EditorPaste {
    let s = normalize_newlines(&s);
    if s.encode_utf16().take(PASTED_TEXT_FILE_CHARS).count() >= PASTED_TEXT_FILE_CHARS {
        EditorPaste::LongText(s)
    } else {
        EditorPaste::Text(s)
    }
}
fn combine(mut parts: Vec<EditorPaste>) -> Option<EditorPaste> {
    match parts.len() {
        0 => None,
        1 => parts.pop(),
        _ => Some(EditorPaste::Mixed(parts)),
    }
}
// Read each pasteboard item separately. GPUI's aggregate macOS reader chooses
// just one representation from the entire pasteboard and drops Finder files.
fn native_paste() -> Option<EditorPaste> {
    use objc::{class, msg_send, sel, sel_impl};
    unsafe { read_pasteboard(msg_send![class!(NSPasteboard), generalPasteboard], true) }
}
/// Only image representations enter the native file-drop path. Finder file
/// URLs have already been handled by the window.
pub(crate) unsafe fn read_drag_images(board: cocoa::base::id) -> Option<EditorPaste> {
    match unsafe { read_pasteboard(board, false) }? {
        EditorPaste::Mixed(items) => combine(items.into_iter().filter(|item| matches!(item, EditorPaste::Image(_))).collect()),
        image @ EditorPaste::Image(_) => Some(image),
        _ => None,
    }
}

/// The caller supplies a live NSPasteboard on the input thread. A paste reads an item's text
/// before its pictures (`prefer_text`); a drag, its pictures.
unsafe fn read_pasteboard(board: cocoa::base::id, prefer_text: bool) -> Option<EditorPaste> {
    use cocoa::{base::id, foundation::NSString};
    use objc::{class, msg_send, sel, sel_impl};
    use std::{ffi::CStr, os::unix::ffi::OsStrExt};
    unsafe {
        let items: id = msg_send![board, pasteboardItems];
        let count: usize = msg_send![items, count];
        let kind = |s: &str| {
            let name = NSString::alloc(cocoa::base::nil).init_str(s);
            let obj: id = msg_send![name, autorelease];
            obj
        };
        let file = kind("public.file-url");
        let text = kind("public.utf8-plain-text");
        let images = [
            ("public.png", ImageFormat::Png),
            ("public.jpeg", ImageFormat::Jpeg),
            ("com.compuserve.gif", ImageFormat::Gif),
            ("public.tiff", ImageFormat::Tiff),
            ("org.webmproject.webp", ImageFormat::Webp),
            ("com.microsoft.bmp", ImageFormat::Bmp),
            ("public.svg-image", ImageFormat::Svg),
        ]
        .map(|(name, format)| (kind(name), format));
        let mut parts = Vec::new();
        for i in 0..count {
            let item: id = msg_send![items,objectAtIndex:i];
            let url: id = msg_send![item,stringForType:file];
            if !url.is_null() {
                let url: id = msg_send![class!(NSURL),URLWithString:url];
                let valid: cocoa::base::BOOL = msg_send![url, isFileURL];
                if valid == cocoa::base::YES {
                    let path: *const std::ffi::c_char = msg_send![url, fileSystemRepresentation];
                    if !path.is_null() {
                        parts.push(EditorPaste::File(
                            std::ffi::OsStr::from_bytes(CStr::from_ptr(path).to_bytes()).into(),
                        ));
                        continue;
                    }
                }
            }
            let bytes = |kind: id| -> Option<Vec<u8>> {
                let data: id = msg_send![item,dataForType:kind];
                if data.is_null() {
                    return None;
                }
                let len: usize = msg_send![data, length];
                if len == 0 {
                    return Some(Vec::new());
                }
                let ptr: *const u8 = msg_send![data, bytes];
                (!ptr.is_null()).then(|| std::slice::from_raw_parts(ptr, len).to_vec())
            };
            let image = || images.iter().find_map(|(kind, format)| bytes(*kind).map(|data| Image::from_bytes(*format, data)));
            let words = || bytes(text).and_then(|b| String::from_utf8(b).ok()).filter(|t| !t.trim().is_empty());
            if prefer_text && let Some(text) = words() {
                parts.push(classify_text(text));
            } else if let Some(image) = image() {
                parts.push(EditorPaste::Image(image));
            } else if let Some(text) = words() {
                parts.push(classify_text(text));
            }
        }
        combine(if prefer_text { text_first(parts) } else { parts })
    }
}
enum Command {
    Move(Motion, bool),
    Submit,
    Newline,
    Cancel,
    Stash,
    Model,
    SelectAll,
    Undo,
    Redo,
    Copy,
    Cut,
    Paste,
    Delete(Motion),
}
impl ComposerEditor {
    fn command(&mut self, command: Command, cx: &mut Context<Self>) {
        use Command::*;
        match command {
            Move(dir, extend) => self.motion(dir, extend, cx),
            Submit if !self.read_only && self.marked.is_none() => cx.emit(EditorEvent::Submit),
            Newline if !self.read_only && self.marked.is_none() => {
                self.replace(None, "\n", None, false, cx);
                cx.emit(EditorEvent::Newline);
            }
            Cancel => cx.emit(EditorEvent::Cancel),
            Stash if !self.read_only => cx.emit(EditorEvent::StashShortcut),
            Model => cx.emit(EditorEvent::ModelPickerShortcut),
            SelectAll => {
                self.state.anchor = 0;
                self.reset_position();
                self.position(self.text().len(), true, cx);
            }
            Undo => self.history(false, cx),
            Redo => self.history(true, cx),
            Copy => self.copy(cx),
            Cut if !self.read_only && !self.selection().is_empty() => {
                self.copy(cx);
                self.replace(None, "", None, false, cx);
            }
            Paste => self.paste(cx),
            Delete(dir) => self.delete(dir, cx),
            _ => {}
        }
    }
    /// The caret: with the keyboard, in the window in front, in the blink's lit half.
    fn caret_shown(&self, window: &Window) -> bool {
        self.focus.is_focused(window)
            && window.is_window_active()
            && blink_on(self.blink_epoch.elapsed())
    }
    /// Keeps the blink going while the field has the keyboard in the window in front, and only
    /// while it is drawn: a field out of sight, or in a window hidden or at the back, wakes
    /// nothing (no frame at the blink's 1.9 Hz behind the person's back).
    fn tick_blink(&mut self, window: &Window, cx: &mut Context<Self>) {
        let wanted = self.focus.is_focused(window) && window.is_window_active();
        if !wanted {
            self.blink = None;
            self.blink_idle = false;
        } else if self.blink.is_none() || self.blink_idle {
            self.blink_idle = false;
            self.blink = Some(cx.spawn_in(window, async move |this, cx| loop {
                cx.background_executor().timer(BLINK).await;
                let go = this.update_in(cx, |e, window, cx| {
                    let drawn = std::mem::take(&mut e.painted);
                    if !drawn || !window.is_window_active() || !e.focus.is_focused(window) {
                        e.blink_idle = true;
                        return false;
                    }
                    cx.notify();
                    true
                });
                if !matches!(go, Ok(true)) {
                    break;
                }
            }));
        }
    }
    /// The blink's clock is running (for the tests).
    #[cfg(test)]
    pub(crate) fn blinking(&self) -> bool {
        self.blink.is_some() && !self.blink_idle
    }
    fn paint(&self, window: &mut Window, cx: &mut App) {
        let selection = self.selection();
        let first = (self.scroll / self.height()).floor() as usize;
        for (i, r) in self.rows.iter().enumerate().skip(first.saturating_sub(1)) {
            let origin = self.origin(i);
            if origin.y + self.height() < self.bounds.top() {
                continue;
            }
            if origin.y > self.bounds.bottom() {
                break;
            }
            let rect = |start: usize, end: usize, y: Pixels, h: Pixels| {
                Bounds::new(
                    origin + point(r.x(start), y),
                    size((r.x(end) - r.x(start)).max(px(1.)), h),
                )
            };
            if selection.start < r.end() && selection.end > r.start {
                window.paint_quad(fill(
                    rect(selection.start, selection.end, px(0.), self.height()),
                    self.style.selection,
                ));
            }
            if self.text().is_empty() {
                let _ = self
                    .placeholder_line
                    .paint(origin, self.height(), window, cx);
            } else {
                let _ = r.line.paint(origin, self.height(), window, cx);
            }
            if let Some(mark) = &self.marked
                && mark.start < r.end()
                && mark.end > r.start
            {
                window.paint_quad(fill(
                    rect(mark.start, mark.end, self.height() - px(1.), px(1.)),
                    self.style.marked_underline,
                ));
            }
            if i == self.row(self.state.caret)
                && selection.is_empty()
                && self.caret_shown(window)
            {
                window.paint_quad(fill(
                    rect(self.state.caret, self.state.caret, px(0.), self.height()),
                    self.style.caret,
                ));
            }
        }
    }
}
macro_rules! editor_keys {
    ($($action:ident => [$($key:literal),+] $command:expr),+ $(,)?)=>{
        actions!(composer_editor,[$($action),+]);
        fn own_bindings()->Vec<KeyBinding> {vec![$($(KeyBinding::new($key,$action,Some("ComposerEditor")),)+)+]}
        fn own_actions(view:Div,cx:&Context<ComposerEditor>)->Div {view$(.on_action(cx.listener(|e,_:&$action,_,cx|e.command($command,cx))))+}
    }
}
editor_keys! {
    GoLeft => ["left"] Command::Move(Motion::Left,false),
    SelectLeft => ["shift-left"] Command::Move(Motion::Left,true),
    GoRight => ["right"] Command::Move(Motion::Right,false),
    SelectRight => ["shift-right"] Command::Move(Motion::Right,true),
    GoWordLeft => ["alt-left"] Command::Move(Motion::WordLeft,false),
    SelectWordLeft => ["shift-alt-left"] Command::Move(Motion::WordLeft,true),
    GoWordRight => ["alt-right"] Command::Move(Motion::WordRight,false),
    SelectWordRight => ["shift-alt-right"] Command::Move(Motion::WordRight,true),
    GoUp => ["up"] Command::Move(Motion::Up,false),
    SelectUp => ["shift-up"] Command::Move(Motion::Up,true),
    GoDown => ["down"] Command::Move(Motion::Down,false),
    SelectDown => ["shift-down"] Command::Move(Motion::Down,true),
    GoHome => ["home","cmd-left","ctrl-a"] Command::Move(Motion::Home,false),
    SelectHome => ["shift-home","shift-cmd-left","shift-ctrl-a"] Command::Move(Motion::Home,true),
    GoEnd => ["end","cmd-right","ctrl-e"] Command::Move(Motion::End,false),
    SelectEnd => ["shift-end","shift-cmd-right","shift-ctrl-e"] Command::Move(Motion::End,true),
    GoStart => ["cmd-up"] Command::Move(Motion::Start,false),
    SelectStart => ["shift-cmd-up"] Command::Move(Motion::Start,true),
    GoFinish => ["cmd-down"] Command::Move(Motion::Finish,false),
    SelectFinish => ["shift-cmd-down"] Command::Move(Motion::Finish,true),
    KeySubmit => ["enter"] Command::Submit,
    KeyNewline => ["shift-enter","alt-enter"] Command::Newline,
    KeyCancel => ["escape"] Command::Cancel,
    KeyStash => ["cmd-s"] Command::Stash,
    KeyModel => ["ctrl-shift-m"] Command::Model,
    KeyBackspace => ["backspace","shift-backspace","ctrl-h"] Command::Delete(Motion::Left),
    KeyDeleteForward => ["delete","ctrl-d"] Command::Delete(Motion::Right),
    KeyDeleteWordLeft => ["alt-backspace"] Command::Delete(Motion::WordLeft),
    KeyDeleteWordRight => ["alt-delete"] Command::Delete(Motion::WordRight),
    KeyDeleteLineStart => ["cmd-backspace"] Command::Delete(Motion::Home),
    KeyKill => ["ctrl-k"] Command::Delete(Motion::End),
}
/// The editor's keys, including the shared Edit menu actions (`app.rs`, `textfield.rs`) so
/// ⌘A/⌘C/⌘V/⌘X/⌘Z/⇧⌘Z and Edit menu clicks reach the focused native composer instead of
/// bubbling up to the shell's web-surface handler.
pub fn bindings() -> Vec<KeyBinding> {
    let mut keys = own_bindings();
    let ctx = Some("ComposerEditor");
    keys.extend([
        KeyBinding::new("cmd-a", crate::textfield::SelectAll, ctx),
        KeyBinding::new("cmd-z", crate::app::Undo, ctx),
        KeyBinding::new("shift-cmd-z", crate::app::Redo, ctx),
        KeyBinding::new("cmd-c", crate::textfield::Copy, ctx),
        KeyBinding::new("cmd-x", crate::textfield::Cut, ctx),
        KeyBinding::new("cmd-v", crate::textfield::Paste, ctx),
        KeyBinding::new("ctrl-cmd-space", crate::textfield::ShowCharacterPalette, ctx),
    ]);
    keys
}

fn actions(view: Div, cx: &Context<ComposerEditor>) -> Div {
    own_actions(view, cx)
        .on_action(cx.listener(|e, _: &crate::textfield::SelectAll, _, cx| e.command(Command::SelectAll, cx)))
        .on_action(cx.listener(|e, _: &crate::textfield::Copy, _, cx| e.command(Command::Copy, cx)))
        .on_action(cx.listener(|e, _: &crate::textfield::Cut, _, cx| e.command(Command::Cut, cx)))
        .on_action(cx.listener(|e, _: &crate::textfield::Paste, _, cx| e.command(Command::Paste, cx)))
        .on_action(cx.listener(|e, _: &crate::app::Undo, _, cx| e.command(Command::Undo, cx)))
        .on_action(cx.listener(|e, _: &crate::app::Redo, _, cx| e.command(Command::Redo, cx)))
        .on_action(cx.listener(|_, _: &crate::textfield::ShowCharacterPalette, window, _| {
            window.show_character_palette();
        }))
}

impl Render for ComposerEditor {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let editor = cx.entity();
        actions(div(), cx)
            .key_context("ComposerEditor")
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|e, event: &MouseDownEvent, w, cx| {
                    e.focus.focus(w);
                    e.dragging = true;
                    e.mouse(event.position, event.click_count, event.modifiers.shift, cx);
                }),
            )
            .child(crate::dnd::follow(
                cx.entity().downgrade(),
                |e, event, cx| {
                    if e.dragging {
                        e.mouse(event.position, 1, true, cx);
                    }
                },
                |e, _| e.dragging = false,
            ))
            .on_scroll_wheel(cx.listener(|e, event: &ScrollWheelEvent, _, cx| {
                let old = e.scroll;
                e.scroll_by(-event.delta.pixel_delta(e.height()).y);
                if old != e.scroll {
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .w_full()
            .h(self.measured_height())
            .overflow_hidden()
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, (), window, cx| {
                        editor.update(cx, |e, cx| {
                            e.bounds = bounds;
                            e.painted = true;
                            e.tick_blink(window, cx);
                            window.handle_input(
                                &e.focus,
                                ElementInputHandler::new(bounds, cx.entity()),
                                cx,
                            );
                            e.paint(window, cx);
                        });
                    },
                )
                .size_full(),
            )
    }
}
#[cfg(test)]
mod tests;

fn slash_query(text: &str, caret: usize) -> Option<&str> {
    let query = text.get(..caret)?.strip_prefix('/')?;
    (!query.contains('/') && !query.contains(char::is_whitespace)
        && text[caret..].chars().next().is_none_or(char::is_whitespace)).then_some(query)
}
