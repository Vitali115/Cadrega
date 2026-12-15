//! A single line of text the person edits, natively: the address of a browser tab, a
//! rename. GPUI has no text field of its own; this one is GPUI's input example
//! (gpui/examples/input.rs, Apache-2.0, © Zed Industries), made a component: its keys bound
//! only inside it, its colours given by the caller, and Enter and Escape said as events.
//! It goes through macOS's text input, so input methods and dead keys compose in it.
use std::ops::Range;

use gpui::{
    App, Bounds, ClipboardItem, Context, CursorStyle, ElementId, ElementInputHandler, Entity, EntityInputHandler, EventEmitter,
    FocusHandle, Focusable, GlobalElementId, Hsla, KeyBinding, LayoutId, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent,
    ContentMask, PaintQuad, Pixels, Point, ShapedLine, SharedString, Style, TextRun, UTF16Selection, UnderlineStyle, Window, actions, div, fill, point,
    prelude::*, px, relative, size,
};
use unicode_segmentation::*;

actions!(
    text_field,
    [
        Submit,
        Cancel,
        Backspace,
        Delete,
        Left,
        Right,
        SelectLeft,
        SelectRight,
        SelectAll,
        Home,
        End,
        ShowCharacterPalette,
        Paste,
        Cut,
        Copy,
        Up,
        Down,
        ShiftDelete,
    ]
);

/// The field's keys, bound only while a field has the keyboard.
pub fn bindings() -> Vec<KeyBinding> {
    let context = Some("TextField");
    vec![
        KeyBinding::new("backspace", Backspace, context),
        KeyBinding::new("delete", Delete, context),
        KeyBinding::new("left", Left, context),
        KeyBinding::new("right", Right, context),
        KeyBinding::new("shift-left", SelectLeft, context),
        KeyBinding::new("shift-right", SelectRight, context),
        KeyBinding::new("cmd-a", SelectAll, context),
        KeyBinding::new("cmd-v", Paste, context),
        KeyBinding::new("cmd-c", Copy, context),
        KeyBinding::new("cmd-x", Cut, context),
        KeyBinding::new("home", Home, context),
        KeyBinding::new("cmd-left", Home, context),
        KeyBinding::new("end", End, context),
        KeyBinding::new("cmd-right", End, context),
        KeyBinding::new("ctrl-cmd-space", ShowCharacterPalette, context),
        KeyBinding::new("enter", Submit, context),
        KeyBinding::new("escape", Cancel, context),
        KeyBinding::new("up", Up, context),
        KeyBinding::new("down", Down, context),
        KeyBinding::new("shift-delete", ShiftDelete, context),
        KeyBinding::new("shift-backspace", ShiftDelete, context),
    ]
}

/// A range of `text` that can be cut out of it: within it, and on its characters' boundaries.
/// One kept from before the text changed (a selection, a pointer's place in the last layout)
/// may be neither, and cutting by it would end the app.
pub(crate) fn within(text: &str, range: &Range<usize>) -> Range<usize> {
    let floor = |offset: usize| {
        let mut offset = offset.min(text.len());
        while !text.is_char_boundary(offset) {
            offset -= 1;
        }
        offset
    };
    let (start, end) = (floor(range.start), floor(range.end));
    start.min(end)..start.max(end)
}

/// So many UTF-16 units into `text`, in bytes: its end, past it.
pub(crate) fn bytes_from_utf16(text: &str, offset: usize) -> usize {
    let mut units = 0;
    for (at, ch) in text.char_indices() {
        if units >= offset {
            return at;
        }
        units += ch.len_utf16();
    }
    text.len()
}

/// The selection once marked text has gone in at `at`. The input method's range counts
/// UTF-16 units from the start of the text it gave, not of the field's; with none, the
/// caret is after that text.
pub(crate) fn selection_in_marked(at: usize, new_text: &str, selected_utf16: Option<&Range<usize>>) -> Range<usize> {
    match selected_utf16 {
        Some(range) => {
            let bytes = within(new_text, &(bytes_from_utf16(new_text, range.start)..bytes_from_utf16(new_text, range.end)));
            at + bytes.start..at + bytes.end
        }
        None => at + new_text.len()..at + new_text.len(),
    }
}

