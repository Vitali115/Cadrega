//! The window's three poses of a chat and its panel, and what each one draws on its own: the
//! top fade the chat's content passes under, the hairline under the header row, and where our
//! Riepilogo stands and how it comes and goes. Pure
//! geometry, read every frame by the shell (shell.rs, panel/activity.rs, header.rs); nothing here
//! hears a scroll: the content moves under a fade fixed in the window, so no scroll offset is
//! ever sent anywhere for it (the reference video's effect, Fable's v2 prototype in
//! `.test-data/tab-engine-preview/tab-engine-and-fullscreen.html`, Astra's §4–5).
//!
//! - **Normal-Full**: the chat alone. Its content runs up under the header through the fade; no
//!   hairline. The Riepilogo is a drawer of the column's right edge, under the header's button.
//! - **Split**: the chat beside the panel. The same fade, and a 1 px hairline under the chat's
//!   header (the strip has its own). The Riepilogo grows from its button inside the chat column.
//! - **Fullscreen**: the strip takes the row (opaque, its own hairline), the chat's tab fixed at
//!   its left and its Riepilogo's switch at its right, left of the way out; nothing floats over
//!   the chat. With the chat in front the Riepilogo is a drawer just under the strip, under its
//!   switch; with another tab in front the chat floats as its card (floating.rs) and the switch
//!   opens the Riepilogo where it always did.
use crate::layout::HEADER;
use crate::model::{CHAT_TAB, Panel};
use crate::motion::Rect;

/// Where a chat stands with its panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pose {
    /// The chat alone in the workspace (no panel, or its edge on the way out).
    NormalFull,
    /// The chat beside the panel.
    Split,
    /// The full view with the chat in front, the strip over it.
    FullChat,
    /// The full view with another tab in front: the chat floats as its card or stands as a side chat.
    FullTab,
}

impl Pose {
    pub fn of(panel: &Panel) -> Pose {
        match (panel.open, panel.full) {
            (false, _) => Pose::NormalFull,
            (true, false) => Pose::Split,
            (true, true) if panel.active.as_deref().is_none_or(|a| a == CHAT_TAB) => Pose::FullChat,
            (true, true) => Pose::FullTab,
        }
    }

    /// The chat's content passes under the header through the fade.
    pub fn veiled(self) -> bool {
        matches!(self, Pose::NormalFull | Pose::Split)
    }

    /// A 1 px hairline under the header row: Split (the chat's header beside the strip's) and
    /// the full view (the strip's own, panel/strip.rs `strip_frame`); none in Normal-Full.
    pub fn hairline(self) -> bool {
        !matches!(self, Pose::NormalFull)
    }

    /// The full view, the chat or another tab in front: the strip takes the header's row.
    pub fn full(self) -> bool {
        matches!(self, Pose::FullChat | Pose::FullTab)
    }
}

// ---------------------------------------------------------------------------------------------
// The top fade

/// How much of the content shows at the window's top: 7 % for the first 27 pt, then back to
/// whole in 36 pt, measured stop by stop on the reference (one every 3.6 pt from 27 to 63).
pub const VISIBILITY: [f32; 11] = [0.07, 0.15, 0.20, 0.27, 0.33, 0.44, 0.54, 0.68, 0.81, 0.96, 1.0];
/// Where the ramp begins, from the header's top.
pub const HOLD: f32 = 27.;
/// How long the ramp is.
pub const RAMP: f32 = 36.;
/// From the ramp's start to each stop.
pub const STEP: f32 = RAMP / 10.;

/// How much of the content shows `y` points under the header's top.
pub fn visibility(y: f32) -> f32 {
    if y <= HOLD {
        return VISIBILITY[0];
    }
    if y >= HOLD + RAMP {
        return 1.;
    }
    let t = (y - HOLD) / STEP;
    let i = (t.floor() as usize).min(9);
    let f = t - i as f32;
    VISIBILITY[i] + (VISIBILITY[i + 1] - VISIBILITY[i]) * f
}

/// The fade over one chat column, in window points: a veil of the ground under the header,
/// `1 - visibility` thick, from where the content may go (`from`) to the ramp's end.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TopFade {
    pub x: f32,
    pub w: f32,
    /// The header's top: the fade's zero.
    pub top: f32,
    /// Where the content may go up to: the header's top in the sidebar layout, where the header
    /// row is the column's own; the column's top in the rail layout, where that row is the
    /// chrome's and the island's edge stands between.
    pub from: f32,
    /// The column's top (under the header row): what lies above it lies on the header's ground.
    pub column: f32,
}

/// How far the content runs up under the header, in the sidebar layout (the header row is the
/// chat's own there; in the rail layout the island's edge is the end of it).
pub fn underlap(rail: f32) -> f32 {
    HEADER * (1. - rail)
}

impl TopFade {
    /// The fade of a chat column whose pose has one; `column` is the column under the header row.
    pub fn of(pose: Pose, column: Rect, rail: f32) -> Option<TopFade> {
        if !pose.veiled() || column.w <= 0. || column.h <= 0. {
            return None;
        }
        let top = column.y - HEADER;
        Some(TopFade { x: column.x, w: column.w, top, from: column.y - underlap(rail), column: column.y })
    }

    /// Under an opaque strip the title needs no cover. Only the soft part of
    /// the curve lies inside the scrolling body, never over the strip or controls.
    pub fn below_strip(body: Rect) -> Option<Self> {
        (body.w > 0. && body.h >= RAMP).then_some(Self {
            x: body.x, w: body.w, top: body.y - HOLD - 2. * STEP,
            from: body.y, column: body.y,
        })
    }

