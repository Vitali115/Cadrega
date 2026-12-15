//! What the sidebar, the titlebar's tools, the rail and the chat's header are drawn with
//! beyond the kit's theme: the marks of a chat's state, of a pull request, of a Bot at work,
//! the few inks the theme does not carry, and the stylesheets' measures (sidebar.css,
//! chrome.css, bots.css, pull-requests.css), in points. Colours are Flat's in the dark; the
//! kit's theme carries the rest, from the appearance and the style in use.
use crate::kit::fonts::{Tracking, UiFont};
use crate::kit::text::Type;
use gpui::{FontWeight, Hsla, TextRun, Window, font, px};


/// Colours of marks, and inks the theme leaves to their stylesheets: the kit's, through its
/// cascade, so the light theme and the colour themes paint them as the web build does.
pub type Marks = crate::kit::theme::MarkInk;

impl Marks {
    /// Flat in the dark with Cadrega's colours, before the core's appearance is known.
    pub fn dark() -> Self {
        crate::kit::Theme::flat_dark().marks
    }
}

/// The brand's mark: the ▙▚ characters in the system's monospace (`ui-monospace`).
pub const MONO: &str = "Menlo";

/// The window's frame (chrome.css, chromeMotion.ts): the rounded surface's corners.
pub mod frame {
    pub const RADIUS: f32 = 12.;
}

/// The sidebar's own measures (sidebar.css).
pub mod metrics {
    pub const ROW: f32 = 37.;
    pub const LEAD: f32 = 18.;
    pub const SIDE: f32 = 10.;
    /// Little on top: a section's first label is 42 high and brings its own air.
    pub const LIST_TOP: f32 = 3.;
    pub const LIST_BOTTOM: f32 = 12.;
    pub const GROUPS_GAP: f32 = 14.;
    pub const SECTION: f32 = 42.;
    pub const TOP: f32 = 48.;
    pub const BOT_ROW: f32 = 48.;
    pub const BOT_FACE: f32 = 36.;
    pub const TILE_FACE: f32 = 60.;
    /// A pinned Bot's tile: as wide as its name between these, its sides' padding.
    pub const TILE_NARROWEST: f32 = 80.;
    pub const TILE_WIDEST: f32 = 95.;
    pub const TILE_SIDE: f32 = 8.;
    /// From a Bot's name to its Computer's glyph, on the row of a Bot not this Mac's.
    pub const BOT_COMPUTER_GAP: f32 = 5.;
    /// A Bot whose Computer has not said it now: its last reading, dimmed.
    pub const BOT_UNCONFIRMED: f32 = 0.65;

    /// Projects' deck («Il mazzo · misura finale», r9-sidebar/mazzo.css), from the list's own
    /// box: lone chats and forks keep the list's geometry, the original's card overhangs it.
    pub mod deck {
        /// The original's card is this much wider than the list on both sides (`--s`): the widest
        /// thing in the list, 6 from the sidebar's edge, its insides 4 further in, so its state
        /// column and title stay on the list's (17, 37) and its end on the list's thread (11).
        pub const OVERHANG: f32 = 4.;
        /// From a card's left edge to its state column (`--pad`): the mark's axis at 17.
        pub const PAD: f32 = 8.;
        /// From a card's right edge to the ink of its last sign (`--fr-margin`): 11, the left
        /// margin the eye sees from the mark's first dots (17 − 6.25 = 10.75).
        pub const MARGIN: f32 = 11.;
        /// A fork's card starts this far behind the card above it (`--tuck`).
        pub const TUCK: f32 = 8.;
        /// A closed deck's edge as it shows: 1 of seam, 1 of light, 3 of card (`--step`).
        pub const STEP: f32 = 5.;
        /// Every card's and edge's corners.
        pub const RADIUS: f32 = 8.;
        /// The seam where a card comes out from under another, and the light on the original's
        /// top edge and each edge's lip: one pixel each.
        pub const LINE: f32 = 1.;
        /// The original's light stops this far from each corner, before the curve (toni.css).
        pub const LIGHT_IN: f32 = 8.;
        /// A family's air above and below it (`.fam`: 2 and 3).
        pub const ABOVE: f32 = 2.;
        pub const BELOW: f32 = 3.;
        /// Where a closed deck is pressed: its edges and this much beyond them (`.deck-hit`).
        pub const HIT_AIR: f32 = 3.;
    }

    /// Activity (r9-sidebar/activity.css): one row for the whole view, two lines.
    pub mod activity {
        /// Every row: a row (37) and the second line's leading (19).
        pub const ROW: f32 = 56.;
        /// The first line's top, as in a 37 row: the title's axis is 18.5 in both views, so
        /// switching Projects ⇄ Activity moves nothing on the title's line.
        pub const TOP: f32 = 7.5;
        /// The second line's top (7.5 + 22), its axis 39.
        pub const TWO: f32 = 29.5;
        pub const TWO_H: f32 = 19.;
        /// The provider's mark under the state column: 13 to its ink, on the second line's axis.
        pub const PROVIDER: f32 = 13.;
        /// The project's name takes at most this share of the second line.
        pub const NAME_MAX: f32 = 0.45;
    }

    /// The titles' column from a row's left edge: the state column (8 + 18), its margin, the gap.
    pub const TITLE_X: f32 = 8. + LEAD + 3. + 8.;