/// What is pasted, on the field's one line: a line's end is a space (Windows' is two
/// characters, of which the return goes).
fn one_line(text: &str) -> String {
    text.replace('\r', "").replace('\n', " ")
}

/// What the field says to whoever holds it.
pub enum FieldEvent {
    /// Enter, with the text as it is.
    Submit(String),
    Cancel,
    /// The person changed the text (typing, an input method's composition, a paste, a cut, a
    /// deletion), never `set_text`: `inserting`, text went in and the caret is at its end, where
    /// an address field may complete it.
    Changed { text: String, inserting: bool },
    /// ↑, ↓ and ⇧⌦, for a field with a list under it (`with_list`).
    Up,
    Down,
    ShiftDelete,
}

/// The field's colours and size, from the caller's theme.
#[derive(Clone, Copy)]
pub struct FieldStyle {
    pub text: Hsla,
    pub placeholder: Hsla,
    pub caret: Hsla,
    pub selection: Hsla,
    pub size: f32,
}

pub struct TextField {
    style: FieldStyle,
    focus_handle: FocusHandle,
    content: SharedString,
    placeholder: SharedString,
    selected_range: Range<usize>,
    selection_reversed: bool,
    marked_range: Option<Range<usize>>,
    last_layout: Option<ShapedLine>,
    last_bounds: Option<Bounds<Pixels>>,
    /// How far its one line is scrolled left so that the caret shows (`fit_scroll`), as it was
    /// last drawn: the field and its mirror draw and read the line at this offset.
    scroll_x: f32,
    is_selecting: bool,
    /// A list hangs under it: ↑, ↓ and ⇧⌦ are the list's (`FieldEvent::Up`…). Without one, ↑ goes
    /// to the start, ↓ to the end, ⇧⌦ deletes.
    list: bool,
}

impl EventEmitter<FieldEvent> for TextField {}

impl TextField {
    pub(crate) fn set_placeholder(&mut self, text: &'static str, cx: &mut Context<Self>) {
        self.placeholder = text.into();
        cx.notify();
    }

    pub fn new(placeholder: impl Into<SharedString>, style: FieldStyle, cx: &mut Context<Self>) -> Self {
        Self {
            style,
            focus_handle: cx.focus_handle(),
            content: SharedString::default(),
            placeholder: placeholder.into(),
            selected_range: 0..0,
            selection_reversed: false,
            marked_range: None,
            last_layout: None,
            last_bounds: None,
            scroll_x: 0.,
            is_selecting: false,
            list: false,
        }
    }

    /// Its colours and size again: the theme changed while it shows.
    pub fn set_style(&mut self, style: FieldStyle, cx: &mut Context<Self>) {
        self.style = style;
        cx.notify();
    }

    /// A field with a list under it (the address field's suggestions).
    pub fn with_list(mut self) -> Self {
        self.list = true;
        self
    }

    /// The text the person typed with a completion after it, the completion selected: the next
    /// key replaces it, → or End accept it, ⌫ takes it away.
    pub fn set_completion(&mut self, typed: &str, completion: &str, cx: &mut Context<Self>) {
        self.content = format!("{typed}{completion}").into();
        self.selected_range = typed.len()..self.content.len();
        self.selection_reversed = false;
        self.marked_range = None;
        cx.notify();
    }

    /// The text, the caret at its end (Esc giving back what was typed).
    pub fn set_text_at_end(&mut self, text: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.content = text.into();
        self.selected_range = self.content.len()..self.content.len();
        self.marked_range = None;
        cx.notify();
    }

    fn up(&mut self, _: &Up, _: &mut Window, cx: &mut Context<Self>) {
        if self.list {
            cx.emit(FieldEvent::Up);
        } else {
            self.move_to(0, cx);
        }
    }

    fn down(&mut self, _: &Down, _: &mut Window, cx: &mut Context<Self>) {
        if self.list {
            cx.emit(FieldEvent::Down);
        } else {
            self.move_to(self.content.len(), cx);
        }
    }

    fn shift_delete(&mut self, _: &ShiftDelete, window: &mut Window, cx: &mut Context<Self>) {
        if self.list {
            cx.emit(FieldEvent::ShiftDelete);
        } else {
            self.delete(&Delete, window, cx);
        }
    }

