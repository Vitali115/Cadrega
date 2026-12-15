//! Selection over the whole timeline, as a page selects: a position is a byte in one text
//! box of one message; a selection runs from an anchor to a head across boxes and
//! messages. A click places, a drag extends, a double click takes a word, a triple click
//! a block, shift extends from the anchor, ⌘A takes everything. Markers and checkboxes
//! are never in it.
use super::layout::{Laid, Role, TextBox, copy_text};
use super::markdown::ATOM;
use super::shaper::Glyphs;
use super::text::Line;
use super::view::{Placed, x_at};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Pos {
    pub row: usize,
    pub text: usize,
    pub at: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Unit {
    #[default]
    Char,
    Word,
    Block,
}

#[derive(Clone, Debug, Default)]
pub struct Selection {
    pub anchor: Option<Pos>,
    pub head: Option<Pos>,
    /// What a drag extends by, and the word or block the gesture started on.
    pub unit: Unit,
    pub origin: Option<(Pos, Pos)>,
    /// A line move's x, kept across lines of different lengths.
    pub goal_x: Option<f32>,
}

impl Selection {
    pub fn ordered(&self) -> Option<(Pos, Pos)> {
        let (a, h) = (self.anchor?, self.head?);
        Some(if a <= h { (a, h) } else { (h, a) })
    }

    pub fn is_empty(&self) -> bool {
        self.ordered().is_none_or(|(a, b)| a == b)
    }

    /// The selected bytes of one text box (`box_pos` names it, `at` unused). An end past
    /// `len` means the box's end is selected and the selection goes on after it.
    pub fn range_in(&self, box_pos: Pos, len: usize) -> Option<(usize, usize)> {
        let (a, b) = self.ordered()?;
        let key = (box_pos.row, box_pos.text);
        let (ka, kb) = ((a.row, a.text), (b.row, b.text));
        if key < ka || key > kb || a == b {
            return None;
        }
        let from = if key == ka { a.at } else { 0 };
        let to = if key == kb { b.at } else { len + 1 };
        (from < to || to > len).then_some((from, to))
    }

    pub fn clear(&mut self) {
        *self = Selection::default();
    }
}

/// The selectable text boxes in order: everything but markers.
fn selectable(t: &TextBox<Glyphs>) -> bool {
    t.role != Role::Marker
}

/// The position under a point of the timeline's content: the nearest selectable text box
/// of the nearest message, its nearest line, the caret nearest the x.
pub fn hit(rows: &[Placed], x: f32, y: f32) -> Option<Pos> {
    let r = rows
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| distance(a.y, a.y + a.laid.height, y).total_cmp(&distance(b.y, b.y + b.laid.height, y)))?
        .0;
    let row = &rows[r];
    let (lx, ly) = (x - row.x, y - row.y);
    let text = nearest_box(&row.laid, lx, ly)?;
    let t = &row.laid.texts[text];
    Some(Pos { row: r, text, at: caret_in(t, lx, ly) })
}

fn distance(top: f32, bottom: f32, y: f32) -> f32 {
    if y < top { top - y } else if y > bottom { y - bottom } else { 0. }
}

fn nearest_box(laid: &Laid<Glyphs>, x: f32, y: f32) -> Option<usize> {
    // The box whose lines are at that height; among several (table cells, side by side),
    // the one nearest across.
    laid.texts
        .iter()
        .enumerate()
        .filter(|(_, t)| selectable(t))
        // At the same distance, the one painted last (on top: a card moving over its neighbours).
        .rev()
        .min_by(|(_, a), (_, b)| {
            // At the same distance, a text painted there before one clipped away there (a card's
            // glimpse cut at its sheet runs on, unseen, under the card below it).
            let hidden = |t: &crate::timeline::layout::TextBox<Glyphs>| t.clip.as_ref().is_some_and(|c| x < c.x || x >= c.x + c.w || y < c.y || y >= c.y + c.h);
            let da = (distance(a.y, a.y + a.para.height, y), distance(a.x, a.x + a.width.max(a.para.max_width), x), hidden(a) as u8 as f32);
            let db = (distance(b.y, b.y + b.para.height, y), distance(b.x, b.x + b.width.max(b.para.max_width), x), hidden(b) as u8 as f32);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, _)| i)
}

/// The caret nearest `x` on the line at `y`, in a box's own text.
pub fn caret_in(t: &TextBox<Glyphs>, x: f32, y: f32) -> usize {
    let p = &t.para;
    let Some(line) = p.lines.iter().find(|l| y < t.y + l.top + l.height).or(p.lines.last()) else { return 0 };
    caret_on_line(t, line, x - t.x - line.x)
}

pub fn caret_on_line(t: &TextBox<Glyphs>, line: &Line, x: f32) -> usize {
    let p = &t.para;
    let mut best = (f32::INFINITY, line.range.start);
    for (offset, g) in p.text[line.range.clone()].grapheme_indices(true) {
        let at = line.range.start + offset;
        let d = (x_at(t, line, at) - x).abs();
        if d < best.0 {
            best = (d, at);
        }
        let _ = g;
    }
    // The line's end, before a hanging space or its break.
    let trimmed = p.text[line.range.clone()].trim_end_matches([' ', '\n']).len() + line.range.start;
    let end_x = x_at(t, line, trimmed);
    if (end_x - x).abs() < best.0 {
        best = (0., trimmed);
    }
    best.1
}

/// The word (or the run of spaces) around a position, Chromium's double click.
pub fn word_at(t: &TextBox<Glyphs>, at: usize) -> (usize, usize) {
    let text = &t.para.text;
    for (start, word) in text.split_word_bound_indices() {
        let end = start + word.len();
        if at < end || end == text.len() {
            let start = if word.starts_with(ATOM) { start + ATOM.len_utf8() } else { start };
            return (start.min(end), end);
        }
    }
    (at, at)
}