    /// The fade's last point: the content is whole below it.
    pub fn end(&self) -> f32 {
        self.top + HOLD + RAMP
    }

    /// The content shows by this much at window `y`, 1 out of the fade's reach.
    #[cfg(test)]
    pub fn shows(&self, y: f32) -> f32 {
        if y < self.from || y >= self.end() {
            return 1.;
        }
        visibility(y - self.top)
    }

    /// The veil as bands of straight gradients, top down: (top, bottom, veil at top, veil at
    /// bottom), each `1 - visibility`, cut at `from` and split at the column's top (above it the
    /// header's ground shows, below it the column's).
    pub fn bands(&self) -> Vec<(f32, f32, f32, f32)> {
        let mut ys = vec![self.top, self.top + HOLD];
        ys.extend((1..=10).map(|i| self.top + HOLD + STEP * i as f32));
        ys.push(self.column);
        ys.retain(|y| *y >= self.from && *y <= self.end());
        ys.push(self.from);
        ys.sort_by(f32::total_cmp);
        ys.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
        ys.windows(2).map(|w| (w[0], w[1], 1. - self.shows_in(w[0]), 1. - self.shows_in(w[1]))).filter(|b| b.1 - b.0 > 1e-3).collect()
    }

    /// `shows` inside the fade, its end included.
    fn shows_in(&self, y: f32) -> f32 {
        visibility(y - self.top)
    }

    /// The same fade in a surface's own points: a page placed at window `y = at` whose part shown
    /// is `h` tall. None if the page lies wholly past the fade (nothing to change in its mask).
    pub fn local(&self, at: f32, h: f32) -> Option<LocalFade> {
        if at >= self.end() || at + h <= self.from {
            return None;
        }
        Some(LocalFade { top: self.top - at, from: self.from - at, foot: None })
    }
}

/// The fade in a page's own points (surfaces.rs): its zero and where the page may begin, and
/// the foot of the fade into the composer where the page reaches it (`FootFade`), if it does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LocalFade {
    pub top: f32,
    pub from: f32,
    pub foot: Option<f32>,
}

impl LocalFade {
    /// How much of the page shows at its own `y`: the top fade's, then the foot's.
    fn shows(&self, y: f32) -> f32 {
        let top = if self.top.is_finite() { visibility(y - self.top) } else { 1. };
        top * self.foot.map_or(1., |foot| rising(foot - y))
    }

    /// The mask's alpha stops, as (location in 0…1 of `h`, alpha): the content's visibility,
    /// clamped to the page.
    pub fn stops(&self, h: f32) -> Vec<(f32, f32)> {
        let h = h.max(1.);
        let mut ys = vec![0., h];
        if self.top.is_finite() {
            ys.extend((0..=10).map(|i| self.top + HOLD + STEP * i as f32));
        }
        if let Some(foot) = self.foot {
            ys.extend((0..=10).map(|i| foot - RAMP + STEP * i as f32));
        }
        let mut out: Vec<(f32, f32)> = ys.into_iter().map(|y| y.clamp(0., h)).map(|y| (y / h, self.shows(y))).collect();
        out.sort_by(|a, b| a.0.total_cmp(&b.0));
        out.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-5);
        out
    }
}

// ---------------------------------------------------------------------------------------------
// The fade into the composer, and a list's edges

/// How much of the content shows `d` points above a fade's foot: the top fade's curve read
/// upwards, 7 % at the foot and past it, whole `RAMP` above it.
pub fn rising(d: f32) -> f32 {
    visibility(HOLD + d)
}

/// The same curve over an edge whose ramp is `length` long (a list's edge, as far as it is
/// scrolled from it, `RAMP` at most): 7 % at the edge and past it, whole `length` inside it.
pub fn edge(d: f32, length: f32) -> f32 {
    if d < 0. {
        return VISIBILITY[0];
    }
    if length <= 0. || d >= length {
        return 1.;
    }
    visibility(HOLD + d / length * RAMP)
}

/// The veil of an edge whose ramp is `length` long, as bands from the edge inwards: (from, to,
/// veil there, veil here), distances from the edge, each `1 - edge`; none for no ramp.
pub fn edge_bands(length: f32) -> Vec<(f32, f32, f32, f32)> {
    let length = length.clamp(0., RAMP);
    if length <= 1e-3 {
        return Vec::new();
    }
    let step = length / 10.;
    (0..10).map(|i| (step * i as f32, step * (i + 1) as f32, 1. - VISIBILITY[i], 1. - VISIBILITY[i + 1])).collect()
}

/// How far under the timeline's bottom (the footer's top) the foot of its fade lies while its
/// rows go on under the footer: the list's own bottom padding, so that at the end its last row
/// lies wholly above the ramp, as its first lies past the top fade's at its top.
pub const FOOT_UNDER: f32 = crate::timeline::list::PAD_BOTTOM;

/// The fade a chat's timeline dissolves into its composer through, in window points: the top
/// fade's curve read upwards, whole down to `RAMP` above the foot, 7 % from the foot down to
/// where the rows stop. With rows going on under the footer, the foot is `FOOT_UNDER` into it
/// and the fade stays drawn (nothing of the last row at rest is in it); without (a picture, a
/// floating card, a paired Computer's line), the foot is the timeline's bottom, and the fade
/// comes only while the list is away from its end, as the web's `.timeline-foot` does.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FootFade {
    /// The timeline's bottom: where the footer begins and the list's view ends.
    pub edge: f32,
    /// Where the content is down to 7 %.
    pub foot: f32,
    /// Where the rows stop being drawn: the column's bottom, or the edge.
    pub bottom: f32,
}

