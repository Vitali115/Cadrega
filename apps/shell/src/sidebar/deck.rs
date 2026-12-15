//! Projects' fork family as a deck («Il mazzo · misura finale», r9-sidebar's mazzo.css and
//! toni.css): the original on top, a card 4 wider than the list on both sides; its forks cards of
//! the same deck under it, each starting 8 behind the card above (the tuck), a 1 px seam where it
//! comes out; what is still in the deck shows as up to three edges under the last card in sight,
//! each 4 narrower per side, 5 of each showing (1 of seam, 1 of light, 3 of card). Which forks are
//! out, how many stay in and what the original's tail says are the shared rules' (cadrega_sidebar
//! `deck`); this lays it out, paints it and moves it.
//!
//! Every card and edge is one shape (`kit::elements::paint_shape`, the style's corners), the
//! same as a lone row's hover and selection. A fork's ground is painted in two bands: the part
//! tucked under the card above always in the fork's resting tone, so a lit fork never shows at the
//! corners of the card over it. Opening and closing, each fork's slot, the deck's height and its
//! edges go from where they are drawn to where they belong in 220 ms on the guideline's curve
//! (motion.rs), and turn back from where they are.
use super::motion::{self, times};
use super::style::metrics::{ROW, deck as m};
use super::{Event, Ink};
use crate::kit::elements::paint_shape;
use crate::shell::Shell;
use gpui::{AnyElement, Bounds, ClickEvent, ContentMask, Context, Hsla, InteractiveElement, IntoElement, ParentElement, Pixels, StatefulInteractiveElement, Styled, Window, canvas, div, point, px, size};

/// A fork's card in the deck: its row (37), its state for its ground, whether it is out.
pub struct Fork {
    pub id: String,
    pub row: AnyElement,
    pub hovered: bool,
    pub active: bool,
    pub out: bool,
}

/// A family as the deck lays it out: its key (its first chat's), the original's row (already its
/// card), the forks in the family's order, how many edges, whether they hang under a fork, and
/// what pressing the deck asks (the family's toggle).
pub struct Family {
    pub key: String,
    pub head: AnyElement,
    pub forks: Vec<Fork>,
    pub edges: usize,
    pub under_fork: bool,
    pub toggle: Option<Event>,
}

/// The height a family takes in its list now, its air included: for a list that only draws
/// what is in view, and the deck's own frame.
pub fn height(slots: &[f32], edges: f32) -> f32 {
    m::ABOVE + ROW + slots.iter().map(|t| ROW * t).sum::<f32>() + m::STEP * edges + m::BELOW
}

/// Where each value of a family's deck is drawn now.
struct Drawn {
    slots: Vec<f32>,
    edges: f32,
    on: [f32; 3],
    under: f32,
}

fn drawn(f: &Family) -> Drawn {
    let track = |what: &str, to: f32, span: f32| motion::value(&format!("deck:{}:{what}", f.key), to, span, times::DECK).0;
    Drawn {
        slots: f.forks.iter().map(|fork| track(&format!("slot:{}", fork.id), if fork.out { 1. } else { 0. }, 1.)).collect(),
        edges: track("edges", f.edges as f32, cadrega_sidebar::DECK_EDGES as f32),
        on: [0, 1, 2].map(|k| track(&format!("e{k}"), if k < f.edges { 1. } else { 0. }, 1.)),
        under: track("under", if f.under_fork { 1. } else { 0. }, 1.),
    }
}

pub fn family(f: Family, ink: &Ink, cx: &mut Context<Shell>) -> AnyElement {
    let d = drawn(&f);
    let tones = ink.t.deck;
    let corners = ink.t.corners;
    let deck_hovered = ink.pointer.as_deref() == Some(format!("deck:{}", f.key).as_str());
    // The bottom of the cards in sight: where the deck's edges show.
    let cards = ROW + d.slots.iter().map(|t| ROW * t).sum::<f32>();
    let mut children: Vec<AnyElement> = Vec::new();
    // The edges, the farthest first (each over the next): under an original the first is a
    // fork's width, under a fork 4 narrower per side.
    let base = -m::OVERHANG * (1. - d.under);
    for k in (0..cadrega_sidebar::DECK_EDGES).rev() {
        let on = d.on[k];
        if on <= 0. && d.edges <= 0. {
            continue;
        }
        let inset = base + m::OVERHANG * (k + 1) as f32;
        let band = ROW + m::STEP * k as f32;
        let (fill, lip, seam, veils) = (tones.edge[k], if deck_hovered { tones.lip_hover[k] } else { tones.lip[k] }, tones.seam, tones.veils);
        children.push(
            div()
                .absolute()
                .top(px(cards - ROW))
                .left(px(inset))
                .right(px(inset))
                .h(px(ROW + m::STEP * (k + 1) as f32 * on))
                .child(canvas(|_, _, _| (), move |b, _, window, _| edge(b, band, fill, seam, lip, veils, corners, window)).size_full())
                .into_any_element(),
        );
    }
    // The forks, the last first: each card under the one above it.
    let mut tops = Vec::with_capacity(f.forks.len());
    let mut bottom = ROW;
    for t in &d.slots {
        tops.push(bottom - m::TUCK * t);
        bottom += ROW * t;
    }
    for ((fork, t), top) in f.forks.into_iter().zip(d.slots.iter().copied()).zip(tops).rev() {
        if t <= 0. {
            continue;
        }
        let slot = (ROW + m::TUCK) * t;
        let fill = if fork.active { tones.fork_sel } else if fork.hovered { tones.fork_hover } else { tones.fork };
        let (rest, seam, veils) = (tones.fork, tones.seam, tones.veils);
        children.push(
            div()
                .absolute()
                .top(px(top))
                .left_0()
                .right_0()
                .h(px(slot))
                .overflow_hidden()
                .child(
                    div()
                        .absolute()
                        .left_0()
                        .right_0()
                        .top(px(slot - ROW - m::TUCK))
                        .h(px(ROW + m::TUCK))
                        .opacity(t)
                        .child(canvas(|_, _, _| (), move |b, _, window, _| fork_card(b, rest, fill, seam, veils, corners, window)).absolute().inset_0())
                        .child(div().absolute().left_0().right_0().top(px(m::TUCK)).h(px(ROW)).child(fork.row)),
                )
                .into_any_element(),
        );
    }
    // The original, over everything.
    children.push(div().absolute().top_0().left(px(-m::OVERHANG)).right(px(-m::OVERHANG)).h(px(ROW)).child(f.head).into_any_element());
    // Where the deck is pressed: its edges and a little beyond.
    if d.edges > 0. {
        let key = format!("deck:{}", f.key);
        let toggle = f.toggle.clone();
        children.push(
            div()
                .id(gpui::SharedString::from(key.clone()))
                .absolute()
                .left_0()
                .right_0()
                .top(px(cards - m::HIT_AIR))
                .h(px(m::STEP * d.edges + 2. * m::HIT_AIR))
                .on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, _, cx| {
                    point_at(shell, &key, *hovered);
                    cx.notify();
                }))
                .when_some(toggle, |el, toggle| {
                    el.on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                        cx.stop_propagation();
                        shell.sidebar_event(toggle.clone(), cx);
                    }))
                })
                .into_any_element(),
        );
    }
    div().relative().w_full().mt(px(m::ABOVE)).mb(px(m::BELOW)).h(px(cards + m::STEP * d.edges)).children(children).into_any_element()
}