    pub fn text(&self) -> &str {
        &self.content
    }

    /// Replaces the text, all of it selected, as an address bar shows a page's address.
    pub fn set_text(&mut self, text: impl Into<SharedString>, cx: &mut Context<Self>) {
        self.content = text.into();
        self.selected_range = 0..self.content.len();
        self.marked_range = None;
        cx.notify();
    }

    fn submit(&mut self, _: &Submit, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(FieldEvent::Submit(self.content.to_string()));
    }

    fn cancel(&mut self, _: &Cancel, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(FieldEvent::Cancel);
    }

    fn left(&mut self, _: &Left, _: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.move_to(self.previous_boundary(self.cursor_offset()), cx);
        } else {
            self.move_to(self.selected_range.start, cx)
        }
    }

    fn right(&mut self, _: &Right, _: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.move_to(self.next_boundary(self.selected_range.end), cx);
        } else {
            self.move_to(self.selected_range.end, cx)
        }
    }

    fn select_left(&mut self, _: &SelectLeft, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(self.previous_boundary(self.cursor_offset()), cx);
    }

    fn select_right(&mut self, _: &SelectRight, _: &mut Window, cx: &mut Context<Self>) {
        self.select_to(self.next_boundary(self.cursor_offset()), cx);
    }

    fn select_all(&mut self, _: &SelectAll, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, cx);
        self.select_to(self.content.len(), cx)
    }

    fn home(&mut self, _: &Home, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, cx);
    }

    fn end(&mut self, _: &End, _: &mut Window, cx: &mut Context<Self>) {
        self.move_to(self.content.len(), cx);
    }

    fn backspace(&mut self, _: &Backspace, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.select_to(self.previous_boundary(self.cursor_offset()), cx)
        }
        self.replace_text_in_range(None, "", window, cx)
    }

    fn delete(&mut self, _: &Delete, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.select_to(self.next_boundary(self.cursor_offset()), cx)
        }
        self.replace_text_in_range(None, "", window, cx)
    }

    fn on_mouse_down(
        &mut self,
        event: &MouseDownEvent,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.is_selecting = true;

        if event.modifiers.shift {
            self.select_to(self.index_for_mouse_position(event.position), cx);
        } else {
            self.move_to(self.index_for_mouse_position(event.position), cx)
        }
    }

    fn on_mouse_up(&mut self, _: &MouseUpEvent, _window: &mut Window, _: &mut Context<Self>) {
        self.is_selecting = false;
    }

    fn on_mouse_move(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.is_selecting {
            self.select_to(self.index_for_mouse_position(event.position), cx);
        }
    }

    fn show_character_palette(
        &mut self,
        _: &ShowCharacterPalette,
        window: &mut Window,
        _: &mut Context<Self>,
    ) {
        window.show_character_palette();
    }

    fn paste(&mut self, _: &Paste, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(text) = cx.read_from_clipboard().and_then(|item| item.text()) {
            self.replace_text_in_range(None, &one_line(&text), window, cx);
        }
    }

    fn copy(&mut self, _: &Copy, _: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(
                self.content[within(&self.content, &self.selected_range)].to_string(),
            ));
        }
    }
    fn cut(&mut self, _: &Cut, window: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(
                self.content[within(&self.content, &self.selected_range)].to_string(),
            ));
            self.replace_text_in_range(None, "", window, cx)
        }
    }

    fn move_to(&mut self, offset: usize, cx: &mut Context<Self>) {
        self.selected_range = offset..offset;
        cx.notify()
    }

    fn cursor_offset(&self) -> usize {
        if self.selection_reversed {
            self.selected_range.start
        } else {
            self.selected_range.end
        }
    }

    fn index_for_mouse_position(&self, position: Point<Pixels>) -> usize {
        if self.content.is_empty() {
            return 0;
        }

        let (Some(bounds), Some(line)) = (self.last_bounds.as_ref(), self.last_layout.as_ref())
        else {
            return 0;
        };
        if position.y < bounds.top() {
            return 0;
        }
        if position.y > bounds.bottom() {
            return self.content.len();
        }
        line.closest_index_for_x(position.x - bounds.left() + px(self.scroll_x))
    }

    fn select_to(&mut self, offset: usize, cx: &mut Context<Self>) {
        if self.selection_reversed {
            self.selected_range.start = offset
        } else {
            self.selected_range.end = offset
        };
        if self.selected_range.end < self.selected_range.start {
            self.selection_reversed = !self.selection_reversed;
            self.selected_range = self.selected_range.end..self.selected_range.start;
        }
        cx.notify()
    }

    fn offset_to_utf16(&self, offset: usize) -> usize {
        let mut utf16_offset = 0;
        let mut utf8_count = 0;

        for ch in self.content.chars() {
            if utf8_count >= offset {
                break;
            }
            utf8_count += ch.len_utf8();
            utf16_offset += ch.len_utf16();
        }

        utf16_offset
    }

    fn range_to_utf16(&self, range: &Range<usize>) -> Range<usize> {
        self.offset_to_utf16(range.start)..self.offset_to_utf16(range.end)
    }

    fn range_from_utf16(&self, range_utf16: &Range<usize>) -> Range<usize> {
        within(&self.content, &(bytes_from_utf16(&self.content, range_utf16.start)..bytes_from_utf16(&self.content, range_utf16.end)))
    }

    fn previous_boundary(&self, offset: usize) -> usize {
        previous_grapheme(&self.content, offset)
    }

    fn next_boundary(&self, offset: usize) -> usize {
        next_grapheme(&self.content, offset)
    }

}

