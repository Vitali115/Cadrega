//! One block's inline text laid out in lines, as Chromium lays out the web build's: the
//! font of each character chosen as the stylesheets' font lists choose it, each run shaped
//! once, the body's tracking added after every cluster, lines filled greedily at UAX #14's
//! break opportunities with trailing spaces hanging, a word that fits on no line broken
//! anywhere (`overflow-wrap: anywhere`), and each line's height from the strut and the
//! inline boxes on it. The shaping is a `Shaper`'s: GPUI's text system in the shell
//! (`shaper.rs`), a fixed-width one in the tests.
use super::markdown::{Inline, Mark};
use std::ops::Range;
use unicode_linebreak::{BreakOpportunity, linebreaks};
use unicode_segmentation::UnicodeSegmentation;

/// The families the timeline draws with, as the stylesheets' lists resolve on a Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Face {
    /// `"Inter Variable"`, its latin file (apps/renderer/src/fonts/inter.css).
    Inter,
    /// Its latin-ext file: the same family on the web, picked by `unicode-range`.
    InterExt,
    /// `-apple-system`: SF.
    System,
    /// `Arial`, next in `--font-inter`: what Chromium draws Arabic and Hebrew with.
    Arial,
    /// `"SFMono-Regular",Consolas,monospace`: neither of the first two is there, so Menlo.
    Menlo,
    /// What Chromium's system fallback picks on a Mac for kana, Han and Hangul (read from
    /// the page with `CSS.getPlatformFontsForNode`): Hiragino Sans, PingFang SC, Apple SD
    /// Gothic Neo.
    Hiragino,
    PingFang,
    Gothic,
    /// Nothing listed has the character: the system's fallback (CoreText's cascade).
    Fallback,
    // ── Added by the work log (timeline/worklog), marked: faces a style asks for by name. ──
    /// `font-variant-numeric: tabular-nums` on Inter: its `tnum` digits.
    InterTnum,
    /// `"Noto Sans Symbols 2", "Segoe UI Symbol", "Apple Symbols"…`: on a Mac, Apple Symbols.
    Symbols,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FontSpec {
    pub face: Face,
    pub weight: u16,
    pub italic: bool,
}

/// One cluster's place in a shaped run: the byte it starts at (in the run's text) and its
/// x from the run's start, tracking included.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Caret {
    pub at: usize,
    pub x: f32,
}

/// A run shaped in one font: where its clusters start, its width, and what a painter needs.
#[derive(Clone, Debug)]
pub struct Shaped<G> {
    pub carets: Vec<Caret>,
    pub width: f32,
    pub glyphs: G,
}

/// What text is shaped and measured with.
pub trait Shaper {
    type Glyphs: Clone + std::fmt::Debug;
    /// `text` (one line, one font) shaped; `tracking` added after every cluster.
    fn shape(&mut self, text: &str, font: FontSpec, size: f32, tracking: f32) -> Shaped<Self::Glyphs>;
    /// Whether the font has a glyph for the character.
    fn covers(&mut self, face: Face, ch: char) -> bool;
    /// Ascent and descent at this size, as Chromium rounds them.
    fn metrics(&mut self, font: FontSpec, size: f32) -> (f32, f32);
    /// Ascent and descent as Chromium's line box takes them for an inline box, each rounded to
    /// a pixel (`SimpleFontData`'s), where its half leading is exact.
    fn box_metrics(&mut self, font: FontSpec, size: f32) -> (f32, f32) {
        self.metrics(font, size)
    }
    /// A block's strut: its font's metrics both ways.
    fn strut(&mut self, font: FontSpec, size: f32) -> Strut {
        Strut { metrics: self.metrics(font, size), boxed: self.box_metrics(font, size) }
    }
    /// Device pixels per CSS pixel, which Chromium rounds lengths of text to.
    fn scale(&self) -> f32 {
        2.
    }
}

/// The web's `unicode-range` for Inter's latin file.
fn in_latin(c: u32) -> bool {
    matches!(c, 0x0000..=0x00FF | 0x0131 | 0x0152..=0x0153 | 0x02BB..=0x02BC | 0x02C6 | 0x02DA | 0x02DC | 0x0304 | 0x0308 | 0x0329 | 0x2000..=0x206F | 0x20AC | 0x2122 | 0x2191 | 0x2193 | 0x2212 | 0x2215 | 0xFEFF | 0xFFFD)
}

/// … and for its latin-ext file.
fn in_latin_ext(c: u32) -> bool {
    matches!(c, 0x0100..=0x02BA | 0x02BD..=0x02C5 | 0x02C7..=0x02CC | 0x02CE..=0x02D7 | 0x02DD..=0x02FF | 0x0304 | 0x0308 | 0x0329 | 0x1D00..=0x1DBF | 0x1E00..=0x1E9F | 0x1EF2..=0x1EFF | 0x2020 | 0x20A0..=0x20AB | 0x20AD..=0x20C0 | 0x2113 | 0x2C60..=0x2C7F | 0xA720..=0xA7FF)
}

