//! Where the window's things are, worked out here rather than read back from the layout,
//! so a surface is placed in the same frame GPUI draws its chrome. Sizes are the web build's
//! (design.css, chrome.css, sidebar.css, workspace-panel.css), in points.
use crate::motion::Rect;

/// The titlebar's height (`--header-height`).
pub const HEADER: f32 = 50.;
/// The tab strip (`.tools-header`): the panel's part of the titlebar's row.
pub const STRIP: f32 = HEADER;
/// The line between the chat and the panel (`.workspace-resizer`, 1 point, grabbed 4 either
/// side); the panel draws its own edge beside it, a point of its width.
pub const DIVIDER: f32 = 1.;
pub const PANEL_EDGE: f32 = 1.;
/// The sidebar's width, as the core keeps it (packages/contracts/src/sidebar-state.ts).
pub const SIDEBAR_MIN: f32 = 240.;
pub const SIDEBAR_MAX: f32 = 460.;
pub const SIDEBAR_DEFAULT: f32 = 320.;
/// The Bots' rail, in the rail layout (chrome.css).
pub const RAIL: f32 = 64.;
/// In the rail layout the sidebar and the chat are one rounded surface, this far from the
/// window's right and bottom edges; in the sidebar layout the workspace ends this far above
/// the window's bottom too (chrome.css `.cc-main`).
pub const EDGE: f32 = 4.;
pub const PANEL_MIN: f32 = 320.;
pub const CHAT_MIN: f32 = 360.;

/// How the panel sits beside the chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    /// Beside the chat.
    Side,
    /// Over the whole workspace, the chat a tab of its own.
    Full,
}

#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub width: f32,
    pub height: f32,
    pub sidebar: f32,
    pub sidebar_open: bool,
    /// The Bots in the rail: the sidebar is a card under the titlebar, beside the rail.
    /// Otherwise the sidebar takes the window's whole height, the titlebar's row its own.
    pub rail: bool,
    pub panel: f32,
    pub panel_open: bool,
    pub view: View,
    /// The panel on the left of the chat.
    pub swapped: bool,
    /// What a Bot's panel takes from the chat's column, at the workspace's right (bot.rs).
    pub aside: f32,
    /// The panel's edge on its way, opening or closing beside the chat (panel/edge.rs).
    pub moving: Option<Moving>,
    /// The same sample that draws the sidebar, rail and their outline.
    pub chrome: Option<Chrome>,
}

/// Position of the rail (p) and fraction of the sidebar put away (c). The flags
/// remember which axes have moved since take-off, even after a reversal.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Chrome {
    pub p: f32,
    pub c: f32,
    pub rail_moves: bool,
    pub sidebar_moves: bool,
}

/// The panel beside the chat while its edge moves: `basis`, how wide it shows, its edge
/// included; `laid`, the width its page is laid out at against the workspace's far side, which
/// the edge uncovers (none closing: it goes empty). `full`: on its way over the whole
/// workspace, the panel laid out at `basis` every frame and the chat's page kept at
/// `chat_laid`, its part by the far side shown in the column as it shrinks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Moving {
    pub basis: f32,
    pub laid: f32,
    pub full: bool,
    pub chat_laid: f32,
}

/// The regions of one chat's workspace.
#[derive(Clone, Copy, Debug, Default)]
pub struct Regions {
    /// The Bots' rail; empty in the sidebar layout.
    pub rail: Rect,
    pub sidebar: Rect,
    /// Everything right of the sidebar, under the titlebar.
    pub workspace: Rect,
    pub chat: Option<Rect>,
    /// The resizer, from the window's top to its bottom.
    pub divider: Option<Rect>,
    /// The panel's edge beside the divider, inside its width.
    pub edge: Option<Rect>,
    /// The strip, in the titlebar's row over the panel (over the whole workspace in the full
    /// view), and the panel's body under it.
    pub strip: Option<Rect>,
    pub body: Option<Rect>,
    /// While the edge moves, the width the body's page is laid out at; `body` is the part of
    /// it that shows (on the panel's far side).
    pub laid: Option<f32>,
    /// On the way to the full view, the width the chat's page keeps; `chat` is the part shown.
    pub chat_laid: Option<f32>,
}

/// The panel beside the chat: at least its own minimum, and no wider than leaves the chat its own.
fn panel_limits(workspace_w: f32) -> (f32, f32) {
    (PANEL_MIN, (workspace_w - CHAT_MIN - DIVIDER).max(PANEL_MIN))
}

impl Frame {
    /// How narrow and how wide the panel beside the chat can be in this window.
    pub fn panel_range(&self) -> (f32, f32) {
        panel_limits(self.regions().workspace.w)
    }