impl EntityInputHandler for TextField {
    fn text_for_range(
        &mut self,
        range_utf16: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<String> {
        let range = self.range_from_utf16(&range_utf16);
        actual_range.replace(self.range_to_utf16(&range));
        Some(self.content[range].to_string())
    }

    fn selected_text_range(
        &mut self,
        _ignore_disabled_input: bool,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.range_to_utf16(&self.selected_range),
            reversed: self.selection_reversed,
        })
    }

    fn marked_text_range(
        &self,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Range<usize>> {
        self.marked_range
            .as_ref()
            .map(|range| self.range_to_utf16(range))
    }

    fn unmark_text(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {
        self.marked_range = None;
    }

    fn replace_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .as_ref()
            .map(|range_utf16| self.range_from_utf16(range_utf16))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());
        let range = within(&self.content, &range);

        self.content =
            (self.content[0..range.start].to_owned() + new_text + &self.content[range.end..])
                .into();
        self.selected_range = range.start + new_text.len()..range.start + new_text.len();
        self.marked_range.take();
        let inserting = !new_text.is_empty() && self.selected_range.end == self.content.len();
        cx.emit(FieldEvent::Changed { text: self.content.to_string(), inserting });
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        new_selected_range_utf16: Option<Range<usize>>,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .as_ref()
            .map(|range_utf16| self.range_from_utf16(range_utf16))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());
        let range = within(&self.content, &range);

        self.content =
            (self.content[0..range.start].to_owned() + new_text + &self.content[range.end..])
                .into();
        if !new_text.is_empty() {
            self.marked_range = Some(range.start..range.start + new_text.len());
        } else {
            self.marked_range = None;
        }
        self.selected_range = selection_in_marked(range.start, new_text, new_selected_range_utf16.as_ref());
        // A composition is not yet text: nothing is completed while it lasts.
        cx.emit(FieldEvent::Changed { text: self.content.to_string(), inserting: false });
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        bounds: Bounds<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let last_layout = self.last_layout.as_ref()?;
        let range = self.range_from_utf16(&range_utf16);
        let left = bounds.left() - px(self.scroll_x);
        Some(Bounds::from_corners(
            point(left + last_layout.x_for_index(range.start), bounds.top()),
            point(left + last_layout.x_for_index(range.end), bounds.bottom()),
        ))
    }

    fn character_index_for_point(
        &mut self,
        point: gpui::Point<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<usize> {
        let line_point = self.last_bounds?.localize(&point)?;
        let last_layout = self.last_layout.as_ref()?;

        // The last layout is of the placeholder while the field is empty, and of the text
        // before it changed until the next frame: no character of this text is there.
        if last_layout.text != self.content {
            return None;
        }
        // Where the point is along the line as drawn, scrolled.
        let utf8_index = last_layout.index_for_x(line_point.x + px(self.scroll_x))?;
        Some(self.offset_to_utf16(utf8_index))
    }
}