/// Kana, Han and Hangul by Chromium's fallback; CJK punctuation stays with the face before it.
fn cjk(c: u32, previous: Option<Face>) -> Option<Face> {
    match c {
        0x3040..=0x30FF | 0x31F0..=0x31FF | 0xFF66..=0xFF9F => Some(Face::Hiragino),
        0x1100..=0x11FF | 0x3130..=0x318F | 0xAC00..=0xD7AF => Some(Face::Gothic),
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2FFFF => Some(Face::PingFang),
        0x3000..=0x303F | 0xFF00..=0xFF65 => Some(match previous {
            Some(f @ (Face::Hiragino | Face::PingFang | Face::Gothic)) => f,
            _ => Face::PingFang,
        }),
        _ => None,
    }
}

/// The face Chromium draws a cluster with, for text in the sans list (`--font-inter`) or
/// the code list. A family's file is used for what its `unicode-range` names; the system
/// ones for what their font has.
pub fn face_for<S: Shaper>(shaper: &mut S, mono: bool, cluster: &str, previous: Option<Face>) -> Face {
    let Some(first) = cluster.chars().next() else { return Face::Inter };
    if let Some(face) = cjk(first as u32, previous) {
        return face;
    }
    // An emoji's presentation and its sequences belong to the colour font.
    if cluster.chars().any(|c| c == '\u{FE0F}' || c == '\u{200D}') || (0x1F000..=0x1FAFF).contains(&(first as u32)) {
        return Face::Fallback;
    }
    if mono {
        return if shaper.covers(Face::Menlo, first) { Face::Menlo } else if shaper.covers(Face::System, first) { Face::System } else { Face::Fallback };
    }
    let c = first as u32;
    if in_latin(c) {
        Face::Inter
    } else if in_latin_ext(c) {
        Face::InterExt
    } else if shaper.covers(Face::System, first) {
        Face::System
    } else if shaper.covers(Face::Arial, first) {
        Face::Arial
    } else {
        Face::Fallback
    }
}

/// How a run of text is drawn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    pub mono: bool,
    pub weight: u16,
    pub italic: bool,
    pub size: f32,
    /// The inline box's `line-height`.
    pub line_height: f32,
    pub color: gpui::Hsla,
    pub underline: bool,
    pub strike: bool,
    /// Inline code's box: its padding each side of every line's piece
    /// (`box-decoration-break: clone`), and its fill.
    pub boxed: Option<gpui::Hsla>,
    pub mark: Mark,
    /// The work log's (marked): a face the style names instead of Inter's or Menlo's, for
    /// the text those would draw (`InterTnum`), or for all of it (`Symbols`).
    pub face: Option<Face>,
}

impl Style {
    /// A citation may include several emphasis and code runs. Keep them inside
    /// one box, distinct from an inline code span with the same numeric id.
    fn box_key(&self) -> Option<(bool, Option<u16>)> {
        self.boxed.map(|_| if self.mark.citation.is_some() { (true, self.mark.link) } else { (false, self.mark.code) })
    }

    fn pad(&self) -> f32 {
        if self.mark.citation.is_some() { super::citations::PAD } else { CODE_PAD_X }
    }
}

/// The native list's (marked): how far a style's text is raised above the line's baseline:
/// `vertical-align: super` puts it a third of the parent's size and half a pixel up, as
/// Chromium does (measured at 14 to 26 px; the parent is the `sup`'s, 1.2 times its size).
pub fn rise(style: &Style) -> f32 {
    if style.mark.citation.is_some() { return 1.5; }
    if style.mark.sup { ((style.size * 1.2 / 3. + 0.5) * 64.).round() / 64. } else { 0. }
}

/// The work log's (marked): the face a cluster is drawn with when its style names one.
pub fn styled_face(face: Face, style: &Style) -> Face {
    match style.face {
        Some(Face::Symbols) => Face::Symbols,
        Some(named) if matches!(face, Face::Inter | Face::Menlo) => named,
        _ => face,
    }
}

/// How a block's text wraps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wrap {
    /// `white-space: normal; overflow-wrap: anywhere`: the Markdown.
    Normal,
    /// `white-space: pre-wrap; overflow-wrap: anywhere`: a person's message.
    PreWrap,
    /// `white-space: pre`: code blocks, lines only at their newlines.
    Pre,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// What the block says about its text.
#[derive(Clone, Copy, Debug)]
pub struct BlockText {
    /// The block's own font, for the strut: every line is at least its `line-height`.
    pub strut: FontSpec,
    pub size: f32,
    pub line_height: f32,
    pub tracking: f32,
    pub wrap: Wrap,
    pub align: TextAlign,
    /// Device pixels per CSS pixel.
    pub scale: f32,
}

/// The inline code box's padding (`.markdown code { padding: 1px 3px }`).
pub const CODE_PAD_X: f32 = 3.;
pub const CODE_PAD_Y: f32 = 1.;
/// A checkbox: 13 px with `margin: 3px 3px 3px 4px`.
pub const BOX_SIZE: f32 = 13.;
pub const BOX_MARGIN_LEFT: f32 = 4.;
pub const BOX_MARGIN_RIGHT: f32 = 3.;
pub const BOX_MARGIN_Y: f32 = 3.;

/// A block's strut: its font's ascent and descent as the line's baseline is placed from them
/// (`Shaper::metrics`) and as Chromium's line box weighs them against an inline box of another
/// font (`Shaper::box_metrics`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Strut {
    pub metrics: (f32, f32),
    pub boxed: (f32, f32),
}

