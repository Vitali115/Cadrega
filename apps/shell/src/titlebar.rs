//! The titlebar's tools (App.tsx `.cc-titletools`, chrome.css): with the Bots in the rail, the
//! name centred over the sidebar's card, Usage and the sidebar's toggle at its right; with
//! the sidebar put away, the toggle, New chat and Usage after the lights, then a hairline.
//! With the Bots in the sidebar and the sidebar open, the sidebar's own top row has them.
//! And the rounded surface's edge in the rail layout, with the rule between sidebar and chat
//! and its tick in the titlebar (chromeMotion.ts's outline).
use crate::kit::elements::{ButtonKind, IconButton};
use crate::kit::Theme;
use crate::layout::{Chrome, EDGE, Frame, HEADER, RAIL};
use crate::shell::Shell;
use crate::sidebar::{Event, Placed, brand, event};
use crate::tips::{Tip, tipped};
use gpui::{AnyElement, Context, InteractiveElement, IntoElement, ParentElement, Styled, div, prelude::FluentBuilder, px};

/// One of the titlebar's buttons: its id and glyph, what a screen reader calls it, where it
/// sits (from the window's left, 9 from its top, a circle of 32) and what pressing it says.
pub struct Tool {
    pub id: &'static str,
    pub glyph: &'static str,
    pub label: &'static str,
    pub left: f32,
    pub top: f32,
    pub says: Event,
}

/// The size of a titlebar button, a circle (`ButtonKind::Titlebar`, and `Panel` over the open
/// sidebar: one shape), and its top: centred in the row, on the line the chat's header
/// (`header::ACTION`) and the tabs' strip (`strip::on_line`) keep too.
pub const TOOL: f32 = 32.;
pub const TOOL_TOP: f32 = 9.;

/// The edge reserved for tools in the collapsed layout. The strip, title
/// and Panoramica bar use it as padding, so their right edge stays fixed.
const TOOLS_END: f32 = 220.;

pub fn inset(phase: Chrome, pad: f32, after_panel: bool) -> f32 {
    if after_panel { pad } else { pad + phase.c * (TOOLS_END - RAIL * phase.p - pad) }
}

/// The titlebar and accessibility tree read the same positions. Usage
/// travels all the way. Only the controls that trade places hand over at
/// zero opacity. The sidebar row is inset two more points and 2 pt shorter.
pub struct Row {
    width: f32,
    end: f32,
    open: bool,
    alpha: f32,
    sidebar: f32,
    pub buttons: Vec<Tool>,
}

pub fn row(frame: Frame) -> Option<Row> {
    if frame.chrome.is_none() && !frame.rail && frame.sidebar_open {
        return None; // The sidebar draws its own top row.
    }
    let Chrome { p, c, .. } = frame.phase();
    let width = frame.sidebar_width() + RAIL * p;
    let end = width + (TOOLS_END - width) * c;
    let open = c < 0.5;
    let alpha = crate::chrome_motion::smooth((2. * c - 1.).abs());
    let sidebar = (1. - p) * (1. - c);
    let top = TOOL_TOP - sidebar;
    let left = if open { end - 40. - 2. * (1. - p) } else { end - TOOLS_END + 94. };
    let toggle = Tool { id: "tb-toggle", glyph: "sidebar", label: if open { cadrega_i18n::t("shell.sidebar.hideSidebar") } else { cadrega_i18n::t("shell.header.showSidebar") }, left, top, says: Event::ToggleSidebar };
    let left = width - 76. - 2. * (1. - p);
    let usage = Tool { id: "tb-usage", glyph: "inline/usage", label: cadrega_i18n::t("shell.menu.usage"), left: left + (166. - left) * c, top, says: Event::Usage };
    let buttons = if open {
        vec![usage, toggle]
    } else {
        vec![toggle, Tool { id: "tb-compose", glyph: "inline/cc/compose", label: cadrega_i18n::t("shell.header.newChat"), left: end - TOOLS_END + 130., top, says: Event::NewChat(None) }, usage]
    };
    Some(Row { width, end, open, alpha, sidebar, buttons })
}