struct TextElement {
    input: Entity<TextField>,
}

struct PrepaintState {
    line: Option<ShapedLine>,
    cursor: Option<PaintQuad>,
    selection: Option<PaintQuad>,
    /// How far the line is scrolled left (`fit_scroll`).
    scroll: f32,
}

/// The caret's width.
const CARET: f32 = 2.;

/// How far a single line `line` wide is scrolled left in a field `width` wide so that the caret
/// at `caret` shows, from where it was (`scroll`): unchanged while the caret is in sight, just
/// enough when it goes past an edge, and never past the line's end (a line that fits is not
/// scrolled; one that shrinks comes back). The field and its mirror compute the same from the
/// same scroll, so they stay aligned.
pub fn fit_scroll(scroll: f32, caret: f32, line: f32, width: f32) -> f32 {
    if width <= 0. || !scroll.is_finite() {
        return 0.;
    }
    let most = (line + CARET - width).max(0.);
    let mut s = scroll.clamp(0., most);
    if caret < s {
        s = caret;
    } else if caret + CARET > s + width {
        s = caret + CARET - width;
    }
    s.clamp(0., most)
}

/// The field's line as it is drawn: its text or its placeholder, the composition underlined, and
/// its caret or its selection, in `style`'s colours with the text in `color`.
fn shape(input: &TextField, style: &FieldStyle, color: Hsla, bounds: Bounds<Pixels>, window: &mut Window) -> PrepaintState {
    let content = input.content.clone();
    let selected_range = input.selected_range.clone();
    let cursor = input.cursor_offset();
    let text_style = window.text_style();

    let (display_text, text_color) = if content.is_empty() {
        (input.placeholder.clone(), style.placeholder)
    } else {
        (content, color)
    };

    let run = TextRun {
        len: display_text.len(),
        font: text_style.font(),
        color: text_color,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    let runs = if let Some(marked_range) = input.marked_range.as_ref() {
        vec![
            TextRun {
                len: marked_range.start,
                ..run.clone()
            },
            TextRun {
                len: marked_range.end - marked_range.start,
                underline: Some(UnderlineStyle {
                    color: Some(run.color),
                    thickness: px(1.0),
                    wavy: false,
                }),
                ..run.clone()
            },
            TextRun {
                len: display_text.len() - marked_range.end,
                ..run
            },
        ]
        .into_iter()
        .filter(|run| run.len > 0)
        .collect()
    } else {
        vec![run]
    };

    let font_size = text_style.font_size.to_pixels(window.rem_size());
    let empty = display_text.is_empty() || input.content.is_empty();
    let line = window
        .text_system()
        .shape_line(display_text, font_size, &runs, None);

    let cursor_pos = line.x_for_index(cursor);
    // Long text scrolls so the caret stays in sight; the placeholder never does.
    let scroll = if empty { 0. } else { fit_scroll(input.scroll_x, f32::from(cursor_pos), f32::from(line.width), f32::from(bounds.size.width)) };
    let left = bounds.left() - px(scroll);
    let (selection, cursor) = if selected_range.is_empty() {
        (
            None,
            Some(fill(
                Bounds::new(
                    point(left + cursor_pos, bounds.top()),
                    size(px(2.), bounds.bottom() - bounds.top()),
                ),
                style.caret,
            )),
        )
    } else {
        (
            Some(fill(
                Bounds::from_corners(
                    point(left + line.x_for_index(selected_range.start), bounds.top()),
                    point(left + line.x_for_index(selected_range.end), bounds.bottom()),
                ),
                style.selection,
            )),
            None,
        )
    };
    PrepaintState {
        line: Some(line),
        cursor,
        selection,
        scroll,
    }
}

/// The line, its selection and its caret painted at the line's scroll, cut to the field's box.
fn paint_line(prepaint: &mut PrepaintState, caret: bool, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) -> Option<ShapedLine> {
    let scroll = prepaint.scroll;
    window.with_content_mask(Some(ContentMask { bounds }), |window| {
        if let Some(selection) = prepaint.selection.take() {
            window.paint_quad(selection)
        }
        let line = prepaint.line.take()?;
        let _ = line.paint(point(bounds.origin.x - px(scroll), bounds.origin.y), window.line_height(), window, cx);
        if caret && let Some(cursor) = prepaint.cursor.take() {
            window.paint_quad(cursor);
        }
        Some(line)
    })
}

impl IntoElement for TextElement {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for TextElement {
    type RequestLayoutState = ();
    type PrepaintState = PrepaintState;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        style.size.height = window.line_height().into();
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let input = self.input.read(cx);
        let color = window.text_style().color;
        shape(input, &input.style, color, bounds, window)
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let focus_handle = self.input.read(cx).focus_handle.clone();
        window.handle_input(
            &focus_handle,
            ElementInputHandler::new(bounds, self.input.clone()),
            cx,
        );
        let focused = focus_handle.is_focused(window);
        let scroll = prepaint.scroll;
        let line = paint_line(prepaint, focused, bounds, window, cx);
        self.input.update(cx, |input, _cx| {
            input.last_layout = line;
            input.last_bounds = Some(bounds);
            input.scroll_x = scroll;
        });
    }
}

impl Render for TextField {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .key_context("TextField")
            .track_focus(&self.focus_handle(cx))
            .cursor(CursorStyle::IBeam)
            .on_action(cx.listener(Self::submit))
            .on_action(cx.listener(Self::cancel))
            .on_action(cx.listener(Self::backspace))
            .on_action(cx.listener(Self::delete))
            .on_action(cx.listener(Self::left))
            .on_action(cx.listener(Self::right))
            .on_action(cx.listener(Self::select_left))
            .on_action(cx.listener(Self::select_right))
            .on_action(cx.listener(Self::select_all))
            .on_action(cx.listener(Self::home))
            .on_action(cx.listener(Self::end))
            .on_action(cx.listener(Self::show_character_palette))
            .on_action(cx.listener(Self::paste))
            .on_action(cx.listener(Self::cut))
            .on_action(cx.listener(Self::copy))
            .on_action(cx.listener(Self::up))
            .on_action(cx.listener(Self::down))
            .on_action(cx.listener(Self::shift_delete))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .w_full()
            .text_color(self.style.text)
            .line_height(px(self.style.size * 1.4))
            .text_size(px(self.style.size))
            .child(div().w_full().overflow_hidden().child(TextElement { input: cx.entity() }))
    }
}