impl FootFade {
    /// The fade of a timeline ending at `edge` whose rows go on `under` points under the footer.
    pub fn of(edge: f32, under: f32) -> Self {
        let under = under.max(0.);
        FootFade { edge, foot: edge + under.min(FOOT_UNDER), bottom: edge + under }
    }

    /// Where its ramp begins: the content is whole above it.
    pub fn start(&self) -> f32 {
        self.foot - RAMP
    }

    /// At rest at the end, the list's last row (its bottom padding over the edge) lies above
    /// the ramp: the fade may stay drawn whatever the scroll.
    pub fn clear_at_rest(&self) -> bool {
        self.start() >= self.edge - crate::timeline::list::PAD_BOTTOM - 1e-3
    }

    /// The content shows by this much at window `y`.
    pub fn shows(&self, y: f32) -> f32 {
        if y <= self.start() { 1. } else { rising(self.foot - y) }
    }

    /// The veil as bands of straight gradients, top down: (top, bottom, veil at top, veil at
    /// bottom), each `1 - shows`: the ramp's ten pieces, then 93 % down to where rows stop.
    pub fn bands(&self) -> Vec<(f32, f32, f32, f32)> {
        let mut ys: Vec<f32> = (0..=10).map(|i| self.start() + STEP * i as f32).collect();
        if self.bottom > self.foot + 1e-3 {
            ys.push(self.bottom);
        }
        ys.windows(2).map(|w| (w[0], w[1], 1. - self.shows(w[0]), 1. - self.shows(w[1]))).filter(|b| b.1 - b.0 > 1e-3).collect()
    }
}

// ---------------------------------------------------------------------------------------------
// Our Riepilogo

/// The card's one width, beside the messages or floating over a narrow column: it never
/// stretches or shrinks with the column (a divider drag only moves it).
pub const SUMMARY_W: f32 = 361.;
pub const SUMMARY_INSET: f32 = 10.;
/// The gap between the card and the messages beside it, or an expanded notice.
pub const SUMMARY_GAP: f32 = 10.;
pub const SUMMARY_RIGHT: f32 = SUMMARY_DOCK_RESERVE + SUMMARY_GAP;

/// Below this the pinned card tucks away (as over a tab at full view) and opens only on demand,
/// floating over the messages. Card placement and the reader switch at exactly the same width.
pub fn summary_fits_beside(column_w: f32) -> bool {
    column_w - SUMMARY_RIGHT >= crate::layout::CHAT_MIN
}

/// Under the header's buttons (the header's bottom + 4, as the prototype's 54 under a 50 row).
pub const SUMMARY_UNDER_HEADER: f32 = 4.;
/// The room it keeps from the window's bottom.
pub const SUMMARY_BOTTOM: f32 = 14.;
/// With another tab in front of the full view: where it always stood (the strip's top + 58, 8 in).
pub const SUMMARY_TAB_TOP: f32 = 58.;
pub const SUMMARY_TAB_INSET: f32 = 8.;
/// The split's popover grows from this far in from its right, at its top (its button).
pub const SUMMARY_ORIGIN_IN: f32 = 22.;

/// How the Riepilogo comes and goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Entrance {
    /// From past the window's right edge, whole, on a critically damped spring (ω 30 in, settled
    /// in ~280 ms, fading in over 130 ms; out at ω 45, gone in ~100 ms).
    Drawer,
    /// From its button: 96 % → 100 % in 150 ms, fading in over 120 ms; out in 100 ms.
    Grow,
}

/// Where the Riepilogo stands, as a card of its own width and height limit, in the window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SummaryPlace {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub max_h: f32,
    pub entrance: Entrance,
    /// What it stays inside: the chat's column (Split), else the workspace.
    pub within: Rect,
}

/// Where our Riepilogo stands for a pose: `column` is the chat's column under the header
/// (Normal-Full, Split), `workspace` the area under the header row or strip, `strip` the strip
/// (the full view), `window_h` the window's height.
pub fn summary_place(pose: Pose, column: Rect, workspace: Rect, strip: Option<Rect>, window_h: f32) -> SummaryPlace {
    let fit = |within: Rect| SUMMARY_W.min((within.w - 2. * SUMMARY_INSET).max(0.));
    let (x, y, w, within, entrance) = match pose {
        Pose::NormalFull | Pose::Split => {
            let w = fit(column);
            let entrance = if pose == Pose::Split { Entrance::Grow } else { Entrance::Drawer };
            (column.x + column.w - SUMMARY_INSET - w, column.y + SUMMARY_UNDER_HEADER, w, column, entrance)
        }
        // Just under the strip, under its switch at the right (as under the header's button).
        Pose::FullChat => {
            let w = fit(workspace);
            let top = strip.map_or(workspace.y, |s| s.y + s.h) + SUMMARY_UNDER_HEADER;
            (workspace.x + workspace.w - SUMMARY_INSET - w, top, w, workspace, Entrance::Drawer)
        }
        Pose::FullTab => {
            let s = strip.unwrap_or(Rect { y: workspace.y - HEADER, h: HEADER, ..workspace });
            let w = SUMMARY_W.min((s.w - 2. * SUMMARY_TAB_INSET).max(0.));
            (s.x + s.w - SUMMARY_TAB_INSET - w, s.y + SUMMARY_TAB_TOP, w, workspace, Entrance::Drawer)
        }
    };
    SummaryPlace { x, y, w, max_h: (window_h - y - SUMMARY_BOTTOM).max(0.), entrance, within }
}

