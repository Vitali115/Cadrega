//! The chrome's text, as the stylesheets set it: size, line height, weight, and where it
//! is tracked (which picks the family, fonts.rs). Colours come from the theme.
use super::fonts::{Tracking, UiFont};
use gpui::{FontWeight, Styled, px};

/// One kind of text.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Type {
    pub size: f32,
    pub line: f32,
    pub weight: FontWeight,
    pub tracking: Tracking,
}

const fn kind(size: f32, line: f32, weight: f32, tracking: Tracking) -> Type {
    Type { size, line, weight: FontWeight(weight), tracking }
}

impl Type {
    /// The same text on another line height.
    pub const fn line(self, line: f32) -> Type {
        Type { line, ..self }
    }

    /// A sidebar row (`#sidebar`, `.sb-title`: 400 16px, rows of 22).
    pub const ROW: Type = kind(16., 22., 400., Tracking::Normal);
    /// A section's label (`.sb-section-label`).
    pub const SECTION: Type = kind(15., 21., 400., Tracking::Normal);
    /// A row's second line and counts (`.sb-thread-meta`).
    pub const META: Type = kind(13., 19., 400., Tracking::Normal);
    /// A shortcut's keys (`.sb-kbd-group kbd`).
    pub const KEY: Type = kind(13., 17.875, 500., Tracking::Normal);
    /// The sidebar's footer button (`.sb-connect`).
    pub const FOOTER: Type = kind(12.5, 17.5, 500., Tracking::Normal);
    /// Menus and tips (`.cx-menu`, `.tip`: 15px/20px).
    pub const MENU: Type = kind(15., 20., 400., Tracking::Body);
    /// A tab's title (`.tool-tab`).
    pub const TAB: Type = kind(15., 21., 400., Tracking::Body);
    /// A hover card's title (`.cc-hc-title`).
    pub const CARD_TITLE: Type = kind(16., 20., 500., Tracking::Body);
    /// Running text outside the sidebar (`body`: 16px/1.4).
    pub const BODY: Type = kind(16., 22.4, 400., Tracking::Body);
    /// The name in the titlebar (`.cc-brand`: 600 18px at optical size 32).
    pub const BRAND: Type = kind(18., 22., 600., Tracking::Display);
}

/// The size of text an animation scales (the Panoramica's windows' headers, at the windows'
/// scale, `Shell::pano_moving`): on quarter points while it moves, exact once it rests. Every size text is drawn at
/// is glyphs the window rasterizes and keeps for good: drawn at the scale of each frame of a zoom,
/// the atlas grew by a megabyte every few seconds of moving (docs/shell.md, «Quanto costa»).
/// At rest the text is the main line's to the pixel.
pub fn moving_text(size: f32, moving: bool) -> f32 {
    if moving { (size * 4.).round() / 4. } else { size }
}

/// Sets an element's text as `Type` says, in the interface font.
pub trait Typeset: Styled + Sized {
    fn typeset(mut self, kind: Type, font: UiFont) -> Self {
        self.text_style().get_or_insert_with(Default::default).font_fallbacks = font.fallbacks();
        self.font_family(font.family(kind.tracking)).text_size(px(kind.size)).line_height(px(kind.line)).font_weight(kind.weight)
    }
}
impl<E: Styled> Typeset for E {}

#[cfg(test)]
mod moving_text_tests {
    use super::moving_text;

    #[test]
    fn text_at_rest_keeps_its_exact_size_at_every_zoom_and_scale() {
        // GPT-6 Astra's review (review-tests/run-raster-pixels.py): text at rest is the main
        // line's to the pixel, at the app's zoom (each step 1.2×) and on any screen. Its size is
        // what it was, bit for bit, so CoreText draws the same pixels; GPUI rasterizes as it did.
        for step in -3..=3 {
            let zoom = 1.2f32.powi(step);
            for screen in [1., 2.] {
                for size in [12.5, 13., 14., 15., 18.] {
                    let k = zoom * screen * 0.4213;
                    assert_eq!(moving_text(size * k, false).to_bits(), (size * k).to_bits());
                }
            }
        }
    }

    #[test]
    fn text_a_zoom_moves_is_drawn_at_a_few_sizes() {
        // The Panoramica opening: its windows from a third to their full scale over 120 frames.
        let mut sizes = std::collections::BTreeSet::new();
        for frame in 0..=120 {
            let k = 0.3 + 0.7 * frame as f32 / 120.;
            sizes.insert((moving_text(14. * k, true) * 100.) as i32);
        }
        assert!(sizes.len() <= 40, "{} sizes", sizes.len());
    }
}