impl From<(f32, f32)> for Strut {
    fn from(metrics: (f32, f32)) -> Self {
        Strut { metrics, boxed: metrics }
    }
}

/// A shaped piece of the text: one style, one face.
#[derive(Clone, Debug)]
pub struct Item<G> {
    pub range: Range<usize>,
    pub style: usize,
    pub font: FontSpec,
    pub shaped: Option<Shaped<G>>,
    /// Reserved at the start of a reference or end of a navigation link.
    pub link_icon: Option<&'static str>,
    /// The checkbox's width, margins included, for `ATOM`.
    pub atom: Option<f32>,
    /// How far an `ATOM`'s box reaches above the baseline: a checkbox's margin box, which sits
    /// on it; nothing for a box as tall as its line and set on the line's bottom (an attached
    /// chat, `vertical-align: bottom`), which leaves the line its height.
    pub atom_above: f32,
    /// Ascent and descent of the item's primary font (its style's, not a fallback's), and as
    /// Chromium's line box weighs them (`Shaper::box_metrics`).
    pub ascent: f32,
    pub descent: f32,
    pub boxed: (f32, f32),
    /// Its bidirectional embedding level: odd runs right to left.
    pub level: u8,
}

impl<G> Item<G> {
    pub fn leading(&self, from: usize) -> f32 {
        if self.range.start != from { return 0.; }
        match self.link_icon {
            Some(super::citations::ICON) => 18.,
            Some("cxArrowUpRight") | None => 0.,
            Some(_) => 20.,
        }
    }

    pub fn trailing(&self, to: usize) -> f32 {
        if self.range.end == to && self.link_icon == Some("cxArrowUpRight") { 19. } else { 0. }
    }

    /// x of a byte offset within the item, from the item's start.
    pub fn x(&self, at: usize) -> f32 {
        if let Some(width) = self.atom {
            return if at > self.range.start { width } else { 0. };
        }
        let Some(shaped) = &self.shaped else { return 0. };
        let local = at - self.range.start;
        if local >= self.range.len() {
            return shaped.width;
        }
        // The cluster that holds the byte.
        match shaped.carets.binary_search_by(|c| c.at.cmp(&local)) {
            Ok(i) => shaped.carets[i].x,
            Err(0) => 0.,
            Err(i) => shaped.carets[i - 1].x,
        }
    }
    pub fn width(&self) -> f32 {
        self.atom.unwrap_or_else(|| self.shaped.as_ref().map_or(0., |s| s.width))
    }
}

/// A piece of an item on one line.
#[derive(Clone, Debug, PartialEq)]
pub struct Frag {
    pub item: usize,
    pub range: Range<usize>,
    /// x of the piece's start (its box's padding included before it) from the line's start.
    pub x: f32,
    pub width: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    /// Text bytes on the line, trailing spaces and the break included.
    pub range: Range<usize>,
    /// Its box: top from the block's text top, height, and the baseline from the top.
    pub top: f32,
    pub height: f32,
    pub baseline: f32,
    /// Where its content starts (the alignment's offset) and how wide it is, hanging
    /// spaces left out.
    pub x: f32,
    pub width: f32,
    pub frags: Vec<Frag>,
}

/// Decorations shared by every run of a link. The actual address stays in links.
#[derive(Clone, Debug, Default)]
pub struct ReplyLink {
    pub icon: Option<&'static str>,
    pub source: Option<String>,
    pub label: Range<usize>,
    pub title: Option<String>,
}

/// One hit region for all formatted runs of a link on this line. The first
/// icon and final arrow belong to the same target as the words.
pub fn link_bounds<G>(p: &Paragraph<G>, line: &Line, id: u16) -> Option<(f32, f32)> {
    let (mut left, mut right) = (f32::INFINITY, f32::NEG_INFINITY);
    for f in &line.frags {
        let item = &p.items[f.item];
        let mark = p.styles[item.style].mark;
        if mark.link != Some(id) { continue; }
        let pad = if mark.citation.is_some() { super::citations::PAD } else { 0. };
        left = left.min(f.x - item.leading(f.range.start) - pad);
        right = right.max(f.x + f.width + item.trailing(f.range.end) + pad);
    }
    (right > left).then_some((left, right))
}

/// A block's text, laid out.
#[derive(Clone, Debug)]
pub struct Paragraph<G> {
    pub text: String,
    pub styles: Vec<Style>,
    pub items: Vec<Item<G>>,
    pub lines: Vec<Line>,
    pub height: f32,
    /// The widest line: the text's max-content when laid out unbounded.
    pub max_width: f32,
    /// The addresses of the inline's links, by their marks' numbers.
    pub links: Vec<String>,
    pub reply_links: Vec<ReplyLink>,
    /// The block's own style, what unmarked text has.
    pub base: Option<Style>,
}

