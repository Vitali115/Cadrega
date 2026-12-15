use super::*;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone)]
pub(super) struct Row {
    pub start: usize,
    pub line: ShapedLine,
    // Caret stops, including the end even when multiple glyphs form one grapheme.
    stops: Vec<usize>,
}
impl Row {
    pub fn end(&self) -> usize {
        self.start + self.line.text.len()
    }
    pub fn x(&self, index: usize) -> Pixels {
        self.line
            .x_for_index(index.saturating_sub(self.start).min(self.line.text.len()))
    }
    pub fn index(&self, x: Pixels) -> usize {
        let i = self
            .stops
            .partition_point(|i| self.line.x_for_index(*i) < x);
        let right = self.stops[i.min(self.stops.len() - 1)];
        let left = self.stops[i.saturating_sub(1)];
        self.start
            + if x - self.line.x_for_index(left) < self.line.x_for_index(right) - x {
                left
            } else {
                right
            }
    }
}

/// The rows of each paragraph the field shows, kept between edits: a keystroke shapes again only
/// the paragraph it changed (CoreText's shaping, its graphemes, its line breaks), the others are
/// taken back as they were, moved to where they now start. Kept per metrics (the wrap width, the
/// font's size, its run: face and colour); any of them changed, all of it is shaped again.
#[derive(Default)]
pub(super) struct Shapes {
    metrics: Option<(u32, u32, u64)>,
    /// Each paragraph's rows, their starts from the paragraph's own: only those of the text shaped
    /// last, so it never holds more than the field's own text.
    paragraphs: HashMap<String, Vec<Row>>,
    /// How many paragraphs were shaped (not taken back), for the tests.
    pub shaped: usize,
}

impl Shapes {
    pub fn clear(&mut self) {
        self.metrics = None;
        self.paragraphs.clear();
    }
}

fn metrics(width: Pixels, font_size: Pixels, run: &TextRun) -> (u32, u32, u64) {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    run.font.hash(&mut h);
    run.color.hash(&mut h);
    run.underline.hash(&mut h);
    run.background_color.hash(&mut h);
    run.strikethrough.hash(&mut h);
    (f32::from(width).to_bits(), f32::from(font_size).to_bits(), h.finish())
}

/// `shape`, with each paragraph not changed since the last call taken from `cache`.
pub(super) fn shape_cached(
    cache: &mut Shapes,
    text: &str,
    width: Pixels,
    font_size: Pixels,
    run: TextRun,
    system: &WindowTextSystem,
) -> Vec<Row> {
    let key = metrics(width, font_size, &run);
    if cache.metrics != Some(key) {
        cache.paragraphs.clear();
        cache.metrics = Some(key);
    }
    let mut kept: HashMap<String, Vec<Row>> = HashMap::with_capacity(cache.paragraphs.len().max(1));
    let mut rows = Vec::new();
    let mut base = 0;
    for paragraph in text.split('\n') {
        let local = match cache.paragraphs.remove(paragraph) {
            Some(local) => local,
            None => match kept.get(paragraph) {
                Some(local) => local.clone(),
                None => {
                    cache.shaped += 1;
                    shape_paragraph(paragraph, width, font_size, &run, system)
                }
            },
        };
        rows.extend(local.iter().map(|r| Row { start: r.start + base, ..r.clone() }));
        kept.entry(paragraph.to_owned()).or_insert(local);
        base += paragraph.len() + 1;
    }
    cache.paragraphs = kept;
    rows
}

#[allow(dead_code)]
pub(super) fn shape(
    text: &str,
    width: Pixels,
    font_size: Pixels,
    run: TextRun,
    system: &WindowTextSystem,
) -> Vec<Row> {
    let mut rows = Vec::new();
    let mut base = 0;
    for paragraph in text.split('\n') {
        rows.extend(
            shape_paragraph(paragraph, width, font_size, &run, system)
                .into_iter()
                .map(|r| Row { start: r.start + base, ..r }),
        );
        base += paragraph.len() + 1;
    }
    rows
}

/// One paragraph's rows, their starts from the paragraph's own.
fn shape_paragraph(
    paragraph: &str,
    width: Pixels,
    font_size: Pixels,
    run: &TextRun,
    system: &WindowTextSystem,
) -> Vec<Row> {
    let mut rows = Vec::new();
    let base = 0;
    {
        let line = |s: &str| {
            system.shape_line(
                s.to_owned().into(),
                font_size,
                &[TextRun {
                    len: s.len(),
                    ..run.clone()
                }],
                None,
            )
        };
        let whole = line(paragraph);
        let mut stops: Vec<_> = paragraph.grapheme_indices(true).map(|(i, _)| i).collect();
        stops.push(paragraph.len());
        // GPUI's x_for_index scans glyphs from the beginning. Read the
        // paragraph once before binary-searching each visual line break.
        let mut glyphs = whole.runs.iter().flat_map(|run| &run.glyphs).peekable();
        let advances: Vec<_> = stops
            .iter()
            .map(|stop| {
                while glyphs.peek().is_some_and(|glyph| glyph.index < *stop) {
                    glyphs.next();
                }
                glyphs.peek().map_or(whole.width, |glyph| glyph.position.x)
            })
            .collect();
        let breaks: Vec<_> = unicode_linebreak::linebreaks(paragraph)
            .map(|(i, _)| i)
            .collect();
        let mut first = 0;
        loop {
            let start = stops[first];
            let x = advances[first];
            let fits = advances[first..].partition_point(|advance| *advance - x <= width);
            let mut last = (first + fits.saturating_sub(1).max(1)).min(stops.len() - 1);
            // Spaces after the last word that fits hang at the row's end (`white-space:
            // pre-wrap`): a wrapped row never starts with the space that ended the one before.
            while last < stops.len() - 1 && paragraph[stops[last]..stops[last + 1]].chars().all(|c| c.is_whitespace()) {
                last += 1;
            }
            if last < stops.len() - 1 {
                let b = breaks.partition_point(|i| *i <= stops[last]);
                if b > 0 && breaks[b - 1] > start {
                    if let Ok(i) = stops.binary_search(&breaks[b - 1]) {
                        last = i;
                    }
                }
            }
            let end = stops[last];
            let shaped = if start == 0 && end == paragraph.len() {
                whole.clone()
            } else {
                line(&paragraph[start..end])
            };
            rows.push(Row {
                start: base + start,
                line: shaped,
                stops: stops[first..=last].iter().map(|i| i - start).collect(),
            });
            if end == paragraph.len() {
                break;
            }
            first = last;
        }
    }
    rows
}