    /// A row's end (r9-sidebar/fine-riga.css), every glyph at its ink.
    pub mod end {
        /// Between two signs, and from the title to the first (`--fr-gap`).
        pub const GAP: f32 = 10.;
        /// Inside a sign: a pull request's number and glyph, Orchestra's square and number, a
        /// family's number and chevron (`--fr-gap-in`).
        pub const GAP_IN: f32 = 4.;
        /// A title is not cut below this before the end gives way (`--fr-title-min`).
        pub const TITLE_MIN: f32 = 96.;
        /// The pull request's glyph (`--fr-pr-h`), Orchestra's square (`--fr-orch`), the
        /// Computer 14 wide (`--fr-mac-w`: 12.6 tall at its ink, 17.5 of 19.5), the chevron.
        pub const PR_H: f32 = 13.;
        pub const ORCH: f32 = 12.;
        pub const MAC_H: f32 = 14. * 17.5 / 19.5;
        pub const CHEVRON_H: f32 = 10.;
        /// The room of a Computer's name's initial beside its glyph (computer_mark.rs LOOK).
        pub const INITIAL: f32 = 8.;
        /// The pointer's button, the row's «⋯» (28, a glyph of 17): its air (28 − 17) / 2 goes
        /// into the gaps, so its glyph stands at `GAP` (`--fr-act-air`).
        pub const ACTION_AIR: f32 = 5.5;
        pub const ACTIONS: f32 = 28. - 2. * ACTION_AIR;
    }

    /// «Per dopo» (sidebar.css `--sb-later-*`): the bookmark as tall as its ink at a row's end and
    /// in the switch's third button (`--sb-later-h`), the switch's amber dot (`--sb-later-dot`)
    /// and its air after the count's ink (`--sb-later-dot-gap`).
    pub mod later {
        pub const H: f32 = 12.;
        pub const DOT: f32 = 5.;
        pub const DOT_GAP: f32 = 3.;
        /// The empty view's line from the header above it (`.sb-later-empty`'s top padding).
        pub const EMPTY_TOP: f32 = 8.;
    }
}

/// The rail's squares (chrome.css: 43 on a 53 pitch from 10 px under the titlebar).
pub mod rail {
    pub const PITCH: f32 = 53.;
    pub const TOP: f32 = 10.;
    pub const SQUARE: f32 = 43.;
    pub const LEFT: f32 = 10.5;
    pub const RADIUS: f32 = 10.5;
    /// The face's box (`.cc-av`), and the face in it (BotFace's 36).
    pub const FACE: f32 = 44.;
    pub const FACE_SIZE: f32 = 36.;
}

/// Hover cards (chrome.css `.cc-hc`, `.cc-bc`).
pub mod cards {
    pub const WIDTH: f32 = 384.;
    /// A chapter's card beside a chat's ruler (timeline/chapters.rs).
    pub const CHAPTER_WIDTH: f32 = 340.;
    pub const BOT_WIDTH: f32 = 262.;
    pub const PAD: f32 = 5.;
    pub const ROW: f32 = 31.;
    pub const TITLE_ROW: f32 = 36.;
    pub const SEPARATOR: f32 = 10.;
    /// How far a card reaches back over the sidebar.
    pub const OVERLAP: f32 = 7.;
    /// A card waits this long on a row (the rail's Bots: 300).
    pub const DELAY_MS: u64 = 350;
    /// Leaving a row hides its card after this, unless the pointer went onto it.
    pub const HIDE_MS: u64 = 140;
    /// Once one has shown, the next comes at once for this long.
    pub const QUICK_MS: u64 = 400;
}

/// How wide `text` is set as `kind` says, for what is sized before it is drawn (a menu, a card).
pub fn text_width(window: &Window, text: &str, kind: Type, ui: UiFont) -> f32 {
    if text.is_empty() {
        return 0.;
    }
    let mut f = font(ui.family(kind.tracking));
    f.weight = kind.weight;
    f.fallbacks = ui.fallbacks();
    let run = TextRun { len: text.len(), font: f, color: Hsla::default(), background_color: None, underline: None, strikethrough: None };
    f32::from(window.text_system().shape_line(text.to_string().into(), px(kind.size), &[run], None).width)
}

/// `text` set as `kind` says, cut with an ellipsis to `width`: for a box sized by its text, whose
/// width the text's own truncation never learns (GPUI keeps the first measure of a line that does
/// not wrap, taken before any width is known: a tile's name was cut mid-letter).
pub fn cut_to(cx: &gpui::App, text: &str, kind: Type, ui: UiFont, width: f32) -> gpui::SharedString {
    let mut f = font(ui.family(kind.tracking));
    f.weight = kind.weight;
    f.fallbacks = ui.fallbacks();
    let mut runs = vec![TextRun { len: text.len(), font: f.clone(), color: Hsla::default(), background_color: None, underline: None, strikethrough: None }];
    cx.text_system().line_wrapper(f, px(kind.size)).truncate_line(text.to_string().into(), px(width), "…", &mut runs)
}

/// A kind of text at another size or weight, as some places set it.
pub const fn kind(size: f32, line: f32, weight: f32, tracking: Tracking) -> Type {
    Type { size, line, weight: FontWeight(weight), tracking }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_too_wide_for_its_box_ends_with_an_ellipsis_and_fits() {
        let app = gpui::TestAppContext::single();
        app.update(|cx| {
            let kind = kind(14., 18., 400., Tracking::Normal);
            let ui = UiFont::default();
            let width = metrics::TILE_WIDEST - 2. * metrics::TILE_SIDE;
            let long = cut_to(cx, "Segretario & Memorio", kind, ui, width);
            assert!(long.ends_with('…') && long.len() < "Segretario & Memorio".len(), "{long}");
            // What it was cut to fits: cut again, it is left as it is.
            assert_eq!(cut_to(cx, &long, kind, ui, width), long);
            // A name that fits is left whole.
            assert_eq!(cut_to(cx, "Cleaner", kind, ui, width).as_ref(), "Cleaner");
        });
    }
}