/// Splits the text into items: one per run of one style and one face.
pub fn itemize<S: Shaper>(shaper: &mut S, inline: &Inline, styles: &[Style], run_style: &[usize], block: &BlockText) -> Vec<Item<S::Glyphs>> {
    let mut items: Vec<Item<S::Glyphs>> = Vec::new();
    // The bidirectional levels, in a left to right paragraph (`direction: ltr`).
    let levels: Option<Vec<u8>> = inline.text.chars().any(|c| matches!(c as u32, 0x0590..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFF)).then(|| {
        let info = unicode_bidi::BidiInfo::new(&inline.text, Some(unicode_bidi::Level::ltr()));
        info.levels.iter().map(|l| l.number()).collect()
    });
    let level_at = |at: usize| levels.as_ref().map_or(0, |l| l[at]);
    for ((range, mark), &style_ix) in inline.ranges().zip(run_style) {
        let style = &styles[style_ix];
        if mark.atom {
            items.push(Item { range, style: style_ix, font: block.strut, shaped: None, link_icon: None, atom: Some(BOX_MARGIN_LEFT + BOX_SIZE + BOX_MARGIN_RIGHT), atom_above: BOX_SIZE + 2. * BOX_MARGIN_Y, ascent: 0., descent: 0., boxed: (0., 0.), level: 0 });
            continue;
        }
        let text = &inline.text[range.clone()];
        let mut start = range.start;
        let mut current: Option<Face> = None;
        for (offset, cluster) in text.grapheme_indices(true) {
            let at = range.start + offset;
            // A line end and a tab stand alone: one is never drawn, the other goes to a stop.
            let alone = cluster == "\n" || cluster == "\t";
            let face = if alone { None } else { Some(styled_face(face_for(shaper, style.mono, cluster, current), style)) };
            let level_change = at > start && level_at(at) != level_at(start);
            if alone || face != current || level_change {
                if at > start {
                    items.push(Item { range: start..at, style: style_ix, font: FontSpec { face: current.unwrap_or(Face::Inter), weight: style.weight, italic: style.italic }, shaped: None, link_icon: None, atom: None, atom_above: 0., ascent: 0., descent: 0., boxed: (0., 0.), level: 0 });
                }
                start = at;
                current = face;
            }
            if alone {
                let face = styled_face(if style.mono { Face::Menlo } else { Face::Inter }, style);
                items.push(Item { range: at..at + 1, style: style_ix, font: FontSpec { face, weight: style.weight, italic: style.italic }, shaped: None, link_icon: None, atom: None, atom_above: 0., ascent: 0., descent: 0., boxed: (0., 0.), level: 0 });
                start = at + 1;
                current = None;
            }
        }
        if range.end > start {
            items.push(Item { range: start..range.end, style: style_ix, font: FontSpec { face: current.unwrap_or(Face::Inter), weight: style.weight, italic: style.italic }, shaped: None, link_icon: None, atom: None, atom_above: 0., ascent: 0., descent: 0., boxed: (0., 0.), level: 0 });
        }
    }
    for item in &mut items {
        item.level = level_at(item.range.start);
        let style = &styles[item.style];
        let primary = FontSpec { face: styled_face(if style.mono { Face::Menlo } else { Face::Inter }, style), weight: style.weight, italic: style.italic };
        let (a, d) = shaper.metrics(primary, style.size);
        item.ascent = a;
        item.descent = d;
        item.boxed = shaper.box_metrics(primary, style.size);
        // The native list's (marked): a superscript's ascent as the page measures it (14 of
        // 18 at 15 px, where the static face rounds 14.53 up): its line box and its baseline.
        if style.mark.sup && !style.mono {
            item.ascent = (style.size * 1984. / 2048.).floor();
            item.descent = a + d - item.ascent;
        }
        let text = &inline.text[item.range.clone()];
        if style.mark.citation.is_some() && style.mark.link.is_none() {
            // The adjacent source cells supply their own spacing around the separator.
            item.atom = Some(0.);
        } else if text == "\t" {
            // A tab is shaped as a space of the block's own font: its stops are eight of them
            // (`tab-size: 8`, which Chromium measures in the paragraph's font, not the run's).
            item.shaped = Some(shaper.shape(" ", block.strut, block.size, block.tracking));
        } else if item.atom.is_none() && text != "\n" {
            item.shaped = Some(shaper.shape(text, item.font, style.size, block.tracking));
        }
    }
    items
}

/// Clamp just the painted caption to 9.75em, like reply.css. Keep all original
/// byte offsets so selection, search and the accessibility tree see the full title.
pub fn shorten_source<S: Shaper>(shaper: &mut S, text: &str, items: &mut [Item<S::Glyphs>], styles: &[Style], tracking: f32) {
    let mut room = 9.75 * 13.;
    if items.iter().map(Item::width).sum::<f32>() <= room { return; }
    let mut hidden = false;
    for item in items {
        if hidden {
            item.shaped = None;
            item.atom = Some(0.);
            continue;
        }
        let Some(shape) = &item.shaped else { continue };
        let size = styles[item.style].size;
        let dots = shaper.shape("…", item.font, size, tracking);
        if shape.width + dots.width <= room {
            room -= shape.width;
            continue;
        }
        let label = &text[item.range.clone()];
        let at = shape.carets.iter().filter(|c| c.at < label.len() && c.x + dots.width <= room)
            .map(|c| c.at).max().unwrap_or(0);
        let mut short = shaper.shape(&format!("{}…", &label[..at]), item.font, size, tracking);
        short.carets.retain(|c| c.at <= at);
        item.shaped = Some(short);
        hidden = true;
    }
}