/// The Riepilogo's look `t` ms into its coming (`open`) or going: how far right of its place it
/// is, its scale (from `SUMMARY_ORIGIN_IN` in from its right, at its top), its opacity, and
/// whether the motion has ended. `off` is how far out a drawer starts (its width and some).
pub fn summary_motion(entrance: Entrance, open: bool, t: f32, off: f32) -> (f32, f32, f32, bool) {
    let t = t.max(0.);
    match entrance {
        Entrance::Drawer => {
            let spring = |omega: f32| {
                let s = omega * t / 1000.;
                (1. + s) * (-s).exp()
            };
            if open {
                let dx = off * spring(30.);
                let opacity = (t / 130.).min(1.);
                (dx, 1., opacity, t >= 280.)
            } else {
                let dx = off * (1. - spring(45.));
                let opacity = 1. - (t / 85.).min(1.);
                (dx, 1., opacity, t >= 100.)
            }
        }
        Entrance::Grow => {
            if open {
                let p = ease_out((t / 150.).min(1.));
                (0., 0.96 + 0.04 * p, (t / 120.).min(1.), t >= 150.)
            } else {
                let p = (t / 100.).min(1.);
                (0., 1. - 0.04 * p * p, 1. - p, t >= 100.)
            }
        }
    }
}

/// `cubic-bezier(.2, .9, .25, 1)`, near enough: quick out, long settle.
fn ease_out(t: f32) -> f32 {
    1. - (1. - t).powf(3.2)
}

// ---------------------------------------------------------------------------------------------
// The chat beside our Riepilogo (a wide window)

/// The room the chat's rows keep before the card, past the card's own inset (activityMotion.ts
/// `MARGIN`, the web build's docked panel).
pub const SUMMARY_DOCK_MARGIN: f32 = 20.;
/// The narrowest the rows get beside the card (activityMotion.ts `MIN_COLUMN`, the timeline's
/// own floor, timeline/native.rs `MIN_COLUMN`). With less room the composer stays full width
/// and the timeline gets its own rectangle (panel/activity.rs `summary_space`).
pub const SUMMARY_DOCK_ROWS_MIN: f32 = 600.;
/// What the card takes of the column's right: its width and its inset.
pub const SUMMARY_DOCK_RESERVE: f32 = SUMMARY_W + SUMMARY_INSET;
/// The rows and composer move aside together from 1035 pt. This includes the rows' floor,
/// the chapters' gutter, the margin and the card. With the default sidebar the window
/// needs about 1356 pt.
pub const SUMMARY_DOCK_MIN_COLUMN: f32 = SUMMARY_DOCK_ROWS_MIN + crate::timeline::style::GUTTER + SUMMARY_DOCK_MARGIN + SUMMARY_DOCK_RESERVE;

/// How the chat's column stands beside the Riepilogo, at rest with it open: how far its content
/// (rows and composer, together) moves sideways (left is negative) and how much narrower its rows
/// get, centred where they stand.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Dock {
    pub shift: f32,
    pub narrow: f32,
}

impl Dock {
    /// The dock `p` of the way there (0 at rest without the card, 1 beside it).
    pub fn at(self, p: f32) -> Dock {
        let p = p.clamp(0., 1.);
        Dock { shift: self.shift * p, narrow: self.narrow * p }
    }
}

/// Where the chat's rows go beside our Riepilogo in Normal-Full, for a column `column_w` wide
/// (unscaled): centred in what the card leaves (as far as the left gutter allows), narrowed only
/// when moving is not enough. Below `SUMMARY_DOCK_ROWS_MIN` the reader makes room separately.
/// The rows follow the timeline's geometry (style.rs `row_width`, timeline/native.rs `place`),
/// up to 24 pt left of centre in a wide column.
pub fn summary_dock(column_w: f32) -> Option<Dock> {
    use crate::timeline::style::{GUTTER, narrow, row_center, row_width};
    if column_w < SUMMARY_DOCK_MIN_COLUMN || narrow(column_w) {
        return None;
    }
    let full = row_width(column_w);
    let room = column_w - GUTTER - SUMMARY_DOCK_MARGIN - SUMMARY_DOCK_RESERVE;
    if room < SUMMARY_DOCK_ROWS_MIN {
        return None;
    }
    let width = full.min(room);
    // Where the rows' centre stands now (left of the column's centre by up to 24 in a wide one),
    // and where it goes: the middle of what the card leaves, never past the left gutter.
    let now = row_center(column_w);
    let there = ((column_w - SUMMARY_DOCK_RESERVE) / 2.).max(GUTTER + width / 2.);
    Some(Dock { shift: there - now, narrow: full - width })
}