/// The field drawn where it does not have the keys: in another window than the one it is typed
/// in (a window-wide layer's sheet is a window of its own, which never takes the keyboard:
/// overlay/). The same line, in `style`'s colours, with its caret always shown; a press and a
/// drag on it move the caret and the selection, as on the field itself, whose last layout they
/// read (the two are laid at the same place of their windows).
pub fn mirror(input: &Entity<TextField>, style: FieldStyle) -> impl IntoElement {
    let (down, moved, up, out) = (input.clone(), input.clone(), input.clone(), input.clone());
    div()
        .flex()
        .w_full()
        // A long line scrolls inside it (`fit_scroll`), never past its box.
        .overflow_hidden()
        .cursor(CursorStyle::IBeam)
        .text_color(style.text)
        .line_height(px(style.size * 1.4))
        .text_size(px(style.size))
        .on_mouse_down(MouseButton::Left, move |e, window, cx| down.update(cx, |field, cx| field.on_mouse_down(e, window, cx)))
        .on_mouse_move(move |e, window, cx| moved.update(cx, |field, cx| field.on_mouse_move(e, window, cx)))
        .on_mouse_up(MouseButton::Left, move |e, window, cx| up.update(cx, |field, cx| field.on_mouse_up(e, window, cx)))
        .on_mouse_up_out(MouseButton::Left, move |e, window, cx| out.update(cx, |field, cx| field.on_mouse_up(e, window, cx)))
        .child(div().w_full().child(MirrorElement { input: input.clone(), style }))
}

struct MirrorElement {
    input: Entity<TextField>,
    style: FieldStyle,
}

