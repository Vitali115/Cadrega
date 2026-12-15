//! How a paired Computer is drawn in the sidebar (`.test-data/connect/guscio-centrale.md`, §22,
//! §23.4): the mark its rows and folders carry as the last of their right-hand strip, and the
//! header of its group in «Per computer». What they say is decided in merged.rs (`Mark`,
//! `Header`); the look, every glyph, tone and size, is `LOOK` here alone, to change in one place.
use super::merged::{Header, Mark, Standing, Tone};
use super::{Ink, Placed};
use crate::broker::protocol::Machine;
use crate::kit::icon;
use crate::kit::text::{Type, Typeset};
use crate::shell::Shell;
use crate::tips::{Tip, tipped};
use gpui::{AnyElement, Context, Hsla, InteractiveElement, IntoElement, ParentElement, StatefulInteractiveElement, Styled, div, prelude::FluentBuilder, px};

/// The look of a Computer in the sidebar.
pub struct Look {
    /// Each kind of Mac's glyph (assets/icons, the renderer's icons.ts).
    pub laptop: &'static str,
    pub desktop: &'static str,
    pub server: &'static str,
    /// The mark at a row's end: its glyph's size, the gap to the name's initial and the room the
    /// initial takes, and the air round the mark.
    pub size: f32,
    pub gap: f32,
    pub initial: f32,
    pub air: f32,
    /// How strong the row's quiet ink is for each tone: live, and not live (amber is the marks').
    pub live: f32,
    pub away: f32,
    /// A row of a Computer that cannot be read: its title's ink.
    pub away_row: f32,
    /// The header of a group of «Per computer»: its glyph's size, the gap after it, the line's
    /// indent under the name.
    pub header_glyph: f32,
    pub header_gap: f32,
}

pub const LOOK: Look = Look {
    laptop: "laptop",
    desktop: "desktop",
    server: "server",
    size: 15.,
    gap: 2.,
    initial: 8.,
    air: 6.,
    live: 1.,
    away: 0.5,
    away_row: 0.55,
    header_glyph: 18.,
    header_gap: 10.,
};

/// A kind of Mac's glyph.
pub fn glyph(kind: Machine) -> &'static str {
    match kind {
        Machine::Laptop => LOOK.laptop,
        Machine::Desktop => LOOK.desktop,
        Machine::Server => LOOK.server,
    }
}

/// The room a mark takes at a row's end, which the title's right padding grows by.
pub fn width(mark: &Mark) -> f32 {
    LOOK.size + mark.initial.map_or(0., |_| LOOK.gap + LOOK.initial) + LOOK.air
}

/// A mark's ink: the row's quiet ink, fainter when the Computer's rows are not live, amber when
/// it speaks another wire.
pub fn ink_of(tone: Tone, ink: &Ink) -> Hsla {
    match tone {
        Tone::Live => ink.t.side.muted.opacity(LOOK.live),
        Tone::Away => ink.t.side.muted.opacity(LOOK.away),
        Tone::Other => ink.k.amber,
    }
}

/// The mark at a row's or a folder's end: its Computer's glyph, its initial when another is drawn
/// the same, its tooltip («Su «Studio» · visto ieri alle 18:40»). A mark: pressed, it only looks
/// at a Computer that cannot be read now (`Mark::press`).
pub fn mark(m: &Mark, key: &str, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    let color = ink_of(m.tone, ink);
    tipped(
        div()
            .id("computer")
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .justify_end()
            .gap(px(LOOK.gap))
            .w(px(width(m)))
            .h(px(24.))
            .text_color(color)
            .typeset(Type::META, ink.t.font)
            .child(icon(glyph(m.kind)).size(px(LOOK.size)).color(color))
            .when_some(m.initial, |d, initial| d.child(div().w(px(LOOK.initial)).child(initial.to_string())))
            // A Computer that cannot be read now: the person's press on its mark looks at it now.
            .when_some(m.press.clone(), |d, press| {
                d.on_click(cx.listener(move |shell: &mut Shell, _: &gpui::ClickEvent, _, cx| {
                    cx.stop_propagation();
                    shell.sidebar_event(press.clone(), cx);
                }))
            }),
        format!("computer:{key}"),
        Tip::new(m.tip.clone()).board(),
        placed_at,
        cx,
    )
    .into_any_element()
}

/// Where a Computer stands, in its header's ink: amber when it waits for the person or speaks
/// another wire, the run's when its chats work, quiet otherwise.
fn words_ink(standing: Option<&Standing>, ink: &Ink) -> Hsla {
    match standing {
        Some(Standing::Waiting | Standing::Other(_)) => ink.k.amber,
        Some(Standing::Working(_)) => ink.k.run,
        _ => ink.t.side.section,
    }
}

/// The header of a group of «Per computer»: the Computer's glyph and name («questo Mac» beside
/// this Mac's), where it stands at the right, and, folded, its one line under it.
pub fn header(h: &Header, here_word: Option<&str>, ink: &Ink) -> gpui::Div {
    let t = &ink.t;
    let away = !h.readable;
    let name_ink = if away { t.side.label.opacity(LOOK.away_row) } else { t.side.label };
    let glyph_ink = if away { ink_of(Tone::Away, ink) } else { t.side.label };
    div()
        .flex()
        .flex_col()
        .w_full()
        .child(
            div()
                .flex()
                .items_center()
                .w_full()
                .min_w_0()
                .h(px(super::style::metrics::ROW))
                .px(px(8.))
                .gap(px(LOOK.header_gap))
                .child(icon(glyph(h.kind)).size(px(LOOK.header_glyph)).color(glyph_ink))
                .child(div().flex_initial().min_w_0().truncate().text_color(name_ink).font_weight(gpui::FontWeight(600.)).child(h.name.clone()))
                .when_some(here_word, |d, word| d.child(div().flex_none().typeset(Type::META, t.font).text_color(t.side.section).child(word.to_string())))
                .child(div().flex_1()),
        )
        .when_some(h.words.clone(), |d, words| {
            d.child(div().pl(px(8. + LOOK.header_glyph + LOOK.header_gap)).pr(px(8.)).pb(px(6.)).typeset(Type::META, t.font).text_color(words_ink(h.standing.as_ref(), ink)).child(words))
        })
        .when_some(h.line.clone(), |d, line| {
            d.child(div().pl(px(8. + LOOK.header_glyph + LOOK.header_gap)).pr(px(8.)).pb(px(6.)).typeset(Type::META, t.font).text_color(t.side.section).child(line))
        })
}