/// Moves a position by one cluster, across boxes and messages; markers are skipped.
pub fn step(rows: &[Placed], pos: Pos, forward: bool) -> Pos {
    let t = &rows[pos.row].laid.texts[pos.text];
    let text = &t.para.text;
    if forward {
        if let Some((i, g)) = text[pos.at..].grapheme_indices(true).next()
            && pos.at + i + g.len() <= text.len()
        {
            return Pos { at: pos.at + i + g.len(), ..pos };
        }
        next_box(rows, pos).map(|p| Pos { at: 0, ..p }).unwrap_or(pos)
    } else {
        if let Some((i, _)) = text[..pos.at].grapheme_indices(true).next_back() {
            return Pos { at: i, ..pos };
        }
        prev_box(rows, pos).map(|p| Pos { at: rows[p.row].laid.texts[p.text].para.text.len(), ..p }).unwrap_or(pos)
    }
}

/// By word: to the next word's end, or the previous word's start.
pub fn step_word(rows: &[Placed], pos: Pos, forward: bool) -> Pos {
    let t = &rows[pos.row].laid.texts[pos.text];
    let text = &t.para.text;
    let bounds: Vec<(usize, &str)> = text.split_word_bound_indices().collect();
    if forward {
        for (start, w) in &bounds {
            let end = start + w.len();
            if end > pos.at && w.chars().any(char::is_alphanumeric) {
                return Pos { at: end, ..pos };
            }
        }
        next_box(rows, pos).map(|p| step_word(rows, Pos { at: 0, ..p }, true)).unwrap_or(Pos { at: text.len(), ..pos })
    } else {
        for (start, w) in bounds.iter().rev() {
            if *start < pos.at && w.chars().any(char::is_alphanumeric) {
                return Pos { at: *start, ..pos };
            }
        }
        prev_box(rows, pos).map(|p| step_word(rows, Pos { at: rows[p.row].laid.texts[p.text].para.text.len(), ..p }, false)).unwrap_or(Pos { at: 0, ..pos })
    }
}

/// A line up or down, at `x` (from the message's left).
pub fn step_line(rows: &[Placed], pos: Pos, down: bool, x: f32) -> Pos {
    let row = &rows[pos.row];
    let t = &row.laid.texts[pos.text];
    let Some(li) = t.para.lines.iter().position(|l| pos.at < l.range.end || l.range.end == t.para.text.len()) else { return pos };
    let line = &t.para.lines[li];
    // Aim at the middle of the next line's box, in the timeline's content.
    let y = row.y + t.y + if down { line.top + line.height * 1.5 } else { line.top - line.height * 0.5 };
    let target = if down { y.max(row.y + t.y + line.top + line.height + 1.) } else { y.min(row.y + t.y + line.top - 1.) };
    hit(rows, row.x + x, target).filter(|p| if down { *p > pos } else { *p < pos }).unwrap_or(if down { end_of(rows) } else { start_of(rows) })
}

fn next_box(rows: &[Placed], pos: Pos) -> Option<Pos> {
    let mut row = pos.row;
    let mut text = pos.text + 1;
    while row < rows.len() {
        while text < rows[row].laid.texts.len() {
            if selectable(&rows[row].laid.texts[text]) {
                return Some(Pos { row, text, at: 0 });
            }
            text += 1;
        }
        row += 1;
        text = 0;
    }
    None
}

fn prev_box(rows: &[Placed], pos: Pos) -> Option<Pos> {
    let (mut row, mut text) = (pos.row as isize, pos.text as isize - 1);
    while row >= 0 {
        while text >= 0 {
            if selectable(&rows[row as usize].laid.texts[text as usize]) {
                return Some(Pos { row: row as usize, text: text as usize, at: 0 });
            }
            text -= 1;
        }
        row -= 1;
        if row >= 0 {
            text = rows[row as usize].laid.texts.len() as isize - 1;
        }
    }
    None
}

pub fn start_of(rows: &[Placed]) -> Pos {
    first(rows).unwrap_or(Pos { row: 0, text: 0, at: 0 })
}

fn first(rows: &[Placed]) -> Option<Pos> {
    for (r, row) in rows.iter().enumerate() {
        if let Some(i) = row.laid.texts.iter().position(selectable) {
            return Some(Pos { row: r, text: i, at: 0 });
        }
    }
    None
}

pub fn end_of(rows: &[Placed]) -> Pos {
    for (r, row) in rows.iter().enumerate().rev() {
        if let Some(i) = row.laid.texts.iter().rposition(selectable) {
            return Pos { row: r, text: i, at: row.laid.texts[i].para.text.len() };
        }
    }
    Pos { row: 0, text: 0, at: 0 }
}

/// What ⌘C puts on the clipboard: each message's part as the page copies it, messages
/// apart by an empty line.
pub fn copied(rows: &[Placed], selection: &Selection) -> String {
    let Some((a, b)) = selection.ordered() else { return String::new() };
    let mut parts = Vec::new();
    for r in a.row..=b.row {
        let texts = &rows[r].laid.texts;
        if texts.is_empty() {
            continue;
        }
        let from = if r == a.row { (a.text, a.at) } else { (0, 0) };
        let last = texts.len() - 1;
        let to = if r == b.row { (b.text, b.at) } else { (last, texts[last].para.text.len()) };
        let part = copy_text(texts, from, to);
        if !part.is_empty() {
            parts.push(part);
        }
    }
    parts.join("\n\n")
}