use gpui::prelude::FluentBuilder as _;

/// The pointer onto `key` or off it, as the sidebar's rows and decks draw it.
pub fn point_at(shell: &mut Shell, key: &str, on: bool) {
    let p = &mut shell.sidebar.pointer;
    if on {
        *p = Some(key.to_string());
    } else if p.as_deref() == Some(key) {
        *p = None;
    }
}

/// `b` cut to the rows `[from, to)` of it.
fn rows(b: Bounds<Pixels>, from: f32, to: f32) -> ContentMask<Pixels> {
    ContentMask { bounds: Bounds::new(point(b.origin.x, b.origin.y + px(from)), size(b.size.width, px(to - from))) }
}

/// A closed deck's edge: its card, then where it comes out from under the one above (`band`
/// from its top) its seam and its lip of light, each a pixel, cut to its shape. Over glass
/// (veils) only what shows of it is painted, its band and below, its seam left clear: the parts
/// under the cards and the nearer edges would add up.
fn edge(b: Bounds<Pixels>, band: f32, fill: Hsla, seam: Hsla, lip: Hsla, veils: bool, corners: crate::kit::style::Corners, window: &mut Window) {
    let h = f32::from(b.size.height);
    if veils {
        window.with_content_mask(Some(rows(b, band + 2. * m::LINE, h)), |window| paint_shape(b, corners, m::RADIUS, fill, window));
    } else {
        paint_shape(b, corners, m::RADIUS, fill, window);
        window.with_content_mask(Some(rows(b, band, band + m::LINE)), |window| paint_shape(b, corners, m::RADIUS, seam, window));
    }
    window.with_content_mask(Some(rows(b, band + m::LINE, band + 2. * m::LINE)), |window| paint_shape(b, corners, m::RADIUS, lip, window));
}

/// A fork's card: the part tucked under the card above in the fork's resting tone, the rest in
/// `fill`, the seam where it comes out, one shape. Over glass the tucked part and the seam are
/// left clear, or the veils of the two cards would add up where one covers the other.
fn fork_card(b: Bounds<Pixels>, rest: Hsla, fill: Hsla, seam: Hsla, veils: bool, corners: crate::kit::style::Corners, window: &mut Window) {
    let h = f32::from(b.size.height);
    if veils {
        window.with_content_mask(Some(rows(b, m::TUCK + m::LINE, h)), |window| paint_shape(b, corners, m::RADIUS, fill, window));
        return;
    }
    window.with_content_mask(Some(rows(b, 0., m::TUCK)), |window| paint_shape(b, corners, m::RADIUS, rest, window));
    window.with_content_mask(Some(rows(b, m::TUCK, h)), |window| paint_shape(b, corners, m::RADIUS, fill, window));
    window.with_content_mask(Some(rows(b, m::TUCK, m::TUCK + m::LINE)), |window| paint_shape(b, corners, m::RADIUS, seam, window));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_family_is_as_tall_as_its_cards_in_sight_and_its_edges() {
        // An original alone: the row and the family's air.
        assert_eq!(height(&[], 0.), 2. + 37. + 3.);
        // Two forks out and three edges under them: each fork a row (its tuck under the card
        // above), each edge 5.
        assert_eq!(height(&[1., 1.], 3.), 2. + 37. * 3. + 15. + 3.);
        // Halfway open: what shows of each.
        assert_eq!(height(&[0.5], 1.), 2. + 37. + 18.5 + 5. + 3.);
    }
}
