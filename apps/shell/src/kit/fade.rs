//! Text that fades into the end of its box, as the stylesheets mask it (`.sb-marquee`, and
//! chrome.css's mask that gives a row's title way to its actions under the pointer). Over a
//! ground of one colour the chrome paints the fade over the text in that colour, which is the
//! mask exactly. Over glass there is no one colour: the ground is the window's material, and
//! a fade painted in the card's colour shows as a dark square at the row's end. GPUI has no
//! masks, so there the text itself fades: each glyph drawn at the opacity the mask has at its
//! middle, which over a few glyphs reads as the mask does.
use super::fonts::UiFont;
use super::text::Type;
use gpui::{App, Bounds, Hsla, IntoElement, Pixels, SharedString, Styled, TextRun, Window, canvas, font, point, px};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

/// Where text is gone: `gone` points before an end, after fading over `over` points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fade {
    pub gone: f32,
    pub over: f32,
}

impl Fade {
    /// The opacity at `x` for a box ending at `end`.
    pub fn at(self, x: f32, end: f32) -> f32 {
        ((end - self.gone - x) / self.over.max(0.01)).clamp(0., 1.)
    }
}

/// A box's bounds by key, as the chrome records them each frame (sidebar `placed`).
pub type Bounded = Rc<RefCell<HashMap<String, Bounds<Pixels>>>>;

/// Where text gives way under the pointer: the box recorded under `key`, and how far before
/// its end; `held` while it gives way without the pointer (its menu open).
pub struct Hover {
    pub key: String,
    pub fade: Fade,
    pub placed: Bounded,
    pub held: bool,
}

/// One line of text in `color` (the inherited colour without one, a hover's included),
/// fading over the end of its own box (`rest`), or, while the pointer is over the hover's box,
/// before that box's end.
pub fn faded(text: SharedString, color: Option<Hsla>, kind: Type, ui: UiFont, rest: Fade, hover: Option<Hover>) -> impl IntoElement {
    faded_moving(text, color, kind, ui, rest, hover, None, true, Hsla::default())
}

/// A title that scrolls to its tail while the pointer is on its row (sidebar/marquee.rs).
pub struct Scroll {
    /// The row's key, as its hover tells the marquee.
    pub key: String,
    /// How much narrower the title's box is under the pointer, where its row makes room for
    /// its actions (a hover narrows the web's layout, not GPUI's).
    pub narrower: f32,
    /// Whether the leading fade grows in as it moves (`.sb-marquee`'s mask; a chat row's
    /// title under the pointer has chrome.css's instead, which has none).
    pub lead: bool,
}

/// As `faded`, a title that may scroll (`scroll`): its travel worked out where it is painted,
/// from its own width and its box's. `glass`: the fades are the text's own (per glyph);
/// otherwise the caller draws the trailing ones over it, and the leading one is painted here
/// in `ground`, the row's colour.
#[allow(clippy::too_many_arguments)]
pub fn faded_moving(text: SharedString, color: Option<Hsla>, kind: Type, ui: UiFont, rest: Fade, hover: Option<Hover>, scroll: Option<Scroll>, glass: bool, ground: Hsla) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window: &mut Window, cx: &mut App| {
            let color = color.unwrap_or_else(|| window.text_style().color);
            let mut f = font(ui.family(kind.tracking));
            f.weight = kind.weight;
            f.fallbacks = ui.fallbacks();
            let run = |len: usize, color: Hsla| TextRun { len, font: f.clone(), color, background_color: None, underline: None, strikethrough: None };
            let size = px(kind.size);
            let plain = window.text_system().shape_line(text.clone(), size, &[run(text.len(), color)], None);
            let (shift, lead, moving) = match &scroll {
                Some(s) => {
                    let (shift, lead, moving) = crate::sidebar::marquee::at(&s.key, f32::from(plain.width), f32::from(bounds.size.width) - s.narrower);
                    (shift, if s.lead { lead } else { 0. }, moving)
                }
                None => (0., 0., false),
            };
            // Drawn again next frame while it moves.
            if moving {
                window.request_animation_frame();
            }
            // The masks are the box's, the text moves under them.
            let left = f32::from(bounds.origin.x) - shift;
            let start = f32::from(bounds.origin.x);
            let end = start + f32::from(bounds.size.width);
            let row = hover.as_ref().and_then(|h| {
                let b = *h.placed.borrow().get(&h.key)?;
                (h.held || b.contains(&window.mouse_position())).then(|| (h.fade, f32::from(b.origin.x + b.size.width)))
            });
            // Each glyph's opacity, from the mask at its middle; runs of one opacity merged.
            let mut runs: Vec<TextRun> = Vec::new();
            let indices: Vec<usize> = text.char_indices().map(|(i, _)| i).chain([text.len()]).collect();
            for pair in indices.windows(2) {
                let (from, to) = (pair[0], pair[1]);
                let middle = left + (f32::from(plain.x_for_index(from)) + f32::from(plain.x_for_index(to))) / 2.;
                // Under the pointer the end's fade gives way to the actions' (the web hides one
                // and shows the other).
                let alpha = if !glass {
                    1.
                } else {
                    let end_fade = match row {
                        Some((fade, row_end)) => fade.at(middle, row_end),
                        None => rest.at(middle, end),
                    };
                    end_fade * if lead > 0. { ((middle - start) / lead).clamp(0., 1.) } else { 1. }
                };
                let c = Hsla { a: color.a * (alpha * 32.).round() / 32., ..color };
                match runs.last_mut() {
                    Some(last) if last.color == c => last.len += to - from,
                    _ => runs.push(run(to - from, c)),
                }
            }
            let line = window.text_system().shape_line(text.clone(), size, &runs, None);
            let line_height = px(kind.line);
            let top = bounds.origin.y + (bounds.size.height - line_height) / 2.;
            window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
                let _ = line.paint(point(bounds.origin.x - px(shift), top), line_height, window, cx);
                // Over one colour the leading fade is that colour over the text (the mask).
                if !glass && lead > 0. {
                    let fade = gpui::linear_gradient(90., gpui::linear_color_stop(ground, 0.), gpui::linear_color_stop(ground.opacity(0.), 1.));
                    window.paint_quad(gpui::fill(Bounds::new(bounds.origin, gpui::size(px(lead), bounds.size.height)), fade));
                }
            });
        },
    )
    .w_full()
    .h(px(kind.line))
}
