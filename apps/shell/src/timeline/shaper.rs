//! The timeline's text shaped by GPUI's text system (CoreText on a Mac), with the
//! families the web build names and the fonts of `fonts.rs`. A run is shaped once as a
//! line; its clusters' places, the body's tracking added after each, are what the
//! line breaker measures, and its glyphs what the painter draws.
use super::text::{Caret, Face, FontSpec, Shaped, Shaper};
use gpui::{Font, FontFallbacks, FontFeatures, FontId, FontStyle, FontWeight, GlyphId, SharedString, TextRun, WindowTextSystem, px};
use std::collections::HashMap;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

/// A glyph to paint: its font, where its origin is on the baseline from the run's start.
#[derive(Clone, Copy, Debug)]
pub struct Glyph {
    pub font: FontId,
    pub id: GlyphId,
    pub x: f32,
    pub y: f32,
    /// The byte (in the run's text) of the character it draws.
    pub index: usize,
    pub emoji: bool,
}

/// A run's glyphs, and whether it runs right to left.
#[derive(Clone, Debug, Default)]
pub struct Glyphs(pub Arc<Vec<Glyph>>, pub bool);

/// A run shaped before, with what it was shaped from.
struct Kept {
    text: Box<str>,
    spec: FontSpec,
    size: u32,
    tracking: u32,
    shaped: Shaped<Glyphs>,
}

impl Kept {
    fn bytes(&self) -> usize {
        96 + self.text.len() + self.shaped.carets.len() * std::mem::size_of::<Caret>() + self.shaped.glyphs.0.len() * std::mem::size_of::<Glyph>()
    }
}

/// The runs shaped lately, by their text, font, size and tracking. A block laid out again
/// at another width (the window resized, a panel opened beside the chat) has the same runs
/// to shape: only where its lines break changes. Shaped again by Core Text at every width,
/// they were more than half of what a resize of an open chat cost (measured 2026-11-12).
/// Two ages, as GPUI keeps its lines of two frames: a run asked for again moves to the
/// young one, and once the young one is full the old one is let go.
#[derive(Default)]
struct Memo {
    young: HashMap<u64, Kept>,
    old: HashMap<u64, Kept>,
    bytes: usize,
}

/// What the young age may hold before the old one is let go (so twice this at most).
const MEMO_BYTES: usize = 6 * 1024 * 1024;

impl Memo {
    fn key(text: &str, spec: FontSpec, size: u32, tracking: u32) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (text, spec, size, tracking).hash(&mut hasher);
        hasher.finish()
    }

    fn get(&mut self, key: u64, text: &str, spec: FontSpec, size: u32, tracking: u32) -> Option<Shaped<Glyphs>> {
        let same = |k: &Kept| k.spec == spec && k.size == size && k.tracking == tracking && &*k.text == text;
        if let Some(kept) = self.young.get(&key) {
            return same(kept).then(|| kept.shaped.clone());
        }
        let kept = self.old.remove(&key)?;
        if !same(&kept) {
            return None;
        }
        let shaped = kept.shaped.clone();
        self.put(key, kept);
        Some(shaped)
    }

    fn put(&mut self, key: u64, kept: Kept) {
        if self.bytes > MEMO_BYTES {
            self.old = std::mem::take(&mut self.young);
            self.bytes = 0;
        }
        self.bytes += kept.bytes();
        if let Some(replaced) = self.young.insert(key, kept) {
            self.bytes = self.bytes.saturating_sub(replaced.bytes());
        }
    }
}

pub struct GpuiShaper {
    text: Arc<WindowTextSystem>,
    covers: HashMap<(Face, char), bool>,
    fonts: HashMap<FontSpec, Font>,
    memo: Memo,
    /// What shaping cost, for the measurements.
    pub shaped: usize,
    /// Device pixels per CSS pixel: Chromium rounds a font's ascent and descent in them.
    pub scale: f32,
}

pub fn family(face: Face) -> &'static str {
    match face {
        Face::Inter => "Inter",
        Face::InterExt => "Inter Ext",
        Face::System | Face::Fallback => ".SystemUIFont",
        Face::Arial => "Arial",
        Face::Menlo => "Menlo",
        Face::Hiragino => "Hiragino Sans",
        Face::PingFang => "PingFang SC",
        Face::Gothic => "Apple SD Gothic Neo",
        // The work log's (marked).
        Face::InterTnum => "Inter",
        Face::Symbols => "Apple Symbols",
    }
}

impl GpuiShaper {
    pub fn new(text: Arc<WindowTextSystem>) -> Self {
        GpuiShaper { text, covers: HashMap::new(), fonts: HashMap::new(), memo: Memo::default(), shaped: 0, scale: 2. }
    }

    pub fn text(&self) -> Arc<WindowTextSystem> {
        self.text.clone()
    }