/// Normal-Full in flight: carry the actual centres on the chrome curve.
/// Otherwise the column's lean changes the speed twice in 48 pt, even
/// without a summary. Blend widths only when crossing the dock threshold:
/// keep capped rows at their exact width for as long as they fit.
pub fn moving_dock(frame: &crate::layout::Frame, column_w: f32, progress: f32) -> Dock {
    use crate::timeline::style::{row_center, row_width};
    let exact = |w| if progress > 0. { summary_dock(w) } else { None };
    let mut dock = exact(column_w).unwrap_or_default().at(progress);
    if frame.chrome.is_none() {
        return dock;
    }
    let (x, width, fraction) = frame.between(|f| {
        let w = f.regions().workspace.w;
        let endpoint = exact(w);
        let d = endpoint.unwrap_or_default().at(progress);
        (row_center(w) + d.shift, row_width(w) - d.narrow, endpoint.is_some() as u8 as f32)
    }, |(x, w, p), (y, h, q), t| (x + (y - x) * t, w + (h - w) * t, p + (q - p) * t));
    dock.shift = x - row_center(column_w);
    if fraction > 0. && fraction < 1. {
        dock.narrow = (row_width(column_w) - width.max(SUMMARY_DOCK_ROWS_MIN)).max(0.);
    }
    dock
}