/// Chromium's line breaking table for pairs of printable ASCII characters
/// (`kAsciiLineBreakTable`, third_party/blink/renderer/platform/text/text_break_iterator.cc):
/// a row per character before the break, a bit per character after it, from `!` to DEL.
/// It allows breaks after `-` and `?`, and before `(`, `<`, `[` and `{` after most
/// punctuation; nowhere else, so never after `/` or `.` (a URL keeps together, where
/// UAX #14 would break it after `//`). Breaks at spaces are the line breaker's.
const fn b(bits: [u8; 8]) -> u8 {
    bits[0] | bits[1] << 1 | bits[2] << 2 | bits[3] << 3 | bits[4] << 4 | bits[5] << 5 | bits[6] << 6 | bits[7] << 7
}
const PUNCT: [u8; 12] = [b([0, 0, 0, 0, 0, 0, 0, 1]), 0, 0, b([0, 0, 0, 1, 0, 0, 0, 0]), 0, 0, 0, b([0, 0, 1, 0, 0, 0, 0, 0]), 0, 0, 0, b([0, 0, 1, 0, 0, 0, 0, 0])];
const NONE: [u8; 12] = [0; 12];
const F: u8 = 0xFF;
const HYPHEN: [u8; 12] = [b([0, 1, 1, 0, 1, 1, 1, 1]), b([0, 1, 1, 0, 1, 0, 0, 0]), 0, b([0, 0, 0, 1, 1, 1, 0, 1]), F, F, F, b([1, 1, 1, 1, 0, 1, 1, 1]), F, F, F, b([1, 1, 1, 1, 0, 1, 1, 0])];
const QUESTION: [u8; 12] = [b([0, 0, 1, 1, 1, 1, 0, 1]), b([0, 1, 1, 0, 1, 0, 0, 1]), F, b([1, 0, 0, 1, 1, 1, 0, 1]), F, F, F, b([1, 1, 1, 1, 0, 1, 1, 1]), F, F, F, b([1, 1, 1, 1, 0, 1, 1, 0])];

fn ascii_row(c: char) -> &'static [u8; 12] {
    match c {
        '-' => &HYPHEN,
        '?' => &QUESTION,
        // Letters, digits, and what opens or joins: no break after them.
        '$' | '\'' | '(' | '/' | '<' | '[' | '{' | '\u{7f}' => &NONE,
        c if c.is_ascii_alphanumeric() => &NONE,
        _ => &PUNCT,
    }
}

/// `ShouldBreakAfter`: whether Chromium breaks between two ASCII characters (None when one
/// is not ASCII, and the Unicode algorithm decides).
fn should_break_after(last_last: char, last: char, ch: char) -> Option<bool> {
    // A minus sign keeps its number; `ABCD-1234` and `1234-5678` (in URLs) may break.
    if last == '-' && ch.is_ascii_digit() {
        return Some(last_last.is_ascii_alphanumeric());
    }
    let printable = |c: char| ('!'..='\u{7f}').contains(&c);
    if printable(last) && printable(ch) {
        let i = ch as usize - '!' as usize;
        return Some(ascii_row(last)[i / 8] & (1 << (i % 8)) != 0);
    }
    None
}

fn breakable_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n')
}

/// Where lines may break, as byte offsets, with whether they must: Chromium's
/// `LazyLineBreakIterator` in its normal mode. After a run of spaces; between two ASCII
/// characters by its table; where either is not ASCII (a no-break space is never a
/// break), by the Unicode algorithm (unicode-linebreak, UAX #14, as ICU's is).
fn opportunities(text: &str, wrap: Wrap) -> Vec<(usize, bool)> {
    if wrap == Wrap::Pre {
        return text.match_indices('\n').map(|(i, _)| (i + 1, true)).collect();
    }
    let unicode: std::collections::HashSet<usize> = linebreaks(text).filter(|&(_, o)| o == BreakOpportunity::Allowed).map(|(i, _)| i).collect();
    let mut out = Vec::new();
    let (mut last_last, mut last) = ('\0', '\0');
    for (i, ch) in text.char_indices() {
        if i > 0 {
            let forced = last == '\n';
            let opportunity = if forced {
                true
            } else if breakable_space(last) {
                !breakable_space(ch)
            } else if breakable_space(ch) {
                false
            } else if let Some(table) = should_break_after(last_last, last, ch) {
                table
            } else {
                let needs = |c: char| c as u32 > 0x7f && c != '\u{a0}';
                (needs(ch) || needs(last)) && unicode.contains(&i)
            };
            if opportunity {
                out.push((i, forced));
            }
        }
        last_last = last;
        last = ch;
    }
    // The text's end: forced if it ends a line itself.
    if !text.is_empty() {
        out.push((text.len(), last == '\n'));
    }
    out
}

fn is_space(c: char) -> bool {
    c == ' ' || c == '\t'
}