    /// The panel's width beside the chat as it shows: the width asked, within that range.
    pub fn panel_beside(&self) -> f32 {
        let (min, max) = self.panel_range();
        self.panel.clamp(min, max)
    }

    /// The sidebar's width, open or not.
    pub fn sidebar_width(&self) -> f32 {
        self.sidebar.clamp(SIDEBAR_MIN, SIDEBAR_MAX)
    }

    pub fn phase(&self) -> Chrome {
        self.chrome.unwrap_or(Chrome { p: self.rail as u8 as f32, c: (!self.sidebar_open) as u8 as f32, ..Default::default() })
    }

    /// The widest layout in this flight. Chromium lays out once at this size.
    /// GPUI and Core Animation reveal the part inside the live bounds.
    pub fn page_frame(&self) -> Self {
        let Some(chrome) = self.chrome else { return *self };
        Self { chrome: None, rail: self.rail && !chrome.rail_moves, sidebar_open: self.sidebar_open && !chrome.sidebar_moves, ..*self }
    }

    /// Interpolate layouts whose rules are discrete (a clamp, a dock, rows of
    /// windows). Evaluate only the ends in use. Reversing uses the very same
    /// layouts and the same C2 clock, in either direction.
    pub fn between<T>(&self, mut layout: impl FnMut(Self) -> T, mix: impl Fn(T, T, f32) -> T) -> T {
        let Some(Chrome { p, c, .. }) = self.chrome else { return layout(*self) };
        let mut row = |rail| {
            let mut at = |sidebar_open| layout(Self { rail, sidebar_open, chrome: None, ..*self });
            if c == 0. { at(true) } else if c == 1. { at(false) } else { mix(at(true), at(false), c) }
        };
        if p == 0. { row(false) } else if p == 1. { row(true) } else { mix(row(false), row(true), p) }
    }

    /// The two edges belong to this frame, including at the first sample.
    fn bands(&self) -> (Rect, Rect, Rect) {
        let Chrome { p, c, .. } = self.phase();
        let rail = Rect { x: 0., y: HEADER, w: RAIL * p, h: self.height - HEADER };
        let sidebar = Rect {
            x: rail.w, y: HEADER * p,
            w: self.sidebar_width() * (1. - c),
            h: self.height - (HEADER + EDGE) * p,
        };
        let x = sidebar.x + sidebar.w;
        let workspace = Rect { x, y: HEADER, w: (self.width - EDGE * p - x).max(0.), h: self.height - HEADER - EDGE };
        (if p == 0. { Rect::default() } else { rail }, sidebar, workspace)
    }