/// How far the chat has gone beside the Riepilogo `t` ms into the card's coming (`open`) or going,
/// from `from` (where an interrupted motion had it): the card's own curve (`summary_motion`'s
/// drawer springs), stretched to land exactly where the card's motion ends (no step left at its
/// end) and starting where the last one was (no jump when a click reverses it).
pub fn summary_dock_progress(open: bool, t: f32, from: f32) -> f32 {
    let t = t.max(0.);
    let spring = |omega: f32, t: f32| {
        let s = omega * t / 1000.;
        (1. + s) * (-s).exp()
    };
    let from = from.clamp(0., 1.);
    if open {
        let q = ((1. - spring(30., t)) / (1. - spring(30., 280.))).min(1.);
        from + (1. - from) * q
    } else {
        let q = ((1. - spring(45., t)) / (1. - spring(45., 100.))).min(1.);
        from * (1. - q)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadrega_core_client::{TabKind, WorkspaceTab};

    fn tab(id: &str) -> WorkspaceTab {
        serde_json::from_value(serde_json::json!({ "id": id, "title": id, "type": TabKind::Media, "owner": "c" })).unwrap()
    }
    fn panel(open: bool, full: bool, active: Option<&str>) -> Panel {
        let mut p = Panel::default();
        p.open = open;
        p.full = full;
        p.active = active.map(str::to_string);
        p.tabs = vec![tab("t1")];
        p
    }

    #[test]
    fn each_pose_is_read_from_the_panel() {
        assert_eq!(Pose::of(&panel(false, false, Some("t1"))), Pose::NormalFull);
        assert_eq!(Pose::of(&panel(true, false, Some("t1"))), Pose::Split);
        assert_eq!(Pose::of(&panel(true, true, Some(CHAT_TAB))), Pose::FullChat);
        assert_eq!(Pose::of(&panel(true, true, None)), Pose::FullChat);
        assert_eq!(Pose::of(&panel(true, true, Some("t1"))), Pose::FullTab);
    }

    #[test]
    fn the_veil_follows_the_measured_curve_stop_by_stop() {
        assert_eq!(visibility(0.), 0.07);
        assert_eq!(visibility(27.), 0.07);
        for (i, v) in VISIBILITY.iter().enumerate() {
            let y = HOLD + STEP * i as f32;
            assert!((visibility(y) - v).abs() < 1e-4, "stop {i} at {y}: {} vs {v}", visibility(y));
        }
        assert_eq!(visibility(63.), 1.);
        assert_eq!(visibility(400.), 1.);
        // Between two stops, on the straight line between them, and never back down.
        assert!((visibility(HOLD + 1.8) - 0.11).abs() < 1e-4);
        let mut last = 0.;
        for k in 0..=700 {
            let v = visibility(k as f32 * 0.1);
            assert!(v + 1e-6 >= last, "it never darkens going down: {v} after {last} at {}", k as f32 * 0.1);
            last = v;
        }
    }

    #[test]
    fn the_strip_softens_only_the_scrolling_body_and_its_islands() {
        let body = Rect { x: 700., y: 94., w: 480., h: 500. };
        let fade = TopFade::below_strip(body).unwrap();
        assert_eq!((fade.x, fade.w, fade.from), (body.x, body.w, body.y));
        assert_eq!(fade.shows(body.y - 1.), 1.);
        assert!((fade.shows(body.y) - VISIBILITY[2]).abs() < 1e-4);
        assert_eq!(fade.shows(body.y + RAMP), 1.);
        assert_eq!(fade.bands()[0].0, body.y);
        assert_eq!(fade.local(body.y + RAMP, 50.), None);
        let island = fade.local(body.y + 8., 50.).unwrap();
        assert!((island.stops(50.)[0].1 - fade.shows(body.y + 8.)).abs() < 1e-4);
        assert!(TopFade::below_strip(Rect { h: 10., ..body }).is_none());
    }

    #[test]
    fn only_normal_full_and_split_pass_under_the_title() {
        let column = Rect { x: 320., y: 50., w: 900., h: 800. };
        for pose in [Pose::NormalFull, Pose::Split] {
            let fade = TopFade::of(pose, column, 0.).expect("a fade");
            assert_eq!((fade.top, fade.from, fade.end()), (0., 0., 63.));
            assert_eq!(fade.shows(10.), 0.07);
            assert!((fade.shows(50.) - visibility(50.)).abs() < 1e-6);
            assert_eq!(fade.shows(63.), 1.);
            assert_eq!(fade.shows(300.), 1.);
        }
        assert_eq!(TopFade::of(Pose::FullChat, column, 0.), None);
        assert_eq!(TopFade::of(Pose::FullTab, column, 0.), None);
        // In the rail layout the content stops at the island's edge: only the ramp's foot shows.
        let rail = TopFade::of(Pose::NormalFull, column, 1.).unwrap();
        assert_eq!(rail.from, 50.);
        assert_eq!(rail.shows(40.), 1.);
        assert!(rail.bands().iter().all(|b| b.0 >= 50.));
    }

    #[test]
    fn hairlines_split_and_full_view_only() {
        assert!(!Pose::NormalFull.hairline());
        assert!(Pose::Split.hairline());
        assert!(Pose::FullChat.hairline());
        assert!(Pose::FullTab.hairline());
        assert!(Pose::FullChat.full() && Pose::FullTab.full());
        assert!(!Pose::Split.full() && !Pose::NormalFull.full());
    }

    #[test]
    fn at_rest_nothing_is_dimmed_the_first_row_lies_past_the_ramp() {
        // The list's first row is PAD_TOP under the column's top, which is the header's bottom.
        let column = Rect { x: 0., y: HEADER, w: 800., h: 700. };
        let fade = TopFade::of(Pose::NormalFull, column, 0.).unwrap();
        let first_row = column.y + crate::timeline::list::PAD_TOP;
        assert!(first_row >= fade.end(), "first row at {first_row}, ramp ends at {}", fade.end());
        assert_eq!(fade.shows(first_row), 1.);
    }

    #[test]
    fn the_bands_cover_the_fade_once_with_the_veil_of_each_end() {
        let column = Rect { x: 0., y: 50., w: 800., h: 700. };
        let fade = TopFade::of(Pose::Split, column, 0.).unwrap();
        let bands = fade.bands();
        assert_eq!(bands.first().unwrap().0, 0.);
        assert_eq!(bands.last().unwrap().1, 63.);
        for w in bands.windows(2) {
            assert!((w[0].1 - w[1].0).abs() < 1e-4, "contiguous");
            assert!((w[0].3 - w[1].2).abs() < 1e-4, "continuous veil");
        }
        assert!((bands[0].2 - 0.93).abs() < 1e-6);
        assert!(bands.last().unwrap().3.abs() < 1e-6);
        // Split at the column's top, so the header's ground and the column's each paint their part.
        assert!(bands.iter().any(|b| (b.1 - 50.).abs() < 1e-4));
    }

    #[test]
    fn the_fade_into_the_composer_is_the_top_fade_read_upwards() {
        use crate::timeline::list::PAD_BOTTOM;
        // Rows going on 90 under the footer's top at 700: the foot 18 into the footer.
        let fade = FootFade::of(700., 90.);
        assert_eq!((fade.foot, fade.bottom, fade.start()), (718., 790., 682.));
        // At rest at the end the last row (its padding over the edge) lies above the ramp: the
        // fade stays drawn and nothing of it is veiled, as the first row past the top fade.
        assert!(fade.clear_at_rest());
        assert_eq!(fade.shows(700. - PAD_BOTTOM), 1.);
        // Stop by stop, the top fade's own, upwards from the foot.
        for (i, v) in VISIBILITY.iter().enumerate() {
            let y = fade.foot - STEP * i as f32;
            assert!((fade.shows(y) - v).abs() < 1e-4, "stop {i} at {y}: {} vs {v}", fade.shows(y));
        }
        // 7 % from the foot down, under the composer, as under the header's title.
        assert_eq!(fade.shows(760.), VISIBILITY[0]);
        let mut last = 1.;
        for k in 0..=1200 {
            let v = fade.shows(600. + k as f32 * 0.2);
            assert!(v <= last + 1e-6, "never brighter going down");
            last = v;
        }
        // The bands: contiguous, continuous, from nothing to 93 % held down to where rows stop.
        let bands = fade.bands();
        assert_eq!(bands.first().unwrap().0, 682.);
        assert!(bands[0].2.abs() < 1e-6);
        assert_eq!(bands.last().unwrap().1, 790.);
        assert!((bands.last().unwrap().3 - (1. - VISIBILITY[0])).abs() < 1e-6);
        for w in bands.windows(2) {
            assert!((w[0].1 - w[1].0).abs() < 1e-4, "contiguous");
            assert!((w[0].3 - w[1].2).abs() < 1e-4, "continuous veil");
        }
        // Cut at the footer's top (a card, a picture, a paired Computer's line): 7 % there, no
        // sharp edge, and the fade shows only away from the end (it would veil the last row).
        let cut = FootFade::of(700., 0.);
        assert_eq!((cut.foot, cut.bottom), (700., 700.));
        assert!(!cut.clear_at_rest());
        assert!((cut.shows(700.) - VISIBILITY[0]).abs() < 1e-6);
        assert_eq!(cut.bands().last().unwrap().1, 700.);
        // A footer shorter than the foot's place: the foot at its bottom.
        assert_eq!(FootFade::of(700., 10.).foot, 710.);
    }

    #[test]
    fn a_list_edge_is_the_same_curve_as_long_as_it_is_scrolled_from_it() {
        // Not scrolled from it: nothing veiled inside, 7 % past it.
        assert_eq!(edge(5., 0.), 1.);
        assert_eq!(edge(-3., 0.), VISIBILITY[0]);
        assert!((edge(0., RAMP) - VISIBILITY[0]).abs() < 1e-6);
        assert_eq!(edge(RAMP, RAMP), 1.);
        for (i, v) in VISIBILITY.iter().enumerate() {
            assert!((edge(STEP * i as f32, RAMP) - v).abs() < 1e-4);
        }
        // Scrolled half the ramp from it: the same stops in half the length.
        assert!((edge(9., 18.) - visibility(HOLD + 18.)).abs() < 1e-5);
        assert!(edge_bands(0.).is_empty());
        let bands = edge_bands(RAMP);
        assert_eq!(bands.len(), 10);
        assert!((bands[0].0, bands[0].2) == (0., 1. - VISIBILITY[0]));
        assert!((bands[9].1 - RAMP).abs() < 1e-4 && bands[9].3.abs() < 1e-6);
        for w in bands.windows(2) {
            assert!((w[0].1 - w[1].0).abs() < 1e-4 && (w[0].3 - w[1].2).abs() < 1e-6);
        }
        for (d0, d1, v0, v1) in edge_bands(20.) {
            assert!((v0 - (1. - edge(d0, 20.))).abs() < 1e-4 && (v1 - (1. - edge(d1, 20.))).abs() < 1e-4);
        }
        // Never longer than the ramp, however far the list is scrolled.
        assert!((edge_bands(80.).last().unwrap().1 - RAMP).abs() < 1e-4);
    }

    #[test]
    fn short_page_ends_inside_the_fade() {
        let local = LocalFade { top: -30., from: -30., foot: None };
        assert_eq!(local.stops(12.).last(), Some(&(1., visibility(42.))));
    }

    #[test]
    fn a_page_gets_the_same_fade_in_its_own_points() {
        let column = Rect { x: 0., y: 50., w: 800., h: 700. };
        let fade = TopFade::of(Pose::NormalFull, column, 0.).unwrap();
        // An island scrolled to 30 under the window's top: its own y 0 is the window's 30.
        let local = fade.local(30., 200.).unwrap();
        assert_eq!(local.top, -30.);
        let stops = local.stops(200.);
        assert!((stops[0].1 - visibility(30.)).abs() < 1e-5);
        assert_eq!(stops.last().unwrap(), &(1., 1.));
        assert!(stops.windows(2).all(|w| w[0].0 <= w[1].0 && w[0].1 <= w[1].1 + 1e-6));
        // Wholly past it, nothing to change.
        assert_eq!(fade.local(63., 100.), None);
        assert_eq!(fade.local(400., 100.), None);
    }

    #[test]
    fn our_riepilogo_stands_where_each_pose_says() {
        let workspace = Rect { x: 320., y: 50., w: 1100., h: 800. };
        let column = Rect { x: 320., y: 50., w: 600., h: 800. };
        let strip = Rect { x: 321., y: 0., w: 1099., h: 50. };
        // Normal-Full: a drawer under the header's button, 10 in from the column's right.
        let p = summary_place(Pose::NormalFull, workspace, workspace, None, 900.);
        assert_eq!((p.x + p.w, p.y, p.w, p.entrance), (1410., 54., 361., Entrance::Drawer));
        assert_eq!(p.max_h, 900. - 54. - 14.);
        // Split: inside the chat's column, growing from its button.
        let p = summary_place(Pose::Split, column, workspace, Some(strip), 900.);
        assert_eq!((p.x + p.w, p.y, p.entrance), (910., 54., Entrance::Grow));
        assert!(p.x >= column.x && p.x + p.w <= column.x + column.w);
        // A column narrower than the card: the card narrows to stay inside it.
        let narrow = Rect { w: 300., ..column };
        let p = summary_place(Pose::Split, narrow, workspace, Some(strip), 900.);
        assert_eq!(p.w, 280.);
        assert!(p.x >= narrow.x);
        // Full view, the chat in front: just under the strip (its switch at the right), 10 in.
        let p = summary_place(Pose::FullChat, workspace, workspace, Some(strip), 900.);
        assert_eq!((p.y, p.x + p.w, p.entrance), (strip.y + strip.h + 4., 1410., Entrance::Drawer));
        assert_eq!(p.max_h, 900. - 54. - 14.);
        // Full view, a tab in front: where the strip's switch always opened it.
        let p = summary_place(Pose::FullTab, workspace, workspace, Some(strip), 900.);
        assert_eq!((p.x + p.w, p.y), (strip.x + strip.w - 8., 58.));
    }

    #[test]
    fn the_drawer_and_the_popover_move_as_measured() {
        // The drawer: out of sight at once, settled by 280 ms, faded in by 130 ms.
        let (dx, _, o, done) = summary_motion(Entrance::Drawer, true, 0., 380.);
        assert_eq!((dx, o, done), (380., 0., false));
        let (dx, _, o, done) = summary_motion(Entrance::Drawer, true, 130., 380.);
        assert!(dx < 380. * 0.1 && o == 1. && !done);
        let (dx, _, _, done) = summary_motion(Entrance::Drawer, true, 280., 380.);
        assert!(dx < 1. && done);
        // Going: gone in about 100 ms.
        let (dx, _, o, done) = summary_motion(Entrance::Drawer, false, 100., 380.);
        assert!(dx > 380. * 0.9 && o == 0. && done);
        // The split's popover: 96 % → 100 % in 150 ms, out in 100.
        let (_, s, o, _) = summary_motion(Entrance::Grow, true, 0., 0.);
        assert_eq!((s, o), (0.96, 0.));
        let (_, s, o, done) = summary_motion(Entrance::Grow, true, 150., 0.);
        assert_eq!((s, o, done), (1., 1., true));
        let (_, s, o, done) = summary_motion(Entrance::Grow, false, 100., 0.);
        assert!((s - 0.96).abs() < 1e-6 && o == 0. && done);
    }

    /// Where the rows' centre stands in a column, the timeline's way (native.rs `place`, less
    /// its 5 pt lean, the same open and closed), with a dock applied.
    fn rows(column_w: f32, dock: Dock) -> (f32, f32) {
        use crate::timeline::style::{GUTTER, TIMELINE_WIDTH, row_width};
        let w = row_width(column_w) - dock.narrow;
        let left = dock.shift + (column_w - w) / 2. - ((column_w - TIMELINE_WIDTH) / 2. - GUTTER).clamp(0., 24.);
        (left, left + w)
    }

    #[test]
    fn the_threshold_is_the_rows_floor_the_gutter_the_margin_and_the_card() {
        assert_eq!(SUMMARY_DOCK_RESERVE, 371.);
        assert_eq!(SUMMARY_DOCK_MIN_COLUMN, 1035.);
        assert_eq!(summary_dock(SUMMARY_DOCK_MIN_COLUMN - 0.5), None, "just under it the composer stays put");
        assert!(summary_dock(SUMMARY_DOCK_MIN_COLUMN).is_some());
        assert_eq!(summary_dock(900.), None);
        assert_eq!(summary_dock(480.), None);
    }

    #[test]
    fn beside_the_card_the_rows_never_pass_under_it() {
        // The screenshot's window: 1692 wide, the sidebar 338: a column of 1354.
        for w in [1035., 1100., 1354., 1440., 1600., 1800., 2200., 3000.] {
            let dock = summary_dock(w).unwrap();
            let card_left = w - SUMMARY_W - SUMMARY_INSET;
            let (left, right) = rows(w, dock);
            assert!(right <= card_left - SUMMARY_DOCK_MARGIN + 0.01, "{w}: rows end at {right}, the card begins at {card_left}");
            assert!(left >= crate::timeline::style::GUTTER - 0.01, "{w}: the left gutter kept ({left})");
            assert!(right - left >= SUMMARY_DOCK_ROWS_MIN - 0.01, "{w}: never under the floor");
            assert!(dock.shift <= 0. && dock.narrow >= 0.);
        }
    }

    #[test]
    fn the_rows_narrow_only_when_moving_is_not_enough_and_centre_in_what_is_left() {
        // 1354: rows of 1040 do not fit in 1354 − 371 − 44 − 20 = 919: narrowed by 121, centred
        // in the room past the gutter.
        let d = summary_dock(1354.).unwrap();
        assert!((d.narrow - 121.).abs() < 1e-3, "{d:?}");
        let (left, right) = rows(1354., d);
        assert!((left - 44.).abs() < 1e-3 && (right - 963.).abs() < 1e-3, "{left} {right}");
        // 1800: room for the rows whole: moved only, centred in what the card leaves.
        let d = summary_dock(1800.).unwrap();
        assert_eq!(d.narrow, 0.);
        let (left, right) = rows(1800., d);
        let leaves = 1800. - SUMMARY_DOCK_RESERVE;
        assert!(((left + right) / 2. - leaves / 2.).abs() < 1e-3, "centred in {leaves}: {left} {right}");
    }

    #[test]
    fn the_chat_moves_on_the_cards_own_curve_and_lands_exactly() {
        let d = summary_dock(1354.).unwrap();
        // Closed: where it always stood; open: beside the card; mid-way: in between, monotonic.
        assert_eq!(d.at(0.), Dock::default());
        assert_eq!(d.at(1.), d);
        let mut last = 0.;
        for i in 0..=28 {
            let p = summary_dock_progress(true, i as f32 * 10., 0.);
            assert!(p >= last - 1e-6 && (0. ..=1.).contains(&p), "opening at {}: {p}", i * 10);
            last = p;
        }
        assert_eq!(summary_dock_progress(true, 0., 0.), 0.);
        assert_eq!(summary_dock_progress(true, 280., 0.), 1., "lands where the card does, no step");
        assert_eq!(summary_dock_progress(true, 600., 0.), 1.);
        // In step with the card's drawer: at 130 ms both are past 90 % of the way.
        let card = 1. - summary_motion(Entrance::Drawer, true, 130., 1.).0;
        let chat = summary_dock_progress(true, 130., 0.);
        assert!((card - chat).abs() < 0.01 && chat > 0.9, "{card} {chat}");
        // Going: back where it stood by the card's 100 ms, monotonic, no step at its end.
        let mut last = 1.;
        for i in 0..=10 {
            let p = summary_dock_progress(false, i as f32 * 10., 1.);
            assert!(p <= last + 1e-6, "closing at {}: {p}", i * 10);
            last = p;
        }
        assert_eq!(summary_dock_progress(false, 0., 1.), 1.);
        assert_eq!(summary_dock_progress(false, 100., 1.), 0.);
        // A click reversing it mid-way starts from where it was, never from the far end.
        assert_eq!(summary_dock_progress(false, 0., 0.4), 0.4);
        assert_eq!(summary_dock_progress(true, 0., 0.4), 0.4);
        assert_eq!(summary_dock_progress(true, 280., 0.4), 1.);
    }
}