    pub fn font(&mut self, spec: FontSpec) -> Font {
        self.fonts
            .entry(spec)
            .or_insert_with(|| Font {
                family: SharedString::new_static(family(spec.face)),
                // `::marker`'s `font-variant-numeric: tabular-nums` is the marker's own; the
                // text keeps the font's defaults, as Chromium's does.
                // The work log's tabular digits (marked).
                features: if spec.face == Face::InterTnum { FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])) } else { FontFeatures::default() },
                fallbacks: None::<FontFallbacks>,
                weight: FontWeight(spec.weight as f32),
                style: if spec.italic { FontStyle::Italic } else { FontStyle::Normal },
            })
            .clone()
    }

    pub fn font_id(&mut self, spec: FontSpec) -> FontId {
        let font = self.font(spec);
        self.text.resolve_font(&font)
    }
}

impl GpuiShaper {
    /// The run shaped by the text system, whatever was shaped before.
    fn shape_now(&mut self, text: &str, spec: FontSpec, size: f32, tracking: f32) -> Shaped<Glyphs> {
        self.shaped += 1;
        let font = self.font(spec);
        let run = TextRun { len: text.len(), font, color: gpui::black(), background_color: None, underline: None, strikethrough: None };
        let layout = self.text.layout_line(text, px(size), &[run], None);
        if std::env::var_os("CADREGA_TIMELINE_FONTS").is_some() {
            let names: Vec<String> = layout.runs.iter().map(|r| self.text.get_font_for_id(r.font_id).map(|f| format!("{} {:?}", f.family, f.weight)).unwrap_or_default()).collect();
            eprintln!("shape {:?} {spec:?} {size}: {} wide, {names:?}", text, f32::from(layout.width));
        }
        // Clusters in logical order, and each one's advance: the sum of its glyphs', a glyph's
        // being the distance to the next one along the line (CoreText gives them in visual
        // order, right to left text reversed).
        let clusters: Vec<usize> = text.grapheme_indices(true).map(|(i, _)| i).collect();
        let n = clusters.len();
        let cluster_of = |index: usize| clusters.partition_point(|&c| c <= index).saturating_sub(1);
        let width: f32 = layout.width.into();
        let mut glyphs = Vec::new();
        for run in &layout.runs {
            let emoji = run.glyphs.first().is_some_and(|g| g.is_emoji);
            for g in &run.glyphs {
                glyphs.push(Glyph { font: run.font_id, id: g.id, x: g.position.x.into(), y: g.position.y.into(), index: g.index, emoji: emoji || g.is_emoji });
            }
        }
        let rtl = glyphs.len() > 1 && glyphs.first().map(|g| g.index) > glyphs.last().map(|g| g.index);
        // Chromium spaces no cursive script: Arabic keeps its joins.
        let tracking = if text.chars().any(|c| matches!(c as u32, 0x0600..=0x06FF | 0x0750..=0x077F | 0x08A0..=0x08FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF)) { 0. } else { tracking };
        // Apple Color Emoji: CoreText's line adds the font's own tracking (24 at 18 px);
        // Chromium's shaping does not, and every emoji is one em.
        let all_emoji = !glyphs.is_empty() && glyphs.iter().all(|g| g.emoji);
        let mut advance = vec![0f32; n];
        let mut first_x = vec![f32::INFINITY; n];
        for i in 0..glyphs.len() {
            let k = cluster_of(glyphs[i].index);
            let next = glyphs.get(i + 1).map_or(width, |g| g.x);
            advance[k] += next - glyphs[i].x;
            first_x[k] = first_x[k].min(glyphs[i].x);
        }
        if all_emoji {
            advance.iter_mut().for_each(|a| *a = size);
        }
        // PingFang SC: Chromium measures every ideograph 18.34375 px at 18 px, CoreText 18
        // (its line and the font's advances agree). Not explained by the font's tables; read
        // in the page (one ideograph, ten, a phrase, with and without tracking: 1.9% each
        // time) and applied as measured.
        if spec.face == Face::PingFang {
            let font = glyphs.first().map(|g| g.font);
            for (k, &at) in clusters.iter().enumerate() {
                if let (Some(font), Some(ch)) = (font, text[at..].chars().next())
                    && let Ok(a) = self.text.advance(font, px(size), ch)
                {
                    advance[k] = f32::from(a.width) * (18.34375 / 18.);
                }
            }
        }
        // Logical carets: what came before, with the tracking after each cluster.
        let mut carets = Vec::with_capacity(n);
        let mut x = 0.;
        for (k, &at) in clusters.iter().enumerate() {
            carets.push(Caret { at, x });
            x += advance[k] + tracking;
        }
        // Where each glyph is painted from the run's left: right to left runs put the
        // logically first cluster rightmost.
        let mut left = vec![0f32; n];
        let mut acc = 0.;
        let order: Vec<usize> = if rtl { (0..n).rev().collect() } else { (0..n).collect() };
        for &k in &order {
            left[k] = acc;
            acc += advance[k] + tracking;
        }
        for g in &mut glyphs {
            let k = cluster_of(g.index);
            let within = if first_x[k].is_finite() { g.x - first_x[k] } else { 0. };
            g.x = left[k] + within;
        }
        Shaped { carets, width: x, glyphs: Glyphs(Arc::new(glyphs), rtl) }
    }
}

impl Shaper for GpuiShaper {
    type Glyphs = Glyphs;