impl IntoElement for MirrorElement {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for MirrorElement {
    type RequestLayoutState = ();
    type PrepaintState = PrepaintState;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _id: Option<&GlobalElementId>, _inspector_id: Option<&gpui::InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, Self::RequestLayoutState) {
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        style.size.height = window.line_height().into();
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(&mut self, _id: Option<&GlobalElementId>, _inspector_id: Option<&gpui::InspectorElementId>, bounds: Bounds<Pixels>, _request_layout: &mut Self::RequestLayoutState, window: &mut Window, cx: &mut App) -> Self::PrepaintState {
        shape(self.input.read(cx), &self.style, self.style.text, bounds, window)
    }

    fn paint(&mut self, _id: Option<&GlobalElementId>, _inspector_id: Option<&gpui::InspectorElementId>, bounds: Bounds<Pixels>, _request_layout: &mut Self::RequestLayoutState, prepaint: &mut Self::PrepaintState, window: &mut Window, cx: &mut App) {
        // Its caret always shown; the line at the field's scroll, which the mirror keeps too
        // (the same from the same: the field drawn first or the mirror, they agree).
        let scroll = prepaint.scroll;
        let _ = paint_line(prepaint, true, bounds, window, cx);
        self.input.update(cx, |input, _| input.scroll_x = scroll);
    }
}

impl Focusable for TextField {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_selection_in_marked_text_counts_from_that_text() {
        // "abc" with the caret at its end, then an input method's "に" with its caret after it.
        assert_eq!(selection_in_marked(3, "に", Some(&(1..1))), 6..6);
        // Two characters marked, the second selected: in bytes of the field's text.
        assert_eq!(selection_in_marked(3, "にほ", Some(&(1..2))), 6..9);
        // An emoji is two UTF-16 units and four bytes.
        assert_eq!(selection_in_marked(2, "a😀b", Some(&(3..4))), 7..8);
        // The composition emptied (`setMarkedText:"" {0,0}`): the caret where it was, in the text.
        assert_eq!(selection_in_marked(3, "", Some(&(0..0))), 3..3);
        // A range past the text it was given for ends with it.
        assert_eq!(selection_in_marked(3, "に", Some(&(4..9))), 6..6);
        assert_eq!(selection_in_marked(3, "に", None), 6..6);
    }

    #[test]
    fn a_range_is_cut_to_the_text_and_to_its_characters() {
        assert_eq!(within("abc", &(1..2)), 1..2);
        assert_eq!(within("abc", &(3..9)), 3..3);
        assert_eq!(within("", &(4..7)), 0..0);
        // Inside "に" (bytes 1 to 4): back to where it starts.
        assert_eq!(within("aにb", &(2..5)), 1..5);
        assert_eq!(within("aにb", &(0..3)), 0..1);
        assert_eq!(within("abc", &std::ops::Range { start: 2, end: 1 }), 1..2);
        let text = "aにb";
        let _ = &text[within(text, &(2..3))];
    }

    #[test]
    fn utf16_units_are_counted_in_the_text_given() {
        assert_eq!(bytes_from_utf16("a😀b", 0), 0);
        assert_eq!(bytes_from_utf16("a😀b", 1), 1);
        assert_eq!(bytes_from_utf16("a😀b", 3), 5);
        assert_eq!(bytes_from_utf16("a😀b", 4), 6);
        assert_eq!(bytes_from_utf16("a😀b", 40), 6);
        // In the middle of a pair: after the character, as the field's own count has it.
        assert_eq!(bytes_from_utf16("a😀b", 2), 5);
    }

    #[test]
    fn a_long_line_scrolls_so_the_caret_shows_and_no_further() {
        // A line that fits is never scrolled.
        assert_eq!(fit_scroll(0., 50., 100., 300.), 0.);
        assert_eq!(fit_scroll(40., 50., 100., 300.), 0., "a line that came to fit comes back");
        // The caret past the right edge: just enough for it and its width.
        assert_eq!(fit_scroll(0., 500., 900., 300.), 500. + CARET - 300.);
        // The caret in sight: where it was.
        assert_eq!(fit_scroll(250., 400., 900., 300.), 250.);
        // The caret past the left edge (Home, ←): to it.
        assert_eq!(fit_scroll(250., 100., 900., 300.), 100.);
        assert_eq!(fit_scroll(250., 0., 900., 300.), 0.);
        // Never past the line's end: the end of a 200-character title at the field's right.
        assert_eq!(fit_scroll(5000., 900., 900., 300.), 900. + CARET - 300.);
        // Nothing to draw in, or nonsense: at the start.
        assert_eq!(fit_scroll(10., 5., 100., 0.), 0.);
        assert_eq!(fit_scroll(f32::NAN, 5., 100., 50.), 0.);
        // Idempotent: the field and its mirror, either first, agree.
        for (s, c, l, w) in [(0., 700., 900., 300.), (120., 30., 900., 300.), (999., 450., 600., 250.)] {
            let once = fit_scroll(s, c, l, w);
            assert_eq!(fit_scroll(once, c, l, w), once);
            assert!(c >= once && c + CARET <= once + w + 1e-3, "the caret shows: {c} in {once}..{}", once + w);
        }
    }