/// Measures from `from` to `to`: each item's piece, its box's padding when it is a code
/// box (each line's piece has its own, `box-decoration-break: clone`).
fn measure<G>(items: &[Item<G>], styles: &[Style], text: &str, from: usize, to: usize, hang: bool) -> f32 {
    // Spaces at the end hang outside the line.
    let mut end = to;
    if hang {
        while end > from {
            let c = text[..end].chars().next_back().unwrap();
            if is_space(c) || c == '\n' {
                end -= c.len_utf8();
            } else {
                break;
            }
        }
    }
    let mut width = 0.;
    let mut last_box = None;
    for (ix, item) in items.iter().enumerate() {
        if item.range.end <= from || item.range.start >= end {
            continue;
        }
        let a = from.max(item.range.start);
        let b = end.min(item.range.end);
        width += item.leading(a) + item.trailing(b);
        let style = &styles[item.style];
        if &text[a..b] == "\t" {
            // A tab goes to the next stop from where the line has got to (`from` is the line's
            // start), as the lines are built below: counted as the one space it is shaped as,
            // what holds a tab was measured narrower than it is drawn.
            let x = width + if style.boxed.is_some() && last_box != style.box_key() { style.pad() } else { 0. };
            let stop = 8. * item.width();
            width += if stop > 0. { ((x / stop).floor() + 1.) * stop - x } else { 0. };
        } else {
            width += item.x(b) - item.x(a);
        }
        if style.boxed.is_some() {
            let key = style.box_key();
            if last_box != key {
                width += style.pad();
            }
            // Changed by the work log (marked): the end padding a box's piece is cloned with
            // counts only where the box ends on the line; a piece it goes on from fits
            // without it, as Chromium fits "packages/client/" in a 26 % cell.
            let goes_on = item.range.end > end || items.get(ix + 1).is_some_and(|n| styles[n.style].box_key() == key);
            if !goes_on || (style.mark.citation.is_some() && b == end) {
                width += style.pad();
            }
            last_box = key;
        } else {
            last_box = None;
        }
    }
    width
}