/// What a titlebar button's tip says (App.tsx's `.cc-tbtn`, UsageButton).
fn tip(id: &str) -> Option<Tip> {
    match id {
        "tb-toggle" => Some(Tip::new(cadrega_i18n::t("shell.header.toggleSidebar")).keys("⌘B")),
        "tb-compose" => Some(Tip::new(cadrega_i18n::t("shell.sidebar.newChat")).keys("⌘N")),
        "tb-usage" => Some(Tip::new(cadrega_i18n::t("shell.menu.usage")).keys("⇧⌘U")),
        _ => None,
    }
}

pub fn tools(frame: Frame, theme: &Theme, placed: &Placed, cx: &mut Context<Shell>) -> Option<AnyElement> {
    let Row { width, end, open, alpha, sidebar, buttons } = row(frame)?;
    Some(
        div()
            .absolute()
            .left_0()
            .top_0()
            .w(px(frame.width))
            .h(px(HEADER))
            .when(open, |d| d.child(div().absolute().left(px((end - width) / 2.)).top_0().w(px(width))
                .h(px(HEADER - 2. * sidebar)).opacity(alpha).child(brand(width, theme))))
            .children(buttons.into_iter().map(|tool| {
                let kind = if sidebar > 0.5 { ButtonKind::Panel } else { ButtonKind::Titlebar };
                let button = IconButton::new(tool.id, tool.glyph, kind, theme);
                let button = if tool.id == "tb-usage" { button.glyph(19. - sidebar) } else { button };
                // Where it is, as the sidebar's own buttons say theirs: the Usage panel hangs from it.
                let button = div().id(tool.id).absolute().left(px(tool.left)).top(px(tool.top))
                    .when(tool.id != "tb-usage", |d| d.opacity(alpha))
                    .child(crate::sidebar::placed(placed, tool.id)).child(button.on_click(event(cx, tool.says)));
                match tip(tool.id) {
                    Some(tip) => tipped(button, tool.id, tip, placed, cx),
                    None => button,
                }
            }))
            .when(!open, |d| d.child(div().absolute().left(px(end - 12.)).top(px(14.)).w(px(1.)).h(px(22.)).bg(theme.chrome.edge).opacity(alpha)))
            .into_any_element(),
    )
}

/// The rail layout's rounded surface: its edge round the sidebar's card and the chat, the
/// rule between them, and that rule's tick in the titlebar. As chromeMotion.ts paints them
/// at `p` (the Bots' place, 1 in the rail) and `c` (the sidebar put away): the surface comes
/// in from the window's edges, its corners grow and it fades in; the rule rides the card.
pub fn outline(frame: Frame, theme: &Theme) -> Option<AnyElement> {
    let Chrome { p, c, .. } = frame.phase();
    if p <= 0. {
        return None;
    }
    let edge = theme.chrome.edge;
    let x = RAIL * p;
    let right = frame.width - EDGE * p;
    let rule = frame.sidebar_width() * (1. - c) + x;
    let ruled = p * (1. - c);
    Some(
        div()
            .absolute()
            .left_0()
            .top_0()
            .size_full()
            .child(
                div()
                    .absolute()
                    .left(px(x))
                    .top(px(HEADER))
                    .w(px(right - x))
                    .h(px(frame.height - HEADER - EDGE))
                    .rounded(px(12. * p))
                    .border_1()
                    .border_color(edge)
                    .when(p < 1., |d| d.opacity(p)),
            )
            .when(ruled > 0., |d| {
                let line = |top: f32, h: f32| div().absolute().left(px(rule - 1.)).top(px(top)).w(px(1.)).h(px(h)).bg(edge).when(ruled < 1., |d| d.opacity(ruled));
                d.child(line(HEADER, frame.height - HEADER - EDGE)).child(line(14., 22.))
            })
            .into_any_element(),
    )
}
