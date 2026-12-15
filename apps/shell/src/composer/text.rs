//! The text the footer measures before it draws: a font size and weight, and how wide a
//! string is in it. `measure` (layout.rs) takes widths from here only, so the same geometry
//! comes out of the window's text system and out of the tests' fixed advance.
use crate::kit::fonts::{Tracking, UiFont};
use gpui::{FontWeight, Hsla, TextRun, Window, font, px};
use std::cell::RefCell;
use std::collections::HashMap;

/// One kind of the footer's text: its size and weight in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TextSpec {
    pub size: f32,
    pub weight: f32,
}

impl TextSpec {
    pub const fn new(size: f32, weight: f32) -> Self {
        TextSpec { size, weight }
    }
    fn key(self) -> (u32, u32) {
        (self.size.to_bits(), self.weight.to_bits())
    }
}

/// How wide strings are. Built from the window (`from_window`), or from a fixed advance per
/// character for the tests (`fixed`); widths are memoised per frame of use.
pub struct TextMetrics<'a> {
    width: Box<dyn Fn(&str, TextSpec) -> f32 + 'a>,
    seen: RefCell<HashMap<(String, (u32, u32)), f32>>,
}

impl<'a> TextMetrics<'a> {
    pub fn new(width: impl Fn(&str, TextSpec) -> f32 + 'a) -> Self {
        TextMetrics { width: Box::new(width), seen: RefCell::new(HashMap::new()) }
    }

    /// The width of `text` set in `spec`, in CSS pixels.
    pub fn width(&self, text: &str, spec: TextSpec) -> f32 {
        if text.is_empty() {
            return 0.;
        }
        let key = (text.to_string(), spec.key());
        if let Some(w) = self.seen.borrow().get(&key) {
            return *w;
        }
        let w = (self.width)(text, spec);
        self.seen.borrow_mut().insert(key, w);
        w
    }

    /// The window's own measure, in the interface font (Inter, as the renderer draws it).
    pub fn from_window(window: &'a Window, ui: UiFont) -> Self {
        Self::new(move |text, spec| {
            let mut f = font(ui.family(Tracking::Body));
            f.weight = FontWeight(spec.weight);
            f.fallbacks = ui.fallbacks();
            let run = TextRun { len: text.len(), font: f, color: Hsla::default(), background_color: None, underline: None, strikethrough: None };
            f32::from(window.text_system().shape_line(text.to_string().into(), px(spec.size), &[run], None).width)
        })
    }

    /// `per_px` of the font size for every character: 16 px Inter averages ~8.4 px (0.525),
    /// the measure modelFit.test.tsx lays its rows out with.
    pub fn fixed(per_px: f32) -> TextMetrics<'static> {
        TextMetrics::new(move |text: &str, spec: TextSpec| text.chars().count() as f32 * spec.size * per_px)
    }
}