/// Lays the text out at `width` (None: unbounded, for max-content).
pub fn lay_out<G: Clone>(text: &str, styles: Vec<Style>, items: Vec<Item<G>>, block: &BlockText, width: Option<f32>, strut: impl Into<Strut>) -> Paragraph<G> {
    let strut: Strut = strut.into();
    let limit = width.unwrap_or(f32::INFINITY);
    let hang = block.wrap != Wrap::Pre;
    let mut breaks = opportunities(text, block.wrap);
    // A compact group moves to the next line as a unit. A source wider than
    // the column still has all its normal word and grapheme breaks.
    if limit.is_finite() && styles.iter().any(|s| s.mark.citation.is_some()) {
        let mut i = 0;
        let mut keep = Vec::new();
        while i < items.len() {
            let Some(group) = styles[items[i].style].mark.citation else { i += 1; continue };
            let first = i;
            while i < items.len() && styles[items[i].style].mark.citation == Some(group) { i += 1; }
            let mut span = items[first].range.start..items[i - 1].range.end;
            if measure(&items[first..i], &styles, text, span.start, span.end, false) > limit { continue; }
            if first > 0 && limit >= 320. {
                let prev = &items[first - 1];
                let word = text[prev.range.clone()].strip_suffix(' ').and_then(|s| s.split_whitespace().next_back());
                if let Some(word) = word && word.ends_with(['.', '!', '?', '…']) && (2..=21).contains(&word.chars().count()) {
                    let start = span.start - 1 - word.len();
                    if measure(&items[first - 1..i], &styles, text, start, span.end, false) <= limit {
                        span.start = start;
                    }
                }
            }
            keep.push(span);
        }
        let mut spans = keep.into_iter().peekable();
        breaks.retain(|&(at, forced)| {
            while spans.peek().is_some_and(|span| span.end <= at) { spans.next(); }
            forced || spans.peek().is_none_or(|span| at <= span.start)
        });
    }
    let mut ranges: Vec<Range<usize>> = Vec::new();
    let mut start = 0;
    let mut good: Option<usize> = None;
    let mut i = 0;
    while i < breaks.len() {
        let (at, forced) = breaks[i];
        let w = measure(&items, &styles, text, start, at, hang);
        if w <= limit + 0.01 || block.wrap == Wrap::Pre {
            good = Some(at);
            if forced {
                ranges.push(start..at);
                start = at;
                good = None;
            }
            i += 1;
            continue;
        }
        match good {
            Some(g) if g > start => {
                ranges.push(start..g);
                start = g;
                good = None;
                // The opportunity is tried again from the new line's start.
            }
            _ => {
                // Nothing fits: `overflow-wrap: anywhere` breaks between clusters, at least one.
                let mut cut = start;
                for (offset, cluster) in text[start..at].grapheme_indices(true) {
                    let next = start + offset + cluster.len();
                    if measure(&items, &styles, text, start, next, hang) > limit + 0.01 && cut > start {
                        break;
                    }
                    cut = next;
                }
                if cut >= at {
                    good = Some(at);
                    i += 1;
                    continue;
                }
                ranges.push(start..cut);
                start = cut;
                good = None;
            }
        }
    }
    if start < text.len() || ranges.is_empty() {
        ranges.push(start..text.len());
    }
    // A hard break or a code block's last newline ends the text: no empty line after it,
    // unless it is the only thing on the line.
    if ranges.len() > 1 && ranges.last().is_some_and(|r| r.is_empty()) && block.wrap != Wrap::Normal {
        ranges.pop();
    }
    if ranges.len() > 1 && ranges.last().is_some_and(|r| r.is_empty()) && block.wrap == Wrap::Normal {
        ranges.pop();
    }

    let mut lines = Vec::with_capacity(ranges.len());
    let mut top = 0.;
    let mut max_width: f32 = 0.;
    for range in ranges {
        let line_width = measure(&items, &styles, text, range.start, range.end, hang);
        max_width = max_width.max(line_width);
        // The strut and every inline box on the line, on one baseline: each box's half
        // leading above it floored to a device pixel, the rest below.
        let scale = block.scale.max(1.);
        let half = |lh: f32, a: f32, d: f32| (((lh - (a + d)) / 2.) * scale).floor() / scale;
        let (sa, sd) = strut.metrics;
        let mut above = sa + half(block.line_height, sa, sd);
        let mut below = block.line_height - above;
        // An inline box of the other face (inline code in sans text, or the reverse) is weighed
        // as Chromium's line box weighs it: each font's ascent and descent rounded to a pixel,
        // its half leading exact (in 1/64 px), and only what it reaches past the strut's own box
        // so weighed grows the line (12 px Menlo in 12/16.8 Inter: half a pixel below, not one).
        let unit = |v: f32| (v * 64.).floor() / 64.;
        let exact = |lh: f32, (a, d): (f32, f32)| {
            let lh = unit(lh);
            let up = a + unit((lh - (a + d)) / 2.);
            (up, lh - up)
        };
        let strut_mono = matches!(block.strut.face, Face::Menlo);
        let (strut_up, strut_down) = exact(block.line_height, strut.boxed);
        let (mut other_up, mut other_down) = (0f32, 0f32);
        let mut frags = Vec::new();
        let mut x = 0.;
        let mut last_box = None;
        for (ix, item) in items.iter().enumerate() {
            if item.range.end <= range.start || item.range.start >= range.end {
                continue;
            }
            let a = range.start.max(item.range.start);
            let b = range.end.min(item.range.end);
            let style = &styles[item.style];
            let mut piece = item.x(b) - item.x(a);
            x += item.leading(a);
            if style.boxed.is_some() && last_box != style.box_key() {
                x += style.pad();
            }
            if style.boxed.is_none() {
                last_box = None;
            }
            let lh = style.line_height;
            if item.atom.is_some() {
                // A checkbox sits on the baseline with its margin box.
                above = above.max(item.atom_above);
            } else if style.mono != strut_mono {
                let (up, down) = exact(lh, item.boxed);
                let rise = rise(style);
                other_up = other_up.max(up + rise - strut_up);
                other_down = other_down.max(down - rise - strut_down);
            } else {
                let top = item.ascent + half(lh, item.ascent, item.descent);
                let up = rise(style);
                above = above.max(top + up);
                below = below.max(lh - top - up);
            }
            if &text[a..b] == "\n" {
                piece = 0.;
            }
            if &text[a..b] == "\t" {
                let stop = 8. * item.width();
                piece = if stop > 0. { ((x / stop).floor() + 1.) * stop - x } else { 0. };
            }
            frags.push(Frag { item: ix, range: a..b, x, width: piece });
            x += piece + item.trailing(b);
            if style.boxed.is_some() {
                // The closing padding when the box ends on this line or the next item is not it.
                let next_same = items.get(ix + 1).is_some_and(|n| n.range.start < range.end && styles[n.style].box_key() == style.box_key());
                if !next_same {
                    x += style.pad();
                }
                last_box = style.box_key();
            }
        }
        // Right to left runs in visual order (UBA's L2), the line's end at the paragraph's level.
        if frags.iter().any(|f| items[f.item].level % 2 == 1) {
            let levels: Vec<u8> = frags.iter().map(|f| if text[f.range.clone()].trim().is_empty() && f.range.end == range.end { 0 } else { items[f.item].level }).collect();
            let mut order: Vec<usize> = (0..frags.len()).collect();
            let top_level = *levels.iter().max().unwrap_or(&0);
            for level in (1..=top_level).rev() {
                let mut i = 0;
                while i < order.len() {
                    if levels[order[i]] >= level {
                        let mut j = i;
                        while j < order.len() && levels[order[j]] >= level {
                            j += 1;
                        }
                        order[i..j].reverse();
                        i = j;
                    } else {
                        i += 1;
                    }
                }
            }
            let mut x = 0.;
            let key = |k: usize| styles[items[frags[k].item].style].box_key();
            let padding: Vec<_> = order.iter().map(|&k| key(k)).collect();
            for (pos, &k) in order.iter().enumerate() {
                let style = &styles[items[frags[k].item].style];
                x += items[frags[k].item].leading(frags[k].range.start);
                if style.boxed.is_some() && (pos == 0 || padding[pos - 1] != padding[pos]) { x += style.pad(); }
                frags[k].x = x;
                x += frags[k].width + items[frags[k].item].trailing(frags[k].range.end);
                if style.boxed.is_some() && padding.get(pos + 1) != Some(&padding[pos]) { x += style.pad(); }
            }
        }
        let strut_above = sa + half(block.line_height, sa, sd);
        above = above.max(strut_above + other_up);
        below = below.max(block.line_height - strut_above + other_down);
        let height = above + below;
        let offset = match (block.align, width) {
            (TextAlign::Center, Some(w)) => ((w - line_width) / 2.).max(0.),
            (TextAlign::Right, Some(w)) => (w - line_width).max(0.),
            _ => 0.,
        };
        lines.push(Line { range, top, height, baseline: above, x: offset, width: line_width, frags });
        top += height;
    }
    Paragraph { text: text.to_string(), styles, items, lines, height: top, max_width, links: Vec::new(), reply_links: Vec::new(), base: None }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::timeline::markdown::Inline;

    /// Every character 10 px wide, tracking added; ascent 14, descent 4.
    pub struct Fixed;
    impl Shaper for Fixed {
        type Glyphs = ();
        fn shape(&mut self, text: &str, _: FontSpec, size: f32, tracking: f32) -> Shaped<()> {
            let unit = size / 18. * 10.;
            let mut carets = Vec::new();
            let mut x = 0.;
            for (at, cluster) in text.grapheme_indices(true) {
                carets.push(Caret { at, x });
                x += unit * cluster.chars().count().min(1) as f32 + tracking;
            }
            Shaped { carets, width: x, glyphs: () }
        }
        fn covers(&mut self, face: Face, ch: char) -> bool {
            face != Face::Arial || ch.is_alphabetic()
        }
        fn metrics(&mut self, _: FontSpec, size: f32) -> (f32, f32) {
            (size * 14. / 18., size * 4. / 18.)
        }
    }

    fn block(wrap: Wrap) -> BlockText {
        BlockText { strut: FontSpec { face: Face::Inter, weight: 400, italic: false }, size: 18., line_height: 30., tracking: 0., wrap, align: TextAlign::Left, scale: 2. }
    }
    fn style() -> Style {
        Style { mono: false, weight: 400, italic: false, size: 18., line_height: 30., color: gpui::black(), underline: false, strike: false, boxed: None, mark: Mark::default(), face: None }
    }

    fn lines(text: &str, width: f32, wrap: Wrap) -> Vec<String> {
        let inline = Inline::plain(text);
        let styles = vec![style()];
        let b = block(wrap);
        let items = itemize(&mut Fixed, &inline, &styles, &vec![0; inline.runs.len()], &b);
        let p = lay_out(&inline.text, styles, items, &b, Some(width), (14., 4.));
        p.lines.iter().map(|l| inline.text[l.range.clone()].to_string()).collect()
    }

    #[test]
    fn words_fill_lines_and_spaces_hang() {
        // "aaaa bbbb" is 90 wide; "aaaa " fits 50 with its space hanging.
        assert_eq!(lines("aaaa bbbb cccc", 90., Wrap::Normal), ["aaaa bbbb ", "cccc"]);
        assert_eq!(lines("aaaa bbbb cccc", 40., Wrap::Normal), ["aaaa ", "bbbb ", "cccc"]);
    }

    #[test]
    fn a_word_too_long_breaks_anywhere() {
        assert_eq!(lines("abcdefghij", 40., Wrap::Normal), ["abcd", "efgh", "ij"]);
    }

    #[test]
    fn hard_breaks_end_lines() {
        assert_eq!(lines("one\ntwo", 400., Wrap::Normal), ["one\n", "two"]);
        assert_eq!(lines("a\nb\n", 400., Wrap::Pre), ["a\n", "b\n"]);
    }

    #[test]
    fn a_tab_is_measured_to_the_stop_it_is_drawn_to() {
        let inline = Inline::plain("a\tb\n\tc");
        let styles = vec![style()];
        let b = block(Wrap::PreWrap);
        let items = itemize(&mut Fixed, &inline, &styles, &[0], &b);
        let p = lay_out(&inline.text, styles, items, &b, None, (14., 4.));
        // A space is 10 wide, so the stops are 80 apart: "a" ends at 10, the tab at 80, "b" at 90.
        let ends: Vec<f32> = p.lines.iter().map(|l| l.frags.iter().filter(|f| inline.text[f.range.clone()] != *"\n").map(|f| f.x + f.width).fold(0., f32::max)).collect();
        assert_eq!(ends, [90., 90.]);
        assert_eq!(p.lines.iter().map(|l| l.width).collect::<Vec<_>>(), [90., 90.]);
        assert_eq!(p.max_width, 90.);
        // And it wraps where it is drawn past the width, not where one space would be.
        assert_eq!(lines("a\tbcd", 100., Wrap::PreWrap), ["a\t", "bcd"]);
    }

    #[test]
    fn lines_are_their_line_height() {
        let inline = Inline::plain("aaaa bbbb cccc");
        let styles = vec![style()];
        let b = block(Wrap::Normal);
        let items = itemize(&mut Fixed, &inline, &styles, &[0], &b);
        let p = lay_out(&inline.text, styles, items, &b, Some(40.), (14., 4.));
        assert_eq!(p.lines.iter().map(|l| (l.top, l.height)).collect::<Vec<_>>(), [(0., 30.), (30., 30.), (60., 30.)]);
        assert_eq!(p.lines[0].baseline, 6. + 14.);
    }
}