    pub fn regions(&self) -> Regions {
        let (rail, sidebar, workspace) = self.bands();
        let row = workspace.y - STRIP;
        // On its way, beside the chat: the chat's column up to the edge, no divider (the web
        // build hides it); the strip rides the edge at the width shown; the page shows its part
        // nearest the panel's far side (workspace-panel.css, `[data-moving]`).
        if let Some(m) = self.moving {
            let b = m.basis.clamp(0., workspace.w);
            let chat_w = workspace.w - b;
            let (chat_x, panel_x) = if self.swapped { (workspace.x + b, workspace.x) } else { (workspace.x, workspace.x + chat_w) };
            let (edge_x, inner_x) = if self.swapped { (panel_x + b - PANEL_EDGE, panel_x) } else { (panel_x, panel_x + PANEL_EDGE) };
            let shown = (b - PANEL_EDGE).max(0.);
            let chat = Rect { x: chat_x, w: chat_w, ..workspace };
            if m.full {
                // The panel reflows at the width shown; the chat's column shrinks over its page.
                let edge = Rect { x: edge_x, y: row, w: PANEL_EDGE.min(b), h: workspace.h + STRIP };
                let strip = Rect { x: inner_x, y: row, w: shown, h: STRIP };
                let body = Rect { x: inner_x, w: shown, ..workspace };
                return Regions { rail, sidebar, workspace, chat: Some(chat), divider: None, edge: Some(edge), strip: Some(strip), body: Some(body), laid: None, chat_laid: Some(m.chat_laid) };
            }
            let edge = Rect { x: edge_x, y: row, w: PANEL_EDGE.min(b), h: workspace.h + STRIP };
            let open = m.laid > PANEL_EDGE && shown > 0.;
            let strip = open.then_some(Rect { x: inner_x, y: row, w: shown, h: STRIP });
            let body = open.then_some(Rect { x: inner_x, w: shown.min(m.laid - PANEL_EDGE), ..workspace });
            let laid = open.then_some(m.laid - PANEL_EDGE);
            return Regions { rail, sidebar, workspace, chat: Some(chat), divider: None, edge: Some(edge), strip, body, laid, chat_laid: None };
        }
        if !self.panel_open {
            let chat = Rect { w: (workspace.w - self.aside).max(0.), ..workspace };
            return Regions { rail, sidebar, workspace, chat: Some(chat), ..Default::default() };
        }
        if self.view == View::Full {
            // The panel fills the workspace, its edge at its left; the chat is its first tab,
            // over the whole workspace under the strip.
            let edge = Rect { x: workspace.x, y: row, w: PANEL_EDGE, h: workspace.h + STRIP };
            let inner = Rect { x: workspace.x + PANEL_EDGE, w: workspace.w - PANEL_EDGE, ..workspace };
            let strip = Rect { y: row, h: STRIP, ..inner };
            return Regions { rail, sidebar, workspace, edge: Some(edge), strip: Some(strip), body: Some(inner), ..Default::default() };
        }
        // Blend the clamped widths, so a saved width meeting CHAT_MIN partway
        // through a flight never makes the divider stop or take off abruptly.
        let fit = |w: f32| {
            let (min, max) = panel_limits(w);
            self.panel.clamp(min, max).min((w - DIVIDER).max(0.))
        };
        let panel_w = if self.chrome.is_some() {
            self.between(|f| fit(f.bands().2.w), |a, b, t| a + (b - a) * t)
        } else {
            fit(workspace.w)
        };
        let chat_w = (workspace.w - panel_w - DIVIDER).max(0.);
        let (chat_x, divider_x, panel_x) = if self.swapped {
            (workspace.x + panel_w + DIVIDER, workspace.x + panel_w, workspace.x)
        } else {
            (workspace.x, workspace.x + chat_w, workspace.x + chat_w + DIVIDER)
        };
        // The panel's edge is on the divider's side: its left, or swapped its right.
        let (edge_x, inner_x) = if self.swapped { (panel_x + panel_w - PANEL_EDGE, panel_x) } else { (panel_x, panel_x + PANEL_EDGE) };
        let inner_w = (panel_w - PANEL_EDGE).max(0.);
        let chat = Rect { x: chat_x, w: chat_w, ..workspace };
        let divider = Rect { x: divider_x, y: row, w: DIVIDER, h: workspace.h + STRIP };
        let edge = Rect { x: edge_x, w: PANEL_EDGE, ..divider };
        let strip = Rect { x: inner_x, y: row, w: inner_w, h: STRIP };
        let body = Rect { x: inner_x, w: inner_w, ..workspace };
        Regions { rail, sidebar, workspace, chat: Some(chat), divider: Some(divider), edge: Some(edge), strip: Some(strip), body: Some(body), laid: None, chat_laid: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame() -> Frame {
        Frame { width: 1450., height: 950., sidebar: 300., sidebar_open: true, rail: false, panel: 600., panel_open: true, view: View::Side, swapped: false, aside: 0., moving: None, chrome: None }
    }

    #[test]
    fn a_full_panel_opens_its_surface_on_the_first_frame_with_area() {
        use crate::{helper::Helper, protocol::SurfaceQuery, surfaces::Surfaces};
        use std::io::{BufRead, BufReader};

        let (helper, wire) = Helper::piped();
        let mut surfaces = Surfaces::new();
        for basis in [0., PANEL_EDGE + 0.25, 300., 900.] {
            let moving = Moving { basis, laid: 0., full: true, chat_laid: 549. };
            let regions = Frame { view: View::Full, moving: Some(moving), ..frame() }.regions();
            let body = regions.body.unwrap();
            let size = (regions.laid.unwrap_or(body.w), body.h);
            surfaces.open(&helper, "tab:agents", SurfaceQuery::Tab { tab: "agents".into(), conversation: "parent".into() }, size);
            surfaces.open_browser(&helper, "tab:web", "page", "parent", None, size);
            assert_eq!(surfaces.has("tab:agents"), size.0.round() > 0.);
            assert_eq!(surfaces.has("tab:web"), size.0.round() > 0.);
        }
        drop(helper);
        let opens: Vec<_> = BufReader::new(wire).lines().map(|line|
            serde_json::from_str::<serde_json::Value>(&line.unwrap()).unwrap()
        ).filter(|msg| matches!(msg["type"].as_str(), Some("surface.open" | "surface.browser"))).collect();
        assert_eq!(opens.len(), 2);
        assert!(opens.iter().all(|msg| msg["width"].as_f64() == Some((300. - PANEL_EDGE) as f64)));
    }

    #[test]
    fn a_panel_asked_wider_than_the_room_shows_and_is_dragged_from_its_widest() {
        // A width saved wider than the window: the panel shows as wide as leaves the chat its own,
        // and a drag of its divider starts there, not a long way past it.
        let f = Frame { panel: 2612., ..frame() };
        let (min, max) = f.panel_range();
        assert_eq!(min, PANEL_MIN);
        assert_eq!(f.panel_beside(), max);
        let r = f.regions();
        assert_eq!(r.chat.unwrap().w, CHAT_MIN);
        assert_eq!(r.divider.unwrap().x, r.workspace.x + CHAT_MIN);
        // Asked narrower than its minimum, it shows at its minimum.
        assert_eq!(Frame { panel: 100., ..frame() }.panel_beside(), PANEL_MIN);
    }
    #[test]
    fn side_by_side_fills_the_workspace() {
        let r = frame().regions();
        let (chat, divider, body) = (r.chat.unwrap(), r.divider.unwrap(), r.body.unwrap());
        assert_eq!(chat.x, 300.);
        assert_eq!(chat.w + divider.w + PANEL_EDGE + body.w, 1450. - 300.);
        assert_eq!(body.x + body.w, 1450.);
        // The strip is the titlebar's row over the panel; the body is under it.
        assert_eq!((r.strip.unwrap().y, r.strip.unwrap().h), (0., HEADER));
        assert_eq!(body.y, HEADER);
        assert_eq!(divider.y, 0.);
    }
    #[test]
    fn a_panel_on_its_way_shows_its_far_side_and_the_strip_rides_its_edge() {
        let r = Frame { moving: Some(Moving { basis: 200., laid: 600., full: false, chat_laid: 0. }), ..frame() }.regions();
        let (chat, edge, strip, body) = (r.chat.unwrap(), r.edge.unwrap(), r.strip.unwrap(), r.body.unwrap());
        assert!(r.divider.is_none());
        assert_eq!((chat.x, chat.w), (300., 1150. - 200.));
        assert_eq!(edge.x, 1450. - 200.);
        assert_eq!((strip.x, strip.w), (1450. - 200. + PANEL_EDGE, 200. - PANEL_EDGE));
        assert_eq!((body.x, body.x + body.w, r.laid), (strip.x, 1450., Some(600. - PANEL_EDGE)));
        // Closing it goes empty: its edge only.
        let r = Frame { panel_open: false, moving: Some(Moving { basis: 120., laid: 0., full: false, chat_laid: 0. }), ..frame() }.regions();
        assert!(r.strip.is_none() && r.body.is_none() && r.edge.is_some());
        assert_eq!(r.chat.unwrap().w, 1150. - 120.);
        // On the way to the full view: the panel reflows, the chat keeps its page's width.
        let r = Frame { view: View::Full, moving: Some(Moving { basis: 900., laid: 0., full: true, chat_laid: 549. }), ..frame() }.regions();
        assert_eq!((r.chat.unwrap().w, r.chat_laid), (250., Some(549.)));
        assert_eq!((r.body.unwrap().x, r.body.unwrap().w), (1450. - 900. + PANEL_EDGE, 900. - PANEL_EDGE));
    }

    #[test]
    fn swapped_puts_the_panel_first_and_full_hides_the_chat() {
        let r = Frame { swapped: true, ..frame() }.regions();
        assert_eq!(r.body.unwrap().x, 300.);
        assert!(r.chat.unwrap().x > r.body.unwrap().x);
        assert_eq!(r.edge.unwrap().x + PANEL_EDGE, r.divider.unwrap().x);
        let r = Frame { view: View::Full, ..frame() }.regions();
        assert!(r.chat.is_none());
        assert_eq!(r.body.unwrap().w + PANEL_EDGE, 1150.);
    }
    #[test]
    fn the_rail_layout_puts_the_sidebar_beside_the_rail_under_the_titlebar() {
        let r = Frame { rail: true, panel_open: false, sidebar: 312., ..frame() }.regions();
        assert_eq!((r.rail.w, r.sidebar.x, r.sidebar.y), (RAIL, RAIL, HEADER));
        let chat = r.chat.unwrap();
        assert_eq!((chat.x, chat.x + chat.w, chat.y + chat.h), (RAIL + 312., 1450. - EDGE, 950. - EDGE));
        let r = Frame { rail: true, sidebar_open: false, panel_open: false, ..frame() }.regions();
        assert_eq!(r.chat.unwrap().x, RAIL);
    }

    #[test]
    fn a_bot_s_panel_takes_its_width_from_the_chat() {
        let r = Frame { panel_open: false, aside: 360., ..frame() }.regions();
        assert_eq!(r.chat.unwrap().w, 1450. - 300. - 360.);
        assert_eq!(r.workspace.w, 1450. - 300.);
    }

    #[test]
    fn the_chat_keeps_its_least_width() {
        let r = Frame { panel: 5000., ..frame() }.regions();
        assert!(r.chat.unwrap().w >= CHAT_MIN - 0.01);
    }
}
