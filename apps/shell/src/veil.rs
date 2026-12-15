//! The top fade drawn (poses.rs `TopFade`): over each chat column in Normal-Full and Split, a
//! veil of the ground the content lies on, `1 - visibility` thick, from the header's top to 63
//! points down; over it the header's title and buttons, crisp; and the 1 px hairline under the
//! chat's header in Split. Fixed in the window: the content moves under it, nothing is told of
//! a scroll. A page shown over the column (an island, a chat's page) gets the same fade as its
//! own mask (surfaces.rs `set_fade`), since pages lie over what GPUI draws; for the same reason
//! a page stops at the column's top (it would lie over the header's title), so on a page only
//! the fade's foot under the header shows.
use crate::front::Front;
use crate::kit::css::Paint;
use crate::layout::Regions;
use crate::model::Panel;
use crate::motion::Rect;
use crate::poses::{Pose, TopFade};
use crate::shell::Shell;
use gpui::{AnyElement, Hsla, IntoElement, Styled, div, linear_color_stop, linear_gradient, px};

impl Shell {
    /// The fade of `chat`'s column at home, if its pose has one: not a Bot's chat (its own way,
    /// bot.rs), not over a Panoramica or Settings.
    pub(crate) fn top_fade_of(&self, chat: &Front, regions: &Regions, panel: &Panel, dx: f32) -> Option<TopFade> {
        if self.is_bot(chat) || self.pano_showing() || self.covered() {
            return None;
        }
        if Pose::of(panel) == Pose::FullChat {
            let r = regions.chat.unwrap_or(regions.workspace);
            return TopFade::below_strip(Rect { x: r.x + dx, ..r });
        }
        let column = regions.chat?;
        TopFade::of(Pose::of(panel), Rect { x: column.x + dx, ..column }, self.frame.phase().p)
    }

    /// The fade of the chat in front, as the frame laid it out (for the pages over its column).
    pub(crate) fn front_top_fade(&self) -> Option<TopFade> {
        let (frame, panel) = self.frame_for(&self.current);
        self.top_fade_of(&self.current, &frame.regions(), &panel, 0.)
    }

    /// The veil over each chat column at home with a fade, under the header (drawn after the
    /// timelines, before the header and the titlebar's tools).
    pub(crate) fn veil_elements(&self, homes: &[(Front, Regions, Panel, f32, f32)]) -> Vec<AnyElement> {
        let theme = &self.theme;
        let glass = theme.glass;
        // The header row's ground (the window's, or its glass), and the column's at its top.
        let header = if glass.translucent && self.frame.phase().p < 1. { glass.center.map_or(theme.main, |fill| theme.bg.opacity(fill)) } else { theme.bg };
        let column = match &theme.tab_bar {
            Paint::Solid(c) if c.a > 0. => *c,
            Paint::Vertical(stops) if !stops.is_empty() => stops[0].0,
            _ => header,
        };
        let mut out = Vec::new();
        for (chat, regions, panel, dx, _) in homes {
            let Some(fade) = self.top_fade_of(chat, regions, panel, *dx) else { continue };
            out.extend(veil(&fade, header, column));
        }
        if let Some((fade, opacity)) = self.side.top_fade {
            let ground = composite(column, header).opacity(opacity);
            out.extend(veil(&fade, ground, ground));
        }
        out
    }

    /// The hairline under the chat's header in Split, the strip's own beside it (panel/strip.rs);
    /// none in Normal-Full; in the rail layout the island's edge stands for both.
    pub(crate) fn header_hairlines(&self, homes: &[(Front, Regions, Panel, f32, f32)]) -> Vec<AnyElement> {
        let p = self.frame.phase().p;
        if p >= 1. || self.pano_showing() || self.covered() {
            return Vec::new();
        }
        homes
            .iter()
            // The full view's hairline is the strip's own (panel/strip.rs `strip_frame`).
            .filter(|(chat, _, panel, ..)| { let pose = Pose::of(panel); pose.hairline() && !pose.full() && !self.is_bot(chat) })
            .filter_map(|(_, regions, _, dx, opacity)| {
                let c = regions.chat?;
                Some(div().absolute().left(px(c.x + dx)).top(px(c.y - 1.)).w(px(c.w)).h(px(1.)).bg(self.theme.tabs.rule).opacity(*opacity * (1. - p)).into_any_element())
            })
            .collect()
    }
}

/// What a chat's column shows at its bottom, where its timeline dissolves into its composer
/// (poses.rs `FootFade`): the tab bar's paint (its last stop) over the column's own ground, the
/// window's or its glass's, as `column_elements` lays one over the other (column.rs). Over glass
/// it stays as clear as that ground is: the veil hides by as much as the ground covers.
pub(crate) fn column_foot_ground(theme: &crate::kit::Theme) -> Hsla {
    let glass = theme.glass;
    let base = if glass.translucent { glass.center.map_or(theme.main, |fill| theme.bg.opacity(fill)) } else { theme.bg };
    let paint = match &theme.tab_bar {
        Paint::Solid(c) => *c,
        Paint::Vertical(stops) => stops.last().map_or(gpui::transparent_black(), |s| s.0),
    };
    composite(paint, base)
}

/// `top` laid over `under`, both of any opacity, as one colour.
fn composite(top: Hsla, under: Hsla) -> Hsla {
    let (t, u) = (gpui::Rgba::from(top), gpui::Rgba::from(under));
    let a = t.a + u.a * (1. - t.a);
    if a <= 1e-6 {
        return gpui::transparent_black();
    }
    let ch =|tc: f32, uc: f32| (tc * t.a + uc * u.a * (1. - t.a)) / a;
    gpui::Rgba { r: ch(t.r, u.r), g: ch(t.g, u.g), b: ch(t.b, u.b), a }.into()
}

/// The veil's bands: above the column's top on the header's ground, below it on the column's.
fn veil(fade: &TopFade, header: Hsla, column: Hsla) -> Vec<AnyElement> {
    fade.bands()
        .into_iter()
        .map(|(y0, y1, a0, a1)| {
            let ground = if y1 <= fade.column + 1e-3 { header } else { column };
            let (top, bottom) = (ground.opacity(a0), ground.opacity(a1));
            div()
                .absolute()
                .left(px(fade.x))
                .top(px(y0))
                .w(px(fade.w))
                .h(px(y1 - y0))
                .bg(linear_gradient(180., linear_color_stop(top, 0.), linear_color_stop(bottom, 1.)))
                .into_any_element()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_foot_ground_is_the_tab_bar_over_the_column_ground() {
        let red: Hsla = gpui::rgb(0xff0000).into();
        let blue: Hsla = gpui::rgb(0x0000ff).into();
        // Clear over opaque: the opaque one.
        assert_eq!(gpui::Rgba::from(composite(gpui::transparent_black(), blue)), gpui::Rgba::from(blue));
        // Half over opaque: half way, opaque.
        let mid = gpui::Rgba::from(composite(red.opacity(0.5), blue));
        assert!((mid.r - 0.5).abs() < 1e-3 && (mid.b - 0.5).abs() < 1e-3 && (mid.a - 1.).abs() < 1e-6);
        // Over glass the ground stays as clear as it was where nothing covers it.
        let glass = gpui::Rgba::from(composite(gpui::transparent_black(), blue.opacity(0.65)));
        assert!((glass.a - 0.65).abs() < 1e-3 && (glass.b - 1.).abs() < 1e-3);
    }
}