    /// A field alone in a window `w` wide.
    struct Host {
        field: Entity<TextField>,
        w: f32,
    }
    impl Render for Host {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().w(px(self.w)).child(self.field.clone())
        }
    }

    #[test]
    fn a_long_title_keeps_its_caret_in_the_field_and_is_read_where_it_is_drawn() {
        let mut app = gpui::TestAppContext::single();
        let style = FieldStyle { text: gpui::black(), placeholder: gpui::black(), caret: gpui::black(), selection: gpui::black(), size: 15. };
        let (host, cx) = app.add_window_view(|_, cx| Host { field: cx.new(|cx| TextField::new("Titolo", style, cx)), w: 200. });
        let field = host.read_with(cx, |h, _| h.field.clone());
        // A 200-character rename, the caret at its end.
        let title = "Una conversazione dal titolo molto lungo ".repeat(5);
        field.update(cx, |f, cx| f.set_text_at_end(title.clone(), cx));
        cx.run_until_parked();
        host.update(cx, |_, cx| cx.notify());
        cx.run_until_parked();
        let (scroll, bounds, caret) = field.read_with(cx, |f, _| (f.scroll_x, f.last_bounds.unwrap(), f32::from(f.last_layout.as_ref().unwrap().x_for_index(f.cursor_offset()))));
        let width = f32::from(bounds.size.width);
        assert!(width <= 200.5 && scroll > 0., "scrolled: {scroll} in {width}");
        assert!(caret - scroll >= 0. && caret - scroll + CARET <= width + 0.5, "the caret shows: {} of {width}", caret - scroll);
        // A press at the field's right edge is the line's end, where it is drawn.
        let at_end = field.read_with(cx, |f, _| f.index_for_mouse_position(point(bounds.right() - px(1.), bounds.top() + px(2.))));
        assert!(at_end + 3 >= title.len(), "{at_end} of {}", title.len());
        // Home: back to the start, nothing scrolled.
        field.update(cx, |f, cx| f.move_to(0, cx));
        host.update(cx, |_, cx| cx.notify());
        cx.run_until_parked();
        assert_eq!(field.read_with(cx, |f, _| f.scroll_x), 0.);
        let at_start = field.read_with(cx, |f, _| f.index_for_mouse_position(point(bounds.left() + px(1.), bounds.top() + px(2.))));
        assert_eq!(at_start, 0);
    }

    #[test]
    fn what_is_pasted_is_one_line() {
        assert_eq!(one_line("https://example.com\r\n"), "https://example.com ");
        assert_eq!(one_line("a\nb\r\nc"), "a b c");
        assert_eq!(one_line("plain"), "plain");
    }
}

pub(crate) fn previous_grapheme(text: &str, offset: usize) -> usize {
    text.grapheme_indices(true).rev().find(|(i, _)| *i < offset).map_or(0, |(i, _)| i)
}

pub(crate) fn next_grapheme(text: &str, offset: usize) -> usize {
    text.grapheme_indices(true).find(|(i, _)| *i > offset).map_or(text.len(), |(i, _)| i)
}

pub(crate) fn previous_word(text: &str, offset: usize) -> usize {
    text.unicode_word_indices().filter(|(i, _)| *i < offset).last().map_or(0, |(i, _)| i)
}

pub(crate) fn next_word(text: &str, offset: usize) -> usize {
    text.unicode_word_indices().map(|(i, word)| i + word.len()).find(|i| *i > offset).unwrap_or(text.len())
}