    fn shape(&mut self, text: &str, spec: FontSpec, size: f32, tracking: f32) -> Shaped<Glyphs> {
        let (size_bits, tracking_bits) = (size.to_bits(), tracking.to_bits());
        let key = Memo::key(text, spec, size_bits, tracking_bits);
        if let Some(shaped) = self.memo.get(key, text, spec, size_bits, tracking_bits) {
            return shaped;
        }
        let shaped = self.shape_now(text, spec, size, tracking);
        self.memo.put(key, Kept { text: text.into(), spec, size: size_bits, tracking: tracking_bits, shaped: shaped.clone() });
        shaped
    }

    fn covers(&mut self, face: Face, ch: char) -> bool {
        if let Some(&known) = self.covers.get(&(face, ch)) {
            return known;
        }
        let id = self.font_id(FontSpec { face, weight: 400, italic: false });
        let has = self.text.advance(id, px(16.), ch).is_ok();
        self.covers.insert((face, ch), has);
        has
    }

    fn scale(&self) -> f32 {
        self.scale
    }

    fn metrics(&mut self, spec: FontSpec, size: f32) -> (f32, f32) {
        let id = self.font_id(spec);
        let ascent: f32 = self.text.ascent(id, px(size)).into();
        let descent: f32 = self.text.descent(id, px(size)).into();
        // Chromium's, as the corpus's baselines show them across six fonts and sizes: the
        // ascent rounded to a pixel, the content's height (ascent and descent) to a device
        // pixel, the descent what is left (Inter at 18: 17 and 5, the baseline 21 into a
        // 30 px line). The half-leading's flooring is the line's (text.rs).
        let s = self.scale.max(1.);
        let a = ascent.round();
        let h = ((ascent + descent.abs()) * s).round() / s;
        (a, h - a)
    }

    fn box_metrics(&mut self, spec: FontSpec, size: f32) -> (f32, f32) {
        let id = self.font_id(spec);
        let ascent: f32 = self.text.ascent(id, px(size)).into();
        let descent: f32 = self.text.descent(id, px(size)).into();
        (ascent.round(), descent.abs().round())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: FontSpec = FontSpec { face: Face::Inter, weight: 400, italic: false };

    fn kept(text: &str, size: f32, width: f32) -> (u64, Kept) {
        let (size, tracking) = (size.to_bits(), 0f32.to_bits());
        (Memo::key(text, SPEC, size, tracking), Kept { text: text.into(), spec: SPEC, size, tracking, shaped: Shaped { carets: Vec::new(), width, glyphs: Glyphs::default() } })
    }

    fn found(memo: &mut Memo, text: &str, size: f32) -> Option<f32> {
        let (size, tracking) = (size.to_bits(), 0f32.to_bits());
        memo.get(Memo::key(text, SPEC, size, tracking), text, SPEC, size, tracking).map(|s| s.width)
    }

    #[test]
    fn a_run_is_found_only_by_all_it_was_shaped_from() {
        let mut memo = Memo::default();
        let (key, run) = kept("ciao", 15., 31.);
        memo.put(key, run);
        assert_eq!(found(&mut memo, "ciao", 15.), Some(31.));
        assert_eq!(found(&mut memo, "ciao", 13.), None, "another size is another run");
        assert_eq!(found(&mut memo, "cia", 15.), None);
        // Two texts under one key (a collision of the hash): never the other's glyphs.
        assert!(memo.get(key, "altro", SPEC, 15f32.to_bits(), 0f32.to_bits()).is_none());
        // Shaped again, the newer run takes the place and is not counted twice.
        let before = memo.bytes;
        let (key, run) = kept("ciao", 15., 32.);
        memo.put(key, run);
        assert_eq!(found(&mut memo, "ciao", 15.), Some(32.));
        assert_eq!(memo.bytes, before);
    }

    #[test]
    fn a_run_asked_for_again_is_kept_and_one_never_asked_for_is_let_go() {
        let mut memo = Memo::default();
        for (text, width) in [("kept", 1.), ("forgotten", 2.)] {
            let (key, run) = kept(text, 15., width);
            memo.put(key, run);
        }
        let big = "x".repeat(MEMO_BYTES / 2);
        // The young age fills: the two runs grow old with it.
        let mut n = 0;
        let mut fill = |memo: &mut Memo| {
            for _ in 0..3 {
                n += 1;
                let (key, run) = kept(&format!("{n}{big}"), 15., 0.);
                memo.put(key, run);
            }
        };
        fill(&mut memo);
        assert!(memo.young.len() < 5 && !memo.old.is_empty(), "the old age holds what the young one held");
        assert_eq!(found(&mut memo, "kept", 15.), Some(1.), "asked for again, it is young again");
        fill(&mut memo);
        assert_eq!(found(&mut memo, "kept", 15.), Some(1.));
        assert_eq!(found(&mut memo, "forgotten", 15.), None, "two ages without being asked for");
        assert!(memo.bytes <= 2 * MEMO_BYTES && memo.young.len() + memo.old.len() <= 8, "what is kept is bounded");
    }
}
